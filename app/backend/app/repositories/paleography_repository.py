from fastapi import HTTPException
from postgrest.exceptions import APIError

from ..core.supabase_client import get_supabase_client

BUCKET = "paleography"
SELECT = "*,geometry:glyph_annotations(*),label:paleographic_labels(*),images:glyph_images(*)"


class PaleographyRepository:
    def __init__(self):
        self.client = get_supabase_client()

    def one(self, table, row_id):
        rows = self.client.table(table).select("*").eq("id", str(row_id)).limit(1).execute().data
        if not rows:
            raise HTTPException(404, "Registro não encontrado.")
        return rows[0]

    def get(self, glyph_id, *, sign_images=True):
        rows = self.client.table("glyphs").select(SELECT).eq("id", str(glyph_id)).eq(
            "images.is_current", True).is_("deleted_at", "null").execute().data
        if not rows:
            raise HTTPException(404, "Anotação não encontrada.")
        return self.present(rows[0],sign_images=sign_images)

    def present(self, row, *, sign_images=True):
        for key in ("geometry", "label"):
            if isinstance(row.get(key), list):
                row[key] = next(iter(row[key]), None)
        row["geometry"] = {key: row["geometry"][key] for key in ("kind", "points", "strokes")}
        row["label"] = {key: value for key, value in row["label"].items() if key != "glyph_id"}
        row["images"] = [image for image in row.get("images", []) if image["is_current"]]
        if row["images"] and sign_images:
            signed = self.client.storage.from_(BUCKET).create_signed_urls(
                [item["storage_path"] for item in row["images"]], 3600)
            urls = {item["path"]: item.get("signedURL") or item.get("signedUrl") for item in signed}
            for item in row["images"]:
                item["url"] = urls.get(item["storage_path"])
        return row

    def list(self, column, value, offset=0):
        rows = self.client.table("glyphs").select(SELECT).eq(column, str(value)).eq("images.is_current", True).is_(
            "deleted_at", "null").order("created_at").order("id").range(offset, offset+99).execute().data or []
        result=[self.present(row,sign_images=False) for row in rows]
        images=[image for row in result for image in row["images"]]
        if images:
            signed=self.client.storage.from_(BUCKET).create_signed_urls(list(dict.fromkeys(i["storage_path"] for i in images)),3600)
            urls={item["path"]:item.get("signedURL") or item.get("signedUrl") for item in signed}
            for item in images:item["url"]=urls.get(item["storage_path"])
        return result

    def context(self, line_id):
        line = self.one("lines", line_id)
        region = self.one("regions", line["region_id"])
        capture = self.one("face_captures", region["capture_id"])
        page = self.one("images", capture["image_id"])
        transcriptions = self.client.table("line_transcriptions").select(
            "id,text,source,model_name,confidence,is_current,created_at").eq("line_id", str(line_id)).order(
            "created_at", desc=True).limit(100).execute().data or []
        return line, region, page, transcriptions

    def save(self, operation, payload, actor, revision=None):
        try:
            return self.client.rpc("save_paleographic_annotation", {
                "p_operation": operation, "p_payload": payload, "p_actor": str(actor),
                "p_expected_revision": revision,
            }).execute().data
        except APIError as exc:
            if exc.code == "40001":
                raise HTTPException(409, "A anotação ou sua origem foi alterada. Recarregue antes de salvar.") from exc
            raise

    def upload(self, path, content):
        self.client.storage.from_(BUCKET).upload(path, content, {"content-type": "image/png", "upsert": "false"})

    def cleanup(self, paths):
        if paths:
            # Uma resposta perdida do RPC pode ocorrer depois do COMMIT.
            # Só remover objetos cuja ausência de referência foi confirmada no banco.
            referenced = self.client.table("glyph_images").select("storage_path").in_("storage_path", paths).execute().data or []
            kept = {row["storage_path"] for row in referenced}
            unused = [path for path in paths if path not in kept]
            if unused:
                self.client.storage.from_(BUCKET).remove(unused)

    def history(self, glyph_id):
        rows = []
        offset = 0
        while True:
            batch = self.client.table("glyph_revision_history").select("*").eq(
                "glyph_id", str(glyph_id)).order("revision", desc=True).range(offset, offset+999).execute().data or []
            rows.extend(batch)
            if len(batch) < 1000:
                return rows
            offset += 1000
