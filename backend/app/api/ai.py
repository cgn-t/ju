"""AI asistanı uçları: durum (simge görünsün mü), soru-cevap, Ayarlar'daki bağlantı testi ve
Kullanım Kılavuzu'nun kurum wiki'sinden yeniden okunması."""

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.core.security import require_role
from app.db.models import User
from app.db.session import get_db
from app.services import ai_assistant, ai_learning, wiki
from app.services.audit import log_standalone
from app.services.settings_service import get_category

router = APIRouter(prefix="/api/ai", tags=["ai"])

MAX_SUGGESTIONS = 20


def _suggestions(value) -> list[str]:
    """Hazır sorular: boşlar ve tekrarlar atılır, en fazla MAX_SUGGESTIONS, her biri 300 karakter."""
    out: list[str] = []
    for item in value if isinstance(value, list) else []:
        text = str(item or "").strip()[:300]
        if text and text not in out:
            out.append(text)
    return out[:MAX_SUGGESTIONS]


@router.get("/status")
def ai_status(db: Session = Depends(get_db), _: User = Depends(require_role("viewer"))):
    """Simge yalnız AI açık ve ayarları tamamken görünür. guide_url: sol menüdeki Kullanım Kılavuzu
    (kurum wiki'si; AI kapalı olsa da). Sır içermez."""
    cfg = get_category(db, "ai", mask_secrets=True)
    return {"enabled": ai_assistant.is_available(cfg),
            "name": cfg.get("assistant_name") or "Jumbo AI",
            "suggestions": _suggestions(cfg.get("suggestions")),
            "learn": bool(cfg.get("learn_enabled", True)),
            "guide_url": (cfg.get("wiki_url") or "").strip() or None}


@router.post("/chat")
def ai_chat(request: Request, body: dict = Body(...), db: Session = Depends(get_db),
            user: User = Depends(require_role("viewer"))):
    """body: {"messages": [{"role": "user"|"assistant", "content": str}, ...], "page": "/domains"}
    → {"answer", "tools_used", "tool_mode"}. AI yalnız OKUR; araçlar bu kullanıcının yetkisiyle çalışır."""
    messages = body.get("messages") if isinstance(body, dict) else None
    if not isinstance(messages, list):
        raise HTTPException(status_code=400, detail="messages listesi gerekli")
    page = body.get("page") if isinstance(body.get("page"), str) else None
    team = str(body.get("team"))[:100] if isinstance(body.get("team"), str) and body.get("team").strip() else None
    focus = body.get("focus") if isinstance(body.get("focus"), dict) else None
    lang = "en" if body.get("lang") == "en" else "tr"   # ekran dili (v3.9.56)
    question = next((str(m.get("content") or "") for m in reversed(messages)
                     if isinstance(m, dict) and m.get("role") == "user"), "")
    try:
        result = ai_assistant.ask(db, user, [m for m in messages if isinstance(m, dict)], page, team, focus, lang)
    except ai_assistant.AiError as exc:
        log_standalone(user.username, "ai_ask", "ai", None,
                       {"question": question[:500], "success": False, "error": str(exc)[:300]}, request)
        raise HTTPException(status_code=400, detail=str(exc))
    log_standalone(user.username, "ai_ask", "ai", None,
                   {"question": question[:500], "success": True,
                    "tools": sorted(set(result["tools_used"])),
                    "learned": result.get("learned_used") or 0, **({"team": team} if team else {}),
                    **({"focus": f"{focus.get('tur')}:{focus.get('id')}"} if focus else {})}, request)
    return result


# ---------------------------------------------------------------- öğrenme (v3.9.51)
@router.post("/feedback")
def ai_feedback(request: Request, body: dict = Body(...), db: Session = Depends(get_db),
                user: User = Depends(require_role("viewer"))):
    """body: {"trace": <cevaptaki trace>, "vote": "up"|"down", "note": "doğrusu …"}"""
    cfg = get_category(db, "ai", mask_secrets=True)
    if not cfg.get("learn_enabled", True):
        raise HTTPException(status_code=400, detail="AI öğrenmesi Ayarlar'da kapalı.")
    vote = body.get("vote") if isinstance(body, dict) else None
    trace = body.get("trace") if isinstance(body, dict) else None
    if vote not in ("up", "down") or not isinstance(trace, str) or not trace:
        raise HTTPException(status_code=400, detail="trace ve vote (up/down) gerekli")
    note = str(body.get("note") or "")
    try:
        result = ai_learning.feedback(db, user.username, user.full_name, trace, vote, note)
        question = ai_learning.read_trace(trace, user.username).get("q") or ""
    except ai_learning.LearnError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    log_standalone(user.username, "ai_feedback", "ai", result["id"],
                   {"vote": vote, "question": question[:300], "note": note[:300]}, request)
    return result


@router.get("/learned")
def ai_learned(db: Session = Depends(get_db), _: User = Depends(require_role("admin"))):
    """Yönetici: öğrenilenler, en yeniler önce (bekleyenler en üstte)."""
    items = ai_learning.load(db)
    order = {"bekliyor": 0, "aktif": 1, "kapali": 2}
    items.sort(key=lambda i: i.get("son") or i.get("zaman") or "", reverse=True)
    items.sort(key=lambda i: order.get(i.get("durum"), 3))   # kararlı: grup içinde en yeni üstte
    return {"items": items, "max": ai_learning.MAX_ITEMS}


@router.post("/learned")
def ai_learned_add(request: Request, body: dict = Body(...), db: Session = Depends(get_db),
                   user: User = Depends(require_role("admin"))):
    try:
        item = ai_learning.add_manual(db, user.full_name or user.username,
                                      str(body.get("soru") or ""), str(body.get("not") or ""))
    except ai_learning.LearnError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    log_standalone(user.username, "ai_learned", "ai", item["id"],
                   {"change": "eklendi", "question": item["soru"][:300], "note": item["not"][:300]}, request)
    return item


@router.put("/learned/{item_id}")
def ai_learned_update(item_id: str, request: Request, body: dict = Body(...), db: Session = Depends(get_db),
                      user: User = Depends(require_role("admin"))):
    values = {k: body[k] for k in ("soru", "not", "durum") if k in body}
    try:
        item = ai_learning.update(db, user.full_name or user.username, item_id, values)
    except ai_learning.LearnError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    change = {"aktif": "etkinleştirildi", "kapali": "kapatıldı", "bekliyor": "beklemeye alındı"}.get(
        values.get("durum"), "düzenlendi")
    log_standalone(user.username, "ai_learned", "ai", item_id,
                   {"change": change, "question": item.get("soru", "")[:300], "note": item.get("not", "")[:300]},
                   request)
    return item


@router.delete("/learned/{item_id}")
def ai_learned_delete(item_id: str, request: Request, db: Session = Depends(get_db),
                      user: User = Depends(require_role("admin"))):
    try:
        item = ai_learning.delete(db, item_id)
    except ai_learning.LearnError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    log_standalone(user.username, "ai_learned", "ai", item_id,
                   {"change": "silindi", "question": item.get("soru", "")[:300]}, request)
    return {"ok": True}


@router.post("/test")
def ai_test(request: Request, db: Session = Depends(get_db), user: User = Depends(require_role("admin"))):
    ok, message = ai_assistant.health(db)
    log_standalone(user.username, "test", "app_settings", "ai",
                   {"target": "ai", "success": ok, "message": message[:500]}, request)
    return {"success": ok, "message": message}


@router.post("/wiki/refresh")
def ai_wiki_refresh(request: Request, db: Session = Depends(get_db), user: User = Depends(require_role("admin"))):
    """Ayarlar'daki "Wiki'yi Şimdi Oku": kaydedilmiş ayarlarla kılavuzu wiki'den hemen okur."""
    cfg = get_category(db, "ai", mask_secrets=False)
    if not wiki.is_configured(cfg):
        return {"success": False, "message": "Önce kılavuzun wiki linkini girip kaydedin.", "pages": []}
    try:
        guide = wiki.refresh_now(db, cfg)
    except wiki.WikiError as exc:
        ok, message, out = False, str(exc), []
    else:
        ok, message = True, f"{len(guide)} sayfa okundu"
        out = [{"title": p.title, "url": p.url, "depth": p.depth, "chars": len(p.text)} for p in guide]
    log_standalone(user.username, "test", "app_settings", "ai",
                   {"target": "wiki", "success": ok, "message": message[:500]}, request)
    return {"success": ok, "message": message, "pages": out}
