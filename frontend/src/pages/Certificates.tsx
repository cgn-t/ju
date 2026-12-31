import { richToPlain } from '../utils/richText'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import AddIcon from '@mui/icons-material/Add'
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline'
import CloudSyncIcon from '@mui/icons-material/CloudSync'
import DeleteIcon from '@mui/icons-material/DeleteOutlined'
import FileDownloadIcon from '@mui/icons-material/FileDownload'
import GridViewIcon from '@mui/icons-material/GridView'
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown'
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight'
import LanguageIcon from '@mui/icons-material/Language'
import PauseCircleOutlineIcon from '@mui/icons-material/PauseCircleOutlined'
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutlined'
import TableRowsIcon from '@mui/icons-material/TableRows'
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess'
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore'
import VisibilityIcon from '@mui/icons-material/VisibilityOutlined'
import {
  Alert,
  Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, Paper, Skeleton, Table, TableBody,
  TableCell, TableContainer, TableHead, TableRow, ToggleButton, ToggleButtonGroup,
  Tooltip, Typography, useMediaQuery,
} from '@mui/material'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { useMemo, useState } from 'react'
import { api, apiErrorMessage } from '../api/client'
import { certLabel, type Certificate, type CertificatePage, type CertificateTreeRow } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import CertificateDetailDrawer from '../components/CertificateDetailDrawer'
import CertificateImportDialog from '../components/CertificateImportDialog'
import ChainCheckDialog from '../components/ChainCheckDialog'
import StandardNameBulkDialog from '../components/StandardNameBulkDialog'
import { useFeatures } from '../hooks/useFeatures'
import { ColHeaderCell, ColumnFilterMenu, useColumnFilters, type ColDef } from '../components/ColumnFilters'
import { StatusPill, type Tone } from '../components/DetailCards'
import ListPagination from '../components/ListPagination'
import { ActiveFilters, DaysLeftPill, EmptyState, ListCard, RowMenu, SearchBox, ToggleChip } from '../components/ListKit'
import PageHeader from '../components/PageHeader'
import QueryError from '../components/QueryError'
import SkiText from '../components/SkiText'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { daysLeftColor, daysLeftLabel, environmentColor, environmentLabel, nodeColors, sourceLabel } from '../theme'
import { exportSheet } from '../utils/exportSheet'
import { useDebounced, usePaging } from '../hooks/usePaging'
import { useUrlId, useUrlState } from '../hooks/useUrlState'

const toneOf = (d: number | null | undefined): Tone => { const c = daysLeftColor(d); return c === 'default' ? 'default' : c }

const TYPE_LABEL: Record<string, string> = { root: 'R', intermediate: 'I', leaf: 'L' }
const TYPE_FULL: Record<string, string> = {
  root: 'Root', intermediate: 'Intermediate', leaf: 'Leaf',
}

// Kolon-başı (huni) filtreleri. Kaynak + Geçerlilik durum kolonları; gerisi metin.
const KNOWN_SRC = new Set(['vault', 'live', 'discovery', 'ct'])
function validityBucket(days: number | null | undefined): string {
  if (days === null || days === undefined) return 'none'
  if (days < 0) return 'expired'
  if (days <= 30) return 'expiring'
  return 'valid'
}
const SRC_OPTS = [
  { value: 'all', label: 'Tümü' },
  { value: 'manual', label: 'Manuel' },
  { value: 'vault', label: 'Vault' },
  { value: 'live', label: 'Canlı' },
  { value: 'discovery', label: 'Ağ Keşfi' },
  { value: 'ct', label: 'CT Log' },
]
const VAL_OPTS = [
  { value: 'all', label: 'Tümü' },
  { value: 'valid', label: 'Geçerli' },
  { value: 'expiring', label: 'Yaklaşan (≤30g)' },
  { value: 'expired', label: 'Süresi Dolmuş' },
  { value: 'none', label: 'Tarihsiz' },
]
const ENV_OPTS = [
  { value: 'all', label: 'Tümü' },
  { value: 'prod', label: 'Prod' },
  { value: 'test', label: 'Test' },
  { value: 'none', label: 'Belirtilmemiş' },
]
const CERT_COLS: ColDef<Certificate>[] = [
  { key: 'name', label: 'Ad', kind: 'text', get: (c) => certLabel(c) },
  { key: 'ski', label: 'SKI', kind: 'text', get: (c) => c.subject_key_identifier },
  { key: 'saniss', label: 'SAN / Issuer', kind: 'text', get: (c) => c.san || c.issuer },
  { key: 'source', label: 'Kaynak', kind: 'status', options: SRC_OPTS,
    get: (c) => (KNOWN_SRC.has(c.source ?? '') ? (c.source as string) : 'manual') },
  { key: 'environment', label: 'Ortam', kind: 'status', options: ENV_OPTS,
    get: (c) => c.environment ?? 'none' },
  { key: 'valid', label: 'Geçerlilik', kind: 'status', options: VAL_OPTS,
    get: (c) => validityBucket(c.days_left) },
]

// İşlemler VE Geçerlilik birlikte sağa sabitlenir (sticky): tablo yan kaydırma
// gerektirdiğinde "durum + aksiyon" ikilisi hep tam görünür kalır — taşma olduğunda yalnız
// ortadaki ikincil kolonlar (SKI/SAN/Kaynak/Ortam, zaten detay çekmecesinde de var) kayar.
// İki kolon birbirine bitişik sabitlendiği için Geçerlilik, İşlemler'in ALTINDA kalmaz.
// İşlemler'in genişliği buton sayısına göre değişir (admin: göz+duraklat+sil, diğer: yalnız göz).
const ACTIONS_COL_WIDTH = { admin: 96, other: 60 }
const stickyCellSx = (right: number, head = false) => ({
  position: 'sticky' as const, right,
  ...(head ? {} : { bgcolor: 'background.paper' }),
  boxShadow: right === 0 ? '-6px 0 6px -6px rgba(0,0,0,0.35)' : undefined,
  '.MuiTableRow-hover:hover &': { bgcolor: 'action.hover' },
})

export default function Certificates() {
  useDocumentTitle('SSL Sertifikaları')
  const { canEdit, isAdmin } = useAuth()
  // İşlemler kolonundaki buton sayısı role göre değişir (admin: göz+duraklat+sil, diğer: yalnız
  // göz) — Geçerlilik'in sticky right ofseti bu genişliğe göre ayarlanır ki üst üste binmesin.
  const actionsColWidth = isAdmin ? ACTIONS_COL_WIDTH.admin : ACTIONS_COL_WIDTH.other
  const { enqueueSnackbar } = useSnackbar()
  const queryClient = useQueryClient()
  const [view, setView] = useUrlState<'table' | 'cards'>('view', 'table', ['table', 'cards'])
  const [search, setSearch] = useUrlState<string>('q', '')
  const [importOpen, setImportOpen] = useState(false)
  const [chainCheckOpen, setChainCheckOpen] = useState(false)
  const [namingOpen, setNamingOpen] = useState(false)
  const [namingNoEnv, setNamingNoEnv] = useState(false)
  const features = useFeatures()
  const [detailId, setDetailId] = useUrlId('cert')
  const [deleteTarget, setDeleteTarget] = useState<Certificate | null>(null)
  const [deactivateTarget, setDeactivateTarget] = useState<Certificate | null>(null)
  // Tablo ağacında kapalı düğümler sunucuya gider (altları sayfalamadan önce çıkarılır).
  // all=true: "Tümünü Kapat" — ids o durumda AÇIK bırakılanlardır.
  const [collapsed, setCollapsed] = useState<{ all: boolean; ids: Set<number> }>({ all: false, ids: new Set() })
  const [collapsedGroups, setCollapsedGroups] = useState<Set<number>>(new Set())
  const [inactiveParam, setInactiveParam] = useUrlState<string>('inactive', '')
  const showInactive = inactiveParam === '1'
  const setShowInactive = (on: boolean) => setInactiveParam(on ? '1' : '')
  // Kart görünümünde iki kolon ancak çok geniş ekranda: dar panelde ad sütunu ezilmesin
  const twoCols = useMediaQuery('(min-width:1800px)')

  const cf = useColumnFilters(CERT_COLS, { urlPrefix: 'f_' })  // kolon-başı (huni) filtreleri
  // Arama + kolon filtreleri → sunucu sorgusu (gecikmeli). Sayfa yalnız görünen satırları çeker.
  const filterParams = useDebounced(JSON.stringify({
    q: search.trim() || undefined, is_active: showInactive ? undefined : true, ...cf.params,
  }))
  const paging = usePaging(filterParams)
  const treeParams = view === 'table' && !cf.anyActive
    ? (collapsed.all
        ? { collapse_all: true, expanded: [...collapsed.ids].join(',') || undefined }
        : { collapsed: [...collapsed.ids].join(',') || undefined })
    : {}
  const { data, isLoading, isFetching, isError, error, refetch } = useQuery<CertificatePage>({
    queryKey: ['certificates', 'page', filterParams, treeParams, paging.page, paging.size],
    queryFn: async () => (await api.get('/certificates/page', {
      params: { ...JSON.parse(filterParams), ...treeParams, page: paging.page, size: paging.size },
    })).data,
    // Filtre/arama değişince listeyi koruyup skeleton'a düşme → "Pasifleri göster" tıklamasında
    // tablo çökmez, sayfa yukarı kaymaz.
    placeholderData: keepPreviousData,
  })
  const pageRows = data?.items ?? []

  const toggleActive = useMutation({
    // Pasife alma bilgilendirme tetikler (bağlı domain SY ekiplerine); aktifleştirme sade PUT.
    mutationFn: async (cert: Certificate) => {
      if (cert.is_active) return (await api.post(`/certificates/${cert.id}/deactivate`)).data
      return (await api.put(`/certificates/${cert.id}`, { is_active: true })).data
    },
    onSuccess: (data, cert) => {
      if (!cert.is_active) {
        enqueueSnackbar('Sertifika aktifleştirildi', { variant: 'success' })
      } else if (data?.bound_domains?.length) {
        enqueueSnackbar(data.message,
                        { variant: data.mail_sent ? 'success' : 'warning', autoHideDuration: 7000 })
      } else {
        enqueueSnackbar('Sertifika pasife alındı', { variant: 'success' })
      }
      queryClient.invalidateQueries({ queryKey: ['certificates'] })
      queryClient.invalidateQueries({ queryKey: ['cert-map'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard'] })
      setDeactivateTarget(null)
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => api.delete(`/certificates/${id}`),
    onSuccess: () => {
      enqueueSnackbar('Sertifika silindi', { variant: 'success' })
      queryClient.invalidateQueries({ queryKey: ['certificates'] })
      queryClient.invalidateQueries({ queryKey: ['cert-map'] })
      setDeleteTarget(null)
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  const vaultSync = useMutation({
    mutationFn: async () =>
      (await api.post<{ created: number; updated: number; skipped: number; errors: string[] }>(
        '/certificates/vault-sync')).data,
    onSuccess: (r) => {
      enqueueSnackbar(`Vault: ${r.created} yeni, ${r.updated} güncellendi, ${r.skipped} atlandı`,
                      { variant: r.errors.length ? 'warning' : 'success' })
      if (r.errors.length) console.warn('vault-sync hataları:', r.errors)
      queryClient.invalidateQueries({ queryKey: ['certificates'] })
      queryClient.invalidateQueries({ queryKey: ['cert-map'] })
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  // Yenileme zinciri: halef adı sunucudan gelir (superseded_by_name)
  const successorName = (c: Certificate) => c.superseded_by_name ?? `#${c.superseded_by_id}`

  const handleExport = async () => {
    // Filtrelenen TÜM sertifikalar (yalnız görünen sayfa değil)
    let certs: Certificate[]
    try {
      certs = (await api.get<CertificatePage>('/certificates/page', {
        params: { ...JSON.parse(filterParams), all: true },
      })).data.items.map((r) => r.cert)
    } catch (e) {
      enqueueSnackbar(apiErrorMessage(e), { variant: 'error' })
      return
    }
    // DB'deki tüm sertifika kolonları (PEM gövdesi hariç) — eksiksiz dışa aktarım
    exportSheet('sertifikalar.xlsx',
      ['name', 'cert_type', 'serial_number', 'subject_key_identifier', 'authority_key_identifier',
       'fingerprint_sha256', 'subject', 'issuer', 'san', 'extended_key_usage',
       'valid_from', 'valid_to', 'kalan_gun', 'aktif', 'yeni_sertifika', 'internal', 'ortam', 'kaynak', 'vault_path',
       'auto_renew', 'satin_alan', 'olusturan', 'notlar', 'olusturulma', 'domainler', 'standart_ad'],
      certs.map((c) => [c.name, c.cert_type, c.serial_number, c.subject_key_identifier,
                                c.authority_key_identifier, c.fingerprint_sha256, c.subject,
                                c.issuer, c.san, c.extended_key_usage, c.valid_from, c.valid_to,
                                c.days_left, c.is_active ? 'evet' : 'hayir',
                                // yenileme zinciri: yerine geçen kaydın adı (varsa)
                                c.superseded_by_id ? successorName(c) : '',
                                c.is_internal ? 'evet' : 'hayir', environmentLabel(c.environment),
                                c.source, c.vault_path,
                                c.auto_renew ? 'evet' : 'hayir', c.purchased_by, c.creator,
                                richToPlain(c.notes), c.created_at,
                                c.domains.map((d) => `${d.domain}(${d.mapping_type})`).join(' '),
                                c.standard_name ?? '']))
  }

  // Tablo satırları sunucudan ağaç sırasında + derinlikle gelir (kolon filtresi varsa düz liste)
  const displayRows = pageRows

  const toggle = (id: number) =>
    setCollapsed((prev) => {
      const ids = new Set(prev.ids)
      if (ids.has(id)) ids.delete(id)
      else ids.add(id)
      return { all: prev.all, ids }
    })
  const isCollapsed = (id: number) => (collapsed.all ? !collapsed.ids.has(id) : collapsed.ids.has(id))

  // Kart görünümü: sayfadaki satırlar kök zincirine göre gruplanır. Grup sayfanın ortasında
  // başlıyorsa başlık yine kökün adını ve tüm zincirin özetini (sunucudan) gösterir.
  const chainGroups = useMemo(() => {
    const groups: { rootId: number; rootName: string; continued: boolean; members: CertificateTreeRow[] }[] = []
    for (const row of pageRows) {
      const last = groups[groups.length - 1]
      if (last && last.rootId === row.root_id) last.members.push(row)
      else groups.push({ rootId: row.root_id, rootName: row.root_name, continued: row.cert.id !== row.root_id, members: [row] })
    }
    return groups
  }, [pageRows])

  const toggleGroup = (id: number) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  // Panelleri tahmini yüksekliğe göre kolonlara dengeli dağıt — grid'in aksine
  // kısa panellerin altında ölü boşluk bırakmaz
  const panelColumns = useMemo(() => {
    const cols: (typeof chainGroups)[] = twoCols ? [[], []] : [[]]
    const heights = cols.map(() => 0)
    for (const g of chainGroups) {
      const open = !collapsedGroups.has(g.rootId)
      const h = g.members.length === 1 ? 58 : 58 + (open ? g.members.length * 40 + 12 : 0)
      const idx = heights.indexOf(Math.min(...heights))
      cols[idx].push(g)
      heights[idx] += h + 16
    }
    return cols
  }, [chainGroups, collapsedGroups, twoCols])

  // Aktif + superseded_by = temkinli devir sürüyor; pasif + superseded_by = devir tamam
  const renewalChip = (cert: Certificate, compact = false, sx: object = {}) => {
    if (!cert.superseded_by_id) return null
    const successor = successorName(cert)
    const state = cert.is_active ? 'Yenisi onay bekliyor' : 'Yenilendi'
    return (
      <Tooltip title={cert.is_active
        ? `Yeni sertifikaya geçiş sürüyor — canlı doğrulama yeni sertifikayı (${successor}) sunucuda görünce bu kayıt pasife alınır. Yeni sertifikaya gitmek için tıklayın.`
        : `Bu kayıt yenilendi ve PASİFE alındı — yeni sertifika: ${successor}. Gitmek için tıklayın.`}>
        <Chip size="small" color="info" variant="outlined" clickable
              label={compact ? `${state} →` : `${state} → ${successor}`}
              onClick={(e) => { e.stopPropagation(); setDetailId(cert.superseded_by_id!) }}
              // maxWidth: uzun halef CN'i tabloyu yatay taşırmasın (etiket ellipsis'lenir)
              sx={{ flexShrink: 0, maxWidth: 240, ...sx }} />
      </Tooltip>
    )
  }

  const rowActions = (cert: Certificate) => (
    <Box sx={{ display: 'inline-flex', flexWrap: 'nowrap', gap: 0.25, whiteSpace: 'nowrap' }}
         onClick={(e) => e.stopPropagation()}>
      <Tooltip title="Detay & Zincir">
        <IconButton size="small" aria-label="Detay & Zincir" onClick={() => setDetailId(cert.id)} sx={{ color: 'text.secondary' }}>
          <VisibilityIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      {/* Aktif/pasif durumu ve silme YALNIZ admin — SY editörleri sertifikayı pasife alamaz/silemez */}
      {isAdmin && (
        <RowMenu items={[
          cert.is_active
            ? { label: 'Pasife Al', icon: <PauseCircleOutlineIcon fontSize="small" />, onClick: () => setDeactivateTarget(cert) }
            : { label: 'Aktifleştir', icon: <PlayCircleOutlineIcon fontSize="small" />, onClick: () => toggleActive.mutate(cert) },
          { label: 'Sil (kalıcı)', icon: <DeleteIcon fontSize="small" />, onClick: () => setDeleteTarget(cert), danger: true },
        ]} />
      )}
    </Box>
  )

  const typeChip = (cert: Certificate) => (
    <Tooltip title={TYPE_FULL[cert.cert_type]}>
      <Chip size="small" label={TYPE_LABEL[cert.cert_type]} aria-label={TYPE_FULL[cert.cert_type]}
            sx={{ bgcolor: nodeColors[cert.cert_type], color: 'rgba(0,0,0,0.87)',
                  fontWeight: 700, width: 26, flexShrink: 0 }} />
    </Tooltip>
  )

  // Kart görünümü satırı: sabit kolon şablonu sayesinde SKI / tarih / domain / durum
  // tüm satırlarda aynı hizada durur. parentK = ebeveyn satırın kaç satır yukarıda olduğu.
  const chainRow = (cert: Certificate, depth: number, parentK: number) => (
    <Box key={cert.id}
         sx={{ position: 'relative', display: 'grid', alignItems: 'center', columnGap: 1,
               gridTemplateColumns: {
                 xs: 'minmax(0,1fr) 116px auto',
                 md: 'minmax(0,1fr) minmax(60px,116px) 72px 72px 116px auto',
               },
               height: 40, px: 0.5, borderRadius: 1, opacity: cert.is_active ? 1 : 0.55,
               '& .row-actions': { opacity: { xs: 1, md: 0 }, transition: 'opacity .15s' },
               '&:hover, &:focus-within': { bgcolor: 'action.hover' },
               '&:hover .row-actions, &:focus-within .row-actions': { opacity: 1 },
               '@media (hover: none)': { '& .row-actions': { opacity: 1 } } }}>
      {depth > 0 && (
        // ebeveyn satırın çipinden kesintisiz inen dirsek (kardeşlerde de kopmaz)
        <Box sx={{ position: 'absolute', left: `${(depth - 1) * 24 + 17}px`,
                   top: `${32 - 40 * parentK}px`, width: 12, height: `${40 * parentK - 12}px`,
                   borderLeft: 1, borderBottom: 1, borderColor: 'divider',
                   borderBottomLeftRadius: 6, pointerEvents: 'none' }} />
      )}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, pl: `${depth * 24}px` }}>
        {typeChip(cert)}
        <Typography variant="body2" noWrap
                    title={[certLabel(cert), cert.standard_name ? `CN: ${cert.name}` : '', cert.san ? `SAN: ${cert.san}` : '']
                      .filter(Boolean).join(' — ')}
                    onClick={(e) => { e.stopPropagation(); setDetailId(cert.id) }}
                    sx={{ fontWeight: depth === 0 ? 700 : 500, minWidth: 0, cursor: 'pointer',
                          '&:hover': { textDecoration: 'underline' } }}>
          {certLabel(cert)}
        </Typography>
        {cert.environment && (
          <Chip size="small" color={environmentColor(cert.environment)} variant="outlined"
                label={environmentLabel(cert.environment)}
                sx={{ flexShrink: 0, display: { xs: 'none', sm: 'inline-flex' } }} />
        )}
        {cert.is_internal && (
          <Chip size="small" variant="outlined" label="Internal"
                sx={{ flexShrink: 0, display: { xs: 'none', sm: 'inline-flex' } }} />
        )}
        {/* Devralınmış kayıt zaten pasif: iki çip yerine tek "Yenilendi →" (ad ezilmesin) */}
        {!cert.is_active && !cert.superseded_by_id && <Chip size="small" label="Pasif" sx={{ flexShrink: 0 }} />}
        {renewalChip(cert, true)}
      </Box>
      <SkiText value={cert.subject_key_identifier}
               sx={{ display: { xs: 'none', md: 'flex' } }} />
      <Typography variant="caption" color="text.secondary" noWrap
                  sx={{ display: { xs: 'none', md: 'block' }, textAlign: 'right',
                        fontVariantNumeric: 'tabular-nums' }}>
        {cert.valid_to ? new Date(cert.valid_to).toLocaleDateString('tr-TR') : '—'}
      </Typography>
      <Box sx={{ display: { xs: 'none', md: 'flex' }, justifyContent: 'center' }}>
        {cert.domains.length > 0 && (
          <Tooltip title={cert.domains.map((d) => `${d.domain} (${d.mapping_type})`).join(', ')
                          + ((cert.domain_count ?? 0) > cert.domains.length ? ` … ve ${(cert.domain_count ?? 0) - cert.domains.length} domain daha` : '')}>
            <Chip size="small" variant="outlined" icon={<LanguageIcon sx={{ fontSize: 13 }} />}
                  label={cert.domain_count ?? cert.domains.length}
                  sx={{ '& .MuiChip-label': { px: 0.75 } }} />
          </Tooltip>
        )}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}><DaysLeftPill days={cert.days_left} /></Box>
      <Box className="row-actions" sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        {rowActions(cert)}
      </Box>
    </Box>
  )

  const groupPanel = (group: (typeof chainGroups)[number]) => {
    const rootId = group.rootId
    const stat = data?.groups?.[String(rootId)]
    // Tek sertifikalı grup: başlık + satır tekrarı yerine tek kompakt satır
    if (group.members.length === 1 && !group.continued && (stat?.members ?? 1) === 1) {
      return (
        <Paper key={rootId} variant="outlined" sx={{ px: 1, py: 0.75 }}>
          {chainRow(group.members[0].cert, 0, 1)}
        </Paper>
      )
    }
    const open = !collapsedGroups.has(rootId)
    const worst = stat?.worst_days ?? null
    return (
      <Paper key={`${rootId}-${group.members[0].cert.id}`} variant="outlined" sx={{ overflow: 'hidden' }}>
        <Box onClick={() => toggleGroup(rootId)}
             sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 0.75,
                   cursor: 'pointer', userSelect: 'none', bgcolor: 'action.hover',
                   borderBottom: open ? 1 : 0, borderColor: 'divider' }}>
          <IconButton size="small" aria-label={open ? 'Zinciri kapat' : 'Zinciri aç'}>
            {open ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowRightIcon fontSize="small" />}
          </IconButton>
          <Box sx={{ minWidth: 0, flexGrow: 1 }}>
            <Typography variant="subtitle2" noWrap title={group.rootName}>
              {group.rootName}
              {group.continued && (
                <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                  (önceki sayfadan devam)
                </Typography>
              )}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {stat?.members ?? group.members.length} sertifika · {stat?.domain_links ?? 0} domain bağlantısı
            </Typography>
          </Box>
          <Tooltip title="Zincirdeki en yakın bitiş">
            <span><StatusPill size="small" tone={toneOf(worst)} label={`en kritik: ${daysLeftLabel(worst)}`} /></span>
          </Tooltip>
        </Box>
        <Collapse in={open} timeout="auto">
          <Box sx={{ px: 1, py: 0.75 }}>
            {group.members.map(({ cert, depth }, i) => {
              let parentK = 1
              for (let j = i - 1; j >= 0; j--) {
                if (group.members[j].depth === depth - 1) { parentK = i - j; break }
              }
              return chainRow(cert, depth, parentK)
            })}
          </Box>
        </Collapse>
      </Paper>
    )
  }

  const colChips = cf.defs.filter((c) => cf.active(c.key)).map((c) => {
    const v = cf.values[c.key]
    const shown = c.kind === 'status' ? (c.options?.find((o) => o.value === v)?.label ?? v) : `"${v}"`
    return { key: c.key, label: `${c.label}: ${shown}`, onDelete: () => cf.set(c.key, c.kind === 'status' ? 'all' : '') }
  })

  return (
    <Box>
      <PageHeader
        title="SSL Sertifikaları"
        subtitle="Sertifika envanteri, zincir hiyerarşisi ve domain bağlantıları"
        actions={
          <>
            {canEdit && (
              <Button variant="contained" disableElevation startIcon={<AddIcon />} onClick={() => setImportOpen(true)}>
                Yeni Ekle
              </Button>
            )}
            {canEdit && (
              <Button variant="outlined" color="inherit" sx={{ borderColor: 'divider' }} startIcon={<CloudSyncIcon />}
                      onClick={() => vaultSync.mutate()} disabled={vaultSync.isPending}>
                Vault'tan Senkronize Et
              </Button>
            )}
            {isAdmin && (
              <Button variant="outlined" color="inherit" sx={{ borderColor: 'divider' }} startIcon={<AccountTreeIcon />} onClick={() => setChainCheckOpen(true)}>
                Zincir Kontrolü
              </Button>
            )}
            {isAdmin && features.standard_name && (
              <Button variant="outlined" color="inherit" sx={{ borderColor: 'divider' }} startIcon={<DriveFileRenameOutlineIcon />}
                      onClick={() => { setNamingNoEnv(false); setNamingOpen(true) }}>
                İsimlendirme Kuralını Uygula
              </Button>
            )}
          </>
        }
      />

      {/* v3.9.42: ortamı seçilmemiş sertifikaları düzeltmeye yönlendir (admin) */}
      {isAdmin && features.standard_name && (data?.facets?.environment?.none ?? 0) > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}
               action={<Button color="inherit" size="small" onClick={() => { setNamingNoEnv(true); setNamingOpen(true) }}>Düzelt</Button>}>
          {data?.facets?.environment?.none} sertifikanın ortamı (Prod/Test) seçilmemiş. Standart Ad için ortam gerekli.
        </Alert>
      )}

      <ListCard
        busy={isFetching && !isLoading}
        toolbar={
          <>
            <SearchBox value={search} onChange={setSearch} placeholder="Ad, SKI, Serial Number veya Issuer ara" width={360} />
            <ToggleChip label="Pasifleri göster" selected={showInactive} onChange={setShowInactive} />
            <Box sx={{ flexGrow: 1 }} />
            <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {(data?.total ?? 0).toLocaleString('tr-TR')} sertifika
            </Typography>
            <Button size="small" color="inherit" sx={{ color: 'text.secondary' }} startIcon={<UnfoldLessIcon fontSize="small" />}
                    onClick={() => view === 'table'
                      ? setCollapsed({ all: true, ids: new Set() })
                      : setCollapsedGroups(new Set(chainGroups.filter((g) => g.members.length > 1)
                          .map((g) => g.rootId)))}>
              Tümünü Kapat
            </Button>
            <Button size="small" color="inherit" sx={{ color: 'text.secondary' }} startIcon={<UnfoldMoreIcon fontSize="small" />}
                    onClick={() => view === 'table' ? setCollapsed({ all: false, ids: new Set() }) : setCollapsedGroups(new Set())}>
              Tümünü Aç
            </Button>
            <Tooltip title="Filtrelenen listeyi Excel (.xlsx) olarak indirir">
              <Button size="small" variant="outlined" color="inherit" sx={{ borderColor: 'divider' }}
                      startIcon={<FileDownloadIcon fontSize="small" />} onClick={handleExport}>Excel İndir</Button>
            </Tooltip>
            <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
              <ToggleButton value="table" aria-label="Tablo görünümü"><Tooltip title="Tablo görünümü"><TableRowsIcon fontSize="small" /></Tooltip></ToggleButton>
              <ToggleButton value="cards" aria-label="Kart görünümü"><Tooltip title="Kart görünümü"><GridViewIcon fontSize="small" /></Tooltip></ToggleButton>
            </ToggleButtonGroup>
          </>
        }
        chips={cf.anyActive ? <ActiveFilters chips={colChips} onClearAll={cf.clearAll} /> : undefined}
        footer={!isError && !isLoading && (data?.total ?? 0) > 0 && (
          <ListPagination total={data?.total ?? 0} page={paging.page} size={paging.size}
                          onPage={paging.setPage} onSize={paging.setSize} unit="sertifika" />
        )}
      >
      {isError ? (
        <Box sx={{ p: 2 }}><QueryError error={error} onRetry={() => refetch()} /></Box>
      ) : isLoading ? (
        <Box sx={{ p: 2 }}>{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} height={44} />)}</Box>
      ) : view === 'table' ? (
        <>
          <TableContainer sx={{ overflowX: 'auto' }}>
          <Table size="small" sx={{ minWidth: 760 }}>
            <TableHead>
              <TableRow>
                {CERT_COLS.map((c) => (
                  <ColHeaderCell key={c.key} def={c} cf={cf}
                                 sx={c.key === 'valid' ? stickyCellSx(actionsColWidth, true) : undefined} />
                ))}
                <TableCell align="right" sx={{ ...stickyCellSx(0, true), px: 1, '&:last-of-type': { pr: 1 } }} aria-label="İşlemler">
                  <Box sx={{ width: actionsColWidth - 16 }} />
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {displayRows.map(({ cert, depth, has_children }) => (
                <TableRow key={cert.id} hover onClick={() => setDetailId(cert.id)}
                          sx={{ cursor: 'pointer', opacity: cert.is_active ? 1 : 0.6 }}>
                  <TableCell>
                    {/* Sabit hizalama: girinti + kontrol yuvası + tip çipi ASLA küçülmez (flexShrink:0);
                        böylece uzun ad/ek çipler olsa da her derinlikte L/I/R aynı hizada başlar. */}
                    <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                      {depth > 0 && <Box sx={{ width: depth * 24, flexShrink: 0 }} />}
                      <Box sx={{ width: 34, flexShrink: 0, display: 'flex', justifyContent: 'center' }}>
                        {!cf.anyActive && has_children && (
                          <IconButton size="small" aria-label={isCollapsed(cert.id) ? 'Alt sertifikaları göster' : 'Alt sertifikaları gizle'}
                                      onClick={(e) => { e.stopPropagation(); toggle(cert.id) }}>
                            {isCollapsed(cert.id) ? <KeyboardArrowRightIcon /> : <KeyboardArrowDownIcon />}
                          </IconButton>
                        )}
                      </Box>
                      <Tooltip title={TYPE_FULL[cert.cert_type]}>
                        <Chip size="small" label={TYPE_LABEL[cert.cert_type]}
                              aria-label={TYPE_FULL[cert.cert_type]}
                              sx={{ mr: 1, flexShrink: 0, bgcolor: nodeColors[cert.cert_type],
                                    color: 'rgba(0,0,0,0.87)', fontWeight: 700, width: 28 }} />
                      </Tooltip>
                      <Typography variant="body2" onClick={(e) => { e.stopPropagation(); setDetailId(cert.id) }}
                                  sx={{ fontWeight: depth === 0 ? 700 : 400, minWidth: 0, maxWidth: 360, cursor: 'pointer',
                                        overflowWrap: 'anywhere', '&:hover': { textDecoration: 'underline' } }}>
                        {certLabel(cert)}
                        {cert.standard_name && (
                          <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                            {cert.name}
                          </Typography>
                        )}
                      </Typography>
                      {cert.is_internal && <Chip size="small" label="Internal" variant="outlined" sx={{ ml: 1, flexShrink: 0 }} />}
                      {!cert.is_active && !cert.superseded_by_id && <Chip size="small" label="Pasif" sx={{ ml: 1, flexShrink: 0 }} />}
                      {renewalChip(cert, false, { ml: 1 })}
                    </Box>
                  </TableCell>
                  <TableCell sx={{ maxWidth: 130 }}>
                    <SkiText value={cert.subject_key_identifier} />
                  </TableCell>
                  <TableCell sx={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                             title={cert.san || cert.issuer || undefined}>
                    {cert.san || cert.issuer}
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2" color="text.secondary" noWrap>{sourceLabel(cert.source)}</Typography>
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2"
                                sx={{ whiteSpace: 'nowrap', fontWeight: cert.environment === 'prod' ? 600 : 400,
                                      // Kırmızı "sorun" rengi; Prod kalın yazıyla ayrışır
                                      color: cert.environment === 'prod' ? 'text.primary' : cert.environment ? 'text.secondary' : 'text.disabled' }}>
                      {cert.environment ? environmentLabel(cert.environment) : '—'}
                    </Typography>
                  </TableCell>
                  <TableCell sx={{ ...stickyCellSx(actionsColWidth), width: '1%', whiteSpace: 'nowrap' }}>
                    <DaysLeftPill days={cert.days_left} date={cert.valid_to} />
                  </TableCell>
                  <TableCell align="right" sx={{ ...stickyCellSx(0), whiteSpace: 'nowrap', px: 1, '&:last-of-type': { pr: 1 } }}>
                    {/* sabit genişlik: Geçerlilik'in sticky ofseti (actionsColWidth) ile birebir aynı olmalı */}
                    <Box sx={{ width: actionsColWidth - 16, display: 'flex', justifyContent: 'flex-end' }}>{rowActions(cert)}</Box>
                  </TableCell>
                </TableRow>
              ))}
              {displayRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 6 }}>
                    <Typography color="text.secondary">
                      {search || cf.anyActive ? 'Filtreyle eşleşen sertifika yok' : 'Henüz sertifika eklenmemiş — "Yeni Ekle" ile başlayın'}
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          </TableContainer>
        </>
      ) : chainGroups.length === 0 ? (
        <EmptyState title={search || cf.anyActive ? 'Filtreyle eşleşen sertifika yok' : 'Henüz sertifika eklenmemiş'}
                    hint={search || cf.anyActive ? 'Aramayı veya sütun filtrelerini değiştirmeyi deneyin.'
                      : 'Yeni Ekle ile PEM/PFX yükleyin ya da Vault\'tan Senkronize Et ile içeri alın.'}
                    action={search || cf.anyActive
                      ? <Button size="small" onClick={() => { setSearch(''); cf.clearAll() }}>Filtreleri temizle</Button> : undefined} />
      ) : (
        // Kart görünümü — paneller yüksekliğe göre dengeli kolonlara dağıtılır (ölü boşluk yok)
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', p: 1.5, bgcolor: 'background.default' }}>
          {panelColumns.map((col, ci) => (
            <Box key={ci} sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              {col.map(groupPanel)}
            </Box>
          ))}
        </Box>
      )}
      </ListCard>

      <ColumnFilterMenu cf={cf} facetCounts={data?.facets} />

      <CertificateImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      <ChainCheckDialog open={chainCheckOpen} onClose={() => setChainCheckOpen(false)} />
      <StandardNameBulkDialog open={namingOpen} onlyNoEnvInitially={namingNoEnv} onClose={() => setNamingOpen(false)} />
      <CertificateDetailDrawer certId={detailId} onClose={() => setDetailId(null)}
                               onSelectCert={(id) => setDetailId(id)} />

      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)}>
        <DialogTitle>Sertifikayı Kalıcı Sil</DialogTitle>
        <DialogContent>
          <Typography>
            <b>{deleteTarget && certLabel(deleteTarget)}</b> kalıcı olarak silinecek. Alt sertifikalar silinmez,
            hiyerarşiden ayrılır.
            {deleteTarget && deleteTarget.domains.length > 0 && (
              <> Bu sertifika <b>{deleteTarget.domain_count ?? deleteTarget.domains.length}</b> domaine bağlı; bu bağlantılar da silinir.</>
            )}
            <br /><br />İz kaybını önlemek için silmek yerine <b>Pasife Al</b>mayı düşünün.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>Vazgeç</Button>
          <Button color="error" variant="contained" onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}>
            Kalıcı Sil
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!deactivateTarget} onClose={() => setDeactivateTarget(null)}>
        <DialogTitle>Sertifikayı Pasife Al</DialogTitle>
        <DialogContent>
          <Typography>
            <b>{deactivateTarget && certLabel(deactivateTarget)}</b> pasife alınacak. Domain/uygulama bağlantıları KALIR,
            ama sertifika artık aktif sayılmaz.
            {deactivateTarget && deactivateTarget.domains.length > 0 && (
              <> Bu sertifika <b>{deactivateTarget.domain_count ?? deactivateTarget.domains.length}</b> domaine bağlı;
              canlıda hâlâ sunuluyorsa bu durumu gözden kaçırmayın.</>
            )}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeactivateTarget(null)}>Vazgeç</Button>
          <Button color="warning" variant="contained"
                  onClick={() => deactivateTarget && toggleActive.mutate(deactivateTarget)}>
            Pasife Al
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
