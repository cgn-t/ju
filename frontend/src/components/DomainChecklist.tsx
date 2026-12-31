// Domain Kontrol Çizelgesi (v3.9.55): bir domain için gereken her şeyin tek ekranda kontrolü.
// Durum ikonları sertifika yönetim ürünlerindeki gibi: yeşil daire içinde tik (Tamam), turuncu üçgen
// (Uyarı), kırmızı daire içinde çarpı (Sorun), gri çizgili daire (Kontrol edilemedi / Gerekmiyor).
import AutorenewOutlinedIcon from '@mui/icons-material/AutorenewOutlined'
import CancelIcon from '@mui/icons-material/Cancel'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import DnsOutlinedIcon from '@mui/icons-material/DnsOutlined'
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import LanOutlinedIcon from '@mui/icons-material/LanOutlined'
import RefreshIcon from '@mui/icons-material/Refresh'
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlineOutlined'
import VerifiedUserOutlinedIcon from '@mui/icons-material/VerifiedUserOutlined'
import WarningIcon from '@mui/icons-material/Warning'
import { Box, Button, Link, Skeleton, Stack, Typography } from '@mui/material'
import { alpha, useTheme, type Theme } from '@mui/material/styles'
import { useQuery } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { api } from '../api/client'
import type { ChecklistItem, ChecklistStatus, ChecklistSummary, DomainChecklist } from '../api/types'
import { exportSheet } from '../utils/exportSheet'
import { CARD_SX } from './DetailCards'
import QueryError from './QueryError'

type Pal = 'success' | 'warning' | 'error'
const PAL: Record<ChecklistStatus, Pal | null> = { ok: 'success', warn: 'warning', bad: 'error', na: null }
export const statusColor = (t: Theme, s: ChecklistStatus) => {
  const p = PAL[s]
  return p ? t.palette[p].main : t.palette.text.disabled
}
const STATUS_WORD: Record<ChecklistStatus, string> = { ok: 'Tamam', warn: 'Uyarı', bad: 'Sorun', na: 'Bakılmadı' }

export function StatusIcon({ status, size = 18 }: { status: ChecklistStatus; size?: number }) {
  const sx = { fontSize: size, color: (t: Theme) => statusColor(t, status), flex: 'none' }
  if (status === 'ok') return <CheckCircleIcon sx={sx} />
  if (status === 'warn') return <WarningIcon sx={sx} />
  if (status === 'bad') return <CancelIcon sx={sx} />
  return <RemoveCircleOutlineIcon sx={sx} />
}

const GROUP_ICON: Record<string, ReactElement> = {
  owner: <GroupsOutlinedIcon />, dns: <DnsOutlinedIcon />, cert: <VerifiedUserOutlinedIcon />,
  live: <LanOutlinedIcon />, renewal: <AutorenewOutlinedIcon />,
}

export const ACTION_LABEL: Record<string, string> = {
  internal: 'Kurum İçi Bilgiler', certs: 'Sertifikalar', live: 'Canlı Doğrulama', apps: 'Uygulamalar',
  proposals: 'Onaya git', discovery: 'Keşfe git', deployments: 'Dağıtım', policy: 'Uyum',
}

function worst(items: ChecklistItem[]): ChecklistStatus {
  if (items.some((i) => i.status === 'bad')) return 'bad'
  if (items.some((i) => i.status === 'warn')) return 'warn'
  return items.some((i) => i.status === 'ok') ? 'ok' : 'na'
}

/** Yeşil/turuncu/kırmızı (ve gri) dilimli halka; ortada kontrol edilebilenlerin yüzde kaçı tamam. */
export function ChecklistRing({ s, size = 120 }: { s: ChecklistSummary; size?: number }) {
  const t = useTheme()
  const r = size / 2 - 9, c = 2 * Math.PI * r, gap = s.total > 1 ? 3 : 0, mid = size / 2
  let off = 0
  const seg = (n: number, color: string, key: string) => {
    if (!n) return null
    const len = Math.max((c * n) / s.total - gap, 1)
    const el = <circle key={key} cx={mid} cy={mid} r={r} fill="none" stroke={color} strokeWidth={11}
                       strokeDasharray={`${len} ${c}`} strokeDashoffset={-off} transform={`rotate(-90 ${mid} ${mid})`} />
    off += (c * n) / s.total
    return el
  }
  return (
    <Box sx={{ position: 'relative', width: size, height: size, flex: 'none' }} data-testid="checklist-ring">
      <svg width={size} height={size} style={{ display: 'block' }}>
        <circle cx={mid} cy={mid} r={r} fill="none" strokeWidth={11} stroke={alpha(t.palette.text.primary, 0.08)} />
        {seg(s.ok, t.palette.success.main, 'ok')}
        {seg(s.warn, t.palette.warning.main, 'warn')}
        {seg(s.bad, t.palette.error.main, 'bad')}
        {seg(s.na, alpha(t.palette.text.primary, 0.22), 'na')}
      </svg>
      <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <Typography sx={{ fontSize: size / 4.2, fontWeight: 750, lineHeight: 1 }}>{s.percent === null ? '—' : `%${s.percent}`}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5 }}>{s.ok} / {s.checked} kontrol</Typography>
      </Box>
    </Box>
  )
}

function CountTile({ status, n }: { status: ChecklistStatus; n: number }) {
  return (
    <Stack direction="row" spacing={1} sx={{ ...CARD_SX, borderRadius: '10px', px: 1.5, py: 0.75, alignItems: 'center' }}>
      <StatusIcon status={status} size={20} />
      <Box>
        <Typography sx={{ fontWeight: 750, fontSize: 18, lineHeight: 1.1 }}>{n}</Typography>
        <Typography variant="caption" color="text.secondary">{STATUS_WORD[status]}</Typography>
      </Box>
    </Stack>
  )
}

function GroupCard({ label, icon, items, onAction }: {
  label: string; icon: ReactElement; items: ChecklistItem[]; onAction: (a: string) => void
}) {
  const w = worst(items)
  const checked = items.filter((i) => i.status !== 'na').length
  const ok = items.filter((i) => i.status === 'ok').length
  const skipped = items.length - checked
  return (
    <Box sx={{ ...CARD_SX, p: 1.75, mb: 2 }} data-testid={`checklist-group-${label}`}>
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center', mb: 0.75 }}>
        <Box sx={(t) => ({ width: 32, height: 32, borderRadius: '9px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                           bgcolor: alpha(statusColor(t, w), 0.12), color: statusColor(t, w), '& svg': { fontSize: 19 } })}>{icon}</Box>
        <Typography variant="subtitle2" sx={{ fontWeight: 700, flexGrow: 1 }}>{label}</Typography>
        <Box sx={(t) => ({ width: 64, height: 6, borderRadius: 3, overflow: 'hidden', bgcolor: alpha(t.palette.text.primary, 0.08) })}>
          <Box sx={(t) => ({ height: '100%', width: `${checked ? (ok / checked) * 100 : 0}%`, bgcolor: statusColor(t, w) })} />
        </Box>
        <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary', whiteSpace: 'nowrap' }}>
          {checked ? `${ok}/${checked}` : '—'}{skipped ? <Box component="span" sx={{ fontWeight: 400 }}> ({skipped} bakılmadı)</Box> : null}
        </Typography>
      </Stack>
      {items.map((i) => (
        <Stack key={i.key} direction="row" data-testid={`checklist-${i.key}`} data-status={i.status}
               sx={(t) => ({ alignItems: 'center', gap: 1.5, py: 0.9, pl: 1.25, pr: 0.5,
                             borderTop: 1, borderColor: 'divider',
                             borderLeft: `3px solid ${i.status === 'warn' || i.status === 'bad' ? statusColor(t, i.status) : 'transparent'}`,
                             opacity: i.status === 'na' ? 0.8 : 1 })}>
          <Box sx={{ minWidth: 0, flex: '1 1 52%' }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{i.label}</Typography>
            {i.detail && <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>{i.detail}</Typography>}
          </Box>
          <Stack direction="row" spacing={0.75} sx={(t) => ({ alignItems: 'center', flex: '0 0 auto', minWidth: 120,
                                                             color: i.status === 'na' ? t.palette.text.secondary : statusColor(t, i.status) })}>
            <StatusIcon status={i.status} />
            <Typography variant="body2" sx={{ fontWeight: 600, color: 'inherit', whiteSpace: 'nowrap' }}>{i.result}</Typography>
          </Stack>
          <Box sx={{ flex: '0 0 auto', minWidth: 132, textAlign: 'right' }}>
            {i.action && (
              <Link component="button" type="button" underline="hover" onClick={() => onAction(i.action!)}
                    sx={{ fontWeight: 600, fontSize: 13, display: 'inline-flex', alignItems: 'center' }}>
                {ACTION_LABEL[i.action] ?? i.action}<ChevronRightIcon sx={{ fontSize: 16 }} />
              </Link>
            )}
          </Box>
        </Stack>
      ))}
    </Box>
  )
}

export function useDomainChecklist(domainId: number | null) {
  return useQuery<DomainChecklist>({
    queryKey: ['domain', domainId, 'checklist'],
    queryFn: async () => (await api.get(`/domains/${domainId}/checklist`)).data,
    enabled: domainId !== null,
  })
}

export default function DomainChecklistTab({ domainId, domainName, onAction, onRecheck, rechecking }: {
  domainId: number; domainName: string; onAction: (a: string) => void; onRecheck: () => void; rechecking: boolean
}) {
  const { data, isLoading, isError, error, refetch } = useDomainChecklist(domainId)
  if (isError) return <QueryError error={error} onRetry={() => refetch()} />
  if (isLoading || !data) return <Skeleton variant="rounded" height={420} />
  const s = data.summary
  const byGroup = (k: string) => data.items.filter((i) => i.group === k)
  const groups = data.groups.filter((g) => byGroup(g.key).length)
  const left = groups.slice(0, 3), right = groups.slice(3)
  const firstBad = data.items.find((i) => i.status === 'bad')
  const title = s.bad ? 'Domain hazır değil' : data.reach.unreachable ? 'Kontrol edilebilen maddelerde sorun yok'
    : s.warn ? 'Domain hazır, uyarılar var' : 'Domain hazır'
  const titleStatus: ChecklistStatus = s.bad ? 'bad' : s.warn ? 'warn' : 'ok'
  const checkedAt = data.reach.checked_at ? new Date(data.reach.checked_at).toLocaleString('tr-TR') : null
  const download = () => exportSheet(`kontrol-cizelgesi-${domainName}.xlsx`, ['Grup', 'Madde', 'Sonuç', 'Durum', 'Açıklama'],
    data.items.map((i) => [data.groups.find((g) => g.key === i.group)?.label ?? i.group, i.label, i.result, STATUS_WORD[i.status], i.detail]))

  return (
    <Stack spacing={2}>
      {data.reach.unreachable && (
        <Box data-testid="checklist-unreachable"
             sx={(t) => ({ ...CARD_SX, p: 2, display: 'flex', gap: 1.5, alignItems: 'flex-start',
                           bgcolor: alpha(t.palette.text.primary, t.palette.mode === 'dark' ? 0.06 : 0.035),
                           borderLeft: `4px solid ${t.palette.text.disabled}` })}>
          <RemoveCircleOutlineIcon sx={{ color: 'text.secondary', mt: 0.25 }} />
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>Jumbo bu domaine bağlanamıyor</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
              {data.reach.error ? <b>{data.reach.error}</b> : 'Bağlantı kurulamadı'}{checkedAt ? ` (son deneme: ${checkedAt})` : ''}.
              {' '}Sunucuya bağlanmayı gerektiren <b>{data.reach.skipped ?? s.na} madde kontrol edilemedi</b>; gri görünür ve yüzdeye katılmaz.
              Kayıtlardan ve DNS'ten yapılan kontroller çalışmaya devam ediyor.
            </Typography>
            <Button size="small" variant="outlined" startIcon={<RefreshIcon />} sx={{ mt: 1.25 }}
                    disabled={rechecking} onClick={onRecheck}>
              {rechecking ? 'Deneniyor…' : 'Tekrar dene'}
            </Button>
          </Box>
        </Box>
      )}

      <Box sx={{ ...CARD_SX, p: { xs: 2, md: 2.5 }, display: 'flex', gap: 2.5, alignItems: 'center', flexWrap: 'wrap' }}>
        <ChecklistRing s={s} />
        <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <StatusIcon status={titleStatus} size={22} />
            <Typography variant="h6" sx={{ fontWeight: 700, fontSize: 18 }}>{title}</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {firstBad ? <>Kırmızılar yenilemeden önce çözülmeli. En acil: <b>{firstBad.label}</b> ({firstBad.result}).</>
              : s.warn ? 'Kırmızı madde yok; turuncu uyarıları gözden geçirin.'
                : 'Kontrol edilebilen bütün maddeler tamam.'}
          </Typography>
          <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1.5, flexWrap: 'wrap' }}>
            <CountTile status="ok" n={s.ok} />
            <CountTile status="warn" n={s.warn} />
            <CountTile status="bad" n={s.bad} />
            {s.na > 0 && <CountTile status="na" n={s.na} />}
          </Stack>
        </Box>
        <Stack spacing={1} sx={{ alignItems: 'flex-end' }}>
          {checkedAt && <Typography variant="caption" color="text.secondary">Son canlı kontrol: {checkedAt}</Typography>}
          <Button size="small" variant="outlined" startIcon={<RefreshIcon />} disabled={rechecking} onClick={onRecheck}>
            {rechecking ? 'Kontrol ediliyor…' : 'Şimdi Kontrol Et'}
          </Button>
          <Button size="small" variant="outlined" startIcon={<FileDownloadOutlinedIcon />} onClick={download}>Excel</Button>
        </Stack>
      </Box>

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, alignItems: 'start' }}>
        {[left, right].map((col, ci) => (
          <Box key={ci}>
            {col.map((g) => (
              <GroupCard key={g.key} label={g.label} icon={GROUP_ICON[g.key] ?? <DnsOutlinedIcon />}
                         items={byGroup(g.key)} onAction={onAction} />
            ))}
          </Box>
        ))}
      </Box>
      <Typography variant="caption" color="text.secondary">
        Çizelge kayıtlardan, son canlı doğrulamadan, keşif/CT bulgularından ve uyum kurallarından hesaplanır; hiçbir şeyi değiştirmez.
        "Şimdi Kontrol Et" canlı doğrulamayı yeniden çalıştırır.
      </Typography>
    </Stack>
  )
}

/** Domainler listesindeki küçük özet: renkli çubuk + "18/22". */
export function ChecklistMini({ s }: { s?: ChecklistSummary | null }) {
  if (!s) return <Typography variant="body2" color="text.secondary">—</Typography>
  const seg = (n: number, st: ChecklistStatus) => n > 0 && (
    <Box key={st} sx={(t) => ({ width: `${(n / s.total) * 100}%`, bgcolor: st === 'na' ? alpha(t.palette.text.primary, 0.15) : statusColor(t, st) })} />
  )
  const st = s.first_issue_status
  return (
    <Box title={s.first_issue ? `İlk sorun: ${s.first_issue}` : 'Bütün maddeler tamam'}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Box sx={{ display: 'flex', flex: '1 1 auto', maxWidth: 110, height: 8, borderRadius: 4, overflow: 'hidden' }}>
          {seg(s.ok, 'ok')}{seg(s.warn, 'warn')}{seg(s.bad, 'bad')}{seg(s.na, 'na')}
        </Box>
        <Typography variant="body2" sx={{ fontWeight: 650, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{s.ok}/{s.checked}</Typography>
        {/* Uyarı yorgunluğu: listede yalnız gerçek sorun (kırmızı) simgeyle işaretlenir; "eksik bilgi"
            türü uyarılar çubuktaki turuncu dilim ve alttaki metinle görünür, her satıra ünlem konmaz. */}
        {st === 'bad' && <StatusIcon status={st} size={16} />}
      </Stack>
      {s.first_issue && (
        <Typography variant="caption" noWrap component="div"
                    sx={{ color: st === 'bad' ? 'error.main' : 'text.secondary', fontWeight: st === 'bad' ? 600 : 400 }}>
          {s.first_issue}
        </Typography>
      )}
    </Box>
  )
}
