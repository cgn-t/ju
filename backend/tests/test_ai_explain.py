"""AI "Neden?" açıklaması ve "Yenileme etkisi" (v3.9.52, sahibin 24.12.2026 seçimi: öneri 1 ve 2).

  - canli_dogrulama_analizi: son Canlı Doğrulama sonucunu bulgulara (ne, neden, ne yapmalı) çevirir.
  - yenileme_etkisi: sertifika yenilenirse etkilenen domainler, sunucular, ekipler ve yapılacaklar.
  - /ai/chat 'focus': panel bir kayıtla açılınca o kaydın verisi sistem mesajına hazır eklenir.
Gerçek AI yerine ai_assistant._post sahte cevaplarla değiştirilir."""

import json
from datetime import datetime, timedelta

import pytest

from app.db.models import (Application, Certificate, CertificateDomainMap, Domain, Team, TransferProposal,
                           User)
from app.db.session import SessionLocal
from app.services import ai_assistant
from tests.test_ai_assistant import FakeAi, _text, _tool, _user_in


@pytest.fixture(scope="module")
def data(client):
    db = SessionLocal()
    now = datetime.utcnow()
    sy = Team(name="Kanal SY", type="SY")
    tr = Team(name="Ödeme Trusted", type="SY")
    db.add_all([sy, tr]); db.flush()

    def cert(name, typ="leaf", days=40, active=True, parent=None, fp=None):
        c = Certificate(name=name, cert_type=typ, valid_from=now - timedelta(days=300),
                        valid_to=now + timedelta(days=days, hours=12), is_active=active, parent_id=parent,
                        fingerprint_sha256=fp, issuer="CN=Firma ICA", environment="prod")
        db.add(c); db.flush()
        return c

    ica = cert("ex-ica", "intermediate", 900, fp="fp-ica")
    leaf = cert("ex-leaf.cx.local", parent=ica.id, days=25, fp="fp-leaf")
    newer = cert("ex-leaf-yeni.cx.local", parent=ica.id, days=390, fp="fp-yeni")
    web = Domain(domain="ex-web.cx.local", sy_team_id=sy.id, servers_to_update="websrv01, websrv02",
                 lb_update="Evet", waf_update="Hayır", ssl_pinning="Evet", external_company="Acme",
                 action_required="Evet")
    api = Domain(domain="ex-api.cx.local", sy_team_id=tr.id)
    db.add_all([web, api]); db.flush()
    db.add_all([CertificateDomainMap(certificate_id=leaf.id, domain_id=web.id, mapping_type="server"),
                CertificateDomainMap(certificate_id=ica.id, domain_id=web.id, mapping_type="server"),
                CertificateDomainMap(certificate_id=leaf.id, domain_id=api.id, mapping_type="client")])
    app = Application(app_name="ExMobil", domain_id=web.id, sy_team_id=sy.id, status=True)
    db.add(app); db.flush()
    db.add(TransferProposal(old_cert_id=leaf.id, new_cert_id=newer.id, domain_id=web.id, mapping_type="server",
                            sy_team_id=sy.id, status="pending", via="import"))
    db.commit()
    admin = db.query(User).filter_by(username="admin").one()
    yield db, admin, {"ica": ica.id, "leaf": leaf.id, "newer": newer.id, "web": web.id, "api": api.id}
    db.close()


def _set_live(db, domain_id, status, detail):
    d = db.get(Domain, domain_id)
    d.live_check_status = status
    d.live_check_detail = json.dumps(detail, ensure_ascii=False)
    d.live_check_at = datetime.utcnow()
    db.commit()
    return d


def _run(db, user, name, **args):
    return json.loads(ai_assistant.run_tool(db, user, name, json.dumps(args), {"full_access": True}))


def _codes(res):
    return [f["kod"] for f in res["bulgular"]]


def test_chain_incomplete_explains_missing_intermediate(data):
    db, admin, ids = data
    _set_live(db, ids["web"], "chain_incomplete", {
        "host": "ex-web.cx.local", "port": 443, "served_cn": "ex-leaf.cx.local", "served_fingerprint": "fp-leaf",
        "served_valid_to": "2027-01-20T00:00:00",
        "chain_warning": "Sunucu ara sertifikayı göndermiyor (ex-ica). Tarayıcılar çoğu zaman açar ama Java, "
                         "mobil ve API istemcileri bağlantı kuramayabilir; ara sertifika sunucuya kurulmalı.",
        "levels": {"leaf": {"status": "match", "matched_certificate": "ex-leaf.cx.local"}}})
    res = _run(db, admin, "canli_dogrulama_analizi", id=ids["web"])
    assert res["durum"] == "Ara sertifika sunucuda eksik"
    f = next(f for f in res["bulgular"] if f["kod"] == "ara_sertifika_eksik")
    assert f["seviye"] == "sari" and "Java" in f["aciklama"]
    assert "websrv01, websrv02" in f["yapilacak"] and "tam zincir" in f["yapilacak"]
    # Domain adıyla da bulunur
    assert _run(db, admin, "canli_dogrulama_analizi", domain="ex-web.cx.local")["domain_id"] == ids["web"]


def test_mismatch_with_newer_inventory_cert_suggests_import(data):
    db, admin, ids = data
    _set_live(db, ids["web"], "mismatch", {
        "host": "ex-web.cx.local", "port": 443, "served_cn": "ex-leaf-yeni.cx.local", "served_fingerprint": "fp-yeni",
        "levels": {"leaf": {"status": "mismatch"}}, "expected": ["ex-leaf.cx.local"],
        "reason": "Sunulan zincirin bir veya daha fazla seviyesi bağlı sertifikadan farklı",
        "multi_ip": {"status": "different", "note": "Her IP aynı sertifikayı sunmuyor: 10.0.0.2 → eski"}})
    res = _run(db, admin, "canli_dogrulama_analizi", id=ids["web"])
    assert res["durum"] == "EŞLEŞMİYOR"
    leaf = next(f for f in res["bulgular"] if f["kod"] == "leaf_farkli")
    assert "ex-leaf-yeni.cx.local" in leaf["aciklama"] and "İçe Aktar" in leaf["yapilacak"]
    assert "ip_farkli" in _codes(res)


def test_unknown_served_and_unreachable_and_expired(data):
    db, admin, ids = data
    _set_live(db, ids["web"], "mismatch", {"host": "h", "port": 443, "served_cn": "yabanci", "served_fingerprint": "yok",
                                           "levels": {"leaf": {"status": "mismatch"}}})
    leaf = next(f for f in _run(db, admin, "canli_dogrulama_analizi", id=ids["web"])["bulgular"] if f["kod"] == "leaf_farkli")
    assert "envanterinde yok" in leaf["aciklama"]
    _set_live(db, ids["web"], "unreachable", {"host": "h", "port": 443, "error": "h:443 adresine zaman aşımı"})
    res = _run(db, admin, "canli_dogrulama_analizi", id=ids["web"])
    assert _codes(res) == ["ulasilamadi"] and "firewall" in res["bulgular"][0]["yapilacak"]
    _set_live(db, ids["web"], "mismatch", {"host": "h", "port": 443, "expired_served": ["ex-leaf.cx.local"],
                                           "levels": {"leaf": {"status": "mismatch", "reason": "SÜRESİ DOLMUŞ"}}})
    res = _run(db, admin, "canli_dogrulama_analizi", id=ids["web"])
    assert _codes(res) == ["suresi_dolmus_sunuluyor"]
    _set_live(db, ids["web"], "match", {"host": "h", "port": 443, "levels": {"leaf": {"status": "match"}}})
    assert _codes(_run(db, admin, "canli_dogrulama_analizi", id=ids["web"]))[0] == "eslesiyor"


def test_renewal_impact_lists_everything(data):
    db, admin, ids = data
    res = _run(db, admin, "yenileme_etkisi", id=ids["leaf"])
    oz = res["ozet"]
    assert oz["server_domain"] == 1 and oz["trusted_domain"] == 1
    assert oz["server_ekipleri"] == ["Kanal SY"] and oz["trusted_ekleyen_ekipler"] == ["Ödeme Trusted"]
    assert oz["ssl_pinning_var"] is True
    web = next(d for d in res["domainler"] if d["domain"] == "ex-web.cx.local")
    assert web["loadbalancer"] and not web["waf"] and web["guncellenecek_sunucular"] == "websrv01, websrv02"
    todo = "\n".join(res["yapilacaklar"])
    for text in ("websrv01, websrv02", "LoadBalancer", "SSL Pinning", "Ödeme Trusted", "Acme",
                 "Aksiyon Alma", "Şimdi Doğrula", "1 değişiklik talebi"):
        assert text in todo, text
    assert "WAF" not in todo
    assert res["acik_talepler"][0]["yeni"] == "ex-leaf-yeni.cx.local"
    assert any(a["uygulama"] == "ExMobil" for a in res["uygulamalar"])


def test_renewal_impact_intermediate_counts_children(data):
    db, admin, ids = data
    res = _run(db, admin, "yenileme_etkisi", id=ids["ica"])
    assert res["ozet"]["alt_sertifika"] == 2
    assert any("Intermediate" in t and "2 aktif sertifika" in t for t in res["yapilacaklar"])


def test_renewal_impact_hides_other_team_details_in_scoped_mode(client, auth_headers, data):
    db, admin, ids = data
    own = db.query(Team).filter_by(name="Kanal SY").one()
    _user_in(client, auth_headers, "ex_viewer", own.id)
    viewer = db.query(User).filter_by(username="ex_viewer").one()
    res = json.loads(ai_assistant.run_tool(db, viewer, "yenileme_etkisi", json.dumps({"id": ids["leaf"]}),
                                           {"full_access": False}))
    api = next(d for d in res["domainler"] if d["domain"] == "ex-api.cx.local")
    assert "not" in api and "guncellenecek_sunucular" not in api
    web = next(d for d in res["domainler"] if d["domain"] == "ex-web.cx.local")
    assert web["guncellenecek_sunucular"] == "websrv01, websrv02"
    # Başka ekibin domaininin canlı doğrulaması kapsam dışında okunamaz
    res = json.loads(ai_assistant.run_tool(db, viewer, "canli_dogrulama_analizi", json.dumps({"id": ids["api"]}),
                                           {"full_access": False}))
    assert "hata" in res


def test_chain_tool_is_admin_only(data):
    db, admin, ids = data
    viewer = User(username="x", role="viewer")
    assert "zincir_kontrolu" not in [t["function"]["name"] for t in ai_assistant.tool_specs(viewer, {})]
    assert "zincir_kontrolu" in [t["function"]["name"] for t in ai_assistant.tool_specs(admin, {})]
    res = _run(db, admin, "zincir_kontrolu", id=ids["leaf"])
    assert res["sertifika"]["ad"] == "ex-leaf.cx.local" and "Düzelt" in res["aciklama"]


@pytest.fixture()
def ai_on(client, auth_headers):
    client.put("/api/settings/ai", headers=auth_headers, json={
        "enabled": True, "api_url": "https://ai.firma.local/v1", "model": "m", "daily_limit": 0,
        "use_tools": True, "full_access": True})
    ai_assistant._usage.clear()
    yield
    client.put("/api/settings/ai", headers=auth_headers, json={"enabled": False, "daily_limit": 100})


def test_focus_puts_record_data_into_prompt(client, auth_headers, data, ai_on, monkeypatch):
    db, admin, ids = data
    _set_live(db, ids["web"], "chain_incomplete", {"host": "ex-web.cx.local", "port": 443,
                                                   "chain_warning": "Sunucu ara sertifikayı göndermiyor (ex-ica)."})
    fake = FakeAi([_text("Kısaca: ara sertifika eksik."), _text("Kısaca: 2 domain etkilenir.")])
    monkeypatch.setattr(ai_assistant, "_post", fake)
    r = client.post("/api/ai/chat", headers=auth_headers, json={
        "messages": [{"role": "user", "content": "Neden?"}], "focus": {"tur": "canli", "id": ids["web"]}})
    assert r.status_code == 200, r.text
    assert r.json()["tools_used"] == ["canli_dogrulama_analizi"]
    system = fake.bodies[0]["messages"][0]["content"]
    assert "### Ne yapmalı?" in system and "ara_sertifika_eksik" in system and "websrv01" in system
    r = client.post("/api/ai/chat", headers=auth_headers, json={
        "messages": [{"role": "user", "content": "Yenilersem ne etkilenir?"}],
        "focus": {"tur": "yenileme", "id": ids["leaf"]}})
    assert r.status_code == 200, r.text
    system = fake.bodies[1]["messages"][0]["content"]
    assert "### Yapılacaklar" in system and "Ödeme Trusted" in system and "yapilacaklar" in system


def test_focus_falls_back_without_tools_and_keeps_data(client, auth_headers, data, ai_on, monkeypatch):
    db, admin, ids = data
    fake = FakeAi([ai_assistant._HttpError(400, "tools not supported"), _text("ok")])
    monkeypatch.setattr(ai_assistant, "_post", fake)
    r = client.post("/api/ai/chat", headers=auth_headers, json={
        "messages": [{"role": "user", "content": "Neden?"}], "focus": {"tur": "yenileme", "id": ids["leaf"]}})
    assert r.status_code == 200, r.text
    assert "tools" not in fake.bodies[1] and "KAYIT VERİSİ" in fake.bodies[1]["messages"][0]["content"]


def test_focus_rejects_bad_input(client, auth_headers, data, ai_on, monkeypatch):
    fake = FakeAi([_text("a"), _text("b")])
    monkeypatch.setattr(ai_assistant, "_post", fake)
    for focus in ({"tur": "sil", "id": 1}, {"tur": "canli", "id": "x"}):
        r = client.post("/api/ai/chat", headers=auth_headers, json={
            "messages": [{"role": "user", "content": "?"}], "focus": focus})
        assert r.status_code == 200
    assert all("KAYIT VERİSİ" not in b["messages"][0]["content"] for b in fake.bodies)


def test_free_question_can_call_new_tools(client, auth_headers, data, ai_on, monkeypatch):
    db, admin, ids = data
    fake = FakeAi([_tool("yenileme_etkisi", {"id": ids["leaf"]}), _text("ok")])
    monkeypatch.setattr(ai_assistant, "_post", fake)
    r = client.post("/api/ai/chat", headers=auth_headers, json={
        "messages": [{"role": "user", "content": "ex-leaf yenilenirse ne olur?"}]})
    assert r.status_code == 200, r.text
    out = json.loads(fake.bodies[1]["messages"][-1]["content"])
    assert out["sertifika"]["ad"] == "ex-leaf.cx.local" and out["yapilacaklar"]

