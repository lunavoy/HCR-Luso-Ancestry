from collections import deque
from datetime import date
from hashlib import sha256
from base64 import b32encode
from typing import Annotated, ClassVar, Literal, Self
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field, ValidationError, model_validator
from supabase_auth.types import User

from ..core.auth import current_user, require_workspace_admin
from ..core.genealogy import classify
from ..core.supabase_client import get_supabase_client

router = APIRouter(prefix="/api/family", tags=["família"])
Account = Annotated[User, Depends(current_user)]
Code = Annotated[str, Field(pattern=r"^[A-Z0-9]{8}$")]
When = Annotated[str, Field(pattern=r"^\d{4}(-\d\d-\d\d)?$")]


class Person(BaseModel):
    name_punctuation: ClassVar[str] = " .’'-"
    name: str = Field(max_length=240)
    sex: Literal["masculino", "feminino", ""] = ""
    deceased: bool = False
    born: When | None = None
    died: When | None = None
    birthplace: UUID | None = None
    deathplace: UUID | None = None

    @model_validator(mode="after")
    def validate_person(self) -> Self:
        if self.name is not None:
            self.name = " ".join(self.name.split())
        if self.name is not None and not self.valid_name(self.name):
            raise ValueError("Confira o nome.")
        if not self.deceased and (self.died or self.deathplace):
            raise ValueError("Confira o óbito.")
        for value in [self.born, self.died]:
            if value and date.fromisoformat(value if len(value) > 4 else value+"-01-01") > date.today():
                raise ValueError("Data futura.")
        if self.born and self.died and self.born > (self.died+"-12-31" if len(self.died)==4 else self.died):
            raise ValueError("Óbito anterior ao nascimento.")
        return self

    def valid_name(self, value):
        return any(c.isalpha() for c in value) and all(
            c.isalpha() or c in self.name_punctuation for c in value
        )


class GedcomPerson(Person):
    name_punctuation = Person.name_punctuation + ","
    name: str | None = None
    key: str = Field(min_length=1, max_length=240)
    name_title: str | None = Field(max_length=240)
    given_names: str | None = Field(max_length=240)
    surnames: str | None = Field(max_length=240)
    name_suffix: str | None = Field(max_length=240)

    @model_validator(mode="after")
    def validate_person(self) -> Self:
        parts = []
        for field in ("name_title", "given_names", "surnames", "name_suffix"):
            value = getattr(self, field)
            if value is not None:
                value = " ".join(value.split())
                if not self.valid_name(value):
                    raise ValueError("Confira os elementos do nome.")
                setattr(self, field, value)
                parts.append(value)
        self.name = " ".join(parts) or None
        if self.name and len(self.name) > 240:
            raise ValueError("O nome completo pode ter até 240 caracteres.")
        return super().validate_person()


class GedcomPeople(BaseModel):
    batch: UUID
    people: list[dict] = Field(min_length=1, max_length=200)


@router.post("/gedcom/people", dependencies=[Depends(require_workspace_admin)])
def create_gedcom_people(body: GedcomPeople, user: Account):
    actor = str(user.id)
    people = []
    rejected = []
    for index, fields in enumerate(body.people):
        try:
            people.append(GedcomPerson.model_validate(fields))
        except ValidationError as exc:
            rejected.append({"index": index, "message": exc.errors()[0]["msg"].removeprefix("Value error, ")})
    codes = {
        person.key: b32encode(sha256(f"{actor}:{body.batch}:{person.key}".encode()).digest())
        .decode()[:8]
        for person in people
    }
    if len(codes) != len(people) or len(set(codes.values())) != len(codes):
        raise HTTPException(422, "As fichas selecionadas precisam de identificadores distintos.")
    if not people:
        return {"saved": {}, "rejected": rejected}
    rows = [
        dict(person.model_dump(mode="json", exclude={"key"}), code=codes[person.key], owner_id=actor)
        for person in people
    ]
    table = get_supabase_client().table
    try:
        table("family_people").upsert(rows, on_conflict="code", ignore_duplicates=True).execute()
        stored = table("family_people").select(",".join(rows[0])).eq(
            "owner_id", actor
        ).in_("code", list(codes.values())).execute().data
    except APIError as exc:
        raise HTTPException(409, "Não foi possível criar os perfis. Confira as fichas e tente novamente.") from exc
    if {row["code"]: row for row in stored} != {row["code"]: row for row in rows}:
        raise HTTPException(409, "Os identificadores já estão em uso por outros perfis.")
    return {"saved": codes, "rejected": rejected}


def save(actor, person, links):
    try:
        return get_supabase_client().rpc("family_save", {
            "actor": actor, "person": person, "links": links}).execute().data
    except APIError as exc:
        raise HTTPException(409, "Confira os locais e vínculos. Só é possível preencher posições livres da sua árvore.") from exc


def graph(actor):
    people = get_supabase_client().rpc("family_graph", {"actor": actor}).execute().data
    for person in people:
        if person["name"] is None and not person["root"]:
            person["name"] = "Nome desconhecido"
    return people


@router.get("/public")
def public_tree():
    return graph(None)


def ensure_code(actor):
    rows = get_supabase_client().table("family_people").select("code").eq(
        "owner_id", actor).eq("root", True).execute().data
    if rows:
        return rows[0]["code"]
    # A raiz sem nome reserva o código até o titular criar o perfil.
    return save(actor, {"root": True, "name": ""}, [])


@router.post("/identity")
def identity(user: Account):
    return {"code": ensure_code(user.id)}


@router.get("/public/{code}")
def public_code(code: Code):
    rows = get_supabase_client().table("family_people").select("code").eq(
        "root", True).eq("code", code).not_.is_("owner_id", "null").execute().data
    if not rows:
        raise HTTPException(404, "ID não encontrado.")
    return {"code": code}


@router.put("/me")
def update_self(body: Person, user: Account):
    if body.deceased:
        raise HTTPException(422, "O perfil da conta é sempre privado.")
    values = body.model_dump(mode="json", include={"name", "born", "sex", "birthplace"})
    if "birthplace" not in body.model_fields_set:
        values.pop("birthplace")
    rows = get_supabase_client().table("family_people").update(values).eq(
        "owner_id", user.id).eq("root", True).eq("deceased", False).execute().data
    if not rows:
        raise HTTPException(409, "Reabra a árvore para recuperar seu ID.")
    return {"code": rows[0]["code"]}


@router.get("")
def tree(user: Account, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    people = graph(user.id)
    if any(p["root"] for p in people):
        return people
    ensure_code(user.id)
    return graph(user.id)


@router.put("/consent")
def consent(codes: list[Code], user: Account):
    get_supabase_client().rpc("set_family_consents", {
        "actor": str(user.id), "codes": sorted(set(codes))}).execute()
    return True


def distances(nodes, start):
    result = {start: 0}
    queue = deque([start])
    while queue:
        key = queue.popleft()
        for role in ("mother", "father"):
            parent = nodes[key][role]
            if parent in nodes and parent not in result:
                result[parent] = result[key] + 1
                queue.append(parent)
    return result


def relation(nodes, start, target):
    left, right = distances(nodes, start), distances(nodes, target)
    common = left.keys() & right.keys()
    if not common:
        return "Sem ancestral comum identificado"
    ancestor = min(common, key=lambda k: (left[k]+right[k], max(left[k], right[k]), k))
    shared = sum(left[k] == right[k] == 1 for k in common)
    return classify(left[ancestor], right[ancestor], nodes[target]["sex"], shared)[1]


@router.get("/relationship/{code}")
def relationship(code: Code, user: Account, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    nodes = {p["code"]: p for p in graph(user.id)}
    start = next(p["code"] for p in nodes.values() if p["root"])
    if code not in nodes:
        rows = get_supabase_client().table("family_people_expanded").select("owner_id").eq(
            "code", code).eq("root", True).contains("consent", [start]).execute().data
        if not rows or not rows[0]["owner_id"]:
            raise HTTPException(404, "ID indisponível ou sem permissão.")
        # Nunca devolver o caminho ou os dados privados da outra conta.
        nodes.update({p["code"]: p for p in graph(rows[0]["owner_id"]) if not p["deceased"]})
        if code not in nodes or not nodes[code]["root"] or start not in (nodes[code]["consent"] or []):
            raise HTTPException(404, "ID indisponível ou sem permissão.")
    return relation(nodes, start, code)
