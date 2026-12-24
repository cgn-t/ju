"""AI öğrenmesi (v3.9.51): 👍 yöntem olarak hemen öğrenilir, 👎 notu yönetici onayıyla etkin olur;
benzer soruda AI'a talimat olarak eklenir. İz (trace) imzalıdır, başkası kullanamaz."""

import json

import pytest

from app.services import ai_assistant, ai_learning
from app.db.models import AppSetting
from tests.test_ai_assistant import FakeAi, _text, _tool, _user_in, _sy_team


@pytest.fixture()
def ai_on(client, auth_headers, db_session=None):
    r = client.put("/api/settings/ai", headers=auth_headers, json={
        "enabled": True, "api_url": "https://ai.firma.local/v1", "api_key": "k", "model": "m",
        "daily_limit": 0, "use_tools": True, "full_access": True, "learn_enabled": True})
    assert r.status_code == 200, r.text
    ai_assistant._usage.clear()
    yield
    client.put("/api/settings/ai", headers=auth_headers, json={"enabled": False, "learn_enabled": True})
    from app.db.session import SessionLocal
    with SessionLocal() as db:
        row = db.get(AppSetting, ai_learning.KEY)
        if row:
            db.delete(row)
            db.commit()


def _ask(client, headers, monkeypatch, question, replies):
    fake = FakeAi(replies)
    monkeypatch.setattr(ai_assistant, "_post", fake)
    r = client.post("/api/ai/chat", headers=headers, json={"messages": [{"role": "user", "content": question}]})
    assert r.status_code == 200, r.text
    return r.json(), fake


def test_similarity_turkish_suffixes():
    assert ai_learning.score("30 günde bitecek sertifikalar hangileri?",
                             "Önümüzdeki 30 günde bitecek sertifikaları listele") >= ai_learning.MIN_SCORE
    assert ai_learning.score("30 günde bitecek sertifikalar", "Onay bekleyen değişiklik talepleri") < ai_learning.MIN_SCORE
    assert ai_learning.score("Şifre", "sifre") == 1.0


def test_thumbs_up_learns_path_and_is_used_next_time(client, auth_headers, ai_on, monkeypatch):
    body, _ = _ask(client, auth_headers, monkeypatch, "30 günde bitecek sertifikalar hangileri?",
                   [_tool("sertifika_ara", {"kalan_gun_en_fazla": 30, "bilinmeyen": 1}), _text("Yok.")])
    assert body["learned_used"] == 0 and body["trace"]
    r = client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    assert r.status_code == 200, r.text
    assert r.json()["durum"] == "aktif"
    items = client.get("/api/ai/learned", headers=auth_headers).json()["items"]
    assert len(items) == 1 and items[0]["tur"] == "yontem"
    # Yalnız yol saklanır; tanımsız alan atılır, cevap metni saklanmaz
    assert items[0]["araclar"] == [{"ad": "sertifika_ara", "args": {"kalan_gun_en_fazla": 30}}]
    assert "cevap" not in items[0]
    # Aynı soruya ikinci 👍 yeni kayıt açmaz
    client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    items = client.get("/api/ai/learned", headers=auth_headers).json()["items"]
    assert len(items) == 1 and items[0]["begeni"] == 2

    body2, fake = _ask(client, auth_headers, monkeypatch, "Önümüzdeki 30 günde bitecek sertifikaları listele",
                       [_text("Tamam")])
    assert body2["learned_used"] == 1
    system = fake.bodies[0]["messages"][0]["content"]
    assert "işe yarayan yol: sertifika_ara(kalan_gun_en_fazla=30)" in system
    # Alakasız soruda eklenmez
    body3, fake = _ask(client, auth_headers, monkeypatch, "Onay bekleyen değişiklik talepleri", [_text("x")])
    assert body3["learned_used"] == 0 and "işe yarayan yol" not in fake.bodies[0]["messages"][0]["content"]


def test_thumbs_down_waits_for_admin_then_applies(client, auth_headers, ai_on, monkeypatch):
    team = _sy_team(client, auth_headers, "LearnTeam")
    viewer = _user_in(client, auth_headers, "learnviewer", team)
    body, _ = _ask(client, viewer, monkeypatch, "Süresi dolmuş domainler hangileri?", [_text("Hiç yok.")])
    r = client.post("/api/ai/feedback", headers=viewer, json={
        "trace": body["trace"], "vote": "down", "note": "Manuel bitiş tarihli domainleri de say"})
    assert r.status_code == 200 and r.json()["durum"] == "bekliyor"
    # Yönetici değilse listeyi göremez
    assert client.get("/api/ai/learned", headers=viewer).status_code == 403
    item = client.get("/api/ai/learned", headers=auth_headers).json()["items"][0]
    assert item["tur"] == "duzeltme" and item["cevap"] == "Hiç yok." and item["durum"] == "bekliyor"
    # Onaylanmadan kullanılmaz
    _, fake = _ask(client, viewer, monkeypatch, "Süresi dolmuş domainleri listele", [_text("x")])
    assert "DİKKAT" not in fake.bodies[0]["messages"][0]["content"]
    r = client.put(f"/api/ai/learned/{item['id']}", headers=auth_headers, json={"durum": "aktif"})
    assert r.status_code == 200, r.text
    body, fake = _ask(client, viewer, monkeypatch, "Süresi dolmuş domainleri listele", [_text("x")])
    assert body["learned_used"] == 1
    assert "DİKKAT: Manuel bitiş tarihli domainleri de say" in fake.bodies[0]["messages"][0]["content"]
    # Kapatınca kullanılmaz; silinir
    client.put(f"/api/ai/learned/{item['id']}", headers=auth_headers, json={"durum": "kapali"})
    body, _ = _ask(client, viewer, monkeypatch, "Süresi dolmuş domainleri listele", [_text("x")])
    assert body["learned_used"] == 0
    assert client.delete(f"/api/ai/learned/{item['id']}", headers=auth_headers).status_code == 200
    assert client.get("/api/ai/learned", headers=auth_headers).json()["items"] == []
    # Audit Log'da görünür ama AI'ın kayıt geçmişi aracına çıkmaz
    audit = client.get("/api/audit?action=ai_feedback", headers=auth_headers).json()["items"]
    assert audit and "👎" in audit[0]["summary"]


def test_down_without_note_cannot_be_activated(client, auth_headers, ai_on, monkeypatch):
    body, _ = _ask(client, auth_headers, monkeypatch, "Kaç sertifika var?", [_text("5")])
    client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "down"})
    item = client.get("/api/ai/learned", headers=auth_headers).json()["items"][0]
    r = client.put(f"/api/ai/learned/{item['id']}", headers=auth_headers, json={"durum": "aktif"})
    assert r.status_code == 400
    r = client.put(f"/api/ai/learned/{item['id']}", headers=auth_headers,
                   json={"durum": "aktif", "not": "Pasifleri sayma"})
    assert r.status_code == 200 and r.json()["durum"] == "aktif"


def test_trace_is_signed_and_personal(client, auth_headers, ai_on, monkeypatch):
    body, _ = _ask(client, auth_headers, monkeypatch, "Kaç domain var?", [_text("3")])
    team = _sy_team(client, auth_headers, "LearnTeam2")
    other = _user_in(client, auth_headers, "learnother", team)
    r = client.post("/api/ai/feedback", headers=other, json={"trace": body["trace"], "vote": "up"})
    assert r.status_code == 400
    # Yol değiştirilmiş iz reddedilir
    import base64
    blob = base64.urlsafe_b64decode(body["trace"].encode())
    data = json.loads(blob[16:].decode())
    data["c"] = [{"ad": "kayit_gecmisi", "args": {}}]
    forged = base64.urlsafe_b64encode(blob[:16] + json.dumps(data).encode()).decode()
    r = client.post("/api/ai/feedback", headers=auth_headers, json={"trace": forged, "vote": "up"})
    assert r.status_code == 400


def test_manual_rule_and_learning_switch(client, auth_headers, ai_on, monkeypatch):
    r = client.post("/api/ai/learned", headers=auth_headers, json={
        "soru": "Sertifika yenileme kime sorulur", "not": "Yenileme talebini PKI ekibine yönlendir"})
    assert r.status_code == 200 and r.json()["durum"] == "aktif"
    _, fake = _ask(client, auth_headers, monkeypatch, "Sertifika yenileme için kime sormalıyım?", [_text("x")])
    assert "PKI ekibine" in fake.bodies[0]["messages"][0]["content"]
    client.put("/api/settings/ai", headers=auth_headers, json={"learn_enabled": False})
    body, fake = _ask(client, auth_headers, monkeypatch, "Sertifika yenileme için kime sormalıyım?", [_text("x")])
    assert body["learned_used"] == 0 and "PKI ekibine" not in fake.bodies[0]["messages"][0]["content"]
    r = client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    assert r.status_code == 400
    # Genel ayar uçlarından okunup yazılamaz
    assert client.get("/api/settings/ai_learned", headers=auth_headers).json() == {}


def test_table_format_instruction_in_prompt(client, auth_headers, ai_on, monkeypatch):
    _, fake = _ask(client, auth_headers, monkeypatch, "Domainler?", [_text("x")])
    assert "Markdown tablosu" in fake.bodies[0]["messages"][0]["content"]


# ---------------------------------------------------------------- ayrı tablo (v3.9.51, sahibin kararı)
@pytest.fixture()
def learn_table():
    from app.db.session import engine
    from app.services import schema_state
    ai_learning.META.create_all(bind=engine)
    schema_state.override["ai_learned_items"] = True
    yield
    schema_state.override["ai_learned_items"] = False
    ai_learning.META.drop_all(bind=engine)


def test_legacy_items_move_to_table_once(client, auth_headers, ai_on, monkeypatch):
    # Betik çalıştırılmadan önce: kayıt app_settings'te
    body, _ = _ask(client, auth_headers, monkeypatch, "Kaç leaf sertifika var?", [_text("3")])
    client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    from app.db.session import SessionLocal, engine
    from app.services import schema_state
    with SessionLocal() as db:
        assert db.get(AppSetting, ai_learning.KEY) is not None
    ai_learning.META.create_all(bind=engine)
    schema_state.override["ai_learned_items"] = True
    try:
        items = client.get("/api/ai/learned", headers=auth_headers).json()["items"]
        assert [i["soru"] for i in items] == ["Kaç leaf sertifika var?"] and items[0]["begeni"] == 1
        with SessionLocal() as db:
            assert db.get(AppSetting, ai_learning.KEY) is None            # eski satır silindi
            assert db.execute(ai_learning.TABLE.select()).fetchall()       # tabloda
        # Taşındıktan sonra da öğrenilen kullanılır
        body, fake = _ask(client, auth_headers, monkeypatch, "Kaç tane leaf sertifika var?", [_text("3")])
        assert body["learned_used"] == 1
    finally:
        schema_state.override["ai_learned_items"] = False
        ai_learning.META.drop_all(bind=engine)


def test_table_mode_full_flow(client, auth_headers, ai_on, learn_table, monkeypatch):
    body, _ = _ask(client, auth_headers, monkeypatch, "Süresi dolmuş domainler hangileri?", [_text("Yok")])
    client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    client.post("/api/ai/feedback", headers=auth_headers, json={"trace": body["trace"], "vote": "up"})
    r = client.post("/api/ai/feedback", headers=auth_headers, json={
        "trace": body["trace"], "vote": "down", "note": "Manuel tarihlileri de say"})
    assert r.json()["durum"] == "bekliyor"
    items = client.get("/api/ai/learned", headers=auth_headers).json()["items"]
    assert [i["durum"] for i in items] == ["bekliyor", "aktif"]
    assert items[1]["begeni"] == 2 and items[0]["cevap"] == "Yok"
    fix = items[0]["id"]
    assert client.put(f"/api/ai/learned/{fix}", headers=auth_headers, json={"durum": "aktif"}).status_code == 200
    _, fake = _ask(client, auth_headers, monkeypatch, "Süresi dolmuş domainleri listele", [_text("x")])
    assert "DİKKAT: Manuel tarihlileri de say" in fake.bodies[0]["messages"][0]["content"]
    assert client.delete(f"/api/ai/learned/{fix}", headers=auth_headers).status_code == 200
    assert len(client.get("/api/ai/learned", headers=auth_headers).json()["items"]) == 1
    from app.db.session import SessionLocal
    with SessionLocal() as db:
        assert db.get(AppSetting, ai_learning.KEY) is None   # tablo varken eski yere yazılmaz


def test_db_changes_page_lists_script(client, auth_headers):
    from app.services import schema_state
    keys = [e["key"] for e in schema_state.EXPECTATIONS]
    assert "ai_learned_items" in keys
    from pathlib import Path
    script = Path(__file__).resolve().parents[2] / "db/degisiklikler/v3.9.51-ai-ogrenilenler.sql"
    sql = script.read_text()
    assert "CREATE TABLE dbo.ai_learned_items" in sql and "IF OBJECT_ID" in sql
    # Betikteki kolonlar uygulamanın beklediklerinin hepsini içerir
    for col in ai_learning.TABLE.columns:
        assert f"{col.name} " in sql, col.name
