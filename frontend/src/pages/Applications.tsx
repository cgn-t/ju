import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/DeleteOutlined'
import EditIcon from '@mui/icons-material/EditOutlined'
import FileDownloadIcon from '@mui/icons-material/FileDownloadOutlined'
import GridViewIcon from '@mui/icons-material/GridView'
import TableRowsIcon from '@mui/icons-material/TableRows'
import VisibilityIcon from '@mui/icons-material/VisibilityOutlined'
import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Skeleton, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { useState } from 'react'
import { api, apiErrorMessage } from '../api/client'
import type { Application, ApplicationPage } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import ApplicationDetailDrawer from '../components/ApplicationDetailDrawer'
import ApplicationFormDialog, { tagSx } from '../components/ApplicationFormDialog'
import { ColHeaderCell, ColumnFilterMenu, useColumnFilters, type ColDef } from '../components/ColumnFilters'
import { CARD_SX, StatusPill } from '../components/DetailCards'
import { ActiveFilters, Ellipsis, EmptyState, ListCard, RowMenu, SearchBox, StatusTabs } from '../components/ListKit'
import ListPagination from '../components/ListPagination'
import PageHeader from '../components/PageHeader'
import QueryError from '../components/QueryError'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useDebounced, usePaging } from '../hooks/usePaging'
import { useUrlId, useUrlState } from '../hooks/useUrlState'
import { MONO_FONT } from '../theme'
import { exportSheet } from '../utils/exportSheet'

// Uygulama tablosu kolon-başı (huni) filtreleri — metin kolonları + Durum (Aktif/Pasif) seçimi.
// Durum artık listenin üstündeki sekmelerden seçilir (Domainler / SSL Sertifikaları ile aynı, v3.9.57).
const APP_STATUS_OPTS = [
  { value: 'all', label: 'Tümü' },
  { value: 'active', label: 'Aktif' },
  { value: 'inactive', label: 'Pasif' },
]
const APP_COLS: ColDef<Application>[] = [
  { key: 'app', label: 'Uygulama', kind: 'text', get: (a) => a.app_name },
  { key: 'server', label: 'Sunucu', kind: 'text', get: (a) => a.server_name },
  { key: 'ip', label: 'IP', kind: 'text', get: (a) => a.ip_address },
  { key: 'dns', label: 'DNS', kind: 'text', get: (a) => a.dns },
  { key: 'domain', label: 'Domain', kind: 'text', get: (a) => a.domain?.domain },
  { key: 'sy', label: 'SY', kind: 'text', get: (a) => a.sy_team?.name },
  { key: 'ug', label: 'UG', kind: 'text', get: (a) => a.ug_team?.name },
  { key: 'tags', label: 'Etiketler', kind: 'text', get: (a) => (a.tags ?? []).map((t) => t.name).join(' ') },
  { key: 'status', label: 'Durum', kind: 'status', options: APP_STATUS_OPTS, get: (a) => (a.status ? 'active' : 'inactive') },
]
const SORTABLE = ['app', 'server', 'ip', 'dns', 'domain', 'sy', 'ug', 'status'] as const
type SortKey = (typeof SORTABLE)[number]
type StatusTab = 'all' | 'active' | 'inactive'

function StatusCell({ active }: { active: boolean }) {
  return <StatusPill size="small" tone={active ? 'success' : 'default'} label={active ? 'Aktif' : 'Pasif'} />
}

function TagChips({ app, max = 3 }: { app: Application; max?: number }) {
  const tags = app.tags ?? []
  if (!tags.length) return <Typography component="span" variant="body2" color="text.disabled">—</Typography>
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
      {tags.slice(0, max).map((t) => (
        <Chip key={t.id} size="small" label={t.name} variant="outlined" sx={{ ...tagSx(t), maxWidth: 140 }} />
      ))}
      {tags.length > max && (
        <Tooltip title={tags.slice(max).map((t) => t.name).join(', ')}>
          <Chip size="small" label={`+${tags.length - max}`} />
        </Tooltip>
      )}
    </Box>
  )
}

export default function Applications() {
  useDocumentTitle('Uygulamalar')
  const { canEdit } = useAuth()
  const { enqueueSnackbar } = useSnackbar()
  const queryClient = useQueryClient()
  const [view, setView] = useUrlState<'cards' | 'table'>('view', 'table', ['cards', 'table'])
  const [search, setSearch] = useUrlState<string>('q', '')
  const [formOpen, setFormOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<Application | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Application | null>(null)
  const [detailId, setDetailId] = useUrlId('app')
  const [sort, setSort] = useUrlState<SortKey>('sort', 'app', SORTABLE)
  const [dir, setDir] = useUrlState<'asc' | 'desc'>('dir', 'asc', ['asc', 'desc'])
  const toggleSort = (key: SortKey) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc')
    else { setSort(key); setDir('asc') }
  }

  // Liste kullanıcının ÜYELİĞİNE göre kapsamlıdır (backend RBAC): editor/viewer yalnız kendi
  // SY ekiplerinin uygulamalarını görür; admin/allviewer global. Ayrı bir takım filtresi yok.
  const cf = useColumnFilters(APP_COLS, { urlPrefix: 'f_' })  // kolon-başı (huni) filtreleri
  const statusTab = ((cf.values.status as StatusTab | undefined) ?? 'all')
  // Arama + kolon filtreleri + sıralama sunucuda; yalnız görünen sayfa çekilir
  const filterParams = useDebounced(JSON.stringify({ q: search.trim() || undefined, sort, dir, ...cf.params }))
  const paging = usePaging(filterParams)
  const { data, isLoading, isFetching, isError, error, refetch } = useQuery<ApplicationPage>({
    queryKey: ['applications', 'page', filterParams, paging.page, paging.size],
    queryFn: async () => (await api.get('/applications/page', {
      params: { ...JSON.parse(filterParams), page: paging.page, size: paging.size },
    })).data,
    placeholderData: keepPreviousData,
  })
  const rows = data?.items ?? []
  const facets = data?.facets?.status

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => api.delete(`/applications/${id}`),
    onSuccess: () => {
      enqueueSnackbar('Uygulama silindi', { variant: 'success' })
      queryClient.invalidateQueries({ queryKey: ['applications'] })
      setDeleteTarget(null)
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  const handleExport = async () => {
    // Filtrelenen TÜM kayıtlar (yalnız görünen sayfa değil) — sunucudan tek seferde alınır
    let all: Application[]
    try {
      all = (await api.get<ApplicationPage>('/applications/page', {
        params: { ...JSON.parse(filterParams), all: true },
      })).data.items
    } catch (e) {
      enqueueSnackbar(apiErrorMessage(e), { variant: 'error' })
      return
    }
    exportSheet('uygulamalar.xlsx',
      ['uygulama', 'durum', 'sunucu', 'ip', 'dns', 'uygulama_kullanicisi', 'domain', 'sy', 'ug',
       'etiketler', 'config_path', 'log_path', 'kontrol_yontemi', 'start_stop_yontemi',
       'gerekli_komutlar', 'servis_saglayici_iletisim', 'dis_bagimliliklar', 'trusted_sertifikalar', 'notlar'],
      all.map((a) => [a.app_name, a.status ? 'Aktif' : 'Pasif', a.server_name, a.ip_address, a.dns, a.app_user,
                      a.domain?.domain, a.sy_team?.name, a.ug_team?.name,
                      (a.tags ?? []).map((t) => `${t.category}: ${t.name}`).join(', '),
                      a.conf_path, a.log_path, a.control_method, a.start_stop_method, a.required_commands,
                      a.service_provider_contact,
                      (a.dependencies ?? []).map((d) => d.target_domain_name ?? d.target_domain_id).join(', '),
                      (a.trusted_certs ?? []).map((t) => t.cert_name ?? t.cert_id).join(', '),
                      a.notes]))
  }

  // Etkin filtre çipleri — Durum sekmede görünür, çip olarak tekrar gösterilmez
  const chips = cf.defs.filter((c) => c.key !== 'status' && cf.active(c.key)).map((c) => ({
    key: c.key, label: `${c.label}: "${cf.values[c.key]}"`, onDelete: () => cf.set(c.key, ''),
  }))
  const filtered = !!search.trim() || cf.anyActive

  const openEdit = (a: Application) => { setEditTarget(a); setFormOpen(true) }
  const rowMenu = (a: Application) => (
    <RowMenu items={[
      { label: 'Detayı aç', icon: <VisibilityIcon fontSize="small" />, onClick: () => setDetailId(a.id) },
      { label: 'Düzenle', icon: <EditIcon fontSize="small" />, onClick: () => openEdit(a), hidden: !canEdit },
      { label: 'Sil', icon: <DeleteIcon fontSize="small" />, onClick: () => setDeleteTarget(a), danger: true, hidden: !canEdit },
    ]} />
  )
  const sortOf = (key: string) => (SORTABLE as readonly string[]).includes(key)
    ? { active: sort === key, direction: dir, onClick: () => toggleSort(key as SortKey) }
    : undefined

  return (
    <Box>
      <PageHeader
        title="Uygulamalar"
        subtitle="Uygulama envanteri, sunucu ve domain ilişkileri"
        actions={
          <>
            <Button variant="outlined" color="inherit" startIcon={<FileDownloadIcon />}
                    onClick={() => void handleExport()} sx={{ borderColor: 'divider' }}>
              Excel
            </Button>
            {canEdit && (
              <Button variant="contained" disableElevation startIcon={<AddIcon />}
                      onClick={() => { setEditTarget(null); setFormOpen(true) }}>
                Yeni Uygulama
              </Button>
            )}
          </>
        } />

      <ListCard
        busy={isFetching && !isLoading}
        tabs={
          <StatusTabs value={statusTab} onChange={(v) => cf.set('status', v)} items={[
            { value: 'all', label: 'Tümü', count: facets?.all ?? 0 },
            { value: 'active', label: 'Aktif', count: facets?.active ?? 0, tone: 'success' },
            { value: 'inactive', label: 'Pasif', count: facets?.inactive ?? 0 },
          ]} />
        }
        toolbar={
          <>
            <SearchBox value={search} onChange={setSearch} placeholder="Uygulama, sunucu, DNS veya etiket ara" width={380} />
            <Box sx={{ flexGrow: 1 }} />
            <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {(data?.total ?? 0).toLocaleString('tr-TR')} uygulama
            </Typography>
            <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)}>
              <ToggleButton value="table" aria-label="Tablo görünümü"><Tooltip title="Tablo görünümü"><TableRowsIcon fontSize="small" /></Tooltip></ToggleButton>
              <ToggleButton value="cards" aria-label="Kart görünümü"><Tooltip title="Kart görünümü"><GridViewIcon fontSize="small" /></Tooltip></ToggleButton>
            </ToggleButtonGroup>
          </>
        }
        chips={chips.length ? <ActiveFilters chips={chips} onClearAll={() => chips.forEach((c) => c.onDelete())} /> : undefined}
        footer={!isError && !isLoading && (data?.total ?? 0) > 0 && (
          <ListPagination total={data?.total ?? 0} page={paging.page} size={paging.size}
                          onPage={paging.setPage} onSize={paging.setSize} unit="uygulama" />
        )}
      >
        {isError ? (
          <Box sx={{ p: 2 }}><QueryError error={error} onRetry={() => refetch()} /></Box>
        ) : isLoading ? (
          <Box sx={{ p: 2 }}>{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} height={44} />)}</Box>
        ) : rows.length === 0 ? (
          <EmptyState
            title={filtered ? 'Bu filtrelerle eşleşen uygulama yok' : 'Henüz uygulama kaydı yok'}
            hint={filtered ? 'Aramayı veya filtreleri değiştirmeyi deneyin.'
              : canEdit ? '“Yeni Uygulama” ile ilk uygulamayı ekleyin.' : undefined}
            action={filtered ? <Button size="small" onClick={() => { setSearch(''); cf.clearAll() }}>Filtreleri temizle</Button> : undefined} />
        ) : view === 'cards' ? (
          <Box sx={{ p: 1.5, display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', md: 'repeat(3, 1fr)', xl: 'repeat(4, 1fr)' } }}>
            {rows.map((a) => (
              <Box key={a.id} onClick={() => setDetailId(a.id)}
                   sx={{ ...CARD_SX, p: 1.75, cursor: 'pointer', position: 'relative', overflow: 'hidden',
                         display: 'flex', flexDirection: 'column', gap: 1.25,
                         transition: 'border-color .15s, box-shadow .15s',
                         '&::before': { content: '""', position: 'absolute', left: 0, top: 0, bottom: 0, width: 3,
                                        bgcolor: a.status ? 'success.main' : 'divider' },
                         '&:hover': { borderColor: 'text.disabled', boxShadow: 2 } }}>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
                  <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                    <Typography noWrap title={a.app_name} sx={{ fontWeight: 650 }}>{a.app_name}</Typography>
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {a.sy_team?.name ?? 'SY atanmamış'}{a.ug_team?.name ? ` · ${a.ug_team.name}` : ''}
                    </Typography>
                  </Box>
                  <Box onClick={(e) => e.stopPropagation()}>{rowMenu(a)}</Box>
                </Box>
                <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.5, rowGap: 0.5, alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary">Sunucu</Typography>
                  <Typography variant="body2" noWrap>{a.server_name || '—'}</Typography>
                  <Typography variant="caption" color="text.secondary">IP</Typography>
                  <Typography variant="body2" noWrap sx={{ fontFamily: MONO_FONT, fontSize: 12.5 }}>{a.ip_address || '—'}</Typography>
                  <Typography variant="caption" color="text.secondary">Domain</Typography>
                  <Typography variant="body2" noWrap>{a.domain?.domain ?? '—'}</Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'space-between', mt: 'auto' }}>
                  <TagChips app={a} max={2} />
                  <StatusCell active={a.status} />
                </Box>
              </Box>
            ))}
          </Box>
        ) : (
          <TableContainer sx={{ overflowX: 'auto' }}>
            <Table size="small" sx={{ minWidth: 1100, tableLayout: 'fixed' }}>
              <colgroup>
                <col style={{ width: '14%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: 120 }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '13%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: 52 }} />
              </colgroup>
              <TableHead>
                <TableRow>
                  {APP_COLS.map((c) => <ColHeaderCell key={c.key} def={c} cf={cf} sort={sortOf(c.key)} />)}
                  <TableCell aria-label="İşlemler" />
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((a) => (
                  <TableRow key={a.id} hover onClick={() => setDetailId(a.id)} sx={{ cursor: 'pointer' }}>
                    <TableCell>
                      <Typography variant="body2" noWrap title={a.app_name} sx={{ fontWeight: 600 }}>{a.app_name}</Typography>
                      {a.app_user && (
                        <Typography variant="caption" color="text.secondary" noWrap component="div" title={a.app_user}>
                          {a.app_user}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell><Ellipsis>{a.server_name || '—'}</Ellipsis></TableCell>
                    <TableCell>
                      <Typography variant="body2" noWrap sx={{ fontFamily: MONO_FONT, fontSize: 12.5 }}>{a.ip_address || '—'}</Typography>
                    </TableCell>
                    <TableCell><Ellipsis secondary>{a.dns || '—'}</Ellipsis></TableCell>
                    <TableCell><Ellipsis>{a.domain?.domain ?? '—'}</Ellipsis></TableCell>
                    <TableCell><Ellipsis>{a.sy_team?.name ?? '—'}</Ellipsis></TableCell>
                    <TableCell><Ellipsis secondary>{a.ug_team?.name ?? '—'}</Ellipsis></TableCell>
                    <TableCell><TagChips app={a} max={2} /></TableCell>
                    <TableCell><StatusCell active={a.status} /></TableCell>
                    <TableCell align="right" sx={{ px: 0.5 }} onClick={(e) => e.stopPropagation()}>{rowMenu(a)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </ListCard>

      <ColumnFilterMenu cf={cf} facetCounts={data?.facets} />

      <ApplicationFormDialog open={formOpen} app={editTarget} onClose={() => setFormOpen(false)} />
      <ApplicationDetailDrawer appId={detailId} onClose={() => setDetailId(null)} />

      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)}>
        <DialogTitle>Uygulama Sil</DialogTitle>
        <DialogContent>
          <Typography><b>{deleteTarget?.app_name}</b> silinecek. Emin misiniz?</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>Vazgeç</Button>
          <Button color="error" variant="contained"
                  onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}>
            Sil
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
