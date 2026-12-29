"""Domain Kontrol Çizelgesi (v3.9.55): maddeler kayıttan, son canlı doğrulamadan, keşif/CT ve uyum
verisinden okuma anında üretilir; erişilemeyen domainde canlı maddeler gri (na) olur, yüzdeye katılmaz."""

import json
from datetime import timedelta

from app.core.timeutil import utcnow
from app.db.models import DiscoveredCertificate, Domain
from app.db.session import SessionLocal
from tests import certgen


def _team(client, h, name, email):
    r = client.post("/api/teams", headers=h, json={"name": name, "type": "SY", "email": email})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _leaf(client, h, cn, days=200):
    ca, ck = certgen.make_ca(f"CA {cn}")
    leaf, _ = certgen.make_leaf(ca, ck, cn, not_before=utcnow() - timedelta(days=10), days=days + 10, san=[cn])
    r = client.post("/api/certificates/import", headers=h,
                    files={"file": ("c.pem", (certgen.pem(leaf) + certgen.pem(ca)).encode(),
                                    "application/x-pem-file")})
    assert r.status_code == 200, r.text
    return next(c["id"] for c in r.json() if c["cert_type"] == "leaf")


def _domain(client, h, name, **extra):
    r = client.post("/api/domains", headers=h, json={"domain": name, **extra})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _set_live(dom_id, status, detail):
    db = SessionLocal()
    try:
        d = db.get(Domain, dom_id)
        d.live_check_status, d.live_check_detail, d.live_check_at = status, json.dumps(detail), utcnow()
        db.commit()
    finally:
        db.close()


def _items(client, h, dom_id):
    r = client.get(f"/api/domains/{dom_id}/checklist", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    return {i["key"]: i for i in body["items"]}, body


def test_checklist_healthy_domain(client, auth_headers):
    h = auth_headers
    team = _team(client, h, "Cizelge SY", "cizelge@test")
    dom = _domain(client, h, "cizelge-ok.test", sy_team_id=team, ug_team_name="Cizelge UG",
                  cert_owner="Cizelge SY")
    leaf = _leaf(client, h, "cizelge-ok.test")
    assert client.post(f"/api/domains/{dom}/certificates", headers=h,
                       json={"certificate_id": leaf, "mapping_type": "server"}).status_code == 200
    _set_live(dom, "match", {"host": "cizelge-ok.test", "served_cn": "cizelge-ok.test",
                             "dns": {"status": "ok", "ips": ["10.0.0.1", "10.0.0.2"]},
                             "multi_ip": {"status": "same"}, "caa": {"status": "allowed"},
                             "ocsp_stapling": {"status": "stapled"}})
    items, body = _items(client, h, dom)
    for k in ("sy_team", "ug_team", "team_email", "cert_owner", "dns", "multi_ip", "caa", "leaf_bound",
              "validity", "san", "chain", "live_match", "ocsp_stapling", "ssl_pinning", "proposals"):
        assert items[k]["status"] == "ok", (k, items[k])
    assert items["app_linked"]["status"] == "warn" and items["app_linked"]["action"] == "apps"
    assert body["reach"]["unreachable"] is False
    s = body["summary"]
    assert s["bad"] == 0 and s["total"] == len(body["items"])
    assert s["checked"] == s["ok"] + s["warn"] + s["bad"]
    assert s["first_issue"].startswith("Uygulama bağlı")


def test_checklist_problems_and_expiry(client, auth_headers):
    h = auth_headers
    dom = _domain(client, h, "cizelge-sorun.test", ssl_pinning="Evet", waf_update="Evet")
    leaf = _leaf(client, h, "baska-ad.test", days=10)
    client.post(f"/api/domains/{dom}/certificates", headers=h, json={"certificate_id": leaf, "mapping_type": "server"})
    _set_live(dom, "mismatch", {"host": "cizelge-sorun.test", "served_cn": "x", "reason": "Farklı sertifika",
                                "caa": {"status": "not_allowed", "note": "CAA yalnız sectigo.com"}})
    db = SessionLocal()
    try:
        db.add(DiscoveredCertificate(host="cizelge-sorun.test", port=0, fingerprint_sha256="ab" * 32,
                                     origin="ct", status="new"))
        db.commit()
    finally:
        db.close()
    items, body = _items(client, h, dom)
    assert items["sy_team"]["status"] == "bad"
    assert items["team_email"]["status"] == "na"
    assert items["caa"]["status"] == "bad" and "sectigo" in items["caa"]["detail"]
    assert items["validity"]["status"] == "warn"
    assert items["san"]["status"] == "bad"
    assert items["live_match"]["status"] == "bad"
    assert items["unknown_certs"]["status"] == "warn" and "CT" in items["unknown_certs"]["detail"]
    assert items["servers"]["status"] == "warn"
    assert items["ssl_pinning"]["status"] == "warn"
    assert body["summary"]["first_issue_status"] == "bad"


def test_checklist_unreachable_is_grey_not_red(client, auth_headers):
    h = auth_headers
    dom = _domain(client, h, "cizelge-erisim.test")
    leaf = _leaf(client, h, "cizelge-erisim.test")
    client.post(f"/api/domains/{dom}/certificates", headers=h, json={"certificate_id": leaf, "mapping_type": "server"})
    _set_live(dom, "unreachable", {"host": "cizelge-erisim.test", "port": 443, "error": "Bağlantı zaman aşımı",
                                   "dns": {"status": "ok", "ips": ["10.9.9.9"]}})
    items, body = _items(client, h, dom)
    for k in ("chain", "live_match", "ocsp_stapling", "caa"):
        assert items[k]["status"] == "na", (k, items[k])
    assert items["live_match"]["result"] == "Ulaşılamadı"
    assert items["dns"]["status"] == "ok"          # DNS sonucu erişilemese de kaydedilir
    assert items["validity"]["status"] == "ok"     # kayıttan yapılan kontroller çalışmaya devam eder
    assert body["reach"]["unreachable"] is True and body["reach"]["error"] == "Bağlantı zaman aşımı"
    assert body["reach"]["skipped"] >= 4
    s = body["summary"]
    assert s["na"] >= 4 and s["checked"] == s["total"] - s["na"]


def test_checklist_scope_and_page_summary(client, auth_headers):
    h = auth_headers
    assert client.get("/api/domains/999999/checklist", headers=h).status_code == 404
    r = client.get("/api/domains/page", headers=h, params={"q": "cizelge-", "size": 50})
    assert r.status_code == 200
    rows = {d["domain"]: d for d in r.json()["items"]}
    assert rows["cizelge-sorun.test"]["checklist"]["bad"] > 0
    assert rows["cizelge-ok.test"]["checklist"]["bad"] == 0
    r = client.get("/api/domains/page", headers=h, params={"q": "cizelge-", "all": True})
    assert all(d["checklist"] is None for d in r.json()["items"])
