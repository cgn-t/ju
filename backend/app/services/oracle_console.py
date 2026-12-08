"""Oracle'dan veri çekme (v3.9.47): Veritabanı Değişiklikleri sayfasının "Oracle" sekmesi.

  • Bağlantı bilgisi Ayarlar'daki "oracle" kategorisinde (şifre Fernet ile şifreli, ekrana geri
    gelmez); boş alanlar ORACLE_* ortam değişkenlerinden tamamlanır.
  • python-oracledb "thin" mod: Oracle Instant Client kurmaya gerek yok (image sade kalır).
  • YALNIZ OKUMA: her ifade SELECT ya da WITH ile başlamalı; oturum "SET TRANSACTION READ ONLY"
    ile açılır ve sonunda her zaman geri alınır. Oracle'da hiçbir şey değişmez.
  • En fazla 200 satır / 10 sonuç gösterilir; sorgu süresi sınırlıdır (timeout_seconds).
  • Kim, ne zaman, hangi sorgu ve sonuç mevcut AuditLog tablosuna yazılır (yeni tablo yok).
"""

import logging
import os
import re
import threading
import time

from fastapi import Request
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import User
from app.services import db_console
from app.services.audit import log_action
from app.services.settings_service import get_category

logger = logging.getLogger(__name__)

ACTION_QUERY = "db_console_oracle"
MASK = "********"
_READ_RE = re.compile(r"^\s*\(*\s*(SELECT|WITH)\b", re.I)
_FORBIDDEN_RE = re.compile(r"\bFOR\s+UPDATE\b", re.I)


class OracleNotConfigured(Exception):
    pass


def _env_defaults() -> dict:
    s = get_settings()
    return {"host": s.oracle_host, "port": s.oracle_port or None, "service_name": s.oracle_service_name,
            "user": s.oracle_user, "password": s.oracle_password, "dsn": s.oracle_dsn}


def config(db: Session, override: dict | None = None) -> dict:
    """Geçerli bağlantı bilgisi (şifre çözülmüş). override: ekrandaki kaydedilmemiş değerler;
    şifre alanı boş ya da ******** ise kayıtlı şifre kullanılır."""
    cfg = dict(get_category(db, "oracle", mask_secrets=False))
    for k, v in (override or {}).items():
        if k not in cfg:
            continue
        if k == "password" and (v in (None, "", MASK)):
            continue
        cfg[k] = v
    for k, v in _env_defaults().items():
        if v and not cfg.get(k):
            cfg[k] = v
    try:
        cfg["port"] = int(cfg.get("port") or 1521)
    except (TypeError, ValueError):
        cfg["port"] = 1521
    try:
        cfg["timeout_seconds"] = max(5, min(600, int(cfg.get("timeout_seconds") or 30)))
    except (TypeError, ValueError):
        cfg["timeout_seconds"] = 30
    for k in ("host", "service_name", "user", "dsn"):
        cfg[k] = str(cfg.get(k) or "").strip()
    return cfg


def dsn_of(cfg: dict) -> str:
    if cfg.get("dsn"):
        return cfg["dsn"]
    return f"{cfg['host']}:{cfg['port']}/{cfg['service_name']}"


def configured(cfg: dict) -> bool:
    return bool(cfg.get("user") and cfg.get("password") and (cfg.get("dsn") or (cfg.get("host") and cfg.get("service_name"))))


def public_info(db: Session) -> dict:
    """Sayfaya giden özet: şifre yok, yalnız var/yok."""
    cfg = config(db)
    return {"configured": configured(cfg), "target": dsn_of(cfg) if configured(cfg) else None,
            "user": cfg.get("user") or None}


# Thin mod bazı eski kurulumları desteklemez: kullanıcı şifresi yalnız eski 10g biçiminde
# saklanıyorsa (DPY-3015) ya da Oracle 12.1'den eskiyse (DPY-3010). Bu durumda imajdaki Oracle
# Instant Client ile "thick" moda geçilip yeniden bağlanılır (v3.9.48). Thick mod süreç başına
# bir kez açılır ve sonraki bağlantılar da onu kullanır.
_THICK_ERRORS = ("DPY-3015", "DPY-3010")
_thick_lock = threading.Lock()


def client_lib_dir() -> str:
    return os.environ.get("ORACLE_CLIENT_LIB_DIR") or "/opt/oracle/instantclient"


def thick_available() -> bool:
    d = client_lib_dir()
    return os.path.isdir(d) and any(n.startswith("libclntsh") for n in os.listdir(d))


def _enable_thick() -> bool:
    import oracledb

    with _thick_lock:
        if not oracledb.is_thin_mode():
            return True
        if not thick_available():
            return False
        try:
            oracledb.init_oracle_client(lib_dir=client_lib_dir())
        except Exception:
            logger.exception("Oracle Instant Client yüklenemedi (%s)", client_lib_dir())
            return False
        logger.info("Oracle thick mod açıldı (Instant Client: %s)", client_lib_dir())
        return True


def _open(cfg: dict):
    import oracledb

    oracledb.defaults.fetch_lobs = False  # CLOB → metin, BLOB → bayt (yalnız bu modül oracledb kullanır)
    params = {"user": cfg["user"], "password": cfg["password"], "dsn": dsn_of(cfg)}
    if oracledb.is_thin_mode():
        params["tcp_connect_timeout"] = float(min(cfg["timeout_seconds"], 60))
    conn = oracledb.connect(**params)
    conn.call_timeout = cfg["timeout_seconds"] * 1000
    return conn


def _connect(cfg: dict):
    if not configured(cfg):
        raise OracleNotConfigured()
    try:
        return _open(cfg)
    except Exception as exc:
        if any(code in str(exc) for code in _THICK_ERRORS) and _enable_thick():
            return _open(cfg)
        raise


def client_mode() -> str:
    try:
        import oracledb
        return "thin" if oracledb.is_thin_mode() else "thick"
    except Exception:
        return "yok"


def error_text(exc: Exception) -> str:
    """ORA-/DPY- hata metninin ilk satırı (sunucu ayrıntısı ve şifre içermez)."""
    msg = str(exc).strip()
    first = msg.splitlines()[0] if msg else exc.__class__.__name__
    hints = {
        "ORA-01017": " (kullanıcı adı ya da şifre hatalı)",
        "ORA-12514": " (servis adı bu sunucuda tanımlı değil)",
        "ORA-12541": " (bu adreste dinleyen yok: sunucu/port yanlış ya da kapalı)",
        "DPY-6005": " (sunucuya ulaşılamadı: ağ, firewall ya da adres)",
        "DPY-4011": " (bağlantı kapandı)",
        "DPY-3010": " (bu Oracle sürümü için Oracle Instant Client gerekir; imajda bulunamadı)",
        "DPY-3015": " (kullanıcının şifresi eski 10g biçiminde; Oracle Instant Client gerekir ama imajda bulunamadı. "
                    "Ya v3.9.48+ imajı kullanın ya da DBA şifreyi yeniden belirlesin)",
        "DPI-1067": " (sorgu süre sınırını aştı)",
        "DPY-4024": " (sorgu süre sınırını aştı)",
    }
    for code, hint in hints.items():
        if code in first:
            return first + hint
    return first


def test_connection(db: Session, override: dict | None = None) -> dict:
    cfg = config(db, override)
    if not configured(cfg):
        return {"success": False, "message": "Sunucu, servis adı, kullanıcı ve şifre girilmeli."}
    started = time.monotonic()
    try:
        conn = _connect(cfg)
        try:
            cur = conn.cursor()
            cur.execute("SELECT SYS_CONTEXT('USERENV','DB_NAME'), SYS_CONTEXT('USERENV','SESSION_USER'), "
                        "SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL")
            db_name, sess_user, schema = cur.fetchone()
            version = conn.version
        finally:
            conn.close()
    except OracleNotConfigured:
        return {"success": False, "message": "Bağlantı bilgisi eksik."}
    except Exception as exc:
        return {"success": False, "message": error_text(exc), "ms": int((time.monotonic() - started) * 1000)}
    ms = int((time.monotonic() - started) * 1000)
    return {"success": True, "ms": ms, "database": db_name, "user": sess_user, "schema": schema,
            "version": version, "mode": client_mode(),
            "message": f"Bağlantı başarılı: {db_name} (Oracle {version}), kullanıcı {sess_user}, {ms} ms"
                       + (" · Oracle Instant Client ile (thick mod)" if client_mode() == "thick" else "")}


def statements(sql: str) -> list[str]:
    """; ile ayrılmış ifadeler (tırnak/yorum içi korunur). Sondaki ; Oracle'da hata verdiği için atılır."""
    out = []
    for b in db_console.split_batches(sql):
        for s in db_console.split_statements(b):
            s = s.strip().rstrip(";").strip()
            if s:
                out.append(s)
    return out


def read_only_problems(sql: str) -> list[str]:
    """Okuma dışı ifade varsa açıklaması (boşsa sorgu çalıştırılabilir)."""
    problems = []
    stmts = statements(sql)
    if not stmts:
        return ["Sorgu boş"]
    for s in stmts:
        clean = db_console.strip_comments(s).strip()
        if not _READ_RE.match(clean):
            first = (clean.split() or ["?"])[0].upper()
            problems.append(f"{first} çalıştırılamaz: Oracle'da yalnız okuma sorgusu (SELECT / WITH) izinli")
        elif _FORBIDDEN_RE.search(clean):
            problems.append("SELECT … FOR UPDATE satır kilitler; izinli değil")
    if len(stmts) > db_console.MAX_RESULT_SETS:
        problems.append(f"Tek seferde en fazla {db_console.MAX_RESULT_SETS} sorgu")
    return list(dict.fromkeys(problems))


def run_query(db: Session, user: User, sql: str, request: Request | None) -> dict:
    """Okuma sorgusunu çalıştırır; işlem salt okunur açılır ve sonunda geri alınır."""
    cfg = config(db)
    started = time.monotonic()
    results: list = []
    error = None
    try:
        conn = _connect(cfg)
        try:
            cur = conn.cursor()
            cur.arraysize = db_console.MAX_ROWS + 1
            cur.execute("SET TRANSACTION READ ONLY")
            for stmt in statements(sql):
                cur.execute(stmt)
                if cur.description is None:
                    continue
                cols = [c[0] for c in cur.description]
                rows = cur.fetchmany(db_console.MAX_ROWS + 1)
                results.append({"columns": cols,
                                "rows": [[_cell(v) for v in row] for row in rows[:db_console.MAX_ROWS]],
                                "truncated": len(rows) > db_console.MAX_ROWS})
        finally:
            try:
                conn.rollback()
            finally:
                conn.close()
    except OracleNotConfigured:
        error = "Oracle bağlantı bilgisi girilmemiş"
    except Exception as exc:
        error = error_text(exc)
    ms = int((time.monotonic() - started) * 1000)
    ok = error is None
    log_action(db, user.username, ACTION_QUERY, db_console.TABLE, None,
               {"title": "Oracle sorgusu", "target": "oracle", "dsn": dsn_of(cfg) if configured(cfg) else "",
                "sql": sql, "ok": ok, "error": error, "ms": ms,
                "rowcounts": [len(r["rows"]) for r in results]}, request)
    db.commit()
    return {"ok": ok, "dry_run": True, "error": error, "ms": ms, "results": results, "rowcounts": [],
            "target": "oracle"}


def _cell(v):
    if isinstance(v, str) and len(v) > 4000:
        return v[:4000] + "…"
    return db_console._cell(v)
