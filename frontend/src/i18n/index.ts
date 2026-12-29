import { startDomTranslation } from './domTranslate'
import { getLang } from './lang'
import { setActiveTranslator, Translator } from './translator'

export { getLang, setLang, type Lang } from './lang'
export { tr } from './translator'

/** Uygulama açılmadan önce çağrılır: İngilizce seçiliyse sözlüğü yükleyip sayfa çevirisini başlatır. */
export async function initI18n() {
  const lang = getLang()
  document.documentElement.lang = lang
  if (lang !== 'en') return
  const { EN } = await import('./en')
  const t = new Translator(EN)
  setActiveTranslator(t)
  startDomTranslation(t)
}
