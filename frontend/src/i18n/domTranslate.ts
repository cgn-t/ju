// İngilizce seçiliyken sayfadaki Türkçe metinleri yerinde çevirir.
// React'in yazdığı metin düğümlerini ve bazı öznitelikleri (placeholder, title, aria-label, alt)
// MutationObserver ile izler; React bir metni güncellediğinde yeni metin de çevrilir.
// Kullanıcı verisi (AI sohbeti, zengin metin notları, kod alanları) data-i18n-skip ile hariç tutulur.

import type { Translator } from './translator'

const ATTRS = ['placeholder', 'title', 'aria-label', 'alt']
const SKIP_SELECTOR = '[data-i18n-skip], [translate="no"], textarea, script, style, code, pre, [contenteditable="true"]'

export function startDomTranslation(t: Translator, root: Node = document.body): () => void {
  // Kendi yazdığımız değeri tekrar çevirmeye çalışmayalım
  const written = new WeakMap<Node, string>()

  const skipped = (el: Element | null) => !!el && !!el.closest(SKIP_SELECTOR)

  const doText = (n: Text) => {
    const v = n.nodeValue
    if (!v || written.get(n) === v) return
    if (skipped(n.parentElement)) return
    const en = t.translate(v)
    if (en !== null) {
      written.set(n, en)
      n.nodeValue = en
    }
  }

  const doAttrs = (el: Element) => {
    for (const a of ATTRS) {
      const v = el.getAttribute(a)
      if (!v) continue
      const key = `__i18n_${a}`
      if ((el as unknown as Record<string, string>)[key] === v) continue
      if (skipped(el)) return
      const en = t.translate(v)
      if (en !== null) {
        ;(el as unknown as Record<string, string>)[key] = en
        el.setAttribute(a, en)
      }
    }
  }

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      doText(node as Text)
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as Element
    if (el.matches(SKIP_SELECTOR)) return
    doAttrs(el)
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) =>
        n.nodeType === Node.ELEMENT_NODE && (n as Element).matches(SKIP_SELECTOR)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    })
    let cur = tw.nextNode()
    while (cur) {
      if (cur.nodeType === Node.TEXT_NODE) doText(cur as Text)
      else doAttrs(cur as Element)
      cur = tw.nextNode()
    }
  }

  walk(root)
  const translateTitle = () => {
    const en = t.translate(document.title)
    if (en !== null && en !== document.title) document.title = en
  }
  translateTitle()

  const obs = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') doText(r.target as Text)
      else if (r.type === 'attributes') doAttrs(r.target as Element)
      else r.addedNodes.forEach(walk)
    }
  })
  obs.observe(root, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS,
  })
  const titleEl = document.querySelector('title')
  const titleObs = new MutationObserver(translateTitle)
  if (titleEl) titleObs.observe(titleEl, { childList: true, characterData: true, subtree: true })
  return () => { obs.disconnect(); titleObs.disconnect() }
}
