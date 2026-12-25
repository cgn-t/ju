"""Kategori bazlı ayarların okunması/yazılması. Hassas alanlar Fernet ile şifrelenir."""

import json
import logging

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import AppSetting

logger = logging.getLogger(__name__)

# Kategori bazında şifrelenecek alan adları
SENSITIVE_KEYS = {
    "ldap.bind_password",
    "smtp.password",
    "vault.token",
    "vault.secret_id",
    # Bildirim kanalları: Incoming Webhook URL'leri taşıyıcı-sır niteliğindedir (bilen POST atabilir).
    "slack.webhook_url",
    "teams.webhook_url",
    "webhook.auth_header",
    "servicenow.password",   # ServiceNow entegrasyon kullanıcısının şifresi
    "zoom.token",            # Zoom Incoming Webhook doğrulama token'ı (bearer-sır)
    "jabber.password",       # XMPP gönderen JID'inin şifresi
    "jira.api_token",        # Jira API token / PAT / şifre (Basic ya da Bearer)
    "jenkins.api_token",     # Jenkins API token ya da şifre (Basic auth)
    "ai.api_key",            # Kurum içi AI servisinin API anahtarı
    "ai.wiki_token",         # Kullanım Kılavuzu'nun okunduğu kurum wiki'sinin token'ı / şifresi
    "oracle.password",       # Veri çekilen Oracle veritabanı kullanıcısının şifresi (v3.9.47)
}

DEFAULTS: dict[str, dict] = {
    "ldap": {
        "enabled": False,
        "server": "",
        "port": 636,
        "use_ssl": True,             # LDAPS (doğrudan TLS, 636)
        "start_tls": False,          # StartTLS ile düz bağlantıyı (389) TLS'e yükselt (legacy)
        "skip_cert_verify": False,   # sunucu sertifikasını doğrulama (YALNIZ dev)
        "ca_cert": "",               # dahili CA PEM demeti (boşsa sistem kökleri)
        "base_dn": "",
        "bind_dn": "",
        "bind_password": "",
        "user_filter": "(sAMAccountName={username})",
        "user_attr": "sAMAccountName",   # giriş adını tutan attribute
        "email_attr": "mail",            # e-posta attribute'u
        "display_attr": "displayName",   # görünen ad attribute'u
        "group_base": "",                # memberOf yoksa grupların aranacağı taban
        "group_filter": "",              # ör. (member={user_dn})
        "group_role_map": {},  # {"CN=JUMBO-Admins,...": "admin"}
        "team_group_ou": "ScrumGroup",   # ekip gruplarının OU'su: CN=SY-BBB,OU=ScrumGroup,... → "SY-BBB"
        "default_role": "viewer",
    },
    "smtp": {
        "enabled": False,
        "host": "",
        "port": 25,
        "use_tls": False,   # STARTTLS (genelde 25/587): düz bağlanıp şifreye geçer
        # Doğrudan TLS / SMTPS (genelde 465): bağlantı baştan şifreli kurulur. Açıksa use_tls
        # yok sayılır (ikisi birlikte olmaz — UI tek seçim olarak sunar).
        "use_ssl": False,
        "username": "",
        "password": "",
        "from_address": "jumbo@localhost",
        "expiry_warning_days": 30,
        # Günlük 08:00 otomatik tarama AÇIK mı? Kapalıyken zamanlanmış job mail ATMAZ; ancak
        # dış API tetikleri (/notifications/expiry-run) yine de çalışır (istendiğinde gönderir).
        "auto_expiry_enabled": True,
        # Günlük SÜRESİ GEÇMİŞ hatırlatması AÇIK mı? Süresi dolmuş ama JUMBO'da hâlâ AKTİF olan
        # sertifikaların paydaşlarına (süre uyarısıyla aynı alıcılar/şablon) her sabah 08:00'de
        # "yenisini devirle bağlayın ya da pasife alın" maili gider. Tekrar-önleme aynen geçerli.
        # Dış API (/notifications/expired-run) bu bayraktan bağımsız her zaman çalışır.
        "auto_expired_enabled": True,
        # Tekrar-önleme (dedup) AÇIK mı? Açıkken aynı sertifikaya son `resend_interval_hours`
        # saat içinde zaten mail gittiyse zamanlanmış tarama TEKRAR göndermez. Kapatılırsa her
        # tarama gönderir (günlük cron doğal olarak günde bir çalışır). Dış API/force zaten muaf.
        "resend_dedup_enabled": True,
        # Tekrar aralığı: uyarı penceresine giren sertifika için mailin kaç SAATTE bir yeniden
        # gönderileceği. Varsayılan 3 saat. resend_dedup_enabled=false ise bu değer yok sayılır.
        # Dış API tetikleri (force) bu frenden ETKİLENMEZ.
        "resend_interval_hours": 3,
        # Yedek/varsayılan adres: birincil gönderim SMTP hatası verirse ikinci deneme buraya
        # yapılır (virgülle çoklu olabilir). Boşsa yedek deneme yok.
        "fallback_address": "",
        # Süre-uyarı maillerinin EN ALTINA eklenecek doküman/rehber bağlantıları. Her satır bir
        # link/metin; http(s) ile başlayanlar tıklanabilir yapılır.
        "doc_links": "",
        # --- SMTP gönderim kuyruğu (provider gönderim limiti için) ---
        # Açıksa mailler doğrudan gönderilmez; mail_queue tablosuna yazılır ve 'mail-queue-drain'
        # job'ı her queue_interval_minutes'te en fazla queue_batch_size mail gönderir.
        "queue_enabled": False,
        "queue_batch_size": 50,        # boşaltma turu başına azami mail
        "queue_interval_minutes": 5,   # boşaltma sıklığı (dakika, >=1)
        # Dış otomasyonun (cron/zamanlayıcı) süre-uyarısı taramasını tetikleme anahtarı:
        # POST /api/notifications/expiry-run + "X-API-Key: <bu değer>". BOŞSA dış tetikleme
        # KAPALI (yalnız admin JWT çalışır). Düşük yetkili: yalnız bildirim gönderimini başlatır,
        # veri okuyamaz/değiştiremez. Aynı anahtar /notifications/proposal-run için de geçerlidir.
        "trigger_api_key": "",
        # --- Devir-onayı hatırlatması (onay kuyruğunda BEKLEYEN öneriler için) ---
        # Açıksa her gün proposal_reminder_hour'da, bekleyen değişiklik talebi olan SY ekiplerine
        # (ekip başına TEK mail, tüm bekleyen önerileri listeler) hatırlatma gönderilir. Kapalıysa
        # zamanlanmış gönderim yok; ama dış API tetiği (POST /notifications/proposal-run) yine çalışır.
        "auto_proposal_reminder_enabled": False,
        "proposal_reminder_hour": 9,   # 0-23 (zamanlanmış hatırlatma saati)
        # --- Takip edilemeyen domain bilgilendirmesi (v3.9.44) ---
        # Aktif Server/Trusted sertifikası ve Manuel Bitiş Tarihi OLMAYAN domainler için SY ekibine
        # (ekip başına tek mail) bilgilendirme. Açıksa HER GÜN untracked_domain_hour:30'da gönderilir;
        # kapalıysa yalnız 'Şimdi Gönder' / dış API (POST /notifications/untracked-run) ile.
        "auto_untracked_domain_enabled": False,
        "untracked_domain_hour": 9,
    },
    "vault": {
        "enabled": False,
        "address": "",
        "auth_method": "token",  # token|approle
        "token": "",
        "role_id": "",
        "secret_id": "",
        "pki_mount": "pki",
        "kv_mount": "secret",   # KV v2 secret store (dev Vault'ta secret/ hazır gelir)
        "kv_prefix": "certs",   # sertifikaların tutulduğu KV yol öneki
    },
    "general": {
        "expiring_soon_days": 30,
        "dashboard_cert_count": 20,
    },
    "access": {
        # Uyum/Değişiklik Talebi/Keşif/Dağıtım sayfa görünürlüğü. Varsayılan hepsi KAPALI = yalnız
        # admin + allviewer görür (bkz. security.page_visible). Açılırsa herkes (viewer dahil)
        # görüntüleyebilir. Değişiklik Talebi'nde SY ekip üyeleri bu ayardan BAĞIMSIZ kendi bekleyen
        # tekliflerini her zaman görür/onaylar (require_team_or_admin hiç değişmez).
        "policy_all_roles": False,
        "proposals_all_roles": False,
        "discovery_all_roles": False,
        "deployments_all_roles": False,
    },
    "discovery": {
        "enabled": False,             # gece cron taramasını aç/kapa (varsayılan KAPALI)
        "default_ports": "443,8443,9443",  # hedefte port belirtilmezse taranacak portlar
        "concurrency": 32,            # eşzamanlı TLS handshake sayısı
        "timeout_seconds": 6,         # her endpoint için bağlantı zaman aşımı
        "max_hosts": 4096,            # bir taramada üretilecek azami (host×port) hedef sayısı
        "schedule_hour": 3,           # gece cron saati (0-23)
        # Taramayı dışarıdan tetikleme anahtarı (POST /api/discovery/scan + X-API-Key).
        # BOŞ = dış tetik kapalı (yalnız admin).
        "trigger_api_key": "",
    },
    "ct": {
        # Certificate Transparency (crt.sh) izleme. DIŞ İNTERNET erişimi gerekir → varsayılan KAPALI;
        # kapalı ağda opsiyonel forward proxy ile erişilir, erişilemezse tarama hatayı kaydedip geçer.
        "enabled": False,             # gece cron CT taramasını aç/kapa (varsayılan KAPALI)
        "proxy_url": "",              # crt.sh'e ulaşmak için opsiyonel forward proxy (http://host:port)
        "timeout_seconds": 15,        # crt.sh isteği zaman aşımı (sn)
        "concurrency": 4,             # domain başına eşzamanlı sertifika indirmesi (crt.sh nazik)
        "schedule_hour": 4,           # gece cron saati (0-23)
        "max_domains": 0,             # taranacak azami envanter domaini (0 = hepsi)
        "max_entries_per_domain": 100,  # domain başına işlenecek azami CT girişi
        "match_wildcards": True,      # '*.x.com' envanter domaini için 'x.com' tabanını sorgula
        # Taramayı dışarıdan tetikleme anahtarı (POST /api/discovery/ct-scan + X-API-Key).
        # BOŞ = dış tetik kapalı (yalnız admin).
        "trigger_api_key": "",
    },
    "policy": {
        # Sertifika uyum politikası. TAMAMEN YEREL (dış erişim yok) → varsayılan AÇIK; ihlaller
        # envanter üstünde okuma-anında hesaplanır. CA allowlist kullanıcı doldurana dek zorlanmaz.
        "enabled": True,              # uyum değerlendirmesi açık mı
        "enforce_ca_allowlist": False,  # issuer allowlist dışıysa ihlal say (liste boşken kapalı tut)
        "ca_allowlist": [],           # izinli issuer parçaları (CN/issuer alt-dizesi, büyük/küçük duyarsız)
        "min_rsa_bits": 2048,         # bundan küçük RSA anahtarı zayıf sayılır
        "min_ec_bits": 256,           # bundan küçük EC eğrisi zayıf sayılır
        "banned_sig_hashes": ["sha1", "md5"],  # yasak imza özet algoritmaları
        "max_validity_days": 398,     # bundan uzun ömür ihlal (0 = kapalı)
        "check_discovered": False,    # keşif bulgularını da değerlendir (şimdilik yalnız envanter)
    },
    "live_check": {
        # Canlı doğrulama: domainlerin TLS'te sunduğu zinciri günlük kontrol eder (drift) ve
        # aynı taramada zinciri envanterle senkronize eder (root/intermediate rotasyonu dahil
        # devir tespiti). TAMAMEN YEREL (dış erişim yok) → varsayılan AÇIK (bugüne kadarki
        # davranışla aynı); manuel tetik (/domains/{id}/live-check, import-chain) bu
        # ayardan bağımsız her zaman çalışır.
        "enabled": True,              # gece cron canlı doğrulamasını aç/kapa
        "schedule_hour": 7,           # gece cron saati (0-23)
        # Toplu taramayı dışarıdan tetikleme anahtarı (POST /api/domains/live-check-run,
        # başlık X-API-Key). BOŞ = dış tetikleme kapalı (yalnız admin). Bildirim anahtarından AYRI.
        "trigger_api_key": "",
    },
    "revocation": {
        # İptal (OCSP/CRL) denetimi. DIŞ ERİŞİM gerekir → varsayılan KAPALI; iç/özel CA'lar çoğu
        # zaman public OCSP sunmaz → çok sayıda kesin olmayan sonuç normaldir. Sertifikayı asla pasife almaz.
        "enabled": False,             # iptal denetimini aç/kapa (varsayılan KAPALI; iptal maili de buna bağlı)
        # Açıkken gece cron'u çalışır. Çoklu pod/cluster'da kapatılıp toplu denetim dışarıdan
        # (POST /api/certificates/revocation-run + X-API-Key) tetiklenebilir.
        "auto_enabled": True,
        # Toplu denetimi dışarıdan tetikleme anahtarı (X-API-Key). BOŞ = dış tetik kapalı (yalnız admin).
        "trigger_api_key": "",
        "proxy_url": "",              # OCSP/CRL uçlarına ulaşmak için opsiyonel forward proxy
        "timeout_seconds": 10,        # OCSP/CRL isteği zaman aşımı (sn)
        "method": "ocsp_then_crl",    # ocsp | crl | ocsp_then_crl
        "schedule_hour": 5,           # gece cron saati (0-23)
        "check_active_only": True,    # yalnız aktif sertifikaları denetle
    },
    # --- Bildirim kanalları (e-posta DIŞI). Süre uyarıları e-postaya EK olarak bu kanallara da
    #     yayınlanır. Dış SaaS (Slack/Teams) kapalı ağda erişilemeyebilir → opsiyonel proxy + graceful.
    "slack": {
        "enabled": False,
        "webhook_url": "",            # Slack Incoming Webhook URL (gizli — Fernet ile şifrelenir)
        "proxy_url": "",              # kapalı ağda Slack'e ulaşmak için opsiyonel forward proxy
        "timeout_seconds": 10,
    },
    "teams": {
        "enabled": False,
        "webhook_url": "",            # Microsoft Teams Incoming Webhook URL (gizli)
        "proxy_url": "",
        "timeout_seconds": 10,
    },
    "webhook": {
        "enabled": False,
        "url": "",                    # generic hedef URL (ServiceNow-dışı entegrasyonlar)
        "auth_header": "",            # "Başlık: değer" (gizli) — ör. "Authorization: Bearer xxx"
        "proxy_url": "",
        "timeout_seconds": 10,
    },
    "servicenow": {
        "enabled": False,
        "instance_url": "",           # ör. https://firma.service-now.com
        "username": "",               # entegrasyon kullanıcısı
        "password": "",               # şifre (gizli — Fernet ile şifrelenir)
        "proxy_url": "",              # bulut örneğe kapalı ağdan ulaşmak için opsiyonel proxy
        "timeout_seconds": 10,
    },
    "jira": {
        # Jira'da issue (talep/görev) açar. Telekomda genelde on-prem (Data Center) + PAT/Bearer.
        "enabled": False,
        "base_url": "",               # Cloud: https://firma.atlassian.net · DC: https://jira.firma.local
        "auth_mode": "basic",         # basic (kullanıcı+token) | bearer (Data Center PAT)
        "username": "",               # Cloud: hesap e-postası · DC-basic: kullanıcı · bearer'da boş
        "api_token": "",              # Cloud API token · DC PAT · veya şifre (gizli)
        "project_key": "",            # ör. OPS — issue'nun açılacağı proje
        "issue_type": "Task",         # ör. Task | Incident | Service Request
        "proxy_url": "",
        "timeout_seconds": 10,
    },
    "zoom": {
        "enabled": False,
        "webhook_url": "",            # Zoom 'Incoming Webhook' uygulamasının Endpoint URL'i
        "token": "",                  # doğrulama token'ı (gizli — Authorization başlığı)
        "proxy_url": "",
        "timeout_seconds": 10,
    },
    "jabber": {
        # Jabber/XMPP (on-prem: ejabberd / Openfire / Cisco Jabber). İÇ AĞ → proxy yok.
        "enabled": False,
        "host": "",                   # XMPP sunucu host (boşsa JID alanından DNS SRV çözülür)
        "port": 5222,
        "jid": "",                    # gönderen JID (ör. jumbo@firma.local)
        "password": "",               # JID şifresi (gizli — Fernet ile şifrelenir)
        "target": "",                 # hedef JID ya da MUC oda JID'i (ör. noc@conference.firma.local)
        "is_muc": False,              # hedef bir MUC (grup) odası mı
        "skip_cert_verify": False,    # sunucu TLS sertifikasını doğrulama (YALNIZ dev)
        "timeout_seconds": 10,
    },
    "jenkins": {
        # JUMBO Jenkins JOB'larını tetikler (genel — herhangi bir job + parametre). NetScaler cert
        # deploy bunun bir kullanımıdır: 'netscaler_job' CERTKEY (domain başına) + VAULT_PATH ile
        # tetiklenir. Custody yok — anahtar Vault→Jenkins→NITRO; JUMBO görmez.
        "enabled": False,
        "base_url": "",               # ör. http://jumbo-jenkins:8080
        "username": "",               # Jenkins kullanıcısı
        "api_token": "",              # API token ya da şifre (gizli — Basic auth)
        "skip_cert_verify": False,    # https ise sunucu TLS sertifikasını doğrulama (YALNIZ dev)
        "netscaler_job": "netscaler-deploy",   # sertifika 'Dağıt' butonunun tetiklediği job
        # Job listesinin (GET /jenkins/jobs) taranacağı kök klasör (Jenkins Folder eklentisi).
        # Boşsa Jenkins kökünden taranır. İçindeki alt klasörler OTOMATİK (özyinelemeli) taranır —
        # yeni bir alt klasör açıldığında bu ayarı değiştirmeye gerek YOK.
        "jobs_folder": "",
        "proxy_url": "",
        "timeout_seconds": 15,
    },
    "ai": {
        # Kurum içi AI servisi (OpenAI uyumlu /chat/completions). Varsayılan KAPALI. Açıkken her
        # sayfada AI simgesi görünür; AI Jumbo verisini yalnız OKUR (bkz. full_access).
        "enabled": False,
        "assistant_name": "Jumbo AI",  # simgede ve sohbet başlığında görünen ad
        "api_url": "",                # ör. https://ai.firma.local/v1 (ya da tam …/chat/completions)
        "auth_mode": "bearer",        # bearer (Authorization: Bearer) | api-key (api-key başlığı)
        "api_key": "",                # API anahtarı (gizli — Fernet ile şifrelenir)
        "url_as_is": False,           # adres olduğu gibi kullanılır (sonuna /chat/completions eklenmez)
        "extra_headers": "",          # ek HTTP başlıkları, satır başına "ad: değer" (ör. x-cluster: test-v2)
        "model": "",                  # servisteki model adı
        "use_tools": True,            # AI Jumbo verisini okuyabilsin (servis tool calling desteklemeli)
        # Açık: herkes AI üzerinden tüm uygulama verisini sorabilir (kişisel bilgiler, şifreler ve
        # ayarlar hariç). Kapalı: AI yalnız soranın ekranda görebildiği kayıtları okur.
        "full_access": True,
        "daily_limit": 100,           # kullanıcı başına günlük soru sınırı (0 = sınırsız)
        # Öğrenme (v3.9.51): 👍/👎 geri bildirimden öğrenilen yollar ve yönetici onaylı düzeltmeler
        # benzer sorularda AI'a eklenir (bkz. ai_learning.py). Kayıtlar app_settings'te ai_learned.items.
        "learn_enabled": True,
        "extra_instructions": "",     # AI'a her soruda verilecek ek talimat (banka kuralları vb.)
        # Sohbet panelindeki hazır sorular (admin Ayarlar'dan ekler/çıkarır; sıra korunur)
        "suggestions": [
            "Önümüzdeki 30 günde süresi dolacak sertifikalar hangileri?",
            "Onay bekleyen değişiklik talepleri neler?",
            "Süresi dolmuş domainleri listele",
        ],
        # Kullanım Kılavuzu kurumun kendi wiki'sinde (Confluence ya da Azure DevOps/TFS) yazılır; AI
        # "nasıl yapılır" sorularını oradan cevaplar, sol menüdeki Kullanım Kılavuzu bu linki açar
        # (bkz. app/services/wiki.py).
        "wiki_url": "",               # kılavuzun ana sayfasının linki (altındaki sayfalar da okunur)
        "wiki_auth_mode": "bearer",   # bearer (Data Center PAT) | basic (kullanıcı + token); Azure DevOps'ta hep basic
        "wiki_username": "",          # basic'te kullanıcı adı (Cloud'da hesap e-postası)
        "wiki_token": "",             # token ya da şifre (gizli — Fernet ile şifrelenir)
        "wiki_refresh_minutes": 15,   # wiki'deki değişiklik en geç bu sürede AI'a yansır
        "proxy_url": "",
        "skip_cert_verify": False,    # https sertifikasını doğrulama (YALNIZ dev) — AI servisi ve wiki
        "timeout_seconds": 60,
    },
    "oracle": {
        # Veri çekilecek Oracle veritabanı (v3.9.47). Veritabanı Değişiklikleri sayfasının "Oracle"
        # sekmesinden yalnız OKUMA sorgusu (SELECT / WITH) çalıştırılır. Boş alanlar ORACLE_* ortam
        # değişkenlerinden tamamlanır (bkz. config.py). python-oracledb "thin" mod: Instant Client gerekmez.
        "host": "",
        "port": 1521,
        "service_name": "",           # ör. ORCLPDB1 (SID değil, servis adı)
        "user": "",
        "password": "",               # gizli — Fernet ile şifrelenir, ekrana geri gelmez
        # İsteğe bağlı: tam bağlantı tanımı (TNS tanımı ya da host:port/servis). Doluysa
        # host/port/servis yerine bu kullanılır.
        "dsn": "",
        "timeout_seconds": 30,        # bağlanma ve sorgu süresi sınırı
    },
    "naming": {
        # Sertifika Standart Adı (v3.9.39): CA_Tür_alanadı_yyyymmdd[_prod|_test].
        # CA kısaltması Issuer'dan bulunur: liste SIRAYLA denenir, Issuer metninde "match" geçen
        # ilk satırın "abbr" değeri kullanılır (büyük/küçük harf duyarsız). Bulunamazsa unknown_abbr.
        "ca_abbreviations": [
            {"match": "DigiCert", "abbr": "Dgcrt"},
            {"match": "Sectigo", "abbr": "Sctg"},
            {"match": "Comodo", "abbr": "Sctg"},
            {"match": "GlobalSign", "abbr": "Glbsgn"},
            {"match": "Let's Encrypt", "abbr": "LE"},
            {"match": "Entrust", "abbr": "Entrst"},
            {"match": "GoDaddy", "abbr": "Gdddy"},
            {"match": "Starfield", "abbr": "Gdddy"},
            {"match": "Google Trust Services", "abbr": "Gts"},
            {"match": "Amazon", "abbr": "Amzn"},
            {"match": "Microsoft", "abbr": "Msft"},
            {"match": "ZeroSSL", "abbr": "Zrssl"},
            {"match": "Buypass", "abbr": "Bypss"},
            {"match": "E-Tugra", "abbr": "Etugra"},
            {"match": "TURKTRUST", "abbr": "Trktrst"},
            {"match": "Kamu SM", "abbr": "KamuSM"},
        ],
        "unknown_abbr": "Diger",      # listede olmayan CA
        "self_signed_abbr": "Self",   # kendinden imzalı sunucu sertifikası
        "env_suffix": True,           # ortam adın başında: prod_ / test_ (v3.9.42; ortam boşsa yok)
    },
}


def _fernet() -> Fernet | None:
    key = get_settings().fernet_key
    return Fernet(key.encode()) if key else None


def get_category(db: Session, category: str, mask_secrets: bool = True) -> dict:
    result = dict(DEFAULTS.get(category, {}))
    rows = db.query(AppSetting).filter(AppSetting.category == category).all()
    f = _fernet()
    for row in rows:
        field = row.key.split(".", 1)[1]
        raw = row.value
        sensitive = row.key in SENSITIVE_KEYS
        if sensitive and mask_secrets and raw:
            result[field] = "********"
            continue
        if row.is_encrypted and raw:
            if f:
                try:
                    raw = f.decrypt(raw.encode()).decode()
                except InvalidToken:
                    # Değer başka bir FERNET_KEY ile şifrelenmiş (ör. yeni kurulumda anahtar değişti)
                    logger.warning("'%s' çözülemedi: FERNET_KEY, değer kaydedilirken kullanılan "
                                   "anahtarla aynı değil — değer boş kabul edildi.", row.key)
                    raw = ""
            else:
                logger.warning("'%s' şifreli saklanıyor ama FERNET_KEY tanımlı değil — değer boş "
                               "kabul edildi.", row.key)
                raw = ""
        result[field] = json.loads(raw) if raw else raw
    if category == "smtp" and not mask_secrets:
        # Regresyon test mail kutusu (v3.9.29, yalnız REGRESSION_TOOLS=1): açıkken mailler dışarı
        # gitmez, Test Hazırlığı sekmesinde toplanır. Gönderim yolu bu işareti görür.
        from app.services import regression_lab
        result = regression_lab.apply_mail_capture(db, result)
    return result


def secret_state(db: Session, key: str) -> str:
    """Hassas bir ayarın okunabilirlik durumu (değeri döndürmez):
      "missing"       → hiç kaydedilmemiş ya da boş
      "no_key"        → şifreli kayıtlı ama FERNET_KEY tanımlı değil
      "undecryptable" → şifreli kayıtlı ama mevcut FERNET_KEY ile çözülemiyor (anahtar farklı)
      "ok"            → okunabiliyor"""
    row = db.get(AppSetting, key)
    if row is None or not row.value:
        return "missing"
    if not row.is_encrypted:
        return "ok" if json.loads(row.value) else "missing"
    f = _fernet()
    if not f:
        return "no_key"
    try:
        f.decrypt(row.value.encode())
    except InvalidToken:
        return "undecryptable"
    return "ok"


def save_category(db: Session, category: str, values: dict) -> None:
    f = _fernet()
    for field, value in values.items():
        key = f"{category}.{field}"
        sensitive = key in SENSITIVE_KEYS
        if sensitive and value == "********":
            continue  # maskelenmiş değer geri gönderildi, dokunma
        # GÜVENLİK (CWE-312 fail-closed): FERNET_KEY yoksa hassas değeri DÜZ METİN saklama. Aksi halde
        # get_category maskelese de (********) değer prod DB'sinde açık dururdu. Şifrelenemiyorsa hiç yazma.
        if sensitive and value and not f:
            logger.warning("FERNET_KEY tanımlı değil — '%s' hassas ayarı şifrelenemediği için "
                           "KAYDEDİLMEDİ (düz metin saklanmaz).", key)
            continue
        serialized = json.dumps(value)
        if sensitive and f and value:
            serialized = f.encrypt(json.dumps(value).encode()).decode()
        row = db.get(AppSetting, key)
        if row is None:
            row = AppSetting(key=key, category=category)
            db.add(row)
        row.value = serialized
        row.is_encrypted = bool(sensitive and f and value)
    db.commit()
