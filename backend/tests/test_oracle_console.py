"""v3.9.47 Oracle'dan veri çekme: Veritabanı Değişiklikleri > Oracle sekmesi. Yalnız admin ve
DB_CONSOLE=1; bağlantı bilgisi Ayarlar'da (şifre geri gelmez), yalnız SELECT/WITH çalışır,
her sorgu Audit Log'a yazılır. Gerçek Oracle testi ORACLE_TEST_DSN tanımlıysa çalışır
(ör. ORACLE_TEST_DSN=localhost:1521/FREEPDB1 ORACLE_TEST_USER=.. ORACLE_TEST_PASSWORD=..)."""

import os

import pytest

from app.core.config import get_settings
from app.services import oracle_console


@pytest.fixture()
def console_on(monkeypatch):
    monkeypatch.setattr(get_settings(), "db_console", True)


def test_hidden_when_console_off(client, auth_headers):
    assert client.post("/api/db-console/oracle/test", headers=auth_headers, json={}).status_code == 404
    assert client.post("/api/db-console/oracle/run", headers=auth_headers, json={"sql": "SELECT 1 FROM dual"}).status_code == 404


def test_admin_only(client, auth_headers, console_on):
    client.post("/api/users", headers=auth_headers, json={"username": "ora_editor", "password": "Parola!123", "role": "editor"})
    tok = client.post("/api/auth/login-json", json={"username": "ora_editor", "password": "Parola!123"}).json()["access_token"]
    eh = {"Authorization": f"Bearer {tok}"}
    assert client.post("/api/db-console/oracle/test", headers=eh, json={}).status_code == 403
    assert client.post("/api/db-console/oracle/run", headers=eh, json={"sql": "SELECT 1 FROM dual"}).status_code == 403


@pytest.mark.parametrize("sql", [
    "DELETE FROM t", "UPDATE t SET a=1 WHERE b=2", "INSERT INTO t VALUES (1)", "DROP TABLE t",
    "BEGIN NULL; END;", "SELECT 1 FROM dual; TRUNCATE TABLE t", "SELECT * FROM t FOR UPDATE",
    "MERGE INTO t USING s ON (1=1) WHEN MATCHED THEN UPDATE SET a=1", "GRANT SELECT ON t TO x",
])
def test_only_read_queries(client, auth_headers, console_on, sql):
    r = client.post("/api/db-console/oracle/run", headers=auth_headers, json={"sql": sql})
    assert r.status_code == 400, r.text


def test_read_queries_allowed_by_checker():
    assert oracle_console.read_only_problems("-- yorum\nSELECT 'a;b' FROM dual;") == []
    assert oracle_console.read_only_problems("WITH x AS (SELECT 1 n FROM dual) SELECT * FROM x") == []
    assert oracle_console.read_only_problems("(SELECT 1 FROM dual) UNION (SELECT 2 FROM dual)") == []
    assert oracle_console.statements("SELECT 1 FROM dual;\nSELECT 2 FROM dual;") == ["SELECT 1 FROM dual", "SELECT 2 FROM dual"]


def test_settings_password_masked_and_kept(client, auth_headers, console_on, monkeypatch):
    from cryptography.fernet import Fernet
    monkeypatch.setattr(get_settings(), "fernet_key", Fernet.generate_key().decode())
    body = {"host": "ora.local", "port": 1521, "service_name": "ORCL", "user": "ro", "password": "Gizli123"}
    r = client.put("/api/settings/oracle", headers=auth_headers, json=body)
    assert r.status_code == 200 and r.json()["password"] == "********"
    # maskeli değer geri gönderilirse şifre korunur
    client.put("/api/settings/oracle", headers=auth_headers, json={**body, "password": "********"})
    from app.db.session import SessionLocal
    with SessionLocal() as db:
        assert oracle_console.config(db)["password"] == "Gizli123"
        assert oracle_console.config(db, {"password": ""})["password"] == "Gizli123"
        assert oracle_console.config(db, {"password": "Yeni"})["password"] == "Yeni"
    info = client.get("/api/db-console", headers=auth_headers).json()["oracle"]
    assert info == {"configured": True, "target": "ora.local:1521/ORCL", "user": "ro"}
    assert "Gizli123" not in str(client.get("/api/db-console", headers=auth_headers).json())
    client.put("/api/settings/oracle", headers=auth_headers,
               json={"host": "", "service_name": "", "user": "", "password": ""})


def test_env_fills_empty_fields(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "oracle_host", "env-ora")
    monkeypatch.setattr(s, "oracle_service_name", "ENVSVC")
    from app.db.session import SessionLocal
    with SessionLocal() as db:
        cfg = oracle_console.config(db, {"host": "", "service_name": ""})
    assert cfg["host"] == "env-ora" and cfg["service_name"] == "ENVSVC"


def test_test_connection_missing_fields(client, auth_headers, console_on):
    r = client.post("/api/db-console/oracle/test", headers=auth_headers,
                    json={"host": "", "service_name": "", "user": "", "password": "", "dsn": ""})
    assert r.status_code == 200 and r.json()["success"] is False


def test_unreachable_server_message(client, auth_headers, console_on):
    r = client.post("/api/db-console/oracle/test", headers=auth_headers,
                    json={"host": "127.0.0.1", "port": 1, "service_name": "X", "user": "u", "password": "p",
                          "dsn": "", "timeout_seconds": 5})
    j = r.json()
    assert j["success"] is False and j["message"]
    assert "p" != j["message"]


LIVE = os.environ.get("ORACLE_TEST_DSN")


@pytest.mark.skipif(not LIVE, reason="ORACLE_TEST_DSN tanımlı değil (yerel Oracle yok)")
def test_live_oracle_query_and_audit(client, auth_headers, console_on, monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "oracle_dsn", LIVE)
    monkeypatch.setattr(s, "oracle_user", os.environ["ORACLE_TEST_USER"])
    monkeypatch.setattr(s, "oracle_password", os.environ["ORACLE_TEST_PASSWORD"])
    t = client.post("/api/db-console/oracle/test", headers=auth_headers, json={}).json()
    assert t["success"], t
    r = client.post("/api/db-console/oracle/run", headers=auth_headers,
                    json={"sql": "SELECT 1 AS bir, 'ş;ğ' AS metin FROM dual;\nSELECT level n FROM dual CONNECT BY level <= 250"})
    j = r.json()
    assert j["ok"], j
    assert j["results"][0]["columns"] == ["BIR", "METIN"] and j["results"][0]["rows"] == [[1, "ş;ğ"]]
    assert len(j["results"][1]["rows"]) == 200 and j["results"][1]["truncated"]
    bad = client.post("/api/db-console/oracle/run", headers=auth_headers, json={"sql": "SELECT * FROM yok_tablo"}).json()
    assert not bad["ok"] and "ORA-00942" in bad["error"]
    hist = client.get("/api/db-console", headers=auth_headers).json()["history"]
    assert hist[0]["target"] == "oracle" and hist[0]["ok"] is False
    assert hist[1]["target"] == "oracle" and hist[1]["ok"] is True


def test_thick_fallback_on_old_password_verifier(monkeypatch):
    """v3.9.48: DPY-3015 (eski 10g şifre biçimi) gelirse Instant Client ile thick moda geçip yeniden dener."""
    calls = {"open": 0, "thick": 0}

    def fake_open(cfg):
        calls["open"] += 1
        if calls["open"] == 1:
            raise Exception("DPY-3015: password verifier type 0x939 is not supported by python-oracledb in thin mode")
        return "conn"

    def fake_thick():
        calls["thick"] += 1
        return True

    monkeypatch.setattr(oracle_console, "_open", fake_open)
    monkeypatch.setattr(oracle_console, "_enable_thick", fake_thick)
    cfg = {"host": "h", "port": 1521, "service_name": "s", "user": "u", "password": "p", "dsn": "", "timeout_seconds": 30}
    assert oracle_console._connect(cfg) == "conn"
    assert calls == {"open": 2, "thick": 1}


def test_no_client_gives_clear_message(monkeypatch):
    def fake_open(cfg):
        raise Exception("DPY-3015: password verifier type 0x939 is not supported by python-oracledb in thin mode")

    monkeypatch.setattr(oracle_console, "_open", fake_open)
    monkeypatch.setattr(oracle_console, "client_lib_dir", lambda: "/yok/instantclient")
    cfg = {"host": "h", "port": 1521, "service_name": "s", "user": "u", "password": "p", "dsn": "", "timeout_seconds": 30}
    with pytest.raises(Exception) as ei:
        oracle_console._connect(cfg)
    assert "10g" in oracle_console.error_text(ei.value)


def test_other_errors_do_not_switch_mode(monkeypatch):
    monkeypatch.setattr(oracle_console, "_open", lambda cfg: (_ for _ in ()).throw(Exception("ORA-01017: invalid credential")))
    monkeypatch.setattr(oracle_console, "_enable_thick", lambda: pytest.fail("thick denenmemeli"))
    cfg = {"host": "h", "port": 1521, "service_name": "s", "user": "u", "password": "p", "dsn": "", "timeout_seconds": 30}
    with pytest.raises(Exception):
        oracle_console._connect(cfg)
