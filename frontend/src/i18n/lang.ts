// Ekran dili (Türkçe / İngilizce). Türkçe varsayılandır; seçim tarayıcıda saklanır.
// İngilizce seçiliyken ekran metinleri, kaynak koddaki Türkçe metin anahtar olarak kullanılarak
// sözlükten (en.ts) çevrilir — bkz. domTranslate.ts. Mail, AI cevapları ve Excel çıktıları Türkçe kalır.

export type Lang = 'tr' | 'en'

const KEY = 'jumbo.lang'

export function getLang(): Lang {
  try {
    return localStorage.getItem(KEY) === 'en' ? 'en' : 'tr'
  } catch {
    return 'tr'
  }
}

/** Dili değiştirir ve sayfayı yeniler (çevrilmiş metinlerin tamamen Türkçeye dönmesi için). */
export function setLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang)
  } catch { /* depolama kapalıysa yalnız bu oturum */ }
  window.location.reload()
}
