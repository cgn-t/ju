// Türkçe ekran metnini İngilizceye çeviren saf fonksiyonlar (DOM'dan bağımsız, test edilebilir).
// Sözlük anahtarı = kaynak koddaki Türkçe metin. {0}, {1} … şablon yer tutucularıdır:
//   '{0} gün kaldı' → '{0} days left'  (yakalanan parçalar da ayrıca çevrilmeye çalışılır)

export type Dict = Record<string, string>

type Pattern = { re: RegExp; anchor: string; literal: number; en: string; order: number[] }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const TR_MONTHS: Record<string, string> = {
  Oca: 'Jan', Şub: 'Feb', Mar: 'Mar', Nis: 'Apr', May: 'May', Haz: 'Jun',
  Tem: 'Jul', Ağu: 'Aug', Eyl: 'Sep', Eki: 'Oct', Kas: 'Nov', Ara: 'Dec',
}
const TR_MONTHS_LONG: Record<string, string> = {
  Ocak: 'January', Şubat: 'February', Mart: 'March', Nisan: 'April', Mayıs: 'May', Haziran: 'June',
  Temmuz: 'July', Ağustos: 'August', Eylül: 'September', Ekim: 'October', Kasım: 'November', Aralık: 'December',
}
const MONTH_YEAR_RE = /^(Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|Kasım|Aralık) (\d{4})$/
// Başta duran ayraç (ör. "· varsayılan süre"): kalan kısım çevrilir
const LEAD_RE = /^([·—–•|/(]\s*)([\s\S]+)$/

// Türkçede sayıdan sonra isim tekildir; İngilizcede "1 days" yerine "1 day" olsun
const ONE_PLURAL = /((?:^|[^\d.,])1 )(certificate|domain|day|team|application|record|request|row|scenario|user|mail|error|warning|attempt|step|hour|month|year|name|level|correction|field|IP|person|suggestion|link|finding)s\b/g

const MONTH_RE = /(\b\d{1,2})[ .](Oca|Şub|Mar|Nis|May|Haz|Tem|Ağu|Eyl|Eki|Kas|Ara)[ .](\d{4})\b/g
const HAS_MONTH = /\b\d{1,2}[ .](Oca|Şub|Mar|Nis|May|Haz|Tem|Ağu|Eyl|Eki|Kas|Ara)[ .]\d{4}\b/

// Birden çok parçayı birleştiren ayraçlar: her parça ayrı çevrilir.
const SEPARATORS = [' · ', ' — ', ' – ', ' | ', ' / ', ': ', ', ']

export class Translator {
  private exact = new Map<string, string>()
  private patterns: Pattern[] = []
  private cache = new Map<string, string | null>()

  constructor(dict: Dict) {
    for (const [tr, en] of Object.entries(dict)) {
      if (!/\{\d+\}/.test(tr)) {
        this.exact.set(tr, en)
        continue
      }
      const parts = tr.split(/\{(\d+)\}/)
      let src = '^'
      let anchor = ''
      let literal = 0
      const order: number[] = []
      parts.forEach((p, i) => {
        if (i % 2 === 0) {
          src += escapeRe(p)
          literal += p.trim().length
          if (p.trim().length > anchor.length) anchor = p.trim()
        } else {
          src += '(.+?)'
          order.push(Number(p))
        }
      })
      if (!anchor) continue // yalnız yer tutuculardan oluşan şablon anlamsız
      this.patterns.push({ re: new RegExp(src + '$', 's'), anchor, literal, en, order })
    }
    // Daha çok sabit metin içeren (daha belirgin) şablonlar önce denensin
    this.patterns.sort((a, b) => b.literal - a.literal)
  }

  /** Metnin İngilizcesini verir; bilinmiyorsa null. Baş/son boşluklar korunur. */
  translate(text: string): string | null {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
    const core = m[2]
    const pct = /^%(\d+(?:[.,]\d+)?)$/.exec(core)   // Türkçe yüzde biçimi: %69 → 69%
    if (pct) return m[1] + pct[1] + '%' + m[3]
    if (!core || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(core)) return null
    const t = this.core(core, 0)
    return t === null || t === core ? null : m[1] + t + m[3]
  }

  private core(s: string, depth: number): string | null {
    if (this.cache.has(s)) return this.cache.get(s)!
    let r = this.lookup(s, depth)
    if (r === null && HAS_MONTH.test(s)) r = s
    if (r !== null) r = r.replace(MONTH_RE, (_, d, mo, y) => `${d} ${TR_MONTHS[mo]} ${y}`).replace(ONE_PLURAL, '$1$2')
    if (this.cache.size > 20000) this.cache.clear()
    this.cache.set(s, r)
    return r
  }

  private lookup(s: string, depth: number): string | null {
    const norm = s.replace(/\s+/g, ' ')
    const hit = this.exact.get(norm)
    if (hit !== undefined) return hit
    if (depth > 2) return null
    const my = MONTH_YEAR_RE.exec(norm)
    if (my) return `${TR_MONTHS_LONG[my[1]]} ${my[2]}`
    const lead = LEAD_RE.exec(norm)
    if (lead) {
      const rest = this.core(lead[2], depth + 1)
      if (rest !== null && rest !== lead[2]) return lead[1] + rest
    }
    for (const p of this.patterns) {
      if (!norm.includes(p.anchor)) continue
      const mm = p.re.exec(norm)
      if (!mm) continue
      const caps = p.order.map((_, i) => mm[i + 1])
      const byIndex: Record<number, string> = {}
      p.order.forEach((n, i) => { byIndex[n] = this.core(caps[i], depth + 1) ?? caps[i] })
      return p.en.replace(/\{(\d+)\}/g, (_, n) => byIndex[Number(n)] ?? '')
    }
    // Ayraçla birleşik metin: parçalardan en az biri çevrilebiliyorsa parça parça çevir
    for (const sep of SEPARATORS) {
      if (!norm.includes(sep)) continue
      const parts = norm.split(sep)
      let any = false
      const out = parts.map((p) => {
        const lead = p.match(/^\s*/)![0]
        const trail = p.match(/\s*$/)![0]
        const c = p.trim()
        const t = c ? this.core(c, depth + 1) : null
        if (t !== null && t !== c) any = true
        return lead + (t ?? c) + trail
      })
      if (any) return out.join(sep)
    }
    return null
  }
}

let active: Translator | null = null

export function setActiveTranslator(t: Translator | null) {
  active = t
}

/** Koddan çağrılabilen çeviri (sekme başlığı, onay pencereleri vb.). Türkçe modda metni aynen döndürür. */
export function tr(text: string): string {
  return active?.translate(text) ?? text
}
