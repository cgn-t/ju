import BarChartIcon from '@mui/icons-material/BarChart'
import CheckIcon from '@mui/icons-material/Check'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import DownloadIcon from '@mui/icons-material/Download'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import TableRowsIcon from '@mui/icons-material/TableRows'
import {
  Box, IconButton, Link as MuiLink, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, TableSortLabel, Tooltip, Typography, alpha, useTheme,
} from '@mui/material'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import { MONO_FONT } from '../theme'
import { exportSheet } from '../utils/exportSheet'

// AI cevabı görünümü (v3.9.51). AI düz Markdown yazar; burada başlık, madde, uyarı kutusu, kod ve
// özellikle TABLO gerçek bileşenlere çevrilir: sıralanabilir başlık, sabit başlık satırı, sayılar
// sağa yaslı, "Kalan Gün" ve durum/Evet-Hayır hücreleri renkli etiket, Excel'e kopyala/indir ve
// sayım tablolarında tek tıkla çubuk grafik. Ek kütüphane yok (Recharts ve Excel zaten projede).

// ---------------------------------------------------------------- ekip bağlantısı (v3.9.51)
// AI ekip adlarını [Ad](#ekip=Ad) yazar; panelde tıklanınca o ekip seçilir ve sonraki sorular onunla ilgili olur.
export const AiActions = createContext<{ selectTeam?: (name: string) => void; team?: string | null }>({})
export const TEAM_HREF = '#ekip='

export function teamFromHref(href: string): string | null {
  if (!href.startsWith(TEAM_HREF)) return null
  try {
    return decodeURIComponent(href.slice(TEAM_HREF.length)).trim() || null
  } catch {
    return href.slice(TEAM_HREF.length).trim() || null
  }
}

function TeamLink({ name, label }: { name: string; label: string }) {
  const { selectTeam, team } = useContext(AiActions)
  const theme = useTheme()
  const active = team === name
  if (!selectTeam) return <b>{label}</b>
  return (
    <Tooltip title={active ? 'Seçili ekip' : 'Bu ekibi seç: sonraki sorular bu ekip için'}>
      <Box component="button" type="button" aria-label={`${name} ekibini seç`} onClick={() => selectTeam(name)}
           sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, px: 0.75, py: '1px', mx: '1px', font: 'inherit',
                 fontWeight: 600, fontSize: '0.95em', cursor: 'pointer', borderRadius: 10, verticalAlign: 'baseline',
                 border: 1, borderColor: alpha(theme.palette.primary.main, 0.45), color: 'primary.main',
                 bgcolor: active ? alpha(theme.palette.primary.main, 0.16) : alpha(theme.palette.primary.main, 0.05),
                 '&:hover': { bgcolor: alpha(theme.palette.primary.main, 0.14) } }}>
        <GroupsOutlinedIcon sx={{ fontSize: '1.05em' }} />{label}
      </Box>
    </Tooltip>
  )
}

// ---------------------------------------------------------------- satır içi
// **kalın**, *eğik*, `kod` ve [metin](/yol) bağlantıları (iç yollar sayfayı açar, dış adresler yeni sekmede)
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|(?<![*\w])\*([^*\s][^*]*)\*(?!\*)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const key = `${m.index}`
    if (m[1]) {
      const href = m[2]
      const team = teamFromHref(href)
      if (team) {
        out.push(<TeamLink key={key} name={team} label={m[1]} />)
      } else out.push(href.startsWith('/')
        ? <MuiLink key={key} component={Link} to={href}>{m[1]}</MuiLink>
        : <MuiLink key={key} href={href} target="_blank" rel="noreferrer">{m[1]}</MuiLink>)
    } else if (m[3]) {
      out.push(<b key={key}>{m[3]}</b>)
    } else if (m[4]) {
      out.push(<Box key={key} component="code" sx={{ fontFamily: MONO_FONT, fontSize: 12.5, bgcolor: 'action.hover', px: 0.5, borderRadius: 0.5 }}>{m[4]}</Box>)
    } else {
      out.push(<i key={key}>{m[5]}</i>)
    }
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** Biçimsiz metin: bağlantının yalnız yazısı, ** ve ` işaretleri atılır (kopyalama, sıralama, grafik). */
export function plain(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1').trim()
}

// ---------------------------------------------------------------- blok ayrıştırma
type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'para'; text: string }
  | { kind: 'list'; items: { text: string; level: number; marker: string }[] }
  | { kind: 'table'; header: string[]; align: ('left' | 'right' | 'center' | undefined)[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'hr' }
  | { kind: 'gap' }

const SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const LIST_RE = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/

function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
}

export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      if (blocks.length && blocks[blocks.length - 1].kind !== 'gap') blocks.push({ kind: 'gap' })
      i++
      continue
    }
    if (/^\s*```/.test(line)) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++])
      i++
      blocks.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && SEP_RE.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = splitRow(line)
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center'
        : c.endsWith(':') ? 'right' : undefined) as 'center' | 'right' | undefined)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const cells = splitRow(lines[i])
        rows.push(header.map((_, n) => cells[n] ?? ''))
        i++
      }
      blocks.push({ kind: 'table', header, align, rows })
      continue
    }
    const heading = line.match(/^\s*(#{1,4})\s+(.*)$/)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] })
      i++
      continue
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ kind: 'hr' })
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push({ kind: 'quote', text: body.join('\n') })
      continue
    }
    if (LIST_RE.test(line)) {
      const items: { text: string; level: number; marker: string }[] = []
      while (i < lines.length && LIST_RE.test(lines[i])) {
        const m = lines[i].match(LIST_RE)!
        items.push({ level: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), marker: m[2], text: m[3] })
        i++
      }
      blocks.push({ kind: 'list', items })
      continue
    }
    const body: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() && !LIST_RE.test(lines[i]) && !/^\s*(#{1,4}\s|>|```)/.test(lines[i])
           && !(lines[i].includes('|') && i + 1 < lines.length && SEP_RE.test(lines[i + 1]))) {
      body.push(lines[i++])
    }
    blocks.push({ kind: 'para', text: body.join('\n') })
  }
  return blocks
}

// ---------------------------------------------------------------- hücre türleri
const fold = (s: string) => s.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim()

type Tone = 'success' | 'warning' | 'error' | 'info' | 'default'
// Yalnız hücrenin TAMAMI bu sözcüklerden biriyse renkli etiket olur (yanlış renklendirme olmasın).
const STATUS_TONES: Record<string, Tone> = {}
const tone = (t: Tone, words: string[]) => words.forEach((w) => { STATUS_TONES[fold(w)] = t })
tone('success', ['geçerli', 'valid', 'match', 'uyumlu', 'eşleşiyor', 'approved', 'onaylandı', 'applied', 'uygulandı',
  'good', 'ok', 'başarılı', 'geçti', 'aktif', 'evet', 'true', 'var', 'tamam', 'gönderildi', 'sent'])
tone('warning', ['yaklaşan', 'expiring', 'pending', 'bekliyor', 'onay bekliyor', 'chain_incomplete', 'zincir eksik',
  'yarım zincir', 'uyarı', 'unknown', 'not_checkable', 'kontrol edilemedi', 'atlandı', 'kuyrukta', 'queued'])
tone('error', ['süresi dolmuş', 'expired', 'doldu', 'mismatch', 'uyumsuz', 'rejected', 'reddedildi', 'revoked',
  'iptal edilmiş', 'unreachable', 'erişilemedi', 'hata', 'error', 'failed', 'başarısız', 'kaldı', 'sertifikasız',
  'nocert'])
tone('default', ['pasif', 'hayır', 'false', 'yok', 'cancelled', 'iptal', 'no_mapping', 'kapalı'])

const isNum = (s: string) => /^-?\d{1,3}([.\s]?\d{3})*([.,]\d+)?$|^-?\d+([.,]\d+)?$/.test(s.replace(/%$/, ''))
const toNum = (s: string) => Number(s.replace(/%$/, '').replace(/[\s.](?=\d{3}\b)/g, '').replace(',', '.'))
const isDaysCol = (h: string) => /kalan|gün kaldı|days?.?left|kalan_gun/i.test(h)

function daysTone(n: number): Tone {
  if (n < 0) return 'error'
  if (n <= 30) return 'warning'
  return 'success'
}

function CellChip({ label, t }: { label: ReactNode; t: Tone }) {
  const theme = useTheme()
  const color = t === 'default' ? theme.palette.text.secondary : theme.palette[t].main
  return (
    <Box component="span" sx={{
      display: 'inline-flex', alignItems: 'center', px: 0.9, py: '1px', borderRadius: 10, fontSize: 12.5,
      fontWeight: 600, whiteSpace: 'nowrap', color: t === 'default' ? 'text.secondary' : color,
      bgcolor: alpha(color, theme.palette.mode === 'dark' ? 0.22 : 0.12),
      border: 1, borderColor: alpha(color, 0.35), fontVariantNumeric: 'tabular-nums',
    }}>{label}</Box>
  )
}

// ---------------------------------------------------------------- tablo
type Col = { header: string; numeric: boolean; days: boolean; align?: 'left' | 'right' | 'center' }

function analyse(header: string[], rows: string[][], align: (string | undefined)[]): Col[] {
  return header.map((h, n) => {
    const vals = rows.map((r) => plain(r[n] ?? '')).filter((v) => v && v !== '-' && v !== '—')
    const numeric = vals.length > 0 && vals.filter(isNum).length / vals.length >= 0.8
    return { header: h, numeric, days: numeric && isDaysCol(plain(h)), align: align[n] as Col['align'] }
  })
}

function Cell({ raw, col }: { raw: string; col: Col }) {
  const text = plain(raw)
  if (col.days && isNum(text)) {
    const n = toNum(text)
    return <CellChip t={daysTone(n)} label={n < 0 ? `${text} (doldu)` : text} />
  }
  const t = STATUS_TONES[fold(text)]
  if (t && text.length <= 24 && !raw.includes('](')) return <CellChip t={t} label={text} />
  return <>{inline(raw)}</>
}

function chartColumn(cols: Col[], rows: string[][]): number {
  if (rows.length < 2 || rows.length > 30 || cols.length < 2 || cols[0].numeric) return -1
  // Sayım/dağılım tablosu: ilk sütun ad, son sayısal sütun değer
  for (let n = cols.length - 1; n > 0; n--) if (cols[n].numeric && !cols[n].days) return n
  return -1
}

export function AiTable({ header, rows, align }: { header: string[]; rows: string[][]; align: (string | undefined)[] }) {
  const theme = useTheme()
  const cols = useMemo(() => analyse(header, rows, align), [header, rows, align])
  const [sort, setSort] = useState<{ n: number; dir: 'asc' | 'desc' } | null>(null)
  const chartCol = chartColumn(cols, rows)
  const [chart, setChart] = useState(false)
  const [copied, setCopied] = useState(false)

  const sorted = useMemo(() => {
    if (!sort) return rows
    const { n, dir } = sort
    const k = (r: string[]) => plain(r[n] ?? '')
    const out = [...rows].sort((a, b) => {
      const x = k(a), y = k(b)
      const c = cols[n].numeric && isNum(x) && isNum(y) ? toNum(x) - toNum(y) : x.localeCompare(y, 'tr', { numeric: true })
      return dir === 'asc' ? c : -c
    })
    return out
  }, [rows, sort, cols])

  const copy = () => {
    const tsv = [header.map(plain), ...sorted.map((r) => r.map(plain))].map((r) => r.join('\t')).join('\n')
    try {
      void navigator.clipboard?.writeText(tsv)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* pano kapalı */ }
  }
  const download = () => exportSheet(`jumbo-ai-${new Date().toISOString().slice(0, 10)}.xlsx`, header.map(plain),
    sorted.map((r) => r.map((c, n) => (cols[n].numeric && isNum(plain(c)) ? toNum(plain(c)) : plain(c)))))

  const headBg = theme.palette.mode === 'dark' ? alpha(theme.palette.primary.main, 0.18) : alpha(theme.palette.primary.main, 0.07)
  const chartData = chartCol > 0 ? sorted.map((r) => ({ ad: plain(r[0]), deger: toNum(plain(r[chartCol])) })) : []

  return (
    <Box sx={{ my: 1, border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden', bgcolor: 'background.paper' }}>
      {chart && chartCol > 0 ? (
        <Box sx={{ px: 1, pt: 1.5, height: Math.min(560, chartData.length * 30 + 30) }} data-testid="ai-chart">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 40, top: 0, bottom: 0 }}>
              <CartesianGrid horizontal={false} stroke={theme.palette.divider} />
              <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: theme.palette.text.secondary }} />
              <YAxis type="category" dataKey="ad" width={150} tick={{ fontSize: 12, fill: theme.palette.text.primary }} />
              <Bar dataKey="deger" fill={theme.palette.primary.main} radius={[0, 4, 4, 0]} barSize={16} isAnimationActive={false}>
                <LabelList dataKey="deger" position="right" style={{ fontSize: 12, fill: theme.palette.text.primary }} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Box>
      ) : (
        <TableContainer sx={{ maxHeight: 440 }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                {cols.map((c, n) => (
                  <TableCell key={n} align={c.align ?? (c.numeric ? 'right' : 'left')} sortDirection={sort?.n === n ? sort.dir : false}
                             sx={{ bgcolor: headBg, backgroundImage: 'none', fontWeight: 700, fontSize: 12.5, py: 0.9,
                                   whiteSpace: 'nowrap', borderBottom: 1, borderColor: 'divider', color: 'text.primary', textTransform: 'none', letterSpacing: 0 }}>
                    <TableSortLabel active={sort?.n === n} direction={sort?.n === n ? sort.dir : 'asc'}
                                    onClick={() => setSort((s) => (s?.n === n ? (s.dir === 'asc' ? { n, dir: 'desc' } : null) : { n, dir: 'asc' }))}>
                      {plain(c.header)}
                    </TableSortLabel>
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((r, i) => (
                <TableRow key={i} hover sx={{ '&:nth-of-type(even)': { bgcolor: 'action.hover' }, '&:last-child td': { borderBottom: 0 } }}>
                  {cols.map((c, n) => (
                    <TableCell key={n} align={c.align ?? (c.numeric ? 'right' : 'left')}
                               sx={{ fontSize: 13.5, py: 0.75, verticalAlign: 'top', fontVariantNumeric: c.numeric ? 'tabular-nums' : undefined,
                                     fontWeight: n === 0 ? 500 : undefined, wordBreak: n === 0 ? 'break-all' : 'normal', minWidth: n === 0 ? 120 : undefined }}>
                      <Cell raw={r[n] ?? ''} col={c} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, px: 1, py: 0.25, borderTop: 1, borderColor: 'divider', color: 'text.secondary' }}>
        <Typography variant="caption" sx={{ flexGrow: 1, pl: 0.5 }}>{rows.length} satır</Typography>
        {chartCol > 0 && (
          <Tooltip title={chart ? 'Tablo olarak göster' : 'Grafik olarak göster'}>
            <IconButton size="small" aria-label={chart ? 'Tablo olarak göster' : 'Grafik olarak göster'} onClick={() => setChart((b) => !b)}>
              {chart ? <TableRowsIcon sx={{ fontSize: 17 }} /> : <BarChartIcon sx={{ fontSize: 17 }} />}
            </IconButton>
          </Tooltip>
        )}
        <Tooltip title={copied ? 'Kopyalandı' : "Tabloyu kopyala (Excel'e yapıştırılabilir)"}>
          <IconButton size="small" aria-label="Tabloyu kopyala" onClick={copy}>
            {copied ? <CheckIcon sx={{ fontSize: 16 }} color="success" /> : <ContentCopyIcon sx={{ fontSize: 15 }} />}
          </IconButton>
        </Tooltip>
        <Tooltip title="Excel olarak indir">
          <IconButton size="small" aria-label="Excel olarak indir" onClick={download}>
            <DownloadIcon sx={{ fontSize: 17 }} />
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  )
}

// ---------------------------------------------------------------- bütün cevap
export function AiText({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text])
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'gap':
            return <Box key={i} sx={{ height: 6 }} />
          case 'heading':
            return <Typography key={i} sx={{ fontWeight: 700, fontSize: b.level <= 2 ? 15.5 : 14.5, mt: 0.75, mb: 0.25 }}>{inline(b.text)}</Typography>
          case 'hr':
            return <Box key={i} sx={{ borderTop: 1, borderColor: 'divider', my: 1 }} />
          case 'code':
            return (
              <Box key={i} component="pre" sx={{ fontFamily: MONO_FONT, fontSize: 12.5, bgcolor: 'action.hover', p: 1.25,
                                                borderRadius: 1.5, overflowX: 'auto', my: 0.75, whiteSpace: 'pre' }}>{b.text}</Box>
            )
          case 'quote':
            return (
              <Box key={i} sx={{ display: 'flex', gap: 1, my: 0.75, px: 1.25, py: 1, borderRadius: 1.5, borderLeft: 3,
                                 borderColor: 'warning.main', bgcolor: (t) => alpha(t.palette.warning.main, t.palette.mode === 'dark' ? 0.16 : 0.08) }}>
                <InfoOutlinedIcon sx={{ fontSize: 18, color: 'warning.main', mt: '2px' }} />
                <Box sx={{ minWidth: 0 }}>{b.text.split('\n').map((l, n) => <Box key={n}>{inline(l)}</Box>)}</Box>
              </Box>
            )
          case 'table':
            return <AiTable key={i} header={b.header} rows={b.rows} align={b.align} />
          case 'list':
            return (
              <Box key={i} sx={{ my: 0.25 }}>
                {b.items.map((it, n) => {
                  const num = /\d/.test(it.marker)
                  return (
                    <Box key={n} sx={{ display: 'flex', gap: 0.75, pl: 0.5 + it.level * 2, py: '1px' }}>
                      <Box component="span" sx={{ flexShrink: 0, minWidth: 14, whiteSpace: 'nowrap', color: num ? 'primary.main' : 'text.secondary',
                                                  fontWeight: num ? 700 : undefined }}>
                        {num ? it.marker.replace(')', '.') : it.level ? '◦' : '•'}
                      </Box>
                      <Box sx={{ minWidth: 0 }}>{inline(it.text)}</Box>
                    </Box>
                  )
                })}
              </Box>
            )
          default:
            return <Box key={i}>{b.text.split('\n').map((l, n) => <Box key={n}>{inline(l)}</Box>)}</Box>
        }
      })}
    </>
  )
}

