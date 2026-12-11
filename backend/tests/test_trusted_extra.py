"""v3.9.49 — Trusted kuralları:
1) Canlı doğrulama, domainde Trusted olarak bağlı ara/kök sertifika için öneri açmaz.
2) Aynı seviyede ikinci Trusted sertifika: kullanıcıya sorulur; ek Trusted olarak eklenebilir,
   devir önerisi istenebilir; reddedilmiş devir ek eklemeyi engellemez."""
import json

from tests import certgen
from tests.test_live_check import _make_domain, _tls_server


def _imp(client, h, pem):
    r = client.post("/api/certificates/import", headers=h,
                    files={"file": ("c.pem", pem.encode(), "application/x-pem-file")})
    assert r.status_code == 200, r.text
    return {c["cert_type"]: c["id"] for c in r.json()}


def _pend(client, h, dom):
    return [p for p in client.get("/api/proposals", headers=h, params={"status": "pending"}).json()
            if p["domain_id"] == dom]


def _attach(client, h, dom, cid, mtype="client", mode=None):
    body = {"certificate_id": cid, "mapping_type": mtype}
    if mode:
        body["trusted_mode"] = mode
    return client.post(f"/api/domains/{dom}/certificates", headers=h, json=body)


def _bound(client, h, dom, mtype):
    d = client.get(f"/api/domains/{dom}", headers=h).json()
    return sorted(c["certificate_id"] for c in d["certificates"] if c["mapping_type"] == mtype)


def test_live_check_no_add_proposal_for_trusted_bound_ca(client, auth_headers):
    """C22: ara + kök yalnız Trusted bağlı ve sunuluyor → EKLE önerisi yok, seviye eşleşmiş."""
    h = auth_headers
    root, rk = certgen.make_ca("TX1 Root")
    inter, ik = certgen.make_intermediate(root, rk, "TX1 Inter")
    leaf, lk = certgen.make_leaf(inter, ik, "tx1.test", san=["tx1.test"])
    leaf_id = _imp(client, h, certgen.pem(leaf))["leaf"]
    with _tls_server(certgen.pem(leaf) + certgen.pem(inter), certgen.key_pem(lk)) as port:
        dom = _make_domain(client, h, f"127.0.0.1:{port}(tx1)")
        assert _attach(client, h, dom, leaf_id, "server").status_code == 200
        ca = _imp(client, h, certgen.pem(inter) + certgen.pem(root))
        for cid in (ca["intermediate"], ca["root"]):
            assert _attach(client, h, dom, cid).status_code == 200
        body = client.post(f"/api/domains/{dom}/live-check", headers=h).json()
    assert body["live_check_status"] == "match"
    assert _pend(client, h, dom) == []
    assert _bound(client, h, dom, "server") == [leaf_id]


def test_live_check_trusted_successor_gets_only_remove(client, auth_headers):
    """C23: Server'daki eski ara sunulmuyor, yeni ara Trusted bağlı → devir yok, eski için KALDIR."""
    h = auth_headers
    root, rk = certgen.make_ca("TX2 Root")
    old_i, oik = certgen.make_intermediate(root, rk, "TX2 Inter OLD")
    new_i, _ = certgen.make_intermediate(root, rk, "TX2 Inter NEW")
    leaf, lk = certgen.make_leaf(old_i, oik, "tx2.test", san=["tx2.test"])
    ids = _imp(client, h, certgen.pem(leaf) + certgen.pem(old_i) + certgen.pem(root))
    new_id = _imp(client, h, certgen.pem(new_i))["intermediate"]
    with _tls_server(certgen.pem(leaf) + certgen.pem(new_i), certgen.key_pem(lk)) as port:
        dom = _make_domain(client, h, f"127.0.0.1:{port}(tx2)")
        assert _attach(client, h, dom, ids["leaf"], "server").status_code == 200
        assert _attach(client, h, dom, new_id).status_code == 200
        body = client.post(f"/api/domains/{dom}/live-check", headers=h).json()
    levels = json.loads(body["live_check_detail"])["levels"]
    assert levels["intermediate"]["status"] == "match"
    assert levels["intermediate"].get("note") == "Trusted olarak bağlı"
    kinds = [(p["kind"], p["old_cert_id"], p["new_cert_id"]) for p in _pend(client, h, dom)]
    assert kinds == [("server_remove", ids["intermediate"], ids["intermediate"])]


def test_live_check_untrusted_new_ca_still_proposes(client, auth_headers):
    """C24: hiçbir yerde bağlı olmayan yeni ara → bugünkü gibi devir önerisi."""
    h = auth_headers
    root, rk = certgen.make_ca("TX3 Root")
    old_i, oik = certgen.make_intermediate(root, rk, "TX3 Inter OLD")
    new_i, _ = certgen.make_intermediate(root, rk, "TX3 Inter NEW")
    leaf, lk = certgen.make_leaf(old_i, oik, "tx3.test", san=["tx3.test"])
    ids = _imp(client, h, certgen.pem(leaf) + certgen.pem(old_i) + certgen.pem(root))
    _imp(client, h, certgen.pem(new_i))
    with _tls_server(certgen.pem(leaf) + certgen.pem(new_i), certgen.key_pem(lk)) as port:
        dom = _make_domain(client, h, f"127.0.0.1:{port}(tx3)")
        assert _attach(client, h, dom, ids["leaf"], "server").status_code == 200
        client.post(f"/api/domains/{dom}/live-check", headers=h)
    assert any(p["kind"] == "transfer" and p["old_cert_id"] == ids["intermediate"]
               for p in _pend(client, h, dom))


def test_trusted_leaf_served_still_gets_server_add(client, auth_headers):
    """Leaf istisnası: domainin kendi sertifikası Trusted bağlı olsa da Server EKLE önerilir."""
    h = auth_headers
    ca, ck = certgen.make_ca("TX4 CA")
    leaf, lk = certgen.make_leaf(ca, ck, "tx4.test", san=["tx4.test"])
    ids = _imp(client, h, certgen.pem(leaf) + certgen.pem(ca))
    with _tls_server(certgen.pem(leaf), certgen.key_pem(lk)) as port:
        dom = _make_domain(client, h, f"127.0.0.1:{port}(tx4)")
        assert _attach(client, h, dom, ids["leaf"]).status_code == 200
        client.post(f"/api/domains/{dom}/live-check", headers=h)
    assert any(p["kind"] == "server_add" and p["new_cert_id"] == ids["leaf"]
               for p in _pend(client, h, dom))


def _two_roots(client, h, tag):
    a = _imp(client, h, certgen.pem(certgen.make_ca(f"{tag} Root A")[0]))["root"]
    b = _imp(client, h, certgen.pem(certgen.make_ca(f"{tag} Root B")[0]))["root"]
    dom = _make_domain(client, h, f"{tag.lower()}.test")
    assert _attach(client, h, dom, a).status_code == 200
    return dom, a, b


def test_second_trusted_same_level_asks_first(client, auth_headers):
    """E182: soru döner, hiçbir şey değişmez, öneri açılmaz."""
    h = auth_headers
    dom, a, b = _two_roots(client, h, "TY1")
    r = _attach(client, h, dom, b)
    assert r.status_code == 409
    d = r.json()["detail"]
    assert d["code"] == "trusted_same_level" and d["existing_id"] == a
    assert d["transfer_rejected"] is False and "TY1 Root A" in d["message"]
    assert _bound(client, h, dom, "client") == [a]
    assert _pend(client, h, dom) == []


def test_second_trusted_add_keeps_both(client, auth_headers):
    """E183: ek Trusted olarak eklenir, ikisi birlikte kalır, kayıt geçmişine yazılır."""
    h = auth_headers
    dom, a, b = _two_roots(client, h, "TY2")
    r = _attach(client, h, dom, b, mode="add")
    assert r.status_code == 200, r.text
    assert _bound(client, h, dom, "client") == sorted([a, b])
    assert _pend(client, h, dom) == []
    logs = client.get("/api/audit", headers=h, params={"action": "trusted_extra_add"}).json()
    items = logs["items"] if isinstance(logs, dict) else logs
    assert any(l.get("action") == "trusted_extra_add" for l in items)


def test_second_trusted_transfer_then_rejected_add_still_allowed(client, auth_headers):
    """E184 + E185: devir seçilince öneri açılır; red sonrası devir kapanır ama ek ekleme çalışır."""
    h = auth_headers
    dom, a, b = _two_roots(client, h, "TY3")
    r = _attach(client, h, dom, b, mode="transfer")
    assert r.status_code == 202 and r.json()["status"] == "proposal_created"
    assert _bound(client, h, dom, "client") == [a]
    assert client.post(f"/api/proposals/{r.json()['proposal_id']}/reject", headers=h,
                       json={"note": "devir değil"}).status_code == 200
    ask = _attach(client, h, dom, b)
    assert ask.status_code == 409 and ask.json()["detail"]["transfer_rejected"] is True
    again = _attach(client, h, dom, b, mode="transfer")
    assert again.status_code == 409 and isinstance(again.json()["detail"], str)
    assert _attach(client, h, dom, b, mode="add").status_code == 200
    assert _bound(client, h, dom, "client") == sorted([a, b])


def test_second_trusted_leaf_same_flow(client, auth_headers):
    """E186: leaf seviyesinde de aynı soru."""
    h = auth_headers
    ca, ck = certgen.make_ca("TY4 CA")
    l1 = _imp(client, h, certgen.pem(certgen.make_leaf(ca, ck, "ty4-a.test")[0]))["leaf"]
    l2 = _imp(client, h, certgen.pem(certgen.make_leaf(ca, ck, "ty4-b.test")[0]))["leaf"]
    dom = _make_domain(client, h, "ty4.test")
    assert _attach(client, h, dom, l1).status_code == 200
    assert _attach(client, h, dom, l2).json()["detail"]["code"] == "trusted_same_level"
    assert _attach(client, h, dom, l2, mode="add").status_code == 200
