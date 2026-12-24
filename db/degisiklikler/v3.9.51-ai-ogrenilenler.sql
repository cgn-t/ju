-- v3.9.51 AI'ın öğrendikleri için ayrı tablo
-- Nerede çalıştırılır: Jumbo > İşlemler > Veritabanı Değişiklikleri (yalnız admin, DB_CONSOLE=1).
-- Ne yapar: yeni ai_learned_items tablosunu kurar. Mevcut tablolara ve verilere dokunmaz. Tablo
--           zaten varsa hiçbir şey yapmaz (tekrar çalıştırmak güvenli).
-- Sonra:   Jumbo öğrenilenleri bu tabloda tutar; o ana kadar Ayarlar tablosunda (app_settings,
--           ai_learned.items) biriken kayıtlar ilk okumada kendiliğinden buraya taşınır.
--           Betik çalıştırılmadan önce de özellik çalışır, kayıtlar app_settings'te tutulur.
IF OBJECT_ID('dbo.ai_learned_items', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ai_learned_items (
        id          NVARCHAR(20)   NOT NULL PRIMARY KEY,
        kind        NVARCHAR(20)   NOT NULL,           -- yontem (👍) | duzeltme (👎 / elle kural)
        status      NVARCHAR(20)   NOT NULL,           -- aktif | bekliyor | kapali
        question    NVARCHAR(500)  NOT NULL,
        note        NVARCHAR(1000) NULL,
        tools       NVARCHAR(MAX)  NULL,               -- JSON: araç yolu
        answer      NVARCHAR(MAX)  NULL,               -- 👎 verilen cevabın metni
        created_by  NVARCHAR(255)  NULL,
        created_at  DATETIME       NOT NULL,
        approved_by NVARCHAR(255)  NULL,
        likes       INT            NOT NULL DEFAULT 0,
        last_at     DATETIME       NULL
    );
    CREATE INDEX ix_ai_learned_items_status ON dbo.ai_learned_items (status);
END
