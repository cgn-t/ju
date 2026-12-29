import AddIcon from '@mui/icons-material/Add'
import AppsOutlinedIcon from '@mui/icons-material/AppsOutlined'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import DeleteIcon from '@mui/icons-material/DeleteOutlined'
import DnsOutlinedIcon from '@mui/icons-material/DnsOutlined'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import HubOutlinedIcon from '@mui/icons-material/HubOutlined'
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined'
import TerminalOutlinedIcon from '@mui/icons-material/TerminalOutlined'
import VerifiedUserOutlinedIcon from '@mui/icons-material/VerifiedUserOutlined'
import {
  Autocomplete, Box, Button, Chip, Dialog, DialogContent, IconButton, MenuItem, Stack, TextField, Tooltip,
  Typography, useMediaQuery, useTheme,
} from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, apiErrorMessage } from '../api/client'
import type { AppDependency, Application, AppTrustedCert, AppUser, DomainOption, Tag, Team } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import CertificatePicker, { type PickerCert } from './CertificatePicker'
import { CARD_SX, DetailHeader, DIALOG_BODY_SX, DIALOG_PAPER_SX, IconBadge, MetaItem } from './DetailCards'
import { EditFooter, FormSection } from './FormKit'

/**
 * Uygulama ekleme / düzenleme penceresi (v3.9.57). Domain düzenleme ile aynı düzen: alanlar konu başlıklı
 * kartlarda, Kaydet / Vazgeç altta sabit çubukta. Davranış önceki formla aynıdır (zorunlu alanlar,
 * SY ekibi kuralı, yeni kayıtta bağımlılık ve trusted sertifikaların kayıtla birlikte eklenmesi).
 */

const EMPTY = {
  app_name: '', app_user: '', server_name: '', ip_address: '', dns: '', domain_id: '',
  conf_path: '', log_path: '', control_method: '', start_stop_method: '', required_commands: '',
  service_provider_contact: '', sy_team_id: '', ug_team_id: '', info: '', notes: '', status: 'true',
}

// Anında-oluşturmada yeni etiketin varsayılan kategorileri (mevcut kategorilerle birleşir).
const DEFAULT_CATEGORIES = ['Ürün', 'Ortam', 'Kritiklik']

// Etiket chip'i kategori rengiyle çerçevelenir (renk yoksa nötr); outlined iki temada da okunur.
export const tagSx = (t: Tag) => (t.color ? { borderColor: t.color, color: t.color } : undefined)

const FULL = { gridColumn: '1 / -1' }

/** Bağımlılık / trusted listesindeki tek satır. */
function LinkRow({ icon, color, title, sub, onRemove, removeLabel }: {
  icon: ReactNode; color: string; title: string; sub?: string; onRemove?: () => void; removeLabel: string
}) {
  return (
    <Box sx={{ ...CARD_SX, px: 1.5, py: 1, display: 'flex', alignItems: 'center', gap: 1.25 }}>
      <IconBadge size={30} color={color}>{icon}</IconBadge>
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>{title}</Typography>
        {sub && <Typography variant="caption" color="text.secondary" noWrap component="div">{sub}</Typography>}
      </Box>
      {onRemove && (
        <Tooltip title={removeLabel}>
          <IconButton size="small" color="error" onClick={onRemove}><DeleteIcon fontSize="small" /></IconButton>
        </Tooltip>
      )}
    </Box>
  )
}

export default function ApplicationFormDialog({ open, app, onClose, onSaved }: {
  open: boolean
  /** Düzenlenecek uygulama; null ise yeni kayıt. */
  app: Application | null
  onClose: () => void
  onSaved?: (app: Application) => void
}) {
  const { canEdit, isAdmin } = useAuth()
  const { enqueueSnackbar } = useSnackbar()
  const queryClient = useQueryClient()
  const theme = useTheme()
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'))
  const editTarget = app
  const [form, setForm] = useState<Record<string, string>>(EMPTY)
  const [formTags, setFormTags] = useState<Tag[]>([])
  const [newTagCategory, setNewTagCategory] = useState('Ürün')

  const { data: allTags } = useQuery<Tag[]>({
    queryKey: ['tags'],
    queryFn: async () => (await api.get('/tags')).data,
    enabled: open,
  })
  // Yeni kategori açmak YALNIZ admin yetkisi (backend 403 verir): admin varsayılan önerileri de
  // görür; diğer kullanıcılar yalnız MEVCUT kategorilerden seçebilir.
  const categories = useMemo(() => {
    const existing = (allTags ?? []).map((t) => t.category)
    return Array.from(new Set(isAdmin ? [...DEFAULT_CATEGORIES, ...existing] : existing))
  }, [allTags, isAdmin])
  const tagCategory = categories.includes(newTagCategory) ? newTagCategory : (categories[0] ?? '')
  const { data: teams } = useQuery<Team[]>({
    queryKey: ['teams'],
    queryFn: async () => (await api.get('/teams')).data,
    enabled: open,
  })
  // Seçiciler için hafif liste (id + ad) — tam domain kayıtları indirilmez
  const { data: domains } = useQuery<DomainOption[]>({
    queryKey: ['domain-options'],
    queryFn: async () => (await api.get('/domains/options')).data,
    enabled: open,
  })
  // Giriş yapmış kullanıcının SY üyelikleri: editör uygulamayı yalnız KENDİ ekibine atayabilir.
  const { data: me } = useQuery<AppUser>({
    queryKey: ['auth-me'],
    queryFn: async () => (await api.get('/auth/me')).data,
    enabled: open,
  })
  const { data: deps } = useQuery<AppDependency[]>({
    queryKey: ['app-dependencies', editTarget?.id],
    queryFn: async () => (await api.get(`/applications/${editTarget!.id}/dependencies`)).data,
    enabled: open && !!editTarget,
  })

  const [depForm, setDepForm] = useState({ target_domain_id: '', note: '' })
  // YENİ uygulama formunda biriktirilen client bağımlılıkları: kayıt sonrası sırayla POST edilir
  const [pendingDeps, setPendingDeps] = useState<{ target_domain_id: string; note: string }[]>([])
  useEffect(() => {
    setDepForm({ target_domain_id: '', note: '' })
    setPendingDeps([])
  }, [editTarget, open])

  const invalidateApp = () => {
    queryClient.invalidateQueries({ queryKey: ['applications'] })
    queryClient.invalidateQueries({ queryKey: ['application'] })
  }
  const invalidateDeps = () => {
    queryClient.invalidateQueries({ queryKey: ['app-dependencies', editTarget?.id] })
    queryClient.invalidateQueries({ queryKey: ['relationships'] })
    invalidateApp()
  }
  const addDepMutation = useMutation({
    mutationFn: async () => api.post(`/applications/${editTarget!.id}/dependencies`, {
      target_domain_id: Number(depForm.target_domain_id),
      note: depForm.note || null,
    }),
    onSuccess: () => {
      enqueueSnackbar('Bağımlılık eklendi', { variant: 'success' })
      setDepForm({ target_domain_id: '', note: '' })
      invalidateDeps()
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const delDepMutation = useMutation({
    mutationFn: async (depId: number) => api.delete(`/applications/dependencies/${depId}`),
    onSuccess: () => { enqueueSnackbar('Bağımlılık silindi', { variant: 'success' }); invalidateDeps() },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  // ---- Trust store (uygulamanın güvendiği/trusted sertifikaları) ----
  const { data: trusted } = useQuery<AppTrustedCert[]>({
    queryKey: ['app-trusted', editTarget?.id],
    queryFn: async () => (await api.get(`/applications/${editTarget!.id}/trusted`)).data,
    enabled: open && !!editTarget,
  })
  // Trusted eklerken sertifika sunucuda aranır (yalnız AKTİF — pasif trust store'a eklenemez).
  const [pickedCerts, setPickedCerts] = useState<Record<string, PickerCert>>({})
  const certName = (id: string) => pickedCerts[id]?.name
  const [trustedForm, setTrustedForm] = useState({ certificate_id: '', note: '' })
  const [pendingTrusted, setPendingTrusted] = useState<{ certificate_id: string; note: string }[]>([])
  useEffect(() => {
    setTrustedForm({ certificate_id: '', note: '' })
    setPendingTrusted([])
  }, [editTarget, open])
  // Seçicide zaten trust store'da (ya da eklenecekler listesinde) olanlar tekrar çıkmaz
  const trustedExclude = (c: { id: number }) => editTarget
    ? (trusted ?? []).some((t) => t.cert_id === c.id)
    : pendingTrusted.some((p) => p.certificate_id === c.id.toString())
  const pickTrusted = (v: PickerCert | null) => {
    if (v) setPickedCerts((m) => ({ ...m, [v.id.toString()]: v }))
    setTrustedForm((f) => ({ ...f, certificate_id: v ? v.id.toString() : '' }))
  }
  const invalidateTrusted = () => {
    queryClient.invalidateQueries({ queryKey: ['app-trusted', editTarget?.id] })
    invalidateApp()
  }
  const addTrustedMutation = useMutation({
    mutationFn: async () => api.post(`/applications/${editTarget!.id}/trusted`, {
      certificate_id: Number(trustedForm.certificate_id),
      note: trustedForm.note || null,
    }),
    onSuccess: () => {
      enqueueSnackbar('Trusted sertifika eklendi', { variant: 'success' })
      setTrustedForm({ certificate_id: '', note: '' })
      invalidateTrusted()
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const delTrustedMutation = useMutation({
    mutationFn: async (id: number) => api.delete(`/applications/trusted/${id}`),
    onSuccess: () => { enqueueSnackbar('Trusted kaydı silindi', { variant: 'success' }); invalidateTrusted() },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  useEffect(() => {
    if (editTarget) {
      setForm({
        app_name: editTarget.app_name ?? '', app_user: editTarget.app_user ?? '',
        server_name: editTarget.server_name ?? '', ip_address: editTarget.ip_address ?? '',
        dns: editTarget.dns ?? '', domain_id: editTarget.domain_id?.toString() ?? '',
        conf_path: editTarget.conf_path ?? '', log_path: editTarget.log_path ?? '',
        control_method: editTarget.control_method ?? '',
        start_stop_method: editTarget.start_stop_method ?? '',
        required_commands: editTarget.required_commands ?? '',
        service_provider_contact: editTarget.service_provider_contact ?? '',
        sy_team_id: editTarget.sy_team_id?.toString() ?? '',
        ug_team_id: editTarget.ug_team_id?.toString() ?? '',
        info: editTarget.info ?? '', notes: editTarget.notes ?? '',
        status: String(editTarget.status),
      })
      setFormTags(editTarget.tags ?? [])
    } else {
      setForm(EMPTY)
      setFormTags([])
    }
  }, [editTarget, open])

  // Yeni kayıt: kullanıcının üye olduğu SY ekibini otomatik seç (birden çoksa ilki).
  useEffect(() => {
    if (editTarget || !open) return
    const mine = me?.sy_team_ids ?? []
    if (mine.length) setForm((f) => (f.sy_team_id ? f : { ...f, sy_team_id: String(mine[0]) }))
  }, [me, editTarget, open])

  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }))

  // Admin tüm SY ekiplerini görür; editör yalnız üye olduğu ekipleri (mevcut sahip her zaman listede kalır).
  const syTeams = (teams ?? []).filter((t) => t.type === 'SY')
  const mySyIds = new Set(me?.sy_team_ids ?? [])
  const syOptions = isAdmin ? syTeams
    : syTeams.filter((t) => mySyIds.has(t.id) || String(t.id) === form.sy_team_id)

  // Etiket seçimi değişince: YAZILAN yeni metinler anında oluşturulur (idempotent POST /tags).
  const onTagsChange = async (value: (Tag | string)[]) => {
    const resolved: Tag[] = []
    for (const item of value) {
      if (typeof item === 'string') {
        const name = item.trim()
        if (!name) continue
        if (!tagCategory) {
          enqueueSnackbar('Önce yöneticinin bir etiket kategorisi oluşturması gerekli', { variant: 'warning' })
          continue
        }
        try {
          resolved.push((await api.post('/tags', { name, category: tagCategory })).data)
        } catch (e) { enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }) }
      } else resolved.push(item)
    }
    const seen = new Set<number>()
    setFormTags(resolved.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true))))
    queryClient.invalidateQueries({ queryKey: ['tags'] })
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body = {
        ...Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v])),
        domain_id: form.domain_id ? Number(form.domain_id) : null,
        sy_team_id: form.sy_team_id ? Number(form.sy_team_id) : null,
        ug_team_id: form.ug_team_id ? Number(form.ug_team_id) : null,
        status: form.status === 'true',
        tag_ids: formTags.map((t) => t.id),
      }
      if (editTarget) {
        const saved = (await api.put<Application>(`/applications/${editTarget.id}`, body)).data
        return { saved, depFails: [] as string[], trustedFails: [] as string[] }
      }
      // Yeni kayıt: önce uygulama, sonra formda biriktirilen client bağımlılıkları ve trusted sertifikalar
      const created = (await api.post<Application>('/applications', body)).data
      const depFails: string[] = []
      const trustedFails: string[] = []
      for (const dep of pendingDeps) {
        try {
          await api.post(`/applications/${created.id}/dependencies`, {
            target_domain_id: Number(dep.target_domain_id), note: dep.note || null,
          })
        } catch (e) {
          const name = (domains ?? []).find((d) => d.id.toString() === dep.target_domain_id)?.domain
          depFails.push(`${name ?? dep.target_domain_id}: ${apiErrorMessage(e)}`)
        }
      }
      for (const tr of pendingTrusted) {
        try {
          await api.post(`/applications/${created.id}/trusted`, {
            certificate_id: Number(tr.certificate_id), note: tr.note || null,
          })
        } catch (e) {
          const name = certName(tr.certificate_id)
          trustedFails.push(`${name ?? tr.certificate_id}: ${apiErrorMessage(e)}`)
        }
      }
      return { saved: created, depFails, trustedFails }
    },
    onSuccess: ({ saved, depFails, trustedFails }) => {
      enqueueSnackbar(editTarget ? 'Uygulama güncellendi' : 'Uygulama eklendi', { variant: 'success' })
      for (const f of depFails) {
        enqueueSnackbar(`Bağımlılık eklenemedi — ${f}`, { variant: 'warning', autoHideDuration: 6000 })
      }
      for (const f of trustedFails) {
        enqueueSnackbar(`Trusted sertifika eklenemedi — ${f}`, { variant: 'warning', autoHideDuration: 6000 })
      }
      invalidateApp()
      onSaved?.(saved)
      onClose()
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })

  const domainName = (id: string) => (domains ?? []).find((x) => x.id.toString() === id)?.domain ?? `#${id}`
  const missing = [
    !form.app_name.trim() && 'Uygulama Adı',
    !form.server_name.trim() && 'Sunucu Adı',
    !form.sy_team_id && 'SY Takımı',
  ].filter(Boolean) as string[]

  // Kayıtlı uygulamada listeler sunucudan, yeni kayıtta formda biriktirilenlerden gelir.
  const depRows = editTarget
    ? (deps ?? []).map((d) => ({
        key: `d${d.id}`, title: d.target_domain_name ?? `#${d.target_domain_id}`,
        sub: [d.client_cert_name && `Trusted: ${d.client_cert_name}`, d.note].filter(Boolean).join(' — '),
        onRemove: canEdit ? () => delDepMutation.mutate(d.id) : undefined,
      }))
    : pendingDeps.map((d, i) => ({
        key: `p${d.target_domain_id}`, title: domainName(d.target_domain_id), sub: d.note,
        onRemove: () => setPendingDeps((l) => l.filter((_, j) => j !== i)),
      }))
  const trustedRows = editTarget
    ? (trusted ?? []).map((t) => ({
        key: `t${t.id}`, title: t.cert_name ?? `#${t.cert_id}`,
        sub: [t.cert_ski && `SKI ${t.cert_ski.slice(0, 23)}…`, t.note].filter(Boolean).join(' — '),
        onRemove: canEdit ? () => delTrustedMutation.mutate(t.id) : undefined,
      }))
    : pendingTrusted.map((t, i) => ({
        key: `p${t.certificate_id}`, title: certName(t.certificate_id) ?? `#${t.certificate_id}`, sub: t.note,
        onRemove: () => setPendingTrusted((l) => l.filter((_, j) => j !== i)),
      }))

  const addDep = () => {
    if (editTarget) addDepMutation.mutate()
    else {
      setPendingDeps((l) => [...l, { ...depForm }])
      setDepForm({ target_domain_id: '', note: '' })
    }
  }
  const addTrusted = () => {
    if (editTarget) addTrustedMutation.mutate()
    else {
      setPendingTrusted((l) => [...l, { ...trustedForm }])
      setTrustedForm({ certificate_id: '', note: '' })
    }
  }
  const depTargets = (domains ?? []).filter((d) => editTarget
    ? d.id !== editTarget.domain_id
    : d.id.toString() !== form.domain_id && !pendingDeps.some((p) => p.target_domain_id === d.id.toString()))

  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} maxWidth="lg" fullWidth
            slotProps={{ paper: { sx: DIALOG_PAPER_SX } }}>
      <DetailHeader icon={<AppsOutlinedIcon />} tone="info" onClose={onClose}
                    title={editTarget ? 'Uygulama Düzenle' : 'Yeni Uygulama'}
                    meta={editTarget ? <MetaItem value={editTarget.app_name} /> : (
                      <Typography variant="body2" color="text.secondary">
                        Uygulamanın sunucu, sahiplik ve bağlantı bilgilerini girin
                      </Typography>
                    )} />
      <DialogContent sx={DIALOG_BODY_SX}>
        <Stack spacing={2}>
          <FormSection icon={<AppsOutlinedIcon />} title="Genel" hint="Uygulamanın adı ve durumu">
            <TextField label="Uygulama Adı" required fullWidth size="small" value={form.app_name} onChange={set('app_name')} />
            <TextField label="Uygulama Kullanıcısı" fullWidth size="small" value={form.app_user} onChange={set('app_user')} />
            <TextField select label="Durum" fullWidth size="small" value={form.status} onChange={set('status')}>
              <MenuItem value="true">Aktif</MenuItem>
              <MenuItem value="false">Pasif</MenuItem>
            </TextField>
          </FormSection>

          <FormSection icon={<DnsOutlinedIcon />} title="Sunucu ve domain" hint="Uygulamanın çalıştığı sunucu ve sunduğu domain" columns={2}>
            <TextField label="Sunucu Adı" required fullWidth size="small" value={form.server_name}
                       onChange={set('server_name')} error={!form.server_name.trim()}
                       helperText={!form.server_name.trim() ? 'Zorunlu alan' : undefined} />
            <TextField label="IP Adresi" fullWidth size="small" value={form.ip_address} onChange={set('ip_address')} />
            <TextField label="DNS" fullWidth size="small" value={form.dns} onChange={set('dns')} />
            <TextField select label="Bağlı Domain" fullWidth size="small" value={form.domain_id} onChange={set('domain_id')}
                       helperText="Uygulamanın sunduğu (server) domain">
              <MenuItem value="">—</MenuItem>
              {(domains ?? []).map((d) => <MenuItem key={d.id} value={d.id.toString()}>{d.domain}</MenuItem>)}
            </TextField>
          </FormSection>

          <FormSection icon={<GroupsOutlinedIcon />} title="Sahiplik ve iletişim" hint="Uyarı e-postaları SY ekibine gider">
            {/* SY Takımı ZORUNLU; editör yalnız ÜYE OLDUĞU ekibe atayabilir, sahiplik değişimi admin işi. */}
            <TextField select label="SY Takımı" required fullWidth size="small"
                       value={form.sy_team_id} onChange={set('sy_team_id')}
                       disabled={!isAdmin && !!editTarget}
                       error={!form.sy_team_id}
                       helperText={!form.sy_team_id ? 'Zorunlu alan'
                         : !isAdmin && editTarget ? 'Sahipliği yalnız admin değiştirebilir' : undefined}>
              {syOptions.map((t) => <MenuItem key={t.id} value={t.id.toString()}>{t.name}</MenuItem>)}
            </TextField>
            <TextField select label="UG Takımı" fullWidth size="small" value={form.ug_team_id}
                       onChange={set('ug_team_id')} disabled={!isAdmin && !!editTarget}>
              <MenuItem value="">—</MenuItem>
              {(teams ?? []).filter((t) => t.type === 'UG').map((t) => <MenuItem key={t.id} value={t.id.toString()}>{t.name}</MenuItem>)}
            </TextField>
            <TextField label="Servis Sağlayıcı İletişim" fullWidth size="small" value={form.service_provider_contact}
                       onChange={set('service_provider_contact')} />
          </FormSection>

          <FormSection icon={<TerminalOutlinedIcon />} title="İşletim" hint="Sertifika yenilemede ekibin kullanacağı bilgiler" columns={2}>
            <TextField label="Config Path" fullWidth size="small" value={form.conf_path} onChange={set('conf_path')} />
            <TextField label="Log Path" fullWidth size="small" value={form.log_path} onChange={set('log_path')} />
            <TextField label="Kontrol Yöntemi" fullWidth size="small" value={form.control_method} onChange={set('control_method')} />
            <TextField label="Start/Stop Yöntemi" fullWidth size="small" value={form.start_stop_method} onChange={set('start_stop_method')} />
            <TextField label="Gerekli Komutlar" fullWidth size="small" multiline minRows={2} value={form.required_commands}
                       onChange={set('required_commands')} sx={FULL} />
          </FormSection>

          <FormSection icon={<LocalOfferOutlinedIcon />} title="Etiketler ve notlar" columns={1}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: 'flex-start' }}>
              <Autocomplete multiple freeSolo fullWidth size="small" options={allTags ?? []}
                            value={formTags} onChange={(_, v) => onTagsChange(v)}
                            groupBy={(o) => (typeof o === 'string' ? '' : o.category)}
                            getOptionLabel={(o) => (typeof o === 'string' ? o : o.name)}
                            isOptionEqualToValue={(o, v) =>
                              typeof o !== 'string' && typeof v !== 'string' && o.id === v.id}
                            renderValue={(value, getItemProps) => value.map((option, index) => {
                              const { key, ...rest } = getItemProps({ index })
                              return <Chip key={key} {...rest} size="small"
                                           label={typeof option === 'string' ? option : option.name}
                                           variant="outlined"
                                           sx={typeof option === 'string' ? undefined : tagSx(option)} />
                            })}
                            renderInput={(params) => <TextField {...params} label="Etiketler"
                              helperText="Listeden seç ya da yaz + Enter → yeni etiket oluşturulur" />}
                            sx={{ flexGrow: 1 }} />
              <TextField select size="small" label="Yeni etiket kategorisi" value={tagCategory}
                         onChange={(e) => setNewTagCategory(e.target.value)} sx={{ minWidth: 190 }}
                         helperText="Yazarak oluşturulan etiketin kategorisi">
                {categories.length === 0 && <MenuItem value="" disabled>Kategori yok</MenuItem>}
                {categories.map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}
              </TextField>
            </Stack>
            <TextField label="Bilgi / Notlar" fullWidth size="small" multiline minRows={2} value={form.notes} onChange={set('notes')} />
          </FormSection>

          <FormSection icon={<HubOutlinedIcon />} title="Dış Bağımlılıklar (trusted)" columns={1}
                       hint={editTarget
                         ? 'Bu uygulamanın trusted olarak bağlandığı hedef domainler. İzlenen sertifika otomatik olarak hedef domainin server sertifikasıdır; yenilendiğinde SY ekibine değişiklik talebi gider.'
                         : 'Trusted olarak bağlanacağı hedef domainleri şimdiden ekleyebilirsiniz; uygulama kaydedilirken ilişkiler de oluşturulur.'}>
            <Stack spacing={1}>
              {depRows.map((r) => (
                <LinkRow key={r.key} icon={<ArrowForwardIcon />} color="#ff9800" title={r.title} sub={r.sub || undefined}
                         onRemove={r.onRemove} removeLabel={editTarget ? 'Bağımlılığı sil' : 'Listeden çıkar'} />
              ))}
              {depRows.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                  {editTarget ? 'Dış bağımlılık tanımlı değil.' : 'Eklenecek bağımlılık yok.'}
                </Typography>
              )}
            </Stack>
            {canEdit && (
              <Box sx={{ display: 'grid', gap: 1, alignItems: 'start', gridTemplateColumns: { xs: '1fr', sm: '3fr 2fr auto' } }}>
                <TextField select label="Hedef Domain" fullWidth size="small" value={depForm.target_domain_id}
                           onChange={(e) => setDepForm((f) => ({ ...f, target_domain_id: e.target.value }))}>
                  <MenuItem value="">—</MenuItem>
                  {depTargets.map((d) => <MenuItem key={d.id} value={d.id.toString()}>{d.domain}</MenuItem>)}
                </TextField>
                <TextField label="Not" fullWidth size="small" value={depForm.note}
                           onChange={(e) => setDepForm((f) => ({ ...f, note: e.target.value }))} />
                <Button variant="outlined" startIcon={<AddIcon />} sx={{ height: 40 }}
                        disabled={!depForm.target_domain_id || addDepMutation.isPending} onClick={addDep}>Ekle</Button>
              </Box>
            )}
          </FormSection>

          <FormSection icon={<VerifiedUserOutlinedIcon />} title="Trusted Sertifikalar (trust store)" columns={1}
                       hint="Uygulamanın güvendiği sertifikalar. Çoklu olabilir; yeni sertifika onayla eklenir, eski kalır. Süresi yaklaşınca SY ekibine mail gider.">
            <Stack spacing={1}>
              {trustedRows.map((r) => (
                <LinkRow key={r.key} icon={<VerifiedUserOutlinedIcon />} color="#ab47bc" title={r.title} sub={r.sub || undefined}
                         onRemove={r.onRemove} removeLabel={editTarget ? 'Trusted kaydını sil' : 'Listeden çıkar'} />
              ))}
              {trustedRows.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                  {editTarget ? 'Trusted sertifika tanımlı değil.' : 'Eklenecek trusted sertifika yok.'}
                </Typography>
              )}
            </Stack>
            {canEdit && (
              <Box sx={{ display: 'grid', gap: 1, alignItems: 'start', gridTemplateColumns: { xs: '1fr', sm: '3fr 2fr auto' } }}>
                <CertificatePicker remote={{ is_active: true, exclude: trustedExclude }}
                                   value={pickedCerts[trustedForm.certificate_id] ?? null}
                                   onChange={pickTrusted} label="Sertifika" />
                <TextField label="Not" fullWidth size="small" value={trustedForm.note}
                           onChange={(e) => setTrustedForm((f) => ({ ...f, note: e.target.value }))} />
                <Button variant="outlined" startIcon={<AddIcon />} sx={{ height: 40 }}
                        disabled={!trustedForm.certificate_id || addTrustedMutation.isPending} onClick={addTrusted}>Ekle</Button>
              </Box>
            )}
          </FormSection>
        </Stack>

        <EditFooter
          status={missing.length ? `Eksik zorunlu alan: ${missing.join(', ')}` : 'Zorunlu alanlar dolu'}
          onCancel={onClose} onSave={() => saveMutation.mutate()}
          saveLabel={editTarget ? 'Kaydet' : 'Ekle'}
          saveDisabled={missing.length > 0} busy={saveMutation.isPending} />
      </DialogContent>
    </Dialog>
  )
}
