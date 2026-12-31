import AppsIcon from '@mui/icons-material/Apps'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined'
import LanguageIcon from '@mui/icons-material/Language'
import SearchIcon from '@mui/icons-material/Search'
import VerifiedUserIcon from '@mui/icons-material/VerifiedUser'
import { Box, CircularProgress, Dialog, InputBase, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import type { ApplicationPage, CertificatePage, DomainPage } from '../api/types'
import { daysLeftColor, daysLeftLabel } from '../theme'
import ApplicationDetailDrawer from './ApplicationDetailDrawer'
import CertificateDetailDrawer from './CertificateDetailDrawer'
import DomainDetailDrawer from './DomainDetailDrawer'

export interface PaletteLink { to: string; label: string; icon?: ReactNode }
type Cmd = { id: string; group: string; label: string; hint?: ReactNode; icon: ReactNode; run: () => void }

/** Klavye kısayolu etiketi (⌘K, ↵, esc …) */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <Box component="kbd" sx={{ display: 'inline-grid', placeItems: 'center', minWidth: 20, height: 20, px: 0.5,
                              borderRadius: 1, border: 1, borderColor: 'divider', bgcolor: 'background.paper',
                              fontFamily: 'inherit', fontSize: 11, fontWeight: 600, color: 'text.secondary', lineHeight: 1 }}>
      {children}
    </Box>
  )
}

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** Yazarken sunucuya her tuşta gitmesin: 200 ms bekle */
function useDebounced(value: string, ms = 200) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/**
 * ⌘K / Ctrl+K hızlı arama (Yaver'den uyarlandı). Sayfalar, domainler, sertifikalar ve uygulamalar
 * arasında klavyeyle gezinme; seçilen kayıt bulunduğun sayfadan ayrılmadan detay penceresinde açılır.
 * Kayıt araması listelerin kullandığı sunucu aramasını kullanır (aynı alanlar, aynı yetki kapsamı).
 */
export default function CommandPalette({ open, onClose, pages, onToggleTheme }: {
  open: boolean; onClose: () => void; pages: PaletteLink[]; onToggleTheme: () => void
}) {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const [record, setRecord] = useState<{ kind: 'domain' | 'cert' | 'app'; id: number } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (open) { setQ(''); setIdx(0) } }, [open])

  const term = useDebounced(q.trim())
  const enabled = open && term.length >= 2
  const params = { q: term, page: 0, size: 5 }
  const domains = useQuery<DomainPage>({ queryKey: ['palette', 'domains', term], enabled,
    queryFn: async () => (await api.get('/domains/page', { params })).data })
  const certs = useQuery<CertificatePage>({ queryKey: ['palette', 'certs', term], enabled,
    queryFn: async () => (await api.get('/certificates/page', { params })).data })
  const apps = useQuery<ApplicationPage>({ queryKey: ['palette', 'apps', term], enabled,
    queryFn: async () => (await api.get('/applications/page', { params })).data })
  const loading = enabled && (domains.isFetching || certs.isFetching || apps.isFetching)

  const cmds = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => { onClose(); navigate(to) }
    const openRec = (kind: 'domain' | 'cert' | 'app', id: number) => () => { onClose(); setRecord({ kind, id }) }
    const t = q.trim().toLocaleLowerCase('tr')
    const has = (s: string) => !t || s.toLocaleLowerCase('tr').includes(t)
    const days = (d?: number | null) => d === null || d === undefined ? undefined : (
      <Box component="span" sx={{ color: `${daysLeftColor(d) === 'default' ? 'text' : daysLeftColor(d)}.main`, fontWeight: 600 }}>
        {daysLeftLabel(d)}
      </Box>
    )
    const out: Cmd[] = []
    if (enabled) {
      for (const d of domains.data?.items ?? []) out.push({
        id: `d${d.id}`, group: 'Domainler', label: d.domain, icon: <LanguageIcon fontSize="small" />,
        hint: days(d.server_days_left) ?? d.sy_team?.name, run: openRec('domain', d.id) })
      for (const { cert: c } of (certs.data?.items ?? []).slice(0, 5)) out.push({
        id: `c${c.id}`, group: 'SSL Sertifikaları', label: c.standard_name || c.name, icon: <VerifiedUserIcon fontSize="small" />,
        hint: days(c.days_left), run: openRec('cert', c.id) })
      for (const a of apps.data?.items ?? []) out.push({
        id: `a${a.id}`, group: 'Uygulamalar', label: a.app_name, icon: <AppsIcon fontSize="small" />,
        hint: a.server_name ?? undefined, run: openRec('app', a.id) })
    }
    out.push(...pages.filter((p) => has(p.label)).map((p) => ({
      id: `p${p.to}`, group: 'Sayfalar', label: p.label, icon: p.icon ?? <ArrowForwardIcon fontSize="small" />, run: go(p.to) })))
    if (has('Temayı değiştir açık koyu')) out.push({
      id: 'theme', group: 'Eylemler', label: 'Temayı değiştir (açık/koyu)', icon: <DarkModeOutlinedIcon fontSize="small" />,
      run: () => { onToggleTheme(); onClose() } })
    return out
  }, [q, enabled, domains.data, certs.data, apps.data, pages, navigate, onClose, onToggleTheme])

  useEffect(() => { setIdx(0) }, [q, cmds.length])
  useEffect(() => { listRef.current?.querySelector(`[data-idx="${idx}"]`)?.scrollIntoView({ block: 'nearest' }) }, [idx])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, cmds.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)) }
    if (e.key === 'Enter') { e.preventDefault(); cmds[idx]?.run() }
  }

  let lastGroup = ''
  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-label="Hızlı arama"
              slotProps={{ paper: { sx: { position: 'fixed', top: '12vh', m: 0, width: 'min(640px, calc(100% - 32px))', overflow: 'hidden' } },
                           backdrop: { sx: { backdropFilter: 'blur(3px)', bgcolor: 'rgba(10,11,14,0.35)' } } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          {loading ? <CircularProgress size={20} /> : <SearchIcon sx={{ color: 'text.secondary' }} />}
          <InputBase autoFocus fullWidth placeholder="Domain, sertifika, uygulama veya sayfa ara…" value={q}
                     onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} sx={{ fontSize: 16 }}
                     inputProps={{ 'aria-label': 'Ara', role: 'combobox', 'aria-expanded': true, 'aria-controls': 'palette-list' }} />
          <Kbd>esc</Kbd>
        </Box>
        <Box ref={listRef} id="palette-list" role="listbox" sx={{ maxHeight: 420, overflowY: 'auto', p: 1 }}>
          {cmds.length === 0 && !loading && (
            <Typography variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>
              "{q}" için sonuç yok. Domain adının bir kısmını, sertifika adını veya sunucu adını deneyin.
            </Typography>
          )}
          {cmds.map((c, i) => {
            const header = c.group !== lastGroup ? (lastGroup = c.group) : null
            return (
              <Box key={c.id}>
                {header && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1.5, pt: 1.25, pb: 0.5, fontWeight: 700 }}>{header}</Typography>}
                <Box data-idx={i} role="option" aria-selected={i === idx} onMouseEnter={() => setIdx(i)} onClick={c.run}
                     sx={(t) => ({ display: 'flex', alignItems: 'center', gap: 1.5, px: 1.5, height: 40, borderRadius: 2, cursor: 'pointer',
                                   bgcolor: i === idx ? alpha(t.palette.primary.main, t.palette.mode === 'dark' ? 0.16 : 0.08) : 'transparent' })}>
                  <Box sx={{ display: 'grid', placeItems: 'center', width: 20, color: i === idx ? 'primary.main' : 'text.secondary' }}>{c.icon}</Box>
                  <Typography variant="body2" noWrap sx={{ flexGrow: 1, fontWeight: 500 }}>{c.label}</Typography>
                  {c.hint && <Typography variant="caption" color="text.secondary" noWrap sx={{ flexShrink: 0 }}>{c.hint}</Typography>}
                </Box>
              </Box>
            )
          })}
        </Box>
        <Box sx={{ display: 'flex', gap: 2, px: 2, py: 1, borderTop: 1, borderColor: 'divider', bgcolor: 'background.default',
                   color: 'text.secondary', fontSize: 12 }}>
          <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> gezin</span><span><Kbd>↵</Kbd> aç</span>
          <Box component="span" sx={{ ml: 'auto' }}>En az 2 harf yazınca kayıtlar da aranır</Box>
        </Box>
      </Dialog>
      <DomainDetailDrawer domainId={record?.kind === 'domain' ? record.id : null} onClose={() => setRecord(null)} />
      <CertificateDetailDrawer certId={record?.kind === 'cert' ? record.id : null} onClose={() => setRecord(null)}
                               onSelectCert={(id) => setRecord({ kind: 'cert', id })} />
      <ApplicationDetailDrawer appId={record?.kind === 'app' ? record.id : null} onClose={() => setRecord(null)} />
    </>
  )
}
