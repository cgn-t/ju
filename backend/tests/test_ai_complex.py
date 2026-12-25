"""Karmaşık sorular (v3.9.51, sahibin 24.12.2026 örnekleri):
  - "XX SY ekibinin 50 gün içinde expire olacak leaf sertifikası var mı?"
  - "Moneytalks ekibinin expire olacak sertifikalarını listele"
Önce ekip adı harfiyen aranıyor, sertifika aramasında ekip filtresi yoktu."""

import json
from datetime import datetime, timedelta

import pytest

from app.db.models import Certificate, CertificateDomainMap, Domain, Team, User
from app.db.session import SessionLocal
from app.services import ai_assistant
from tests.test_ai_assistant import FakeAi, _text, _tool


@pytest.fixture(scope="module")
def data(client):
    db = SessionLocal()
    now = datetime.utcnow()
    mt = Team(name="MoneyTalks", type="SY")
    od = Team(name="Ödeme Sistemleri", type="SY")
    db.add_all([mt, od]); db.flush()
    made = {}
    for name, team, days, typ, env, issuer, creator in [
        ("mt-api.cx.local", mt, 20, "leaf", "prod", "CN=DigiCert TLS", None),
        ("mt-web.cx.local", mt, 45, "leaf", "test", "CN=Firma CA", None),
        ("mt-old.cx.local", mt, -5, "leaf", "prod", "CN=Firma CA", None),
        ("mt-far.cx.local", mt, 200, "leaf", "prod", "CN=Firma CA", None),
        ("mt-ica.cx.local", mt, 30, "intermediate", "prod", "CN=Firma Root", None),
        ("od-api.cx.local", od, 10, "leaf", "prod", "CN=DigiCert TLS", None),
        ("od-only-creator.cx.local", None, 15, "leaf", "prod", "CN=Firma CA", "MoneyTalks"),
    ]:
        c = Certificate(name=name, cert_type=typ, environment=env, issuer=issuer, creator=creator,
                        valid_from=now - timedelta(days=30), valid_to=now + timedelta(days=days, hours=12),
                        is_active=True)
        db.add(c); db.flush()
        made[name] = c.id
        if team is not None:
            d = Domain(domain=name, sy_team_id=team.id); db.add(d); db.flush()
            db.add(CertificateDomainMap(certificate_id=c.id, domain_id=d.id, mapping_type="server"))
    db.commit()
    admin = db.query(User).filter_by(username="admin").one()
    yield db, admin, made
    db.close()


def _run(db, user, name, **args):
    return json.loads(ai_assistant.run_tool(db, user, name, json.dumps(args), {"full_access": True}))


def _names(res):
    return sorted(r["cn_adi"] for r in res["sertifikalar"] if r["cn_adi"].endswith(".cx.local"))


@pytest.mark.parametrize("written", ["Moneytalks", "moneytalks", "MONEYTALKS", "Money Talks", "money-talks", "MoneyTalks"])
def test_team_name_any_case(data, written):
    db, admin, _ = data
    res = _run(db, admin, "sertifika_ara", ekip=written, kalan_gun_en_fazla=365)
    assert res["ekip_eslesmesi"] == ["MoneyTalks"]
    assert _names(res) == ["mt-api.cx.local", "mt-far.cx.local", "mt-ica.cx.local", "mt-web.cx.local",
                           "od-only-creator.cx.local"]
    assert _run(db, admin, "domain_ara", ekip=written)["toplam"] == 5


def test_owner_example_50_days_leaf(data):
    db, admin, _ = data
    res = _run(db, admin, "sertifika_ara", ekip="moneytalks", kalan_gun_en_fazla=50, tur="leaf")
    assert _names(res) == ["mt-api.cx.local", "mt-web.cx.local", "od-only-creator.cx.local"]
    row = next(r for r in res["sertifikalar"] if r["cn_adi"] == "mt-api.cx.local")
    assert row["sy_ekipler"] == ["MoneyTalks"] and row["kalan_gun"] == 20


def test_owner_example_expire_list_and_expired(data):
    db, admin, _ = data
    dolmus = _run(db, admin, "sertifika_ara", ekip="Moneytalks", suresi_dolmus=True)
    assert _names(dolmus) == ["mt-old.cx.local"]
    hepsi = _run(db, admin, "sertifika_ara", ekip="Moneytalks", kalan_gun_en_az=-3650, kalan_gun_en_fazla=50)
    assert "mt-old.cx.local" in _names(hepsi) and "mt-far.cx.local" not in _names(hepsi)


def test_more_filters_and_grouping(data):
    db, admin, _ = data
    assert _names(_run(db, admin, "sertifika_ara", ekip="moneytalks", ortam="Prod", issuer="digicert")) == ["mt-api.cx.local"]
    groups = _run(db, admin, "sertifika_ara", metin=".cx.local", kalan_gun_en_fazla=60, tur="leaf", grupla="ekip")
    counts = {g["ad"]: g["adet"] for g in groups["gruplar"]}
    assert counts["MoneyTalks"] == 3 and counts["Ödeme Sistemleri"] == 1


def test_unknown_team_suggests_similar(data):
    db, admin, _ = data
    res = _run(db, admin, "sertifika_ara", ekip="Monytalk")
    assert res["toplam"] == 0
    assert {"ad": "MoneyTalks", "link": "#ekip=MoneyTalks"} in res["benzer_ekipler"]
    assert "bulunamadı" in res["hata"]
    assert "Ödeme Sistemleri" in _run(db, admin, "domain_ara", ekip="odeme sistemlerı")["ekip_eslesmesi"]


def test_prompt_tells_ai_to_use_team_field(client, auth_headers, monkeypatch):
    client.put("/api/settings/ai", headers=auth_headers, json={
        "enabled": True, "api_url": "https://ai.firma.local/v1", "model": "m", "daily_limit": 0})
    try:
        fake = FakeAi([_tool("sertifika_ara", {"ekip": "Moneytalks", "kalan_gun_en_fazla": 50, "tur": "leaf"}),
                       _text("3 leaf")])
        monkeypatch.setattr(ai_assistant, "_post", fake)
        r = client.post("/api/ai/chat", headers=auth_headers, json={"messages": [
            {"role": "user", "content": "Moneytalks SY ekibinin 50 gün içerisinde expire olacak leaf sertifikası var mı?"}]})
        assert r.status_code == 200, r.text
        system = fake.bodies[0]["messages"][0]["content"]
        assert "'ekip' alanını kullan" in system
        spec = next(t for t in fake.bodies[0]["tools"] if t["function"]["name"] == "sertifika_ara")
        assert {"ekip", "kalan_gun_en_az", "ortam", "issuer", "grupla"} <= set(spec["function"]["parameters"]["properties"])
        tool_result = json.loads(fake.bodies[1]["messages"][-1]["content"])
        assert tool_result["toplam"] >= 3 and tool_result["ekip_eslesmesi"] == ["MoneyTalks"]
    finally:
        client.put("/api/settings/ai", headers=auth_headers, json={"enabled": False})


def test_team_list_tool_with_links(data):
    db, admin, _ = data
    res = _run(db, admin, "ekip_listesi", metin="money")
    row = next(r for r in res["ekipler"] if r["ad"] == "MoneyTalks")
    assert row["link"] == "#ekip=MoneyTalks" and row["domain_sayisi"] == 5 and row["aktif_sertifika"] == 5
    od = _run(db, admin, "ekip_listesi")["ekipler"]
    assert any(r["link"] == "#ekip=%C3%96deme%20Sistemleri" for r in od)


def test_selected_team_goes_to_prompt(client, auth_headers, data, monkeypatch):
    client.put("/api/settings/ai", headers=auth_headers, json={
        "enabled": True, "api_url": "https://ai.firma.local/v1", "model": "m", "daily_limit": 0})
    try:
        fake = FakeAi([_text("a"), _text("b")])
        monkeypatch.setattr(ai_assistant, "_post", fake)
        r = client.post("/api/ai/chat", headers=auth_headers, json={
            "messages": [{"role": "user", "content": "Süresi dolmuş sertifikaları?"}], "team": "moneytalks"})
        assert r.status_code == 200, r.text
        system = fake.bodies[0]["messages"][0]["content"]
        assert "'MoneyTalks' ekibini seçti" in system and "ekip='MoneyTalks'" in system
        assert "#ekip=" in system   # ekip adlarını bağlantı yapma talimatı
        # Olmayan ekip adı sistem mesajına girmez
        client.post("/api/ai/chat", headers=auth_headers, json={
            "messages": [{"role": "user", "content": "x"}], "team": "Uydurma Ekip'; DROP"})
        assert "ekibini seçti" not in fake.bodies[1]["messages"][0]["content"]
    finally:
        client.put("/api/settings/ai", headers=auth_headers, json={"enabled": False})
