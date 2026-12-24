"""AI'ın "Neden?" açıklaması ve "Yenileme etkisi" özeti için hazır veri (v3.9.52).

İki iş yapar, ikisi de YALNIZ OKUR:
  - live_check_analysis(): bir domainin son Canlı Doğrulama sonucunu bulgulara çevirir. Her bulguda
    ne olduğu, olası nedeni ve ne yapılacağı Türkçe yazılıdır; AI bunu sade dille anlatır.
  - renewal_impact(): bir sertifika yenilenirse etkilenecek domainler, sunucular, uygulamalar,
    Trusted olarak ekleyen ekipler, alt sertifikalar ve yapılacaklar listesi.
  - chain_findings(): Zincir Kontrolü'nün (yönetici) bir sertifika için bulduğu farklar.

Bulgular ve yapılacaklar burada kuralla üretilir; AI uydurmasın, zayıf bir model bile doğru adımı
söylesin diye. AI bu veriyi araç olarak (canli_dogrulama_analizi, yenileme_etkisi) ya da panelde
"Neden?" / "Yenileme etkisi" düğmesine basılınca sistem mesajında hazır alır.
"""

import json
from datetime import datetime

from sqlalchemy.orm import Session

from app.core import richtext
from app.core.certtype import normalize_cert_type
from app.core.timeutil import utcnow
from app.db.models import Certificate, CertificateDomainMap, Domain, TransferProposal

LIVE_LABELS = {
    "match": "Eşleşiyor", "mismatch": "EŞLEŞMİYOR", "chain_incomplete": "Ara sertifika sunucuda eksik",
    "unreachable": "Ulaşılamadı", "no_mapping": "Bağlı server sertifikası yok",
    "not_checkable": "Kontrol edilemez",
}
YES = ("evet", "var", "yes", "true", "1", "e", "x")


def _yes(value) -> bool:
    return str(value or "").strip().lower() in YES


def _d(v) -> str | None:
    return v.date().isoformat() if isinstance(v, datetime) else (str(v)[:10] if v else None)


def _days(v: datetime | None) -> int | None:
    return (v - utcnow()).days if isinstance(v, datetime) else None


def _cert_name(c: Certificate | None) -> str | None:
    return c.display_name if c is not None else None


def _finding(kod: str, seviye: str, baslik: str, aciklama: str, yapilacak: str | None = None) -> dict:
    out = {"kod": kod, "seviye": seviye, "baslik": baslik, "aciklama": aciklama}
    if yapilacak:
        out["yapilacak"] = yapilacak
    return out


# ---------------------------------------------------------------- Canlı Doğrulama: "Neden?"
def live_check_analysis(db: Session, domain: Domain) -> dict:
    """Son Canlı Doğrulama → bulgular (kırmızı/sarı/bilgi) + yapılacaklar. Yeniden bağlanmaz."""
    status = domain.live_check_status
    try:
        detail = json.loads(domain.live_check_detail) if domain.live_check_detail else {}
    except ValueError:
        detail = {}
    if not isinstance(detail, dict):
        detail = {}
    servers = (domain.servers_to_update or "").strip()
    where = f" (Güncellenecek Sunucular: {servers})" if servers else ""
    bound = [m for m in domain.certificate_mappings if m.certificate is not None]
    server_certs = [m.certificate for m in bound if m.mapping_type == "server"]
    findings: list[dict] = []

    if not status:
        findings.append(_finding("hic_kontrol_yok", "bilgi", "Henüz canlı doğrulama yapılmadı",
                                 "Bu domain için sunucudaki sertifika hiç kontrol edilmemiş.",
                                 "Domain detayında Canlı Doğrulama sekmesinden 'Şimdi Doğrula'ya basın."))
    elif status == "unreachable":
        dns = detail.get("dns") or {}
        findings.append(_finding(
            "ulasilamadi", "kirmizi", "Sunucuya bağlanılamadı",
            (detail.get("error") or "Jumbo sunucuya bağlanamadı.")
            + (f" DNS: {dns.get('note')}" if dns.get("note") else ""),
            "Adresin ve portun doğru yazıldığını kontrol edin. Adres yalnız iç ağdan çözülüyorsa ya da araya "
            "güvenlik duvarı giriyorsa Jumbo sunucusundan bu adrese erişim (firewall kuralı) açılmalı. "
            "Sunucu kapatıldıysa domain kaydı pasife alınabilir."))
    elif status == "not_checkable":
        findings.append(_finding(
            "kontrol_edilemez", "bilgi", "Bu adrese doğrudan bağlanılamaz",
            detail.get("reason") or "Wildcard (*.) ya da boş domaine bağlanılamaz.",
            "Wildcard sertifikanın kullanıldığı gerçek adresleri (ör. www.firma.com) ayrı domain olarak "
            "ekleyin; canlı doğrulama onlar üzerinden yapılır."))
    elif status == "no_mapping":
        findings.append(_finding(
            "bagli_sertifika_yok", "sari", "Domaine bağlı server sertifikası yok",
            f"Sunucu '{detail.get('served_cn') or '?'}' sertifikasını sunuyor ama Jumbo'da bu domaine "
            "Server olarak bağlı bir sertifika yok; sunulan sertifika envanter dışı kalıyor.",
            "Canlı Doğrulama sekmesindeki 'Canlıdaki Sertifikayı İçe Aktar' ile sunulan sertifikayı ekleyin; "
            "domain boş olduğu için doğrudan Server olarak bağlanır."))

    if detail.get("expired_served"):
        findings.append(_finding(
            "suresi_dolmus_sunuluyor", "kirmizi", "Sunucu süresi dolmuş sertifikayı sunuyor",
            "Sunucudaki sertifika Jumbo'daki kayıtla aynı ama süresi dolmuş: "
            + ", ".join(detail["expired_served"]) + ". Kullanıcılar bağlantıda hata alır.",
            f"Yeni sertifikayı sunucuya kurun{where}, sonra 'Şimdi Doğrula' ile kontrol edin. Yeni sertifika "
            "Jumbo'da yoksa önce SSL Sertifikaları ekranından ekleyin."))
    if detail.get("inactive_served"):
        findings.append(_finding(
            "pasif_sunuluyor", "kirmizi", "Sunucuda pasif (yerine yenisi geçmiş) sertifika var",
            "Jumbo'da pasife alınmış sertifika hâlâ sunucuda: " + ", ".join(detail["inactive_served"])
            + ". Yenileme yapılmış ama sunucuya kurulmamış.",
            f"Yeni sertifikayı sunucuya kurun{where}."))
    name_warning = detail.get("name_warning")
    if name_warning:
        findings.append(_finding(
            "ad_uyusmuyor", "kirmizi" if status == "mismatch" else "sari",
            "Sunulan sertifika bu adresi kapsamıyor", name_warning,
            "Sunucu bu ad için başka bir sitenin (çoğu zaman varsayılan sitenin) sertifikasını veriyor. "
            "Sunucuda bu ad için doğru sertifikanın bağlı olduğunu (SNI / binding ayarı) kontrol edin."))

    levels = detail.get("levels") or {}
    level_names = {"leaf": "Leaf", "intermediate": "Intermediate", "root": "Root"}
    if status == "mismatch" and not detail.get("expired_served") and not detail.get("inactive_served"):
        served_fp = detail.get("served_fingerprint")
        served = (db.query(Certificate).filter(Certificate.fingerprint_sha256 == served_fp).first()
                  if served_fp else None)
        for lvl, info in levels.items():
            if info.get("status") != "mismatch" or info.get("reason") == "SÜRESİ DOLMUŞ":
                continue
            label = level_names.get(lvl, lvl)
            if lvl == "leaf":
                if served is not None:
                    newer = all((served.valid_to or datetime.min) > (c.valid_to or datetime.min)
                                for c in server_certs if normalize_cert_type(c.cert_type) == "leaf")
                    text = (f"Sunucu '{served.display_name}' sertifikasını sunuyor. Bu sertifika Jumbo'da var "
                            "ama bu domaine Server olarak bağlı değil.")
                    todo = ("Sunucudaki daha yeni sertifikaysa yenileme yapılmış ama Jumbo'da domain eski "
                            "sertifikaya bağlı kalmış: 'Canlıdaki Sertifikayı İçe Aktar' ile değişiklik talebi "
                            "açın, SY onaylayınca bağlantı güncellenir." if newer else
                            f"Sunucuda yanlış ya da eski sertifika kurulu olabilir; doğru sertifikayı kurun{where}.")
                else:
                    text = (f"Sunucu '{detail.get('served_cn') or '?'}' sertifikasını sunuyor; bu sertifika "
                            "Jumbo envanterinde yok.")
                    todo = ("Yenileme Jumbo'ya girilmeden sunucuya kurulmuş olabilir: 'Canlıdaki Sertifikayı "
                            "İçe Aktar' ile ekleyin (eski bağlı sertifika için değişiklik talebi açılır). "
                            f"Sunucudaki sertifika yanlışsa doğrusunu kurun{where}.")
                findings.append(_finding("leaf_farkli", "kirmizi", "Sunucudaki Leaf, bağlı sertifikadan farklı",
                                         text, todo))
            else:
                findings.append(_finding(
                    f"{lvl}_farkli", "kirmizi", f"Sunulan {label}, bağlı {label} sertifikasından farklı",
                    f"Sunucu zincirde başka bir {label} sertifikası gönderiyor. CA ara sertifikasını "
                    "değiştirmiş ya da sunucuya eski zincir kurulmuş olabilir.",
                    "Yeni ara sertifika doğruysa 'Canlıdaki Sertifikayı İçe Aktar' ile Jumbo'ya ekleyin; "
                    f"yanlışsa sunucudaki zinciri CA'nın verdiği güncel zincirle değiştirin{where}."))
        if detail.get("expected") and not any(f["kod"].endswith("_farkli") for f in findings):
            findings.append(_finding("farkli", "kirmizi", "Sunulan zincir bağlı sertifikalardan farklı",
                                     detail.get("reason") or "", "Ayrıntı için domainin bağlı sertifikalarına bakın."))

    multi = detail.get("multi_ip") or {}
    if multi.get("status") == "different":
        findings.append(_finding(
            "ip_farkli", "kirmizi", "Adresin arkasındaki sunuculardan biri farklı sertifika sunuyor",
            multi.get("note") or "",
            "Yenileme tüm sunuculara kurulmamış. Listede adı geçen IP'deki sunucuya güncel sertifikayı kurun; "
            "yük dengeleyici (LB) arkasındaysa tüm üyeleri kontrol edin."))

    if detail.get("chain_warning"):
        findings.append(_finding(
            "ara_sertifika_eksik", "sari", "Ara sertifika (Intermediate) sunucuda eksik",
            detail["chain_warning"] + " Tarayıcılar eksik ara sertifikayı çoğu zaman kendileri indirir, bu "
            "yüzden sayfa açılıyor görünür; Java, mobil uygulamalar, API istemcileri ve bazı cihazlar ise "
            "'unable to find valid certification path' benzeri hata alır.",
            f"Sunucuya Leaf ile birlikte ara sertifikayı da (tam zincir / fullchain) kurun{where}. "
            "Sonra 'Şimdi Doğrula' ile kontrol edin; durum 'Eşleşiyor' olmalı."))

    if detail.get("date_note"):
        findings.append(_finding("tarih_farki", "sari", "Kayıttaki tarih sertifikadakinden farklı",
                                 detail["date_note"],
                                 "Değişiklik Talepleri ekranındaki tarih güncelleme talebini SY ekibi onaylamalı."))
    if detail.get("proposed_add") or detail.get("proposed_remove") or detail.get("chain_sync_superseded"):
        parts = []
        if detail.get("chain_sync_superseded"):
            parts.append("yenileme (devir): " + ", ".join(map(str, detail["chain_sync_superseded"])))
        if detail.get("proposed_add"):
            parts.append("ekleme: " + ", ".join(map(str, detail["proposed_add"])))
        if detail.get("proposed_remove"):
            parts.append("kaldırma: " + ", ".join(map(str, detail["proposed_remove"])))
        findings.append(_finding("talep_acildi", "bilgi", "Canlıdaki zincire göre değişiklik talebi açıldı",
                                 "; ".join(parts),
                                 "Değişiklik Talepleri ekranında SY ekibinin onayını bekler; onaylanınca Jumbo'daki "
                                 "bağlantılar canlıdakiyle aynı olur."))
    if detail.get("superseded_live_seen"):
        findings.append(_finding("canlida_goruldu", "bilgi", "Bekleyen talepteki yeni sertifika canlıda görüldü",
                                 ", ".join(map(str, detail["superseded_live_seen"])),
                                 "Sunucuya kurulduğu doğrulandı; talep güvenle onaylanabilir."))

    dns = detail.get("dns") or {}
    if dns.get("status") == "missing" and status != "unreachable":
        findings.append(_finding("dns_yok", "sari", "DNS kaydı yok", dns.get("note") or ""))
    caa = detail.get("caa") or {}
    if caa.get("status") == "not_allowed":
        findings.append(_finding("caa_izin_yok", "sari", "CAA kaydı sertifikayı veren CA'ya izin vermiyor",
                                 caa.get("note") or "",
                                 "Yenilemeden önce DNS'teki CAA kaydına CA'yı ekletin; yoksa CA yeni sertifika veremez."))
    ocsp = detail.get("ocsp_stapling") or {}
    if ocsp.get("status") == "invalid":
        findings.append(_finding("ocsp_gecersiz", "sari", "Sunucunun OCSP yanıtı geçersiz", ocsp.get("note") or "",
                                 "Sunucudaki OCSP Stapling ayarını kontrol edin ya da kapatın."))
    if detail.get("root_note"):
        findings.append(_finding("root_bilgi", "bilgi", "Root canlıda doğrulanmaz", detail["root_note"]))

    if status == "match" and not any(f["seviye"] in ("kirmizi", "sari") for f in findings):
        findings.insert(0, _finding("eslesiyor", "bilgi", "Sorun yok",
                                    "Sunucudaki sertifika Jumbo'da bu domaine bağlı sertifikayla aynı."))

    return {
        "domain": domain.domain, "domain_id": domain.id, "link": f"/domains?domain={domain.id}",
        "sy_ekip": domain.sy_team.name if domain.sy_team else None,
        "durum": LIVE_LABELS.get(status or "", status) if status else "Hiç kontrol edilmedi",
        "son_kontrol": _d(domain.live_check_at),
        "adres": f"{detail.get('host')}:{detail.get('port')}" if detail.get("host") else None,
        "sunulan_sertifika": ({"cn": detail.get("served_cn"), "valid_to": (detail.get("served_valid_to") or "")[:10]}
                              if detail.get("served_cn") else None),
        "bagli_sertifikalar": [{"id": m.certificate.id, "ad": m.certificate.display_name,
                                "baglanti": "Server" if m.mapping_type == "server" else "Trusted",
                                "tur": m.certificate.cert_type, "valid_to": _d(m.certificate.valid_to),
                                "aktif": m.certificate.is_active,
                                "link": f"/certificates?cert={m.certificate.id}"} for m in bound],
        "guncellenecek_sunucular": servers or None,
        "bulgular": findings,
        "ham_detay": {k: v for k, v in detail.items()
                      if k not in ("dns", "caa", "ocsp_stapling", "multi_ip", "extra_checked_at")},
    }


# ---------------------------------------------------------------- Yenileme etkisi
def renewal_impact(db: Session, cert: Certificate, can_view_domain=lambda d: True) -> dict:
    """Bu sertifika yenilenirse ne etkilenir, kim ne yapmalı. can_view_domain(Domain) False ise
    o domainin ayrıntısı (sunucu, ayarlar) verilmez; yalnız adı ve ekibi görünür."""
    from app.services import team_summary

    ctype = normalize_cert_type(cert.cert_type)
    days = _days(cert.valid_to)
    impact = team_summary.certificate_impact(db, cert)
    successor = db.get(Certificate, cert.superseded_by_id) if cert.superseded_by_id else None

    domains, trusted_teams, server_teams = [], set(), set()
    servers, lb, waf, pinning, action, external = [], [], [], [], [], []
    for m in sorted(cert.domain_mappings, key=lambda m: (m.domain.domain.lower() if m.domain else "")):
        d = m.domain
        if d is None:
            continue
        team = d.sy_team.name if d.sy_team else None
        kind = "Server" if m.mapping_type == "server" else "Trusted"
        (server_teams if kind == "Server" else trusted_teams).add(team or "(ekipsiz)")
        row = {"domain": d.domain, "baglanti": kind, "sy_ekip": team,
               "ug_ekip": d.ug_team_name or (d.ug_team.name if d.ug_team else None),
               "canli_dogrulama": LIVE_LABELS.get(d.live_check_status or "", d.live_check_status),
               "link": f"/domains?domain={d.id}"}
        if can_view_domain(d):
            row.update({"guncellenecek_sunucular": d.servers_to_update or None,
                        "loadbalancer": _yes(d.lb_update), "waf": _yes(d.waf_update),
                        "ssl_pinning": _yes(d.ssl_pinning), "aksiyon_alma": _yes(d.action_required),
                        "ortam_guncelleme": d.env_update or None, "keystore": d.keystore or None,
                        "dis_firma": d.external_company or None,
                        "detay": (richtext.to_plain(d.info) or "")[:300] or None})
            if kind == "Server":
                if d.servers_to_update:
                    servers.append(f"{d.domain}: {d.servers_to_update}")
                if row["loadbalancer"]:
                    lb.append(d.domain)
                if row["waf"]:
                    waf.append(d.domain)
            if row["ssl_pinning"]:
                pinning.append(d.domain)
            if row["aksiyon_alma"]:
                action.append(d.domain)
            if d.external_company:
                external.append(f"{d.domain} ({d.external_company})")
        else:
            row["not"] = "Başka ekibin domaini; ayrıntısı bu kullanıcıya kapalı"
        domains.append(row)

    apps = [{"uygulama": a["app_name"], "iliski": a["relation"], "uzerinden": a["via"], "ekip": a["team"],
             "aktif": a["active"]} for a in impact["applications"]]
    trust_store_apps = [a["uygulama"] for a in apps if a["iliski"] in ("Trust store", "Trusted bağlantı")]

    children, child_domains = [], 0
    if ctype in ("intermediate", "root"):
        for ch in db.query(Certificate).filter(Certificate.parent_id == cert.id,
                                               Certificate.is_active.is_(True)).all():
            n = db.query(CertificateDomainMap).filter(CertificateDomainMap.certificate_id == ch.id).count()
            child_domains += n
            children.append({"ad": ch.display_name, "tur": ch.cert_type, "valid_to": _d(ch.valid_to),
                             "domain_sayisi": n, "link": f"/certificates?cert={ch.id}"})

    pending = (db.query(TransferProposal)
               .filter(TransferProposal.status.in_(("pending", "approved")),
                       (TransferProposal.old_cert_id == cert.id) | (TransferProposal.new_cert_id == cert.id))
               .all())
    talepler = [{"id": p.id, "durum": "SY onayında" if p.status == "pending" else "onaylandı, uygulanacak",
                 "eski": _cert_name(p.old_cert), "yeni": _cert_name(p.new_cert),
                 "domain": p.domain.domain if p.domain else None,
                 "link": f"/proposals?domain={p.domain_id}" if p.domain_id else "/proposals"} for p in pending]

    todo: list[str] = []
    if successor is not None:
        todo.append(f"Yeni sertifika Jumbo'da zaten var: {successor.display_name}"
                    f" (ValidTo {_d(successor.valid_to)}). Kalan adımlar sunucuya kurulum ve doğrulamadır.")
    else:
        todo.append("Yeni sertifikayı CA'dan alın ve SSL Sertifikaları ekranından Jumbo'ya ekleyin. Aynı Subject/SKI "
                    "ile eklenince eski sertifika için değişiklik talebi otomatik açılır.")
    if ctype == "leaf":
        if servers:
            todo.append("Yeni sertifikayı şu sunuculara kurun: " + "; ".join(servers) + ".")
        elif any(r["baglanti"] == "Server" for r in domains):
            todo.append("Server olarak bağlı domainlerin sunucularına yeni sertifikayı kurun (domain kaydında "
                        "'Güncellenecek Sunucular' boş, sunucuyu SY ekibi bilir).")
        if lb:
            todo.append("LoadBalancer'da sertifikayı güncelleyin: " + ", ".join(lb) + ".")
        if waf:
            todo.append("WAF'ta sertifikayı güncelleyin: " + ", ".join(waf) + ".")
        if pinning:
            todo.append("SSL Pinning var: " + ", ".join(pinning) + ". Anahtar değişecekse (yeniden anahtarlama) "
                        "uygulamadaki pin yenileme ÖNCESİNDE güncellenmeli; aynı anahtarla yenileme pin'i bozmaz.")
    else:
        todo.append(f"Bu bir {ctype.capitalize()} sertifika: altındaki {len(children)} aktif sertifika "
                    f"({child_domains} domain bağlantısı) bu zincire dayanır. Yeni {ctype.capitalize()} "
                    "sunuculardaki zincire ve istemcilerin trust store'una eklenmeli.")
    if trusted_teams:
        todo.append("Trusted olarak ekleyen ekipler yeni sertifikayı kendi trust store'larına eklemeli: "
                    + ", ".join(sorted(trusted_teams)) + ".")
    if trust_store_apps:
        todo.append("Trust store'unda bu sertifika olan uygulamalar: " + ", ".join(sorted(set(trust_store_apps))) + ".")
    if external:
        todo.append("Dış firmayı bilgilendirin: " + ", ".join(external) + ".")
    if action:
        todo.append("'Aksiyon Alma' işaretli domainler, yenilemede ek iş gerektiriyor: " + ", ".join(action)
                    + " (ayrıntı domain detayındaki 'Detay' alanında).")
    if talepler:
        todo.append(f"Açık {len(talepler)} değişiklik talebi var; kurulumdan sonra SY ekibi onaylamalı.")
    todo.append("Kurulumdan sonra domainlerde 'Şimdi Doğrula' ile kontrol edin; durum 'Eşleşiyor' olunca yenileme "
                "tamamdır. Değişiklik talebindeki yeni sertifika canlıda görülürse talepte işaretlenir.")

    return {
        "sertifika": {"id": cert.id, "ad": cert.display_name, "tur": cert.cert_type, "issuer": cert.issuer,
                      "valid_to": _d(cert.valid_to), "kalan_gun": days, "ortam": cert.environment,
                      "aktif": cert.is_active, "link": f"/certificates?cert={cert.id}"},
        "yeni_sertifika": ({"ad": successor.display_name, "valid_to": _d(successor.valid_to),
                            "link": f"/certificates?cert={successor.id}"} if successor else None),
        "ozet": {"domain_sayisi": len(domains),
                 "server_domain": sum(1 for r in domains if r["baglanti"] == "Server"),
                 "trusted_domain": sum(1 for r in domains if r["baglanti"] == "Trusted"),
                 "uygulama_sayisi": len({a["uygulama"] for a in apps}),
                 "server_ekipleri": sorted(server_teams), "trusted_ekleyen_ekipler": sorted(trusted_teams),
                 "ssl_pinning_var": bool(pinning), "alt_sertifika": len(children)},
        "domainler": domains[:60],
        "uygulamalar": apps[:60],
        "alt_sertifikalar": children[:40],
        "acik_talepler": talepler,
        "uyari_maili_alicilari": [r["label"] for r in impact["recipients"]],
        "yapilacaklar": todo,
    }


# ---------------------------------------------------------------- Zincir Kontrolü (yönetici)
def chain_findings(db: Session, cert: Certificate) -> dict:
    from app.services import chain_repair
    found = [f for f in chain_repair.check(db) if f["certificate_id"] == cert.id]
    parent = db.get(Certificate, cert.parent_id) if cert.parent_id else None
    return {
        "sertifika": {"id": cert.id, "ad": cert.display_name, "tur": cert.cert_type, "subject": cert.subject,
                      "issuer": cert.issuer, "ski": cert.subject_key_identifier,
                      "aki": cert.authority_key_identifier, "ust_sertifika": _cert_name(parent),
                      "link": f"/certificates?cert={cert.id}"},
        "farklar": [{"alan": chain_repair.KIND_LABEL.get(f["kind"], f["kind"]), "kayitta": f["current"],
                     "pem_e_gore": f["expected"]} for f in found],
        "aciklama": ("Zincir Kontrolü kayıttaki tür, üst sertifika, SKI ve AKI değerlerini sertifikanın kendi "
                     "PEM'inden hesaplananla karşılaştırır. Fark genelde eski kayıtlarda elle girilen ya da "
                     "üst sertifika sonradan eklendiği için güncellenmemiş değerden kaynaklanır. 'Düzelt' "
                     "kayıttaki değeri PEM'e göre günceller ve Audit Log'a yazar; sertifikanın kendisi değişmez."),
    }
