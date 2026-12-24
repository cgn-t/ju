// Sayfalardan Jumbo AI panelini bir soruyla açmak için (ör. Regresyon Testi'ndeki "AI'a sor").
// AiAssistant bu olayı dinler: paneli açar, yeni bir sohbet başlatıp soruyu gönderir.
export const AI_ASK_EVENT = 'jumbo-ai-ask'

// Panelin konusu (v3.9.52): "Neden?" (Canlı Doğrulama / zincir uyarısı), "Yenileme etkisi" ve
// Zincir Kontrolü. Sunucu bu kaydın verisini hazırlayıp AI'a verir; sohbet boyunca konu kalır.
export type AiFocus = { tur: 'canli' | 'yenileme' | 'zincir'; id: number; label: string }

export type AiAskDetail = { question: string; focus?: AiFocus }

export function askAi(question: string, focus?: AiFocus) {
  window.dispatchEvent(new CustomEvent<AiAskDetail>(AI_ASK_EVENT, { detail: { question, focus } }))
}
