"""AI asistanının "öğrendikleri" (v3.9.51): kullanıcı geri bildiriminden öğrenen örnekler.

Kurumun modeli yeniden eğitilemez; Jumbo, işe yarayan yolları ve düzeltmeleri saklar ve benzer bir
soru geldiğinde bunları AI'a talimat olarak ekler:
  - 👍 "yöntem": bu soruda hangi araçlar hangi değerlerle çağrıldı. Sayılar/adlar saklanmaz (veri
    değişir), yalnız yol saklanır. Hemen etkin olur.
  - 👎 "düzeltme": kullanıcının "doğrusu ne olmalıydı" notu. Yönetici onaylayınca etkin olur.
  - Yönetici Ayarlar > AI Asistanı > Öğrendikleri'nden elle de kural ekleyebilir.

Saklama (sahibin kararı 24.12.2026: ayrı tablo):
  - ai_learned_items tablosu varsa (db/degisiklikler/v3.9.51-ai-ogrenilenler.sql, Veritabanı
    Değişiklikleri sayfasından çalıştırılır) her kayıt kendi satırındadır; iki pod aynı anda yazsa da
    kayıp olmaz. Tablo pod açılışında KENDİLİĞİNDEN kurulmaz (Base.metadata'da değil, bkz. schema_state).
  - Tablo yokken kayıtlar app_settings'te tek satırda (ai_learned.items) JSON liste olarak durur.
    Tablo kurulunca bu satırdaki kayıtlar bir kez tabloya taşınır ve satır silinir.
Kayıtlar Ayarlar API'sinin genel uçlarından okunup yazılamaz; yalnız /api/ai/learned uçları yönetir.
AI araçları ne app_settings'i ne bu tabloyu görür.

Geri bildirimde kullanıcının gönderdiği "iz" (trace) sunucunun imzaladığı soru + araç çağrılarıdır;
istemci araç yolunu değiştiremez."""

import base64
import hashlib
import hmac
import json
import math
import re
import secrets
import threading
from datetime import datetime, timezone

from sqlalchemy import (Column, DateTime, Integer, MetaData, Table, Unicode, UnicodeText, insert,
                        select, delete as sa_delete, update as sa_update)
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.textmatch import fold
from app.db.models import AppSetting

KEY = "ai_learned.items"
CATEGORY = "ai_learned"
MAX_ITEMS = 300            # app_settings'teki tek satır için
MAX_TABLE_ITEMS = 5000     # ayrı tabloda
TABLE_KEY = "ai_learned_items"   # schema_state anahtarı
MAX_PROMPT_ITEMS = 3
MIN_SCORE = 0.5
MAX_NOTE = 1000
MAX_QUESTION = 500
MAX_ANSWER = 3000

KINDS = ("yontem", "duzeltme")
STATUSES = ("aktif", "bekliyor", "kapali")

_lock = threading.Lock()

# Benzerlikte sayılmayan kısa/genel kelimeler (katlanmış: ı→i, ş→s …)
_STOP = {
    "bir", "bu", "su", "ve", "ile", "icin", "mi", "mu", "ne", "neler", "nedir", "hangi", "hangileri",
    "kac", "tane", "olan", "olanlar", "var", "yok", "gibi", "daha", "en", "cok", "az", "beni", "bana",
    "lutfen", "listele", "goster", "soyle", "ver", "getir", "nasil", "nerede", "kim", "kimler", "the",
    "ait", "gore", "dair", "hakkinda", "tum", "butun", "hepsi", "son",
}


_ASCII = str.maketrans("şçğüöâî", "scguoai")


class LearnError(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- saklama
# Base.metadata'da DEĞİL: create_all kurmasın, sahip betiği kendisi çalıştırsın (README: v3.9.38+).
META = MetaData()
TABLE = Table(
    "ai_learned_items", META,
    Column("id", Unicode(20), primary_key=True),
    Column("kind", Unicode(20), nullable=False),          # yontem | duzeltme
    Column("status", Unicode(20), nullable=False),        # aktif | bekliyor | kapali
    Column("question", Unicode(500), nullable=False),
    Column("note", Unicode(1000)),
    Column("tools", UnicodeText),                         # JSON: [{"ad":..., "args":{...}}]
    Column("answer", UnicodeText),                        # 👎 gelen cevabın metni
    Column("created_by", Unicode(255)),
    Column("created_at", DateTime, nullable=False),
    Column("approved_by", Unicode(255)),
    Column("likes", Integer, nullable=False, default=0),
    Column("last_at", DateTime),
)
_FIELDS = {"tur": "kind", "durum": "status", "soru": "question", "not": "note", "ekleyen": "created_by",
           "onaylayan": "approved_by", "begeni": "likes"}


def table_ready() -> bool:
    from app.services import schema_state
    return schema_state.is_ready(TABLE_KEY)


def _iso(v) -> str | None:
    return v.strftime("%Y-%m-%dT%H:%M:%SZ") if isinstance(v, datetime) else v


def _dt(v) -> datetime | None:
    if not v:
        return None
    try:
        return datetime.strptime(str(v), "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return None


def _from_row(r) -> dict:
    item = {"id": r.id, "tur": r.kind, "durum": r.status, "soru": r.question, "not": r.note or "",
            "araclar": json.loads(r.tools) if r.tools else [], "ekleyen": r.created_by,
            "zaman": _iso(r.created_at), "begeni": r.likes or 0}
    if r.answer is not None:
        item["cevap"] = r.answer
    if r.approved_by:
        item["onaylayan"] = r.approved_by
    if r.last_at:
        item["son"] = _iso(r.last_at)
    return item


def _to_row(item: dict) -> dict:
    return {"id": item["id"], "kind": item.get("tur"), "status": item.get("durum"),
            "question": (item.get("soru") or "")[:MAX_QUESTION], "note": item.get("not") or "",
            "tools": json.dumps(item.get("araclar") or [], ensure_ascii=False),
            "answer": item.get("cevap"), "created_by": item.get("ekleyen"),
            "created_at": _dt(item.get("zaman")) or datetime.now(timezone.utc).replace(tzinfo=None),
            "approved_by": item.get("onaylayan"), "likes": int(item.get("begeni") or 0),
            "last_at": _dt(item.get("son"))}


def _legacy(db: Session) -> list[dict]:
    row = db.get(AppSetting, KEY)
    if row is None or not row.value:
        return []
    try:
        items = json.loads(row.value)
    except ValueError:
        return []
    return [i for i in items if isinstance(i, dict)] if isinstance(items, list) else []


def _migrate(db: Session) -> None:
    """Tablo kurulduktan sonra app_settings'teki eski kayıtları bir kez tabloya taşır."""
    row = db.get(AppSetting, KEY)
    if row is None:
        return
    have = {r[0] for r in db.execute(select(TABLE.c.id)).all()}
    for item in _legacy(db):
        if item.get("id") and item["id"] not in have:
            db.execute(insert(TABLE).values(**_to_row(item)))
    db.delete(row)
    try:
        db.commit()
    except SQLAlchemyError:     # başka pod aynı anda taşıdı
        db.rollback()


def load(db: Session) -> list[dict]:
    if table_ready():
        _migrate(db)
        return [_from_row(r) for r in db.execute(select(TABLE).order_by(TABLE.c.created_at)).all()]
    return _legacy(db)


def _insert(db: Session, items: list[dict], item: dict) -> None:
    """Yeni kayıt. Tabloda tek satır eklenir; eski yerde liste baştan yazılır."""
    if table_ready():
        db.execute(insert(TABLE).values(**_to_row(item)))
        n = db.execute(select(TABLE.c.id)).all()
        if len(n) > MAX_TABLE_ITEMS:
            _prune_table(db, len(n) - MAX_TABLE_ITEMS)
        db.commit()
        return
    items.append(item)
    _save(db, _trim(items))


def _prune_table(db: Session, extra: int) -> None:
    for status in ("kapali", "bekliyor", "aktif"):
        if extra <= 0:
            return
        ids = [r[0] for r in db.execute(select(TABLE.c.id).where(TABLE.c.status == status)
                                        .order_by(TABLE.c.created_at).limit(extra)).all()]
        if ids:
            db.execute(sa_delete(TABLE).where(TABLE.c.id.in_(ids)))
            extra -= len(ids)


def _store(db: Session, items: list[dict], item: dict) -> None:
    """Var olan kaydı yazar."""
    if table_ready():
        values = _to_row(item)
        values.pop("id")
        values.pop("created_at")
        db.execute(sa_update(TABLE).where(TABLE.c.id == item["id"]).values(**values))
        db.commit()
        return
    _save(db, items)


def _remove(db: Session, items: list[dict], item: dict) -> None:
    if table_ready():
        db.execute(sa_delete(TABLE).where(TABLE.c.id == item["id"]))
        db.commit()
        return
    items.remove(item)
    _save(db, items)


def _save(db: Session, items: list[dict]) -> None:
    row = db.get(AppSetting, KEY)
    if row is None:
        row = AppSetting(key=KEY, category=CATEGORY, is_encrypted=False)
        db.add(row)
    row.value = json.dumps(items[-MAX_ITEMS:], ensure_ascii=False)
    db.commit()


def _trim(items: list[dict]) -> list[dict]:
    """Sınır aşılırsa önce en eski kapalılar, sonra en eski bekleyenler, sonra en eski yöntemler düşer."""
    for status in ("kapali", "bekliyor", "aktif"):
        while len(items) > MAX_ITEMS:
            idx = next((n for n, i in enumerate(items) if i.get("durum") == status), None)
            if idx is None:
                break
            items.pop(idx)
    return items


# ---------------------------------------------------------------- iz (trace) imzası
def _key() -> bytes:
    return hashlib.sha256(("ai-trace:" + get_settings().jwt_secret).encode()).digest()


def sign_trace(username: str, question: str, calls: list[dict], answer: str) -> str:
    payload = json.dumps({"u": username, "q": question[:MAX_QUESTION], "c": calls[:12],
                          "a": answer[:MAX_ANSWER]}, ensure_ascii=False, separators=(",", ":"))
    raw = payload.encode()
    sig = hmac.new(_key(), raw, hashlib.sha256).digest()[:16]
    return base64.urlsafe_b64encode(sig + raw).decode()


def read_trace(token: str, username: str) -> dict:
    try:
        blob = base64.urlsafe_b64decode(token.encode())
    except (ValueError, TypeError):
        raise LearnError("Geri bildirim okunamadı.")
    sig, raw = blob[:16], blob[16:]
    if not hmac.compare_digest(sig, hmac.new(_key(), raw, hashlib.sha256).digest()[:16]):
        raise LearnError("Geri bildirim doğrulanamadı.")
    data = json.loads(raw.decode())
    if data.get("u") != username:
        raise LearnError("Geri bildirim başka bir kullanıcıya ait.")
    return data


# ---------------------------------------------------------------- benzerlik
def _words(text: str) -> set[str]:
    out = set()
    for w in re.findall(r"[0-9a-z]+", fold(text or "").translate(_ASCII)):
        if w in _STOP or (len(w) < 3 and not w.isdigit()):
            continue
        out.add(w[:5] if not w.isdigit() else w)   # kaba Türkçe kök: ek farkları yutulur
    return out


def score(a: str, b: str) -> float:
    wa, wb = _words(a), _words(b)
    if not wa or not wb:
        return 0.0
    return len(wa & wb) / math.sqrt(len(wa) * len(wb))


def similar(db: Session, question: str, limit: int = MAX_PROMPT_ITEMS) -> list[dict]:
    scored = []
    for item in load(db):
        if item.get("durum") != "aktif":
            continue
        s = score(question, item.get("soru") or "")
        if s >= MIN_SCORE:
            scored.append((s, item))
    scored.sort(key=lambda x: (-x[0], x[1].get("id") or ""))
    # Düzeltmeler önce: kullanıcıyı yanlış yöne götürmeyelim
    picked = [i for _, i in scored[:limit * 2]]
    picked.sort(key=lambda i: 0 if i.get("tur") == "duzeltme" else 1)
    return picked[:limit]


def _call_text(call: dict) -> str:
    args = call.get("args") or {}
    inner = ", ".join(f"{k}={json.dumps(v, ensure_ascii=False)}" for k, v in args.items())
    return f"{call.get('ad')}({inner})"


def prompt_block(items: list[dict]) -> str:
    if not items:
        return ""
    lines = ["Daha önce benzer sorulardan öğrenilenler (kullanıcı geri bildirimi / yönetici onayı). "
             "Bunları yol gösterici kabul et; sayıları yine araçlarla güncel veriden al:"]
    for i in items:
        if i.get("tur") == "duzeltme":
            lines.append(f"- Soru: «{i.get('soru')}» → DİKKAT: {i.get('not')}")
        else:
            calls = "; ".join(_call_text(c) for c in (i.get("araclar") or [])) or "araç gerekmedi"
            extra = f" Not: {i['not']}" if i.get("not") else ""
            lines.append(f"- Soru: «{i.get('soru')}» → işe yarayan yol: {calls}.{extra}")
    return "\n".join(lines)


# ---------------------------------------------------------------- geri bildirim ve yönetim
def _same_question(a: str, b: str) -> bool:
    return fold(a or "").strip() == fold(b or "").strip()


def feedback(db: Session, username: str, full_name: str | None, trace: str, vote: str,
             note: str | None) -> dict:
    """→ {"durum": "aktif"|"bekliyor", "mesaj": str, "id": str}"""
    data = read_trace(trace, username)
    question = (data.get("q") or "").strip()
    if not question:
        raise LearnError("Soru bulunamadı.")
    note = (note or "").strip()[:MAX_NOTE]
    who = full_name or username
    with _lock:
        items = load(db)
        if vote == "up":
            calls = [c for c in (data.get("c") or []) if c.get("ad")]
            item = next((i for i in items if i.get("tur") == "yontem"
                         and _same_question(i.get("soru"), question)), None)
            if item is None:
                item = {"id": secrets.token_hex(6), "tur": "yontem", "soru": question, "araclar": calls,
                        "not": "", "durum": "aktif", "ekleyen": who, "zaman": _now(), "begeni": 1,
                        "son": _now()}
                _insert(db, items, item)
            else:
                if item.get("durum") != "kapali":
                    item["araclar"] = calls or item.get("araclar") or []
                item["begeni"] = int(item.get("begeni") or 0) + 1
                item["son"] = _now()
                _store(db, items, item)
            msg = ("Teşekkürler, bu yolu öğrendim." if item.get("durum") == "aktif"
                   else "Teşekkürler. Yönetici bu örneği kapattığı için kullanılmıyor.")
            return {"durum": item.get("durum"), "mesaj": msg, "id": item["id"]}
        if vote != "down":
            raise LearnError("Geçersiz oy.")
        item = {"id": secrets.token_hex(6), "tur": "duzeltme", "soru": question,
                "araclar": [c for c in (data.get("c") or []) if c.get("ad")],
                "cevap": (data.get("a") or "")[:MAX_ANSWER], "not": note, "durum": "bekliyor",
                "ekleyen": who, "zaman": _now()}
        _insert(db, items, item)
        return {"durum": "bekliyor", "id": item["id"],
                "mesaj": "Teşekkürler, yöneticinin onayına gönderildi." if note
                         else "Teşekkürler, yöneticiye iletildi."}


def add_manual(db: Session, who: str, question: str, note: str) -> dict:
    question, note = (question or "").strip()[:MAX_QUESTION], (note or "").strip()[:MAX_NOTE]
    if not question or not note:
        raise LearnError("Soru ve kural metni gerekli.")
    with _lock:
        items = load(db)
        item = {"id": secrets.token_hex(6), "tur": "duzeltme", "soru": question, "araclar": [],
                "not": note, "durum": "aktif", "ekleyen": who, "zaman": _now(), "onaylayan": who}
        _insert(db, items, item)
        return item


def update(db: Session, who: str, item_id: str, values: dict) -> dict:
    with _lock:
        items = load(db)
        item = next((i for i in items if i.get("id") == item_id), None)
        if item is None:
            raise LearnError("Kayıt bulunamadı.")
        if "soru" in values and str(values["soru"] or "").strip():
            item["soru"] = str(values["soru"]).strip()[:MAX_QUESTION]
        if "not" in values:
            item["not"] = str(values["not"] or "").strip()[:MAX_NOTE]
        if "durum" in values:
            status = values["durum"]
            if status not in STATUSES:
                raise LearnError("Geçersiz durum.")
            if status == "aktif" and item.get("tur") == "duzeltme" and not item.get("not"):
                raise LearnError("Düzeltmeyi etkinleştirmek için 'doğrusu' notunu yazın.")
            if status == "aktif" and item.get("durum") != "aktif":
                item["onaylayan"] = who
            item["durum"] = status
        _store(db, items, item)
        return item


def delete(db: Session, item_id: str) -> dict:
    with _lock:
        items = load(db)
        item = next((i for i in items if i.get("id") == item_id), None)
        if item is None:
            raise LearnError("Kayıt bulunamadı.")
        _remove(db, items, item)
        return item
