import json
from datetime import datetime, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, PlainSerializer, computed_field, field_validator

from app.core.certtype import normalize_cert_type
from app.core.emails import normalize_email_list

_ISTANBUL = ZoneInfo("Europe/Istanbul")


def _as_istanbul(dt: datetime | None) -> datetime | None:
    """Loglama/işlem zaman damgaları: DB'de naive-UTC saklanır (bkz. timeutil.utcnow),
    yalnız API ÇIKTISINDA İstanbul saatine çevrilir — iç hesaplamalar/karşılaştırmalar
    (örn. duration_seconds) ETKİLENMEZ, ham değer hâlâ naive-UTC'dir. Sertifika tarihleri
    (valid_from/valid_to vb.) bu tipi KULLANMAZ, dokunulmaz."""
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc).astimezone(_ISTANBUL)


IstanbulDateTime = Annotated[datetime, PlainSerializer(_as_istanbul, when_used="json")]


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---- Auth ----
class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(max_length=128)
    new_password: str = Field(max_length=128)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    username: str
    role: str
    full_name: str | None = None
    email: str | None = None
    photo: str | None = None          # LDAP: AD fotoğrafı (data URL), sol menüde
    team_groups: list[str] = []       # LDAP: ekip grupları (ör. SY-BBB), sol menüde adın altında


class UserOut(ORMModel):
    id: int
    username: str
    email: str | None
    full_name: str | None
    role: str                        # TEK KAYNAK: users.role kolonu (bkz. security.effective_role)
    auth_source: str
    is_active: bool
    last_login: IstanbulDateTime | None
    created_at: IstanbulDateTime | None = None
    sy_team_ids: list[int] = []      # üye olduğu SY ekiplerinin id'leri
    sy_team_names: list[str] = []
    team_ids: list[int] = []         # üye olduğu TÜM takımların (SY/ADMIN/VIEWER/UG) id'leri
    team_names: list[str] = []
    # Uyum/Değişiklik Talebi/Keşif/Dağıtım sayfa görünürlüğü — yalnız /auth/me doldurur
    # (bkz. security.page_visible). {"policy":bool,"proposals":bool,"discovery":bool,"deployments":bool}
    page_access: dict[str, bool] = {}
    # Üst navigasyon linki görünürlüğü — page_access'ten FARKI: SY üyeliği carve-out'u yok
    # (bkz. security.nav_visible). Route erişimi/onay iş akışı page_access ile değişmez.
    nav_page_access: dict[str, bool] = {}
    # Yalnız /auth/me doldurur: Jumbo'nun yerel şifresi var mı (şifre değiştir menüsü yalnız buna açılır)
    local_account: bool = False
    # Yalnız /auth/me doldurur: ortam/şema durumuna bağlı özellikler.
    # db_console: Veritabanı Değişiklikleri sayfası (admin + DB_CONSOLE=1);
    # standard_name: StandardName kolonu veritabanında var (v3.9.39 betiği çalıştırıldı).
    features: dict[str, bool] = {}


# Doğrudan atanabilen roller: admin(global tam), editor(takım-kapsamlı düzenle), viewer(takım-kapsamlı
# salt-okur), allviewer(global salt-okur), none(yetkisiz — yetkiyi geri almak için). editor/viewer için
# ayrıca SY takım üyeliği (kapsam) gerekir.
UserRole = Literal["admin", "editor", "viewer", "allviewer", "none"]


class UserCreate(BaseModel):
    username: str = Field(max_length=100)
    password: str | None = Field(default=None, max_length=128)  # SHA-256'da 72-bayt limiti yok (düz metin giriş)
    email: str | None = Field(default=None, max_length=255)
    full_name: str | None = Field(default=None, max_length=255)
    auth_source: Literal["local", "ldap"] = "local"
    role: UserRole | None = None  # verilmezse 'none' → yetkisiz (admin sonra rol atar)


class UserUpdate(BaseModel):
    password: str | None = Field(default=None, max_length=128)  # SHA-256'da 72-bayt limiti yok
    email: str | None = Field(default=None, max_length=255)
    full_name: str | None = Field(default=None, max_length=255)
    is_active: bool | None = None
    role: UserRole | None = None  # None = role'e dokunma; admin kullanıcının rolünü buradan değiştirir


# ---- Teams ----
class TeamOut(ORMModel):
    id: int
    name: str
    type: str
    email: str | None
    # Yalnız GET /teams doldurur (liste ekranı: üye/sahiplik sayıları)
    member_count: int = 0
    domain_count: int = 0
    app_count: int = 0


def _team_email(v: str | None) -> str | None:
    """Bildirim adresleri: ',' ve ';' ayırıcı kabul edilir, her adres doğrulanır ve 'a@x, b@y'
    biçiminde saklanır (bkz. core.emails — gönderim tarafıyla aynı ayrıştırma)."""
    return normalize_email_list(v)


class TeamCreate(BaseModel):
    name: str = Field(max_length=255)
    # ADMIN/VIEWER singleton'ları startup'ta seed edilir; API'den yalnız SY/UG üretilir (bkz. users.create_team).
    type: str = Field(pattern="^(SY|UG|ADMIN|VIEWER)$")
    email: str | None = Field(default=None, max_length=255)

    _email = field_validator("email")(lambda cls, v: _team_email(v))


class TeamUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    email: str | None = Field(default=None, max_length=255)

    _email = field_validator("email")(lambda cls, v: _team_email(v))


# ---- Certificates ----
class CertificateBase(BaseModel):
    name: str = Field(max_length=255)
    serial_number: str | None = Field(default=None, max_length=100)
    issuer: str | None = Field(default=None, max_length=500)
    subject: str | None = Field(default=None, max_length=500)
    subject_key_identifier: str | None = Field(default=None, max_length=100)
    authority_key_identifier: str | None = Field(default=None, max_length=100)
    cert_type: Literal["root", "intermediate", "leaf"] = "leaf"
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    pem_certificate: str | None = None
    extended_key_usage: str | None = Field(default=None, max_length=255)
    san: str | None = None
    fingerprint_sha256: str | None = Field(default=None, max_length=100)
    parent_id: int | None = None
    is_active: bool = True
    is_internal: bool = False
    environment: Literal["prod", "test"] | None = None
    purchased_by: str | None = Field(default=None, max_length=255)
    creator: str | None = Field(default=None, max_length=255)
    notes: str | None = None

    @field_validator("cert_type", mode="before")
    @classmethod
    def _normalize_cert_type(cls, v):
        """Prod/legacy CertType normalize edilmemiş olabilir ("Intermediate", " LEAF ", "ROOT",
        NULL). cert_type strict Literal olduğundan böyle değerler model_validate'te 500 verirdi —
        merkezi normalize_cert_type ile kanonik forma indirilir (bkz. app.core.certtype)."""
        return normalize_cert_type(v)


class CertificateCreate(CertificateBase):
    # Standart Ad (v3.9.39): boşsa Jumbo kurala göre doldurur; kolon yoksa yok sayılır.
    standard_name: str | None = Field(default=None, max_length=255)


class CertificateUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    parent_id: int | None = None
    is_active: bool | None = None
    is_internal: bool | None = None
    environment: Literal["prod", "test"] | None = None
    purchased_by: str | None = Field(default=None, max_length=255)
    creator: str | None = Field(default=None, max_length=255)
    notes: str | None = None
    cert_type: Literal["root", "intermediate", "leaf"] | None = None
    # Standart Ad: admin ya da sertifikanın sahibi ekibin editörü (sahipsiz sertifikada yalnız admin)
    standard_name: str | None = Field(default=None, max_length=255)


class MappedDomainOut(BaseModel):
    domain_id: int
    domain: str
    mapping_type: str
    # Yalnız tekil sertifika GET'i doldurur: domainin SY ekibi ve kullanıcının o domainin
    # detayını açıp açamayacağı (kapsam dışıysa ekran "başka ekibe ait" uyarısı gösterir).
    team: str | None = None
    can_view: bool = True
    live_check_status: str | None = None  # Bağlantılar sekmesinde durum noktası


class CertRefOut(BaseModel):
    """Yenileme zinciri bağlantısı için hafif sertifika referansı."""
    id: int
    name: str
    is_active: bool


class CertExtrasOut(BaseModel):
    """PEM'den okunan, DB'de kolonu olmayan teknik bilgiler (yalnız tekil GET doldurur)."""
    spki_pin_sha256: str
    signature_algorithm: str | None = None
    validation_type: str | None = None      # EV|OV|DV|IV|None (politika OID'inden)
    policy_oids: list[str] = []
    ocsp_urls: list[str] = []
    ca_issuers_urls: list[str] = []
    crl_urls: list[str] = []
    key_usage: list[str] = []
    basic_constraints_ca: bool | None = None
    basic_constraints_path_length: int | None = None
    sct_count: int | None = None


class CertificateOut(CertificateBase, ORMModel):
    id: int
    source: str
    vault_path: str | None = None
    auto_renew: bool
    superseded_by_id: int | None = None  # yenileme zinciri: yerine geçen kayıt
    chain_added: list[str] | None = None  # Manuel Ekle: PEM'deki zincirden ayrıca eklenenler
    created_at: IstanbulDateTime
    updated_at: IstanbulDateTime
    days_left: int | None = None
    # Kripto özellikleri (politika/uyum + PQC) — ORM'den from_attributes ile dolar
    key_size: int | None = None
    public_key_type: str | None = None
    key_curve: str | None = None
    signature_hash: str | None = None
    # İptal (revocation) durumu — OCSP/CRL denetimi
    revocation_status: str | None = None
    revocation_checked_at: IstanbulDateTime | None = None
    revocation_detail: str | None = None
    domains: list[MappedDomainOut] = []
    # Yenileme zinciri bağlantıları — N+1 olmaması için yalnız tekil GET doldurur
    superseded_by_name: str | None = None
    supersedes: list[CertRefOut] = []
    extras: CertExtrasOut | None = None
    can_edit: bool | None = None  # tekil GET: oturumdaki kullanıcı bu sertifikayı düzenleyebilir mi
    domain_count: int | None = None  # sayfalı liste: bağlı domain sayısı (domains en fazla 50 kayıt taşır)
    # Standart Ad (v3.9.39). ORM'den standard_name_safe okunur: kolon yokken deferred kolona
    # dokunulmaz. Sözlükten (hafif liste) "standard_name" anahtarıyla gelir.
    standard_name: str | None = Field(default=None,
                                      validation_alias=AliasChoices("standard_name_safe", "standard_name"))
    can_edit_standard_name: bool | None = None  # tekil GET: kullanıcı Standart Adı düzeltebilir mi


class CertificateChainOut(BaseModel):
    ancestors: list["CertificateOut"] = []  # kökten aşağıya sıralı
    self: "CertificateOut"
    children: list["CertificateOut"] = []


class ChainCheckFinding(BaseModel):
    """Zincir Kontrolü bulgusu: kayıttaki değer ile PEM'den hesaplanan arasındaki fark."""
    certificate_id: int
    name: str | None = None
    kind: str          # type | parent | subject_key_identifier | authority_key_identifier
    current: str
    expected: str


class VaultSyncResult(BaseModel):
    """Vault KV'den senkron sonucu."""
    created: int = 0
    updated: int = 0
    skipped: int = 0
    superseded: int = 0  # temkinli devirle işaretlenen öncül sayısı
    errors: list[str] = []


class DeactivateResult(BaseModel):
    """Sertifikayı pasife alma sonucu + bağlı domain SY ekiplerine bilgilendirme özeti."""
    certificate: CertificateOut
    bound_domains: list[str] = []
    notified_recipients: list[str] = []
    teams: list[str] = []
    mail_sent: bool = False
    message: str


class RenewalCandidate(BaseModel):
    """İçe aktarma önizlemesinde olası öncül: yeni sertifikanın yerine geçebileceği eski kayıt."""
    id: int
    name: str
    signal: str  # "ski" | "subject"
    subject_key_identifier: str | None = None
    valid_to: datetime | None = None
    domains: list[str] = []  # "domain (server)"
    apps: list[str] = []  # "uygulama (istemci sertifikası | trust store)"


class ImportPreview(BaseModel):
    """Import edilen dosyadan çıkarılan alanların önizlemesi."""
    name: str
    serial_number: str
    issuer: str
    subject: str
    subject_key_identifier: str | None
    authority_key_identifier: str | None
    cert_type: str
    valid_from: datetime
    valid_to: datetime
    extended_key_usage: str | None
    san: str | None
    fingerprint_sha256: str
    pem_certificate: str
    already_exists: bool = False
    resolved_parent_id: int | None = None
    resolved_parent_name: str | None = None
    # Yenileme algılama: bu sertifika mevcut bir kaydın yenisi görünüyorsa
    renewal_of_id: int | None = None
    renewal_of_name: str | None = None
    renewal_signal: str | None = None  # "ski" (aynı anahtar) | "subject" (aynı CN+issuer)
    # Devir planı detayı: kullanıcı NEYİN NEYE devredileceğini görerek onaylar
    renewal_of_ski: str | None = None
    renewal_of_valid_to: datetime | None = None
    renewal_of_domains: list[str] = []  # "domain (server)" — devredilecek eşlemeler
    renewal_of_apps: list[str] = []  # "uygulama (istemci sertifikası | trust store)"
    # İlk öncülün dışında devralınacaklar (import TÜM öncülleri devralır)
    renewal_also: list[str] = []
    # Envanterdeki TÜM olası öncüller (en olası önce). Birden çoksa arayüz değişiklik talebi
    # için doğru eskiyi kullanıcıya seçtirir (aynı CN + aynı CA'lı birden çok sertifika olabilir)
    renewal_candidates: list[RenewalCandidate] = []


# ---- Domains ----
class DomainBase(BaseModel):
    domain: str = Field(max_length=255)
    external_address: str | None = Field(default=None, max_length=255)
    ug_team_id: int | None = None
    sy_team_id: int | None = None
    ug_team_name: str | None = Field(default=None, max_length=255)  # UG ekip etiketi (serbest metin)
    cert_owner: str | None = Field(default=None, max_length=255)
    lb_update: str | None = Field(default=None, max_length=255)
    env_update: str | None = Field(default=None, max_length=255)
    waf_update: str | None = Field(default=None, max_length=255)
    external_company: str | None = Field(default=None, max_length=255)
    expire_date: datetime | None = None
    info: str | None = None
    mail_addresses: str | None = Field(default=None, max_length=255)
    action_required: str | None = Field(default=None, max_length=255)
    ssl_pinning: str | None = Field(default=None, max_length=255)
    keystore: str | None = Field(default=None, max_length=500)
    servers_to_update: str | None = Field(default=None, max_length=500)
    notify_days: int | None = Field(default=None, ge=1, le=3650)  # süre-uyarı penceresi (gün); boş = global


class DomainCreate(DomainBase):
    pass


class DomainUpdate(DomainBase):
    domain: str | None = Field(default=None, max_length=255)


class MappedCertOut(BaseModel):
    certificate_id: int
    name: str
    mapping_type: str
    cert_type: str
    valid_from: datetime | None = None
    valid_to: datetime | None
    days_left: int | None
    issuer: str | None = None
    serial_number: str | None = None
    subject_key_identifier: str | None = None
    is_active: bool = True


class DomainOut(DomainBase, ORMModel):
    id: int
    created_at: IstanbulDateTime
    updated_at: IstanbulDateTime
    ug_team: TeamOut | None = None
    sy_team: TeamOut | None = None
    server_days_left: int | None = None
    client_days_left: int | None = None
    certificates: list[MappedCertOut] = []
    live_check_status: str | None = None
    live_check_detail: str | None = None
    live_check_at: IstanbulDateTime | None = None
    pending_proposals: int = 0  # bu domain için onay bekleyen değişiklik talebi sayısı
    can_edit: bool | None = None  # tekil GET: oturumdaki kullanıcı bu domaini düzenleyebilir mi
    # Kontrol Çizelgesi özeti (v3.9.55): yalnız sayfalı listede dolar — {ok, warn, bad, na, total,
    # checked, percent, first_issue, first_issue_status}
    checklist: dict | None = None


class MappingCreate(BaseModel):
    certificate_id: int
    mapping_type: str = Field(pattern="^(server|client)$")
    # Yalnız Trusted (client): aynı seviyede zaten Trusted sertifika varken ne yapılacağı.
    # None → kullanıcıya sorulur (409 + code="trusted_same_level"); "add" → ek Trusted olarak
    # doğrudan eklenir (eski yerinde kalır); "transfer" → devir önerisi açılır.
    trusted_mode: str | None = Field(default=None, pattern="^(add|transfer)$")


# ---- Canlı zincir çekme (domain eklerken) ----
class ChainProbeRequest(BaseModel):
    domain: str


class ChainProbeCert(BaseModel):
    """Canlı TLS bağlantısından çekilen zincirdeki tek sertifikanın önizlemesi."""
    name: str
    cert_type: str
    serial_number: str | None = None
    subject_key_identifier: str | None = None
    fingerprint_sha256: str | None = None
    valid_to: datetime | None = None
    days_left: int | None = None
    already_exists: bool = False
    existing_id: int | None = None
    issuer_name: str | None = None
    cross_signed_root: bool = False  # genel bir kökün başka CA imzalı kopyası (tarayıcı burada durur)
    extra_chain: bool = False        # çapraz imzalı kopyadan sonra gelen, tarayıcının kullanmadığı sertifika


class ChainProbeOut(BaseModel):
    reachable: bool
    host: str | None = None
    port: int | None = None
    error: str | None = None
    certificates: list[ChainProbeCert] = []  # leaf → root sırasıyla
    name_warning: str | None = None  # sunulan sertifika yazılan adresi kapsamıyorsa açıklama


class ChainImportOut(BaseModel):
    created: list[str] = []       # yeni eklenen sertifika adları
    existing: list[str] = []      # zaten kayıtlı olanlar
    mapped_server: str | None = None  # domain'e server olarak bağlanan leaf
    superseded: list[str] = []    # değişiklik TALEBİ üretilen öncül adları (onay bekliyor)
    added: list[str] = []         # EKLEME önerisi üretilen sertifika adları (onay bekliyor)
    removed: list[str] = []       # KALDIRMA önerisi üretilen sertifika adları (onay bekliyor)
    inactive: list[str] = []      # sunucuda duran ama envanterde PASİF olanlar (bağlanmadı)


# ---- Değişiklik talepleri (onay) ----
class TransferProposalOut(ORMModel):
    id: int
    old_cert_id: int
    old_cert_name: str | None = None
    new_cert_id: int
    new_cert_name: str | None = None
    domain_id: int | None = None
    domain_name: str | None = None
    mapping_type: str | None = None
    app_dependency_id: int | None = None
    app_id: int | None = None
    app_name: str | None = None            # trusted_add: hedef uygulama
    kind: str = "transfer"                 # transfer | trusted_add | server_add | server_remove | date_fix
    sy_team_id: int | None = None
    sy_team_name: str | None = None
    status: str
    signal: str | None = None
    via: str | None = None
    live_seen: bool = False
    created_by: str | None = None
    created_by_name: str | None = None   # önerenin Ad Soyad'ı (users.full_name; LDAP ile dolar)
    created_at: IstanbulDateTime
    decided_by: str | None = None
    decided_at: IstanbulDateTime | None = None
    note: str | None = None
    can_decide: bool = False   # bu isteği yapan kullanıcı onaylayabilir mi
    # date_fix: kayıttaki tarihler ve sertifikanın kendisindeki (PEM) tarihler
    record_valid_from: datetime | None = None
    record_valid_to: datetime | None = None
    cert_valid_from: datetime | None = None
    cert_valid_to: datetime | None = None


class ProposalDecision(BaseModel):
    note: str | None = None


# ---- Ağ keşfi (discovery) ----
class ScanTargetBase(BaseModel):
    name: str = Field(max_length=255)
    kind: Literal["cidr", "host", "inventory"]
    value: str | None = Field(default=None, max_length=255)  # CIDR/host; inventory'de boş
    ports: str | None = Field(default=None, max_length=100)  # virgüllü; boşsa varsayılan portlar
    enabled: bool = True
    sy_team_id: int | None = None


class ScanTargetCreate(ScanTargetBase):
    pass


class ScanTargetUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    value: str | None = Field(default=None, max_length=255)
    ports: str | None = Field(default=None, max_length=100)
    enabled: bool | None = None
    sy_team_id: int | None = None


class ScanTargetOut(ScanTargetBase, ORMModel):
    id: int
    sy_team_name: str | None = None
    created_at: IstanbulDateTime
    updated_at: IstanbulDateTime


class DiscoveredCertificateOut(ORMModel):
    id: int
    host: str
    port: int
    fingerprint_sha256: str
    name: str | None = None
    issuer: str | None = None
    subject: str | None = None
    san: str | None = None
    serial_number: str | None = None
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    days_left: int | None = None
    status: str                          # new | in_inventory | adopted | ignored
    origin: str = "network"              # network (aktif tarama) | ct (crt.sh)
    matched_certificate_id: int | None = None
    matched_certificate_name: str | None = None
    sy_team_id: int | None = None        # hedefin SY ekibi — benimsemede "Oluşturan" olur
    sy_team_name: str | None = None
    first_seen_at: IstanbulDateTime
    last_seen_at: IstanbulDateTime
    note: str | None = None


class DiscoveredCertificateDetail(DiscoveredCertificateOut):
    pem_certificate: str | None = None
    crtsh_id: str | None = None          # CT bulgusunda crt.sh giriş kimliği (link için)


# ---- Politika / Uyum ----
class PolicyViolationOut(BaseModel):
    certificate_id: int
    name: str | None = None
    issuer: str | None = None
    cert_type: str | None = None
    public_key_type: str | None = None
    key_size: int | None = None
    signature_hash: str | None = None
    valid_to: datetime | None = None
    days_left: int | None = None
    severity: str                        # high | medium | low
    rules: list[str]                     # ihlal kural kodları
    details: list[str]                   # insan-okur açıklamalar


class PolicyReportOut(BaseModel):
    enabled: bool
    total_evaluated: int
    compliant: int
    non_compliant: int
    rule_counts: dict[str, int]          # {rule_code: adet}
    violations: list[PolicyViolationOut]


class PolicyCountsOut(BaseModel):
    """Uyum özeti (ihlal listesi yok) — menü rozeti ve sayfa üst bilgisi için hafif uç."""
    trends: dict[str, list[int]] = {}   # 14 günlük kart trendleri (bkz. services/trends)
    enabled: bool
    total_evaluated: int
    compliant: int
    non_compliant: int
    rule_counts: dict[str, int]


class PolicyViolationPage(PolicyCountsOut):
    """Uyumsuz sertifikaların bir sayfası. `total` = filtreye uyan ihlal sayısı."""
    items: list[PolicyViolationOut]
    total: int
    page: int
    size: int
    severity_counts: dict[str, int]      # filtre (kural + arama) uygulanmış önem dağılımı


class PolicyCertResult(BaseModel):
    certificate_id: int
    compliant: bool
    violations: list[dict]               # [{rule, severity, detail}]


class ScanRunOut(ORMModel):
    id: int
    started_at: IstanbulDateTime
    finished_at: IstanbulDateTime | None = None
    status: str                          # running | done | error
    trigger: str | None = None
    kind: str = "network"                # network (ağ taraması) | ct (crt.sh)
    targets_scanned: int
    hosts_reachable: int
    new_findings: int
    error: str | None = None
    created_by: str | None = None


# ---- SY ekip üyeliği ----
class TeamMemberOut(ORMModel):
    id: int          # user id
    username: str
    full_name: str | None = None
    email: str | None = None


class MemberAdd(BaseModel):
    user_id: int


# ---- Etiketler (tags) ----
class TagOut(ORMModel):
    id: int
    name: str
    category: str
    color: str | None = None


class TagCreate(BaseModel):
    name: str = Field(max_length=100)
    category: str = Field(max_length=50)
    color: str | None = Field(default=None, max_length=20)


class TagUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=100)
    category: str | None = Field(default=None, max_length=50)
    color: str | None = Field(default=None, max_length=20)


# ---- Applications ----
class ApplicationBase(BaseModel):
    app_name: str = Field(max_length=255)
    app_user: str | None = Field(default=None, max_length=255)
    conf_path: str | None = Field(default=None, max_length=500)
    control_method: str | None = Field(default=None, max_length=255)
    dns: str | None = Field(default=None, max_length=255)
    domain_id: int | None = None
    info: str | None = None
    ip_address: str | None = Field(default=None, max_length=100)
    log_path: str | None = Field(default=None, max_length=500)
    notes: str | None = None
    required_commands: str | None = None
    # NOT: Base (dolayısıyla ApplicationOut ÇIKTISI) server_name'i opsiyonel tutar — eski
    # kayıtlarda boş/NULL olabilir; zorunluluk yalnız GİRDİ şemalarında (Create/Update).
    server_name: str | None = Field(default=None, max_length=255)
    service_provider_contact: str | None = Field(default=None, max_length=255)
    start_stop_method: str | None = Field(default=None, max_length=500)
    status: bool = True
    sy_team_id: int | None = None
    ug_team_id: int | None = None


def _server_name_not_blank(v: str | None) -> str | None:
    """Zorunlu Sunucu Adı: yalnız boşluktan oluşamaz; kenar boşlukları kırpılır."""
    if v is not None and not v.strip():
        raise ValueError("Sunucu Adı boş bırakılamaz")
    return v.strip() if v is not None else v


class ApplicationCreate(ApplicationBase):
    server_name: str = Field(min_length=1, max_length=255)  # oluştururken ZORUNLU
    tag_ids: list[int] = []  # atanacak etiket id'leri

    _v_server_name = field_validator("server_name")(_server_name_not_blank)


class ApplicationUpdate(ApplicationBase):
    app_name: str | None = Field(default=None, max_length=255)
    # Güncellemede alanlar opsiyonel (exclude_unset); ama server_name GÖNDERİLİRSE boş olamaz
    server_name: str | None = Field(default=None, min_length=1, max_length=255)
    tag_ids: list[int] | None = None  # None = etiketlere dokunma; [] = tümünü kaldır

    _v_server_name = field_validator("server_name")(_server_name_not_blank)


class AppDependencyCreate(BaseModel):
    target_domain_id: int
    client_cert_id: int | None = None
    note: str | None = Field(default=None, max_length=500)


class AppDependencyOut(ORMModel):
    id: int
    app_id: int
    target_domain_id: int
    target_domain_name: str | None = None  # hedef domain adı (kolaylık)
    client_cert_id: int | None = None
    client_cert_name: str | None = None  # mTLS client sertifika adı (varsa)
    client_cert_ski: str | None = None  # mTLS sertifikanın SubjectKeyIdentifier'ı
    note: str | None = None


class AppTrustedCertCreate(BaseModel):
    certificate_id: int
    note: str | None = Field(default=None, max_length=500)


class AppTrustedCertOut(ORMModel):
    id: int
    app_id: int
    cert_id: int | None = None
    cert_name: str | None = None       # trusted (güvenilen) sertifika adı
    cert_ski: str | None = None        # SubjectKeyIdentifier
    cert_valid_to: datetime | None = None
    note: str | None = None


class ApplicationOut(ApplicationBase, ORMModel):
    id: int
    sy_team: TeamOut | None = None
    ug_team: TeamOut | None = None
    domain: DomainOut | None = None
    dependencies: list[AppDependencyOut] = []
    trusted_certs: list[AppTrustedCertOut] = []
    tags: list[TagOut] = []


# ---- Dashboard / Map ----
class TeamDomainCount(BaseModel):
    team: str
    count: int


class ExpiringCert(BaseModel):
    certificate_id: int
    name: str
    serial_number: str | None
    valid_to: datetime | None
    days_left: int | None
    sy_teams: str
    domains: str


class DashboardOut(BaseModel):
    total_domains: int
    expired_domains: int
    valid_domains: int
    total_certificates: int
    expired_certificates: int = 0
    sy_domain_counts: list[TeamDomainCount]
    expiring_certificates: list[ExpiringCert]
    # Son 14 günün gün sonu değerleri (eskiden yeniye, son eleman = bugün). Bugünkü kayıtlardan
    # geriye doğru hesaplanır (ayrı geçmiş tablosu yok): kart anahtarı → 14 sayı.
    trends: dict[str, list[int]] = {}


class MapNode(BaseModel):
    id: str
    label: str
    node_type: str  # root|intermediate|leaf|domain
    valid_to: datetime | None = None
    days_left: int | None = None


class MapEdge(BaseModel):
    id: str
    source: str
    target: str
    edge_type: str  # hierarchy|server|client


class CertMapOut(BaseModel):
    nodes: list[MapNode]
    edges: list[MapEdge]


class RelEdge(BaseModel):
    id: str
    source: str
    target: str
    edge_type: str  # trust|serves|depends
    via_cert_id: int | None = None
    label: str | None = None


class RelationshipsOut(BaseModel):
    """Sertifikalardan türetilen client↔server ilişki grafiği."""
    nodes: list[MapNode]   # node_type: domain|app
    edges: list[RelEdge]


# ---- Audit ----
class AuditOut(ORMModel):
    id: int
    username: str
    action: str
    table_name: str
    record_id: str | None
    details: str | None
    ip_address: str | None
    created_at: IstanbulDateTime
    # Okunurluk (sunucuda türetilir — bkz. services/audit_labels)
    user_full_name: str | None = None   # işlemi yapanın Ad Soyad'ı (users.full_name; LDAP ile dolar)
    category: str | None = None
    summary: str | None = None
    record_label: str | None = None


class AuditListOut(BaseModel):
    items: list[AuditOut]
    capped: bool          # filtreye uyan kayıt sayısı limiti aştı → yalnız en yeni `limit` kayıt döndü
    limit: int


# ---- Mail gönderim geçmişi (notifications + mail_queue birleşik) ----
class MailHistoryOut(BaseModel):
    """Admin mail geçmişi satırı. İki kaynaktan gelir: 'notification' (gönderilen bildirimler,
    status='sent') ve 'queue' (mail_queue'daki teslim edilmemişler, status=pending|failed).
    id iki tablo arasında çakışabildiğinden benzersiz anahtar (source, id) çiftidir."""
    id: int
    source: str                        # notification | queue
    certificate_id: int | None
    certificate_name: str | None
    domain_id: int | None
    domain_name: str | None
    recipient: str | None
    subject: str | None
    days_left: int | None
    channel: str
    status: str                        # sent | pending | failed
    error: str | None
    attempts: int | None
    sent_at: IstanbulDateTime | None       # en son bilinen an: delivered_at varsa o, yoksa queued_at
    queued_at: IstanbulDateTime | None     # karar/kuyruğa alınma anı (mail_queue.created_at ya da doğrudan gönderimde sent_at ile aynı)
    delivered_at: IstanbulDateTime | None  # GERÇEK teslim anı (mail_queue.sent_at) — henüz teslim edilmediyse None
    # Okunurluk (sunucuda türetilir — bkz. services/mail_history)
    mail_type: str = "other"            # expiry | expired | revoked | deactivated | proposal | untracked | test | other
    stakeholder: str | None = None      # alıcı paydaş etiketi
    recipients: list[str] = []          # alıcılar ayrık liste
    retryable: bool = False             # başarısız + alıcısı belli → yeniden kuyruğa alınabilir


class MailHistoryListOut(BaseModel):
    items: list[MailHistoryOut]
    capped: bool
    limit: int


class MailHistoryDetailOut(MailHistoryOut):
    """MailHistoryOut + tam gövde. body_text/body_html yalnız source='queue' için doludur —
    'notification' (başarıyla gönderilmiş) kayıtlar mail gövdesini SAKLAMAZ, yalnız
    özet alanları (recipient/subject/days_left) tutulur."""
    body_text: str | None
    body_html: str | None


# ---- Dağıtım akışı (Jenkins DAG editörü) ----
class DeploymentFlowCreate(BaseModel):
    app_id: int
    name: str = Field(min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
    definition: dict  # {"nodes": [...], "edges": [...]} — ReactFlow veri modeliyle birebir


class DeploymentFlowUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=4000)
    definition: dict | None = None


class DeploymentFlowSummaryOut(ORMModel):
    """Akış listesi — definition HARİÇ (ağır JSON'ı liste görünümüne taşımaz)."""
    id: int
    app_id: int
    app_name: str | None = None
    name: str
    description: str | None = None
    created_by: str | None = None
    updated_by: str | None = None
    created_at: IstanbulDateTime
    updated_at: IstanbulDateTime


class DeploymentFlowOut(DeploymentFlowSummaryOut):
    definition: dict

    @field_validator("definition", mode="before")
    @classmethod
    def _parse_definition(cls, v: object) -> object:
        return json.loads(v) if isinstance(v, str) else v


class DeploymentRunStepOut(ORMModel):
    id: int
    node_id: str
    node_label: str
    jenkins_job: str
    params_snapshot: dict
    depends_on: list[str] = []
    status: str  # pending|running|success|failed|skipped|cancelled
    jenkins_build_number: int | None = None
    started_at: IstanbulDateTime | None = None
    finished_at: IstanbulDateTime | None = None
    error_message: str | None = None

    @field_validator("params_snapshot", mode="before")
    @classmethod
    def _parse_params(cls, v: object) -> object:
        return json.loads(v) if isinstance(v, str) else v

    @field_validator("depends_on", mode="before")
    @classmethod
    def _parse_depends_on(cls, v: object) -> object:
        if v is None:
            return []
        return json.loads(v) if isinstance(v, str) else v

    @computed_field
    @property
    def duration_seconds(self) -> int | None:
        if self.started_at and self.finished_at:
            return int((self.finished_at - self.started_at).total_seconds())
        return None


class DeploymentRunSummaryOut(ORMModel):
    """Run listesi — steps HARİÇ."""
    id: int
    flow_id: int | None = None
    app_id: int | None = None
    flow_name_snapshot: str
    status: str  # pending|running|success|failed|cancelled
    triggered_by: str | None = None
    trigger_type: str = "manual"  # manual|retry|rerun
    source_run_id: int | None = None
    started_at: IstanbulDateTime | None = None
    finished_at: IstanbulDateTime | None = None
    created_at: IstanbulDateTime

    @computed_field
    @property
    def duration_seconds(self) -> int | None:
        if self.started_at and self.finished_at:
            return int((self.finished_at - self.started_at).total_seconds())
        return None


class DeploymentRunOut(DeploymentRunSummaryOut):
    steps: list[DeploymentRunStepOut] = []


# ---- Sunucu-taraflı sayfalı listeler ----
class PageMeta(BaseModel):
    total: int                 # filtrelerden sonra kalan kayıt sayısı (tüm sayfalar)
    page: int                  # 0'dan başlar; aralık dışı istek son sayfaya çekilir
    size: int
    counts: dict[str, int] = {}                  # üst kartlar / sekme sayaçları
    facets: dict[str, dict[str, int]] = {}       # kolon-başı (huni) filtre seçenek sayaçları


class DomainPage(PageMeta):
    items: list[DomainOut]


class DomainOption(BaseModel):
    id: int
    domain: str
    sy_team_id: int | None = None


class CertificateOption(BaseModel):
    """Sertifika seçicileri için hafif kayıt (PEM yok)."""
    id: int
    name: str
    cert_type: str
    is_active: bool
    environment: str | None = None
    valid_to: datetime | None = None
    days_left: int | None = None
    subject_key_identifier: str | None = None
    serial_number: str | None = None
    san: str | None = None


class CertificateTreeRow(BaseModel):
    cert: CertificateOut       # pem_certificate / extras boş gelir (liste hafif kalsın)
    depth: int
    has_children: bool = False
    root_id: int
    root_name: str


class CertificateGroupStat(BaseModel):
    members: int
    domain_links: int
    worst_days: int | None = None


class CertificatePage(PageMeta):
    items: list[CertificateTreeRow]
    groups: dict[int, CertificateGroupStat] = {}   # kart görünümü: sayfadaki köklerin özeti


class ApplicationPage(PageMeta):
    items: list[ApplicationOut]


class DiscoveryPage(PageMeta):
    items: list[DiscoveredCertificateOut]
    has_ct: bool = False
    trends: dict[str, list[int]] = {}   # 14 günlük kart trendleri (bkz. services/trends)


class ProposalPage(PageMeta):
    items: list[TransferProposalOut]
    domain_name: str | None = None     # domain filtresi verildiyse çipte gösterilecek ad


# --- Genel Durum / Ekibim / Sistem Sağlığı / sertifika etkilenenler (v3.9.9) ---------

class MissingDetailOut(BaseModel):
    no_pem: int = 0
    domains_without_cert: int = 0
    no_team_email: bool = False
    domains_without_team: int = 0


class TeamSummaryRow(BaseModel):
    team_id: int
    team: str
    email: str | None
    status: str                         # critical | warning | ok
    members: int
    applications: int
    domains: int
    certificates: int
    expired: int
    expiring_soon: int
    manual_expired: int = 0             # manuel bitiş tarihi geçmiş domain (aktif server sertifikası yok)
    manual_expiring_soon: int = 0       # manuel bitiş tarihi yaklaşan domain
    nearest_days: int | None
    pending_proposals: int
    oldest_pending_days: int | None
    policy_violations: int
    live_problems: int
    missing_info: int
    missing_detail: MissingDetailOut


class SummaryProposalOut(BaseModel):
    id: int
    label: str
    kind: str
    domain_id: int | None
    domain: str | None
    app: str | None
    old_cert: str | None
    new_cert: str | None
    team_id: int | None
    team: str | None
    created_at: IstanbulDateTime | None
    age_days: int | None


class SummaryTotalsOut(BaseModel):
    teams: int
    domains: int
    certificates: int
    expired: int
    expired_teams: int
    expiring_soon: int
    manual_expired: int = 0
    manual_expiring_soon: int = 0
    nearest_days: int | None
    pending_proposals: int
    oldest_pending_days: int | None
    live_problems: int
    policy_violations: int
    missing_info: int
    missing_detail: MissingDetailOut
    status_counts: dict[str, int]
    # 14 günlük trend: kart anahtarı → eskiden yeniye 14 değer (bkz. services/trends)
    trends: dict[str, list[int]] = {}


class MonthCount(BaseModel):
    month: str                          # YYYY-MM (İstanbul takvimi)
    count: int


class UpcomingCert(BaseModel):
    kind: str = "certificate"           # certificate | domain (manuel bitiş tarihi)
    id: int
    name: str
    valid_to: datetime | None
    days_left: int | None


class TeamOverviewOut(BaseModel):
    scope: str                          # all | team
    generated_at: IstanbulDateTime
    expiring_soon_days: int
    totals: SummaryTotalsOut
    teams: list[TeamSummaryRow]
    upcoming_months: list[MonthCount]
    upcoming_certs: list[UpcomingCert]
    oldest_proposals: list[SummaryProposalOut]


class TeamAttentionCert(BaseModel):
    id: int
    name: str
    cert_type: str | None
    valid_to: datetime | None
    days_left: int | None
    domains: list[str]
    last_mail_at: IstanbulDateTime | None
    open_proposals: list[str]


class TeamAttentionItem(BaseModel):
    kind: str                           # live | manual_expired | manual_soon | no_cert | policy | no_pem
    name: str
    detail: str
    domain_id: int | None = None
    certificate_id: int | None = None


class TeamDetailOut(TeamSummaryRow):
    expiring_soon_days: int
    trends: dict[str, list[int]] = {}
    certificates_attention: list[TeamAttentionCert]
    pending: list[SummaryProposalOut]
    attention: list[TeamAttentionItem]


class ImpactDomain(BaseModel):
    domain_id: int
    domain: str
    mapping_type: str | None
    team: str | None
    can_view: bool = True  # kullanıcı domain detayını açabilir mi (kapsam)


class ImpactApp(BaseModel):
    app_id: int
    app_name: str
    relation: str
    via: str | None
    team: str | None
    active: bool


class ImpactRecipient(BaseModel):
    label: str
    emails: list[str]
    reasons: list[str]
    effective_days: int
    starts_on: datetime | None


class CertificateImpactOut(BaseModel):
    certificate_id: int
    domains: list[ImpactDomain]
    applications: list[ImpactApp]
    recipients: list[ImpactRecipient]
    fallback: bool
    mail_enabled: bool
    expired: bool


class HealthJob(BaseModel):
    id: str
    label: str
    enabled: bool
    last_run_at: IstanbulDateTime | None
    manual: bool
    status: str | None                  # ok | error | None (hiç çalışmadı)
    summary: str | None
    duration_s: float | None
    next_run_at: IstanbulDateTime | None


class HealthMailWeek(BaseModel):
    sent: int
    failed: int
    pending: int
    refused: int
    fallback: int


class HealthMissing(BaseModel):
    domains_without_team: int
    certs_without_recipient: int
    certs_without_pem: int
    apps_without_team: int
    teams_without_email: int


class SystemHealthOut(BaseModel):
    generated_at: IstanbulDateTime
    jobs: list[HealthJob]
    mail_week: HealthMailWeek
    missing: HealthMissing
    connections: dict
