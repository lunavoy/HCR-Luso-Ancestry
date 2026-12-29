"""Vínculos particulares entre identidades existentes. Nunca escrevem no acervo."""
from typing import Annotated, Literal
from uuid import UUID

from fastapi import HTTPException, Response
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field

from .family import Account, Code, ensure_code, graph, router
from .persons import person_name_summaries
from ..core.supabase_client import get_supabase_client

class PersonalLink(BaseModel):
    subject: Code | UUID
    relative: Code | UUID
    role: Literal["mother", "father", "marriage", "identity"]

    def normalized(self):
        a, b = str(self.subject), str(self.relative)
        if self.role == "marriage" and b < a:
            a, b = b, a
        return a, b, self.role


class LinkBatch(BaseModel):
    links: list[PersonalLink] = Field(default_factory=list, max_length=1000)
    action: Literal["read", "save", "remove"] = "read"


def stored_links(actor):
    try:
        rows = []
        while True:
            start = len(rows)
            page = get_supabase_client().table("personal_links").select("*").eq(
                "owner_id",actor).order("subject_id,subject_code,relative_id,relative_code,role").range(
                    start,start+499).execute().data
            rows.extend(page)
            if len(page)<500:
                break
    except APIError as exc:
        if exc.code in ("PGRST205", "42P01"):
            return None
        raise
    return {(r["subject_code"] or r["subject_id"], r["relative_code"] or r["relative_id"], r["role"])
            for r in rows}


def validate_links(edges):
    aliases = {a:b for a,b,role in edges if role=="identity"}
    if len(aliases)!=sum(role=="identity" for _,_,role in edges):
        raise HTTPException(409, "Já existe uma identidade associada.")
    parents = {}
    for child, parent, role in edges:
        if role=="identity":
            continue
        child, parent = aliases.get(child,child), aliases.get(parent,parent)
        if child == parent:
            raise HTTPException(409, "A mesma pessoa ocupa as duas posições.")
        if role == "marriage":
            continue
        slots = parents.setdefault(child, {})
        if slots.setdefault(role, parent) != parent or len(set(slots.values())) != len(slots):
            raise HTTPException(409, "Há conflito de filiação. Confira as pessoas vinculadas.")
    done = set()
    for child in parents:
        active = set()
        stack = [(child, False)]
        while stack:
            node, finished = stack.pop()
            if finished:
                active.remove(node)
                done.add(node)
            elif node in active:
                raise HTTPException(409, "A filiação formaria um ciclo.")
            elif node not in done:
                active.add(node)
                stack.append((node, True))
                stack.extend((p, False) for p in parents.get(node, {}).values())


def link_row(actor, edge):
    a,b,role = edge
    return dict(owner_id=actor, role=role,
                subject_code=a if len(a)==8 else None, subject_id=a if len(a)!=8 else None,
                relative_code=b if len(b)==8 else None, relative_id=b if len(b)!=8 else None)


@router.post("/links")
def personal_links(body: LinkBatch, user: Account, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    people = graph(user.id)
    if not any(p["root"] for p in people):
        ensure_code(user.id)
        people = graph(user.id)
    known = {p["code"] for p in people if p["name"]}
    stored = stored_links(user.id)
    original = stored or set()
    incoming = {link.normalized() for link in body.links}
    edges = original - incoming if body.action == "remove" else original | incoming
    archives = sorted({k for a,b,_ in edges for k in (a,b) if len(k)!=8})
    summaries = person_name_summaries(archives, user, vital_dates=True)
    known.update(p["id"] for p in summaries)
    visible = {(a,b,r) for a,b,r in edges if a in known and b in known}
    legacy = {(p["code"],p[role],role) for p in people for role in ("mother","father") if p[role]}
    if body.action == "save":
        if not any(p["root"] and p["name"] for p in people):
            raise HTTPException(409,"Crie seu perfil privado primeiro.")
        eligible = {p["code"] for p in people if p["deceased"] and p["mine"]}
        if any(r=="identity" and (a not in eligible or len(b)==8) for a,b,r in incoming):
            raise HTTPException(409,"Só é possível identificar uma pessoa falecida sua no acervo.")
        if incoming - visible:
            raise HTTPException(404, "Escolha pessoas com perfil disponível.")
        validate_links(visible | legacy)
        new = incoming - original - legacy
        if new and stored is not None:
            try:
                get_supabase_client().table("personal_links").insert(
                    [link_row(user.id,e) for e in new]).execute()
            except APIError as exc:
                raise HTTPException(409, "Confira os vínculos e atualize a árvore.") from exc
    elif body.action == "remove" and stored is not None:
        for edge in original & incoming:
            row = link_row(user.id, edge)
            get_supabase_client().table("personal_links").delete().match(
                {k:v for k,v in row.items() if v is not None}).execute()
    return {"people":people, "archives":summaries, "synced":stored is not None,
            "links":[dict(subject=a, relative=b, role=r) for a,b,r in sorted(visible-legacy)]}

def family_events(profile, rows, validated, locations):
    """As datas da árvore continuam provisórias até haver vínculo documental explícito."""
    timeline = list(validated)
    groups = {}
    for row in rows:
        image = row["images"]
        kind = row["event"]
        # Casamentos distintos podem estar no mesmo livro.
        key = (kind, image["document_id"], row["imported_at"] if kind == "marriage" else None)
        groups.setdefault(key, []).append(row)
    for (kind, book, _), group in groups.items():
        group.sort(key=lambda r: r["images"]["digital_order"])
        pages = [{"id": r["image_id"], "page_number": r["images"]["digital_order"]} for r in group]
        if any(e["kind"] == kind and e.get("evidence") != "indirect" and
               {p["id"] for p in pages} <= {p["id"] for p in e["source"]["pages"]} for e in validated):
            continue
        date = profile.get(kind+"_date")
        detail = profile.get(kind+"_date_detail")
        timeline.append({
            "id": "import:"+kind+":"+pages[0]["id"], "kind": kind,
            "label": {"birth":"Nascimento", "marriage":"Casamento", "death":"Óbito"}[kind],
            "date": date if date and len(date)==10 else None, "date_detail": detail,
            "year": int(date[:4]) if date else None, "description": "",
            "place": profile.get(kind+"_place"), "location": locations.get(kind),
            "pending": "segmentation" if any(r["unsegmented"] for r in group) else "link",
            "source": {"record_id": None, "mention_id": None, "document_id": book,
                       "book_title": group[0]["images"]["documents"]["title"], "record_label": None,
                       "pages": pages},
        })
    return timeline


def attach_archive_imports(profile, person_id, user):
    """Mostra as páginas provisórias da árvore privada ao titular do vínculo."""
    from .imports import sources
    client = get_supabase_client()
    links = client.table("personal_links").select("subject_code").eq(
        "owner_id", str(user.id)).eq("relative_id", person_id).eq("role", "identity").execute().data or []
    for link in links:
        code = link["subject_code"]
        rows = sources(code, user)
        if not rows:
            continue
        people = client.table("family_people").select("born,died").eq(
            "code", code).eq("owner_id", str(user.id)).execute().data or []
        if not people:
            continue
        dates = {}
        for kind, column in (("birth", "born"), ("death", "died")):
            value = people[0].get(column)
            if value:
                dates[kind + "_date"] = value
                dates[kind + "_date_detail"] = {"anchor": value if len(value) == 10 else value + "-01-01",
                                              "precision": "day" if len(value) == 10 else "year", "qualifier": "on"}
        timeline = family_events(dates, rows, profile["timeline"], {})
        profile["timeline"] = sorted(timeline, key=lambda event: (event.get("year") or 9999, event["id"]))


def linked_archive_id(code: str, user: Account) -> str | None:
    try:
        rows = (get_supabase_client().table("personal_links").select("relative_id")
                .eq("owner_id", str(user.id)).eq("subject_code", code)
                .eq("role", "identity").limit(1).execute().data or [])
    except APIError as error:
        if error.code in {"PGRST205", "42P01"}:
            return None
        raise
    return rows[0]["relative_id"] if rows else None


def attach_family_events(profile, user):
    from .imports import sources
    from .persons import _appearances, _biography, _life_locations
    code = profile["id"]
    rows = sources(code, user)
    if rows is None:
        return
    profile["can_attach_sources"] = True
    pid = linked_archive_id(code, user)
    validated = []
    if pid:
        entries = _appearances([pid], include_evidence=True, user=user).get(pid, [])
        validated = _biography({"id": pid}, entries)["timeline"] if entries else []
    locations = {}
    if rows:
        places = (get_supabase_client().table("family_people").select("birthplace,deathplace")
                  .eq("code", code).eq("owner_id", str(user.id)).execute().data)
        if places:
            ids = {v for v in places[0].values() if v}
            mapped = _life_locations(ids, set())[0] if ids else {}
            locations = {k: mapped.get(places[0][k+"place"]) for k in ("birth","death")}
    profile["timeline"] = family_events(profile, rows, validated, locations)


@router.get("/profile/{code}")
def family_profile(code: Code, user: Account, response: Response):
    from .persons import get_person

    response.headers["Cache-Control"] = "private, no-store"
    if archive_id := linked_archive_id(code, user):
        try:
            return get_person(archive_id, user)
        except HTTPException as error:
            if error.status_code != 404:
                raise
    return family_profile_snapshot(code, user)


def family_profile_snapshot(code: str, user: Account) -> dict:
    rows = graph(user.id)
    person = next((p for p in rows if p["code"] == code and p["name"]), None)
    if not person:
        raise HTTPException(404, "Perfil indisponível.")

    def details(value):
        if value and len(value)==4:
            return {"anchor": value+"-01-01", "precision":"year", "qualifier":"on"}
        return None

    def summary(p):
        return {"id":p["code"],"name":p["name"],"sex":p["sex"],"birth_date":p["born"],
                "death_date":p["died"],"birth_date_detail":details(p["born"]),
                "death_date_detail":details(p["died"]), "record_ids":[]}

    parents = {person["mother"],person["father"]} - {None}
    family = {"parents":[summary(p) for p in rows if p["code"] in parents],
              "children":[summary(p) for p in rows if code in [p["mother"],p["father"]]],
              "siblings":[summary(p) for p in rows if p!=person and parents & {p["mother"],p["father"]}],
              "partners":[], "grandparents":[]}
    profile = {**summary(person), "family":family, "birth_place":person["birth"], "death_place":person["death"],
            "deceased":person["deceased"], "events":[], "appearances":[], "timeline":[], "name_parts":[],
            "alternative_names":[], "vital_source_ids":[], "other_events":[]}

    attach_family_events(profile, user)
    return profile


class PersonalComparison(BaseModel):
    reference: Code | UUID
    target: Code | UUID
    mode: Literal["genealogical","biological","adoptive"] = "genealogical"
    offset: int = Field(default=0,ge=0)
    links: list[PersonalLink] = Field(default_factory=list,max_length=1000)


@router.post("/compare")
def compare(body:PersonalComparison,user:Account,response:Response):
    from .genealogy import ArchiveGraph, MODE_TYPES, _comparison, _person_names

    context = personal_links(LinkBatch(links=body.links),user,response)
    a,b = str(body.reference),str(body.target)
    names = {p["code"]:dict(id=p["code"],name=p["name"],sex=p["sex"])
             for p in context["people"] if p["name"]}
    names.update({p["id"]:p for p in context["archives"]})
    names.update(_person_names({i for i in (a,b) if len(i)!=8 and i not in names},user))
    if a not in names or b not in names:
        raise HTTPException(404,"Perfil indisponível.")
    links = context["links"] + [dict(subject=p["code"],relative=p[role],role=role)
        for p in context["people"] for role in ("mother","father") if p[role]]
    aliases={l["subject"]:l["relative"] for l in links if l["role"]=="identity"}
    links=[dict(l,subject=aliases.get(l["subject"],l["subject"]),relative=aliases.get(l["relative"],l["relative"]))
           for l in links if l["role"]!="identity"]
    a,b=aliases.get(a,a),aliases.get(b,b)
    archive=ArchiveGraph(user)
    if body.mode=="genealogical":
        archive.add_edges([{"id":f"personal-{index}", "person_id":link["subject"],
            "related_person_id":link["relative"], "category":"couple" if link["role"]=="marriage" else "parent_child",
            "type":"marriage" if link["role"]=="marriage" else "unknown", "parent_role":link["role"],
            "parent_set_id":link["subject"], "sources":[], "status":"confirmed"}
            for index,link in enumerate(links)])
    archive.people_loaded.update(k for k in names if len(k)==8)
    archive.ancestors({a,b}, MODE_TYPES[body.mode])
    return _comparison(archive,names,a,b,body.mode,body.offset,10,user)


@router.post("/matches")
def candidates(names: list[Annotated[str, Field(min_length=2,max_length=240)]],user:Account):
    """Só os nomes pesquisados. A comparação das datas ocorre no navegador."""
    from .pages import _select_in
    if len(names)>50:
        raise HTTPException(422, "Pesquise até 50 nomes por vez.")
    rows = _select_in("persons","name",names,"id",chunk_size=10,paginate=True)
    return person_name_summaries(sorted({p["id"] for p in rows}),user,vital_dates=True)
