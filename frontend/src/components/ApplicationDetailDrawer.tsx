import AlternateEmailOutlinedIcon from '@mui/icons-material/AlternateEmailOutlined'
import AppsOutlinedIcon from '@mui/icons-material/AppsOutlined'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import ContactPhoneOutlinedIcon from '@mui/icons-material/ContactPhoneOutlined'
import DashboardOutlinedIcon from '@mui/icons-material/DashboardOutlined'
import DnsOutlinedIcon from '@mui/icons-material/DnsOutlined'
import EditIcon from '@mui/icons-material/Edit'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import HubOutlinedIcon from '@mui/icons-material/HubOutlined'
import LanguageIcon from '@mui/icons-material/Language'
import LanOutlinedIcon from '@mui/icons-material/LanOutlined'
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined'
import NotesOutlinedIcon from '@mui/icons-material/NotesOutlined'
import PersonOutlineOutlinedIcon from '@mui/icons-material/PersonOutlineOutlined'
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutlined'
import RuleOutlinedIcon from '@mui/icons-material/RuleOutlined'
import TerminalOutlinedIcon from '@mui/icons-material/TerminalOutlined'
import VerifiedUserOutlinedIcon from '@mui/icons-material/VerifiedUserOutlined'
import {
  Box, Button, ButtonBase, Chip, Dialog, DialogContent, Skeleton, Stack, Typography, useMediaQuery, useTheme,
} from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { Application } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import ApplicationFormDialog from './ApplicationFormDialog'
import CertificateDetailDrawer from './CertificateDetailDrawer'
import {
  CARD_SX, DetailHeader, DetailTabs, DIALOG_BODY_SX, DIALOG_PAPER_SX, GRID3, GRID4, IconBadge, InfoCard,
  MetaItem, PropList, Section, SectionBox, StatusPill,
} from './DetailCards'
import DomainDetailDrawer from './DomainDetailDrawer'
import { DaysLeftPill } from './ListKit'
import { RecordUnavailable } from './RecordUnavailable'
import SkiText from './SkiText'

/**
 * Uygulama detay penceresi (v3.9.57): Domain ve SSL Sertifikası detayıyla aynı düzen —
 * durum renkli başlık bandı, hap sekmeler (Özet / Bağlantılar / İşletim) ve kutucuklar.
 * Bağlı domain ve trusted sertifikalara tıklayınca kendi detay pencereleri açılır.
 */

interface Props {
  appId: number | null
  onClose: () => void
}

type TabKey = 'summary' | 'links' | 'ops'

const daysLeft = (v?: string | null) =>
  v ? Math.floor((new Date(v).getTime() - Date.now()) / 86_400_000) : null

/** Bağlantılar sekmesindeki tıklanabilir satır (domain / sertifika). */
function LinkCard({ icon, color, title, sub, extra, aside, onClick }: {
  icon: ReactNode; color: string; title: string; sub?: ReactNode; extra?: ReactNode; aside?: ReactNode
  onClick?: () => void
}) {
  const Root = (onClick ? ButtonBase : Box) as typeof Box
  return (
    <Root {...(onClick ? { component: 'div', onClick } : {})}
          sx={{ ...CARD_SX, width: '100%', px: 1.75, py: 1.25, display: 'flex', alignItems: 'center', gap: 1.5,
                textAlign: 'left', transition: 'border-color 150ms',
                '&:hover': onClick ? { borderColor: 'primary.main' } : undefined }}>
      <IconBadge size={34} color={color}>{icon}</IconBadge>
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography variant="body2" noWrap sx={{ fontWeight: 650 }}>{title}</Typography>
        {sub && <Typography variant="caption" color="text.secondary" component="div" noWrap>{sub}</Typography>}
        {extra}
      </Box>
      {aside}
      {onClick && <ChevronRightIcon fontSize="small" sx={{ color: 'text.disabled' }} />}
    </Root>
  )
}

export default function ApplicationDetailDrawer({ appId, onClose }: Props) {
  const { canEdit } = useAuth()
  const theme = useTheme()
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'))
  const [tab, setTab] = useState<TabKey>('summary')
  const [editing, setEditing] = useState(false)
  const [openDomainId, setOpenDomainId] = useState<number | null>(null)
  const [openCertId, setOpenCertId] = useState<number | null>(null)
  useEffect(() => { setTab('summary'); setEditing(false); setOpenDomainId(null); setOpenCertId(null) }, [appId])

  const { data: app, isLoading, isError, error, refetch } = useQuery<Application>({
    queryKey: ['application', appId],
    queryFn: async () => (await api.get(`/applications/${appId}`)).data,
    enabled: appId !== null,
  })

  const deps = app?.dependencies ?? []
  const trusted = app?.trusted_certs ?? []
  const tags = app?.tags ?? []
  // En yakın biten trusted sertifika: Özet kutusunda renkli gösterilir
  const nearest = trusted
    .map((t) => ({ t, d: daysLeft(t.cert_valid_to) }))
    .filter((x) => x.d !== null)
    .sort((a, b) => (a.d as number) - (b.d as number))[0]
  const nearestTone = !nearest ? 'default' : (nearest.d as number) < 0 ? 'error'
    : (nearest.d as number) <= 30 ? 'warning' : 'success'

  return (
    <>
      <Dialog open={appId !== null} onClose={onClose} fullScreen={fullScreen} maxWidth={isError && !app ? 'xs' : 'lg'} fullWidth
              disableEnforceFocus   // AI paneli pencere açıkken de yazılabilsin
              slotProps={{ paper: { sx: DIALOG_PAPER_SX } }}>
        {isError && !app ? (
          <RecordUnavailable kind="application" error={error} onClose={onClose} onRetry={() => refetch()} />
        ) : isLoading || !app ? (
          <Box sx={{ p: 3 }}><Skeleton variant="rounded" height={500} /></Box>
        ) : (
          <>
            <DetailHeader
              icon={<AppsOutlinedIcon />} tone={app.status ? 'success' : 'default'} onClose={onClose}
              title={<span title={app.app_name}>{app.app_name}</span>}
              meta={<>
                <StatusPill tone={app.status ? 'success' : 'default'} label={app.status ? 'Aktif' : 'Pasif'} />
                {app.server_name && <MetaItem label="Sunucu" value={app.server_name} />}
                {app.sy_team?.name && <MetaItem label="SY" value={app.sy_team.name} />}
                {app.domain?.domain && <MetaItem label="Domain" value={app.domain.domain} />}
              </>}
              actions={canEdit && (
                <Button variant="outlined" size="small" startIcon={<EditIcon />}
                        onClick={() => setEditing(true)} sx={{ bgcolor: 'background.paper' }}>
                  Düzenle
                </Button>
              )}
              tabs={
                <DetailTabs value={tab} onChange={setTab} scrollable={fullScreen} items={[
                  { value: 'summary', label: 'Özet', icon: <DashboardOutlinedIcon /> },
                  { value: 'links', label: 'Bağlantılar', icon: <HubOutlinedIcon />,
                    count: (app.domain ? 1 : 0) + deps.length + trusted.length },
                  { value: 'ops', label: 'İşletim Bilgileri', icon: <TerminalOutlinedIcon /> },
                ]} />
              } />
            <DialogContent sx={DIALOG_BODY_SX}>
              {tab === 'summary' && (
                <Stack spacing={2.5}>
                  <Section title="Sunucu">
                    <Box sx={GRID4}>
                      <InfoCard title="Sunucu Adı" icon={<DnsOutlinedIcon />} value={app.server_name || '—'} copy={app.server_name} />
                      <InfoCard title="IP Adresi" icon={<LanOutlinedIcon />} value={app.ip_address || '—'} copy={app.ip_address} />
                      <InfoCard title="DNS" icon={<AlternateEmailOutlinedIcon />} value={app.dns || '—'} copy={app.dns} />
                      <InfoCard title="Uygulama Kullanıcısı" icon={<PersonOutlineOutlinedIcon />} value={app.app_user || '—'} copy={app.app_user} />
                    </Box>
                  </Section>
                  <Section title="Sahiplik">
                    <Box sx={GRID3}>
                      <InfoCard title="SY Takımı" icon={<GroupsOutlinedIcon />} value={app.sy_team?.name ?? '—'}
                                sub={app.sy_team?.email ?? undefined} />
                      <InfoCard title="UG Takımı" icon={<GroupsOutlinedIcon />} value={app.ug_team?.name ?? '—'} />
                      <InfoCard title="Servis Sağlayıcı İletişim" icon={<ContactPhoneOutlinedIcon />}
                                value={app.service_provider_contact || '—'} />
                    </Box>
                  </Section>
                  <Section title="Bağlantılar" aside="Ayrıntı için kutuya tıklayın">
                    <Box sx={GRID3}>
                      <InfoCard title="Bağlı Domain (server)" icon={<LanguageIcon />} value={app.domain?.domain ?? 'Yok'}
                                onClick={app.domain ? () => setOpenDomainId(app.domain!.id) : undefined} />
                      <InfoCard title="Dış Bağımlılıklar" icon={<ArrowForwardIcon />}
                                value={deps.length ? `${deps.length} domain` : 'Yok'} onClick={() => setTab('links')}
                                sub={deps.length ? deps.slice(0, 3).map((d) => d.target_domain_name ?? `#${d.target_domain_id}`).join(', ') + (deps.length > 3 ? '…' : '') : undefined} />
                      <InfoCard title="Trusted Sertifikalar" icon={<VerifiedUserOutlinedIcon />} onClick={() => setTab('links')}
                                value={trusted.length ? `${trusted.length} sertifika` : 'Yok'}
                                chip={nearest ? { label: `En yakın bitiş: ${nearest.d! < 0 ? 'süresi dolmuş' : `${nearest.d} gün`}`, color: nearestTone } : undefined} />
                    </Box>
                  </Section>
                  <SectionBox title={`Etiketler (${tags.length})`}>
                    {tags.length === 0 ? (
                      <Typography variant="body2" color="text.secondary">Etiket yok.</Typography>
                    ) : (
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                        {tags.map((t) => (
                          <Chip key={t.id} size="small" icon={<LocalOfferOutlinedIcon />} label={`${t.category}: ${t.name}`} variant="outlined"
                                sx={t.color ? { borderColor: t.color, color: t.color, '& .MuiChip-icon': { color: t.color } } : undefined} />
                        ))}
                      </Box>
                    )}
                  </SectionBox>
                  {(app.notes || app.info) && (
                    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: app.notes && app.info ? '1fr 1fr' : '1fr' } }}>
                      {app.notes && <InfoCard title="Bilgi / Notlar" icon={<NotesOutlinedIcon />} value={app.notes} multiline copy={app.notes} />}
                      {app.info && <InfoCard title="Bilgi" icon={<NotesOutlinedIcon />} value={app.info} multiline copy={app.info} />}
                    </Box>
                  )}
                </Stack>
              )}

              {tab === 'links' && (
                <Stack spacing={2}>
                  <SectionBox title="Bağlı domain (server)">
                    {app.domain ? (
                      <LinkCard icon={<LanguageIcon />} color={theme.palette.info.main} title={app.domain.domain}
                                sub="Uygulamanın sunduğu domain — tıklayınca domain detayı açılır"
                                onClick={() => setOpenDomainId(app.domain!.id)} />
                    ) : (
                      <Typography variant="body2" color="text.secondary">Bağlı domain yok.</Typography>
                    )}
                  </SectionBox>
                  <SectionBox title={`Dış Bağımlılıklar (trusted) (${deps.length})`}>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5, mt: -0.5 }}>
                      Bu uygulamanın trusted olarak bağlandığı hedef domainler. Hedefin server sertifikası yenilendiğinde SY ekibine değişiklik talebi gider.
                    </Typography>
                    <Stack spacing={1}>
                      {deps.length === 0 && <Typography variant="body2" color="text.secondary">Dış bağımlılık tanımlı değil.</Typography>}
                      {deps.map((d) => (
                        <LinkCard key={d.id} icon={<ArrowForwardIcon />} color="#ff9800"
                                  title={d.target_domain_name ?? `#${d.target_domain_id}`}
                                  sub={[d.client_cert_name && `Trusted: ${d.client_cert_name}`, d.note].filter(Boolean).join(' — ') || undefined}
                                  extra={d.client_cert_ski ? <SkiText value={d.client_cert_ski} /> : undefined}
                                  onClick={() => setOpenDomainId(d.target_domain_id)} />
                      ))}
                    </Stack>
                  </SectionBox>
                  <SectionBox title={`Trusted Sertifikalar (trust store) (${trusted.length})`}>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5, mt: -0.5 }}>
                      Uygulamanın güvendiği sertifikalar. Süresi yaklaşınca SY ekibine mail gider.
                    </Typography>
                    <Stack spacing={1}>
                      {trusted.length === 0 && <Typography variant="body2" color="text.secondary">Trusted sertifika tanımlı değil.</Typography>}
                      {trusted.map((t) => (
                        <LinkCard key={t.id} icon={<VerifiedUserOutlinedIcon />} color="#ab47bc"
                                  title={t.cert_name ?? `#${t.cert_id}`} sub={t.note || undefined}
                                  extra={t.cert_ski ? <SkiText value={t.cert_ski} /> : undefined}
                                  aside={<DaysLeftPill days={daysLeft(t.cert_valid_to)} date={t.cert_valid_to} />}
                                  onClick={t.cert_id ? () => setOpenCertId(t.cert_id!) : undefined} />
                      ))}
                    </Stack>
                  </SectionBox>
                </Stack>
              )}

              {tab === 'ops' && (
                <Stack spacing={2.5}>
                  <PropList title="Yollar ve komutlar" rows={[
                    { label: 'Config Path', value: app.conf_path },
                    { label: 'Log Path', value: app.log_path },
                    { label: 'Gerekli Komutlar', value: app.required_commands },
                  ]} />
                  <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
                    <InfoCard title="Kontrol Yöntemi" icon={<RuleOutlinedIcon />} value={app.control_method || '—'} multiline copy={app.control_method} />
                    <InfoCard title="Start/Stop Yöntemi" icon={<PlayCircleOutlineIcon />} value={app.start_stop_method || '—'} multiline copy={app.start_stop_method} />
                  </Box>
                </Stack>
              )}
            </DialogContent>
          </>
        )}
      </Dialog>

      <ApplicationFormDialog open={editing && !!app} app={app ?? null} onClose={() => setEditing(false)} />
      <DomainDetailDrawer domainId={openDomainId} onClose={() => setOpenDomainId(null)} />
      <CertificateDetailDrawer certId={openCertId} onClose={() => setOpenCertId(null)} onSelectCert={setOpenCertId} />
    </>
  )
}
