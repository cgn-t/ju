-- v3.9.51 geri al: ai_learned_items tablosunu ve içindeki öğrenilenleri SİLER.
-- Yalnız gerçekten gerekiyorsa ve yedekten sonra kullanın. Silindikten sonra Jumbo yeni kayıtları
-- yine Ayarlar tablosunda (app_settings) tutar; tablodaki eski kayıtlar geri gelmez.
IF OBJECT_ID('dbo.ai_learned_items', 'U') IS NOT NULL
    DROP TABLE dbo.ai_learned_items;
