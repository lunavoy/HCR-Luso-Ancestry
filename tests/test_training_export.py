from src.recognition.htr.training.export_supabase import _points, crop_box


def test_points_accepts_pairs_and_dicts():
    assert _points([[1, 2], {"x": 3, "y": 4}]) == [(1.0, 2.0), (3.0, 4.0)]


def test_crop_box_pads_and_clamps():
    assert crop_box([(2, 3), (50, 3), (50, 20), (2, 20)], 40, 100) == (0, 0, 40, 24)


def test_crop_box_rejects_degenerate():
    assert crop_box([(5, 5)], 100, 100) is None
    assert crop_box([(5, 5), (6, 5)], 100, 100, pad=0) is None


def test_public_keys_are_rejected():
    from src.recognition.htr.training.export_supabase import _is_public_key
    assert _is_public_key("sb_publishable_x")
    assert not _is_public_key("sb_secret_x")


def test_kraken_export_reconciles_stale_splits_only_when_explicitly_requested(tmp_path, monkeypatch):
    import io
    import sys
    from types import SimpleNamespace
    import pytest
    from PIL import Image
    from src.recognition.htr.training import export_kraken as export
    rows=[{"id":rid,"document_id":"doc","page_id":"page","polygon":[[0,0],[10,0],[10,10]],"corrected_text":text,"storage_bucket":"images","storage_path":"page.png"} for rid,text in [("aaaaaaaa-1111","Primeira"),("bbbbbbbb-2222","Segunda")]]
    stream=io.BytesIO();Image.new("RGB",(20,20),"white").save(stream,format="PNG")
    class Query:
        def select(self,*args): return self
        def in_(self,*args): return self
        def execute(self): return SimpleNamespace(data=[])
    client=SimpleNamespace(table=lambda name:Query(),storage=SimpleNamespace(from_=lambda bucket:SimpleNamespace(download=lambda name:stream.getvalue())))
    monkeypatch.setattr(export,"supabase_client",lambda:client)
    monkeypatch.setattr(export,"fetch_reserved_lines",lambda c:({"document_id":"doc"},rows))
    monkeypatch.setattr(export,"_split",lambda *args:([rows[0]],[rows[1]]))
    monkeypatch.setattr(export.config,"KRAKEN_LINES_DIR",tmp_path)
    (tmp_path/"train").mkdir();(tmp_path/"val").mkdir()
    stale=tmp_path/"train"/"stale.png";stale.write_bytes(b"old")
    stale.with_suffix(".gt.txt").write_text("OLD")
    # Same line left in a different split must be removed, not count as valid by basename.
    moved=tmp_path/"train"/"line_bbbbbbbb2222.png";moved.write_bytes(b"old")
    monkeypatch.setattr(sys,"argv",["export_kraken"])
    with pytest.raises(SystemExit): export.main()
    assert stale.read_bytes()==b"old"
    monkeypatch.setattr(sys,"argv",["export_kraken","--prune"])
    export.main()
    assert not stale.exists() and not moved.exists()
    assert not stale.with_suffix(".gt.txt").exists()
    expected=tmp_path/"val"/"line_bbbbbbbb2222.png"
    assert expected.is_file()
    assert (tmp_path/"val_manifest.txt").read_text().splitlines()==[str(expected)]
    assert expected.with_suffix(".gt.txt").read_text()=="Segunda"
