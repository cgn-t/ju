"""Domain Kontrol Çizelgesi (v3.9.55).

Bir domainin "yenilemeye ve sorunsuz çalışmaya hazır mı" sorusunu tek ekranda cevaplar: kayıtlardan,
son canlı doğrulamadan, keşif/CT bulgularından, uyum kurallarından ve dağıtım akışlarından maddeler
üretir. HİÇBİR ŞEYİ DEĞİŞTİRMEZ ve dışarıya bağlanmaz (canlı veri son canlı doğrulamanın kaydıdır).
DB değişikliği yoktur: her şey okuma anında hesaplanır.

Her madde: {key, group, label, status, result, detail, action}
  status: ok | warn | bad | na
    na = kontrol edilemedi / gerekmiyor → yüzdeye KATILMAZ (ör. Jumbo sunucuya bağlanamıyorsa canlı
    maddeler kırmızı sayılmaz, gri "Ulaşılamadı" görünür).
  action: ekranın düzeltme bağlantısı için anahtar (internal | certs | live | apps | proposals |
          discovery | deployments) ya da None.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.certtype import normalize_cert_type
from app.core.timeutil import utcnow
from app.db.models import (Application, DeploymentFlow, DiscoveredCertificate, Domain,
                           TransferProposal)
from app.services import policy as policy_service
from app.services.live_check import parse_target
from app.services.settings_service import get_category

GROUPS = [
    ("owner", "Sahiplik ve iletişim"),
    ("dns", "DNS ve erişim"),
    ("cert", "Sertifika"),
    ("live", "Canlı bağlantı"),
    ("renewal", "Yenilemeye hazırlık"),
]

_YES = "Evet"


@dataclass
class Context:
    """Birden çok domain için tek seferde toplanan veri (liste sayfasında N+1 sorguyu önler)."""
    warn_days: int = 30
    policy_cfg: dict = field(default_factory=dict)
    policy_on: bool = True
    ct_on: bool = False
    apps: dict[int, list[str]] = field(default_factory=dict)            # domain_id → uygulama adları
    flows: dict[int, int] = field(default_factory=dict)                 # domain_id → akış sayısı
    any_flow: bool = False
    pending: dict[int, int] = field(default_factory=dict)               # domain_id → bekleyen talep
    unknown_certs: dict[str, dict[str, int]] = field(default_factory=dict)  # host → {ct, network}


def build_context(db: Session, domains: list[Domain]) -> Context:
    ids = [d.id for d in domains] or [-1]
    ctx = Context()
    smtp = get_category(db, "smtp", mask_secrets=False)
    ctx.warn_days = int(smtp.get("expiry_warning_days") or 30)
    pol = get_category(db, "policy", mask_secrets=False)
    ctx.policy_cfg, ctx.policy_on = pol, bool(pol.get("enabled", True))
    ctx.ct_on = bool(get_category(db, "ct", mask_secrets=False).get("enabled"))

    for dom_id, name in db.query(Application.domain_id, Application.app_name).filter(Application.domain_id.in_(ids)):
        ctx.apps.setdefault(dom_id, []).append(name)
    ctx.any_flow = db.query(DeploymentFlow.id).first() is not None
    if ctx.any_flow:
        for dom_id, n in (db.query(Application.domain_id, func.count(DeploymentFlow.id))
                          .join(DeploymentFlow, DeploymentFlow.app_id == Application.id)
                          .filter(Application.domain_id.in_(ids)).group_by(Application.domain_id)):
            ctx.flows[dom_id] = n
    ctx.pending = dict(db.query(TransferProposal.domain_id, func.count())
                       .filter(TransferProposal.status == "pending", TransferProposal.domain_id.in_(ids))
                       .group_by(TransferProposal.domain_id).all())

    hosts = {h for h in (_host(d) for d in domains) if h}
    if hosts:
        for host, origin, n in (db.query(func.lower(DiscoveredCertificate.host), DiscoveredCertificate.origin,
                                         func.count())
                                .filter(DiscoveredCertificate.status == "new",
                                        func.lower(DiscoveredCertificate.host).in_(hosts))
                                .group_by(func.lower(DiscoveredCertificate.host), DiscoveredCertificate.origin)):
            ctx.unknown_certs.setdefault(host, {})[origin or "network"] = n
    return ctx


def _host(domain: Domain) -> str | None:
    host, _ = parse_target(domain.domain or "")
    return host.lower() if host else None


def _covers(host: str, san: str | None) -> bool:
    for raw in (san or "").split(","):
        n = raw.strip().lower()
        if n.startswith("dns:"):
            n = n[4:]
        if not n:
            continue
        if n == host:
            return True
        if n.startswith("*.") and host.endswith(n[1:]) and "." not in host[: -len(n) + 1]:
            return True
    return False


def _days(valid_to) -> int | None:
    return (valid_to - utcnow()).days if valid_to else None


def _item(key, group, label, status, result, detail="", action=None) -> dict:
    return {"key": key, "group": group, "label": label, "status": status, "result": result,
            "detail": detail, "action": action}


def evaluate(domain: Domain, ctx: Context) -> dict:
    items: list[dict] = []
    add = items.append
    host = _host(domain)
    try:
        live = json.loads(domain.live_check_detail) if domain.live_check_detail else {}
    except (ValueError, TypeError):
        live = {}
    live_status = domain.live_check_status
    unreachable = live_status == "unreachable"
    checked = domain.live_check_at is not None and live_status is not None
    no_live = ("Ulaşılamadı", "Jumbo sunucuya bağlanamadı") if unreachable else \
              ("Bakılmadı", "Henüz canlı doğrulama yapılmadı")

    # ---- Sahiplik ve iletişim ----
    sy = domain.sy_team
    add(_item("sy_team", "owner", "SY ekibi atanmış",
              "ok" if sy else "bad", "Tamam" if sy else "Yok",
              sy.name if sy else "Uyarı mailleri yedek adrese gider", None if sy else "internal"))
    ug = domain.ug_team_name or (domain.ug_team.name if domain.ug_team else None)
    add(_item("ug_team", "owner", "UG ekibi atanmış", "ok" if ug else "warn",
              "Tamam" if ug else "Eksik", ug or "Uygulama geliştirme ekibi yazılmamış", None if ug else "internal"))
    if not sy:
        add(_item("team_email", "owner", "Ekibin e-posta adresi var", "na", "Bakılmadı", "Önce SY ekibi atanmalı"))
    else:
        add(_item("team_email", "owner", "Ekibin e-posta adresi var", "ok" if sy.email else "warn",
                  "Tamam" if sy.email else "Eksik",
                  sy.email or "Ekibin adresi yok: mailler yedek adrese gider"))
    apps = ctx.apps.get(domain.id, [])
    add(_item("app_linked", "owner", "Uygulama bağlı", "ok" if apps else "warn",
              "Tamam" if apps else "Eksik",
              (", ".join(apps[:3]) + ("…" if len(apps) > 3 else "")) if apps else "Domain hiçbir uygulamaya bağlı değil",
              None if apps else "apps"))
    add(_item("cert_owner", "owner", "Sertifika sahibi yazılı", "ok" if domain.cert_owner else "warn",
              "Tamam" if domain.cert_owner else "Eksik", domain.cert_owner or "Sertifika sahibi alanı boş",
              None if domain.cert_owner else "internal"))

    # ---- DNS ve erişim ----
    is_ip = bool(host) and (host.replace(".", "").isdigit() or ":" in host)
    dns = live.get("dns") or {}
    if is_ip:
        add(_item("dns", "dns", "DNS kaydı var", "na", "Gerekmiyor", "Adres bir IP"))
    elif dns.get("status") == "ok":
        ips = dns.get("ips") or []
        add(_item("dns", "dns", "DNS kaydı var", "ok", "Tamam",
                  f"{len(ips)} IP adresi" if ips else (dns.get("note") or "Kayıt var")))
    elif dns.get("status") == "missing":
        add(_item("dns", "dns", "DNS kaydı var", "bad", "Kayıt yok", dns.get("note") or "Ad çözülemiyor", "live"))
    else:
        add(_item("dns", "dns", "DNS kaydı var", "na", "Bakılmadı", "Henüz canlı doğrulama yapılmadı"))

    multi = live.get("multi_ip") or {}
    ms = multi.get("status")
    if ms == "same":
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "ok", "Tamam", multi.get("note") or ""))
    elif ms == "different":
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "bad", "Farklı",
                  multi.get("note") or "IP'lerden biri farklı sertifika sunuyor", "live"))
    elif ms == "unknown":
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "warn", "Bakılamadı",
                  multi.get("note") or "", "live"))
    elif unreachable:
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "na", *no_live))
    elif dns.get("status") == "ok" and len(dns.get("ips") or []) < 2:
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "na", "Gerekmiyor", "Tek IP adresi"))
    else:
        add(_item("multi_ip", "dns", "Tüm IP'ler aynı sertifikayı sunuyor", "na", *no_live))

    caa = live.get("caa") or {}
    cs = caa.get("status")
    if cs == "allowed":
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "ok", "Tamam",
                  caa.get("note") or ""))
    elif cs == "none":
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "ok", "Tamam",
                  "CAA kaydı yok: her CA sertifika verebilir"))
    elif cs == "not_allowed":
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "bad", "Uyumsuz",
                  caa.get("note") or "CAA kaydı bu CA'ya izin vermiyor: yenileme alınamayabilir", "live"))
    elif cs == "unknown":
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "warn", "Sorgulanamadı",
                  caa.get("note") or "", "live"))
    elif is_ip:
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "na", "Gerekmiyor", "Adres bir IP"))
    else:
        add(_item("caa", "dns", "CAA kaydı sertifikanın CA'sına izin veriyor", "na", *no_live))

    # ---- Sertifika ----
    server_leaves = [m.certificate for m in domain.certificate_mappings
                     if m.mapping_type == "server" and normalize_cert_type(m.certificate.cert_type) == "leaf"]
    active = [c for c in server_leaves if c.is_active]
    leaf = max(active, key=lambda c: c.valid_to or utcnow(), default=None)
    if leaf:
        add(_item("leaf_bound", "cert", "Aktif sunucu (Leaf) sertifikası bağlı", "ok", "Tamam", leaf.name or ""))
    elif server_leaves:
        add(_item("leaf_bound", "cert", "Aktif sunucu (Leaf) sertifikası bağlı", "bad", "Pasif",
                  "Bağlı sertifika pasif", "certs"))
    elif domain.expire_date:
        add(_item("leaf_bound", "cert", "Aktif sunucu (Leaf) sertifikası bağlı", "warn", "Yalnız tarih",
                  "Sertifika bağlı değil, yalnız manuel bitiş tarihi var", "certs"))
    else:
        add(_item("leaf_bound", "cert", "Aktif sunucu (Leaf) sertifikası bağlı", "bad", "Yok",
                  "Domaine sunucu sertifikası bağlanmamış", "certs"))

    window = domain.notify_days or ctx.warn_days
    days = _days(leaf.valid_to) if leaf else _days(domain.expire_date)
    if days is None:
        add(_item("validity", "cert", "Süre yeterli", "na", "Bakılmadı", "Bitiş tarihi yok"))
    elif days < 0:
        add(_item("validity", "cert", "Süre yeterli", "bad", "Süresi dolmuş", f"{-days} gün önce doldu", "certs"))
    elif days <= window:
        add(_item("validity", "cert", "Süre yeterli", "warn", f"{days} gün",
                  f"{days} gün kaldı, uyarı mailleri gidiyor ({window} günlük pencere)", "certs"))
    else:
        add(_item("validity", "cert", "Süre yeterli", "ok", "Tamam", f"{days} gün kaldı"))

    if leaf and host and leaf.san:
        ok = _covers(host, leaf.san)
        add(_item("san", "cert", "Domain adı sertifikada (SAN) var", "ok" if ok else "bad",
                  "Tamam" if ok else "Kapsamıyor", host if ok else f"Sertifika {host} adını kapsamıyor",
                  None if ok else "certs"))
    else:
        add(_item("san", "cert", "Domain adı sertifikada (SAN) var", "na", "Bakılmadı",
                  "Sertifikada SAN bilgisi yok" if leaf else "Bağlı sertifika yok"))

    if live_status == "chain_incomplete" or live.get("chain_warning"):
        add(_item("chain", "cert", "Zincir sunucuda tam", "warn", "Ara sertifika eksik",
                  live.get("chain_warning") or "Sunucu ara sertifikayı göndermiyor", "live"))
    elif checked and not unreachable and live_status != "not_checkable" and live.get("served_cn"):
        add(_item("chain", "cert", "Zincir sunucuda tam", "ok", "Tamam", "Ara sertifika gönderiliyor"))
    else:
        add(_item("chain", "cert", "Zincir sunucuda tam", "na", *no_live))

    rs = leaf.revocation_status if leaf else None
    rev = {"good": ("ok", "Tamam", "OCSP/CRL: iptal edilmemiş"),
           "revoked": ("bad", "İPTAL EDİLMİŞ", "Sertifika CA tarafından iptal edilmiş"),
           "unknown": ("warn", "Bilinmiyor", "OCSP sunucusu sertifikayı tanımıyor"),
           "unreachable": ("warn", "Ulaşılamadı", "OCSP/CRL sunucusuna ulaşılamadı")}.get(rs or "")
    if rev:
        add(_item("revocation", "cert", "İptal edilmemiş", rev[0], rev[1], rev[2], None if rev[0] == "ok" else "certs"))
    else:
        add(_item("revocation", "cert", "İptal edilmemiş", "na",
                  "Kontrol edilemez" if rs == "not_checkable" else "Denetlenmedi",
                  "İptal denetimi bu sertifika için yapılmadı" if leaf else "Bağlı sertifika yok"))

    if not leaf or not ctx.policy_on:
        add(_item("policy", "cert", "Uyum kuralları", "na", "Bakılmadı",
                  "Bağlı sertifika yok" if not leaf else "Uyum değerlendirmesi kapalı"))
    else:
        viol = policy_service.evaluate_certificate(leaf, ctx.policy_cfg)
        if not viol:
            add(_item("policy", "cert", "Uyum kuralları", "ok", "Tamam", "Kurallara uygun"))
        else:
            sev = policy_service.max_severity(viol)
            add(_item("policy", "cert", "Uyum kuralları", "bad" if sev == "high" else "warn",
                      f"{len(viol)} ihlal", "; ".join(v["detail"] for v in viol), "policy"))

    unknown = ctx.unknown_certs.get(host or "", {})
    n_ct, n_net = unknown.get("ct", 0), unknown.get("network", 0)
    if n_ct or n_net:
        parts = ([f"CT izlemede {n_ct}"] if n_ct else []) + ([f"ağ taramasında {n_net}"] if n_net else [])
        add(_item("unknown_certs", "cert", "Envanter dışı sertifika yok", "warn", f"{n_ct + n_net} yeni",
                  " ve ".join(parts) + " envanter dışı sertifika görüldü", "discovery"))
    elif ctx.ct_on:
        add(_item("unknown_certs", "cert", "Envanter dışı sertifika yok", "ok", "Tamam",
                  "CT izleme ve keşifte bilinmeyen sertifika yok"))
    else:
        add(_item("unknown_certs", "cert", "Envanter dışı sertifika yok", "na", "Bakılmadı",
                  "CT izleme kapalı, keşifte bulgu yok"))

    # ---- Canlı bağlantı ----
    lm = {"match": ("ok", "Tamam", "Son kontrolde sunulan sertifika bağlı sertifikayla aynı"),
          "chain_incomplete": ("ok", "Tamam", "Sertifika aynı (ara sertifika eksik, yukarıda)"),
          "mismatch": ("bad", "Eşleşmiyor", live.get("reason") or "Sunulan sertifika bağlı sertifikadan farklı"),
          "no_mapping": ("warn", "Bağlantı yok", live.get("reason") or "Server sertifikası bağlanmamış"),
          "not_checkable": ("na", "Gerekmiyor", live.get("reason") or "Wildcard: doğrudan bağlanılamaz")}
    if unreachable:
        add(_item("live_match", "live", "Canlıdaki sertifika envanterle aynı", "na", "Ulaşılamadı",
                  live.get("error") or "Jumbo sunucuya bağlanamadı"))
    elif live_status in lm:
        s, r, d = lm[live_status]
        add(_item("live_match", "live", "Canlıdaki sertifika envanterle aynı", s, r, d,
                  "live" if s in ("bad", "warn") else None))
    else:
        add(_item("live_match", "live", "Canlıdaki sertifika envanterle aynı", "na", *no_live))

    st = (live.get("ocsp_stapling") or {})
    sm = {"stapled": ("ok", "Açık", st.get("note") or "OCSP yanıtı sunucuda"),
          "not_stapled": ("na", "Kapalı", "Kapalı: zorunlu değil, yüzdeye katılmaz"),
          "stale": ("warn", "Yanıt eski", st.get("note") or ""),
          "invalid": ("warn", "Geçersiz yanıt", st.get("note") or ""),
          "not_applicable": ("na", "Gerekmiyor", st.get("note") or ""),
          "unknown": ("na", "Bakılamadı", st.get("note") or "")}
    if st.get("status") in sm:
        s, r, d = sm[st["status"]]
        add(_item("ocsp_stapling", "live", "OCSP Stapling", s, r, d))
    else:
        add(_item("ocsp_stapling", "live", "OCSP Stapling", "na", *no_live))

    # ---- Yenilemeye hazırlık ----
    clients = [m.certificate for m in domain.certificate_mappings if m.mapping_type == "client" and m.certificate.is_active]
    cdays = min((d for d in (_days(c.valid_to) for c in clients) if d is not None), default=None)
    if cdays is None:
        add(_item("trusted_validity", "renewal", "Trusted sertifikaların süresi yeterli", "na", "Gerekmiyor",
                  "Trusted sertifika bağlı değil"))
    elif cdays < 0:
        add(_item("trusted_validity", "renewal", "Trusted sertifikaların süresi yeterli", "bad", "Süresi dolmuş",
                  f"En yakın Trusted sertifika {-cdays} gün önce doldu", "certs"))
    elif cdays <= window:
        add(_item("trusted_validity", "renewal", "Trusted sertifikaların süresi yeterli", "warn", f"{cdays} gün",
                  f"En yakın Trusted sertifikanın {cdays} günü kaldı", "certs"))
    else:
        add(_item("trusted_validity", "renewal", "Trusted sertifikaların süresi yeterli", "ok", "Tamam",
                  f"{len(clients)} sertifika, en yakın bitiş {cdays} gün"))

    if not ctx.any_flow:
        add(_item("deploy_flow", "renewal", "Dağıtım akışı bağlı", "na", "Gerekmiyor", "Dağıtım akışı kullanılmıyor"))
    elif ctx.flows.get(domain.id):
        add(_item("deploy_flow", "renewal", "Dağıtım akışı bağlı", "ok", "Tamam",
                  f"{ctx.flows[domain.id]} akış (bağlı uygulamalarda)"))
    else:
        add(_item("deploy_flow", "renewal", "Dağıtım akışı bağlı", "warn", "Yok",
                  "Bağlı uygulamaların dağıtım akışı yok", "deployments"))

    needs = [lbl for lbl, v in (("LB", domain.lb_update), ("Ortam", domain.env_update), ("WAF", domain.waf_update))
             if (v or "").strip() == _YES]
    if not needs:
        add(_item("servers", "renewal", "Güncellenecek sunucular yazılı", "na", "Gerekmiyor",
                  "LB, ortam ve WAF güncellemesi gerekmiyor"))
    elif (domain.servers_to_update or "").strip():
        add(_item("servers", "renewal", "Güncellenecek sunucular yazılı", "ok", "Tamam",
                  " · ".join(f"{n}: Evet" for n in needs) + " · sunucular yazılı"))
    else:
        add(_item("servers", "renewal", "Güncellenecek sunucular yazılı", "warn", "Eksik",
                  " · ".join(f"{n}: Evet" for n in needs) + ", ama güncellenecek sunucular boş", "internal"))

    if (domain.ssl_pinning or "").strip() == _YES:
        add(_item("ssl_pinning", "renewal", "SSL Pinning", "warn", "Dikkat",
                  "Evet: yenilemeden önce mobil uygulama güncellenmeli", "internal"))
    else:
        add(_item("ssl_pinning", "renewal", "SSL Pinning", "ok", "Tamam", "Pinning yok"))

    pend = ctx.pending.get(domain.id, 0)
    add(_item("proposals", "renewal", "Bekleyen değişiklik talebi yok", "ok" if not pend else "warn",
              "Tamam" if not pend else f"{pend} bekliyor",
              "Açık talep yok" if not pend else f"{pend} değişiklik talebi SY onayı bekliyor",
              None if not pend else "proposals"))

    return {"items": items, "groups": [{"key": k, "label": lbl} for k, lbl in GROUPS],
            "summary": summarize(items),
            "reach": {"unreachable": unreachable, "error": live.get("error") if unreachable else None,
                      # bağlanamadığı için bakılamayan madde sayısı ("Gerekmiyor" olanlar hariç)
                      "skipped": sum(1 for i in items if i["status"] == "na" and i["result"] == "Ulaşılamadı"),
                      "checked_at": domain.live_check_at}}


def summarize(items: list[dict]) -> dict:
    c = {s: sum(1 for i in items if i["status"] == s) for s in ("ok", "warn", "bad", "na")}
    checked = c["ok"] + c["warn"] + c["bad"]
    first = next((i for i in items if i["status"] == "bad"), None) or \
        next((i for i in items if i["status"] == "warn"), None)
    return {**c, "total": len(items), "checked": checked,
            "percent": round(100 * c["ok"] / checked) if checked else None,
            "first_issue": (f"{first['label']}: {first['result']}" if first else None),
            "first_issue_status": first["status"] if first else None}


def for_domain(db: Session, domain: Domain) -> dict:
    return evaluate(domain, build_context(db, [domain]))


def summaries(db: Session, domains: list[Domain]) -> dict[int, dict]:
    ctx = build_context(db, domains)
    return {d.id: evaluate(d, ctx)["summary"] for d in domains}


__all__ = ["evaluate", "for_domain", "summaries", "summarize", "GROUPS"]
