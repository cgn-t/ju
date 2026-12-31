import { Box, Button, Chip, Grid, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import BusinessIcon from '@mui/icons-material/Business'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import VerifiedIcon from '@mui/icons-material/Verified'
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import type { DashboardData, TeamOverview } from '../api/types'
import { UpcomingMonths } from '../components/TeamSummaryKit'
import EventIcon from '@mui/icons-material/EventOutlined'
import PageHeader from '../components/PageHeader'
import { PageSkeleton } from '../components/ListKit'
import QueryError from '../components/QueryError'
import StatCard from '../components/StatCard'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { daysLeftColor } from '../theme'

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <Typography component="h2" sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2,
                fontSize: 16, fontWeight: 700, color: 'text.primary' }}>
      {icon}{children}
    </Typography>
  )
}

export default function Dashboard() {
  useDocumentTitle('Anasayfa')
  const navigate = useNavigate()
  const { role } = useAuth()
  // Yönetici (admin, Genel İzleyici) tüm ekipleri Genel Durum'da, ekip kullanıcısı kendi ekibini Ekibim'de görür.
  const isManager = role === 'admin' || role === 'allviewer'
  const managerLink = isManager
    ? <Button variant="outlined" startIcon={<GroupsOutlinedIcon />} onClick={() => navigate('/overview')}>Genel Durum</Button>
    : undefined
  const { data, isLoading, isError, error, refetch } = useQuery<DashboardData>({
    queryKey: ['dashboard'],
    queryFn: async () => (await api.get('/dashboard')).data,
  })
  // Sol paneldeki "Önümüzdeki 90 günde bitecekler" — Genel Durum/Ekibim ile aynı veri ve önbellek
  // (kullanıcının yetki kapsamına göre: yönetici tüm ekipler, ekip kullanıcısı kendi ekipleri)
  const overview = useQuery<TeamOverview>({
    queryKey: ['summary', 'teams'],
    queryFn: async () => (await api.get('/summary/teams')).data,
  })

  if (isError) {
    return (
      <Box>
        <PageHeader title="Anasayfa" subtitle="Sertifika ve domain durumuna genel bakış" />
        <QueryError error={error} onRetry={() => refetch()} />
      </Box>
    )
  }
  if (isLoading || !data) {
    return <Box><PageHeader title="Anasayfa" subtitle="Sertifika ve domain durumuna genel bakış" /><PageSkeleton /></Box>
  }

  return (
    <Box>
    <PageHeader title="Anasayfa" subtitle="Sertifika ve domain durumuna genel bakış" actions={managerLink} />
    <Grid container spacing={3}>
      <Grid size={{ xs: 12 }}>
        <Grid container spacing={2}>
          <Grid size={{ xs: 6, md: 'grow' }}>
            <StatCard icon={<BusinessIcon fontSize="large" />} label="Toplam Domain" value={data.total_domains} color="#42a5f5" trend={data.trends?.total_domains}
                      onClick={() => navigate('/domains')} />
          </Grid>
          <Grid size={{ xs: 6, md: 'grow' }}>
            <StatCard icon={<ErrorOutlineIcon fontSize="large" />} label="Süresi Dolmuş Domain" value={data.expired_domains} color="#ef5350" trend={data.trends?.expired_domains} goodWhenUp={false}
                      alert={data.expired_domains > 0}
                      onClick={() => navigate('/domains')} />
          </Grid>
          <Grid size={{ xs: 6, md: 'grow' }}>
            <StatCard icon={<VerifiedIcon fontSize="large" />} label="Geçerli Domain" value={data.valid_domains} color="#66bb6a" trend={data.trends?.valid_domains}
                      onClick={() => navigate('/domains')} />
          </Grid>
          <Grid size={{ xs: 6, md: 'grow' }}>
            <StatCard icon={<VerifiedIcon fontSize="large" />} label="Toplam Sertifika" value={data.total_certificates} color="#ab47bc" trend={data.trends?.total_certificates}
                      onClick={() => navigate('/certificates')} />
          </Grid>
          <Grid size={{ xs: 6, md: 'grow' }}>
            <StatCard icon={<ErrorOutlineIcon fontSize="large" />} label="Süresi Dolmuş Sertifika" value={data.expired_certificates} trend={data.trends?.expired_certificates} goodWhenUp={false}
                      color="#ef5350" alert={data.expired_certificates > 0} onClick={() => navigate('/certificates')} />
          </Grid>
        </Grid>
      </Grid>

      <Grid size={{ xs: 12, md: 5 }}>
        <Paper variant="outlined" sx={{ p: 3, height: '100%' }}>
          <SectionTitle icon={<GroupsOutlinedIcon fontSize="small" />}>SY Bazında Domain Adetleri</SectionTitle>
          {data.sy_domain_counts.length === 0 && (
            <Typography color="text.secondary">Henüz SY takımı atanmış domain yok</Typography>
          )}
          {/* Takımlar adet sırasına göre; çubuk boyu en kalabalık takıma göre orantılı. Satıra tıklayınca
              o takımın domainleri açılır (önceki renkli kutucuklarla aynı bilgi ve davranış). */}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
            {[...data.sy_domain_counts].sort((a, b) => b.count - a.count).map((item) => {
              const max = Math.max(...data.sy_domain_counts.map((x) => x.count), 1)
              return (
                <Box component="li" key={item.team}
                     onClick={() => navigate(`/domains?sy=${encodeURIComponent(item.team)}`)}
                     role="link" tabIndex={0}
                     onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/domains?sy=${encodeURIComponent(item.team)}`) }}
                     title={`${item.team} domainlerini görüntüle`}
                     sx={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 44px', alignItems: 'center',
                           columnGap: 1.5, rowGap: 0.75, px: 1.25, py: 1, borderRadius: 1.5, cursor: 'pointer',
                           '&:hover': { bgcolor: 'action.hover' } }}>
                  <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>{item.team}</Typography>
                  <Typography variant="body2" align="right" sx={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                    {item.count}
                  </Typography>
                  <Box sx={{ gridColumn: '1 / -1', height: 6, borderRadius: 3, bgcolor: 'action.hover', overflow: 'hidden' }}>
                    <Box sx={{ width: `${(item.count / max) * 100}%`, height: '100%', borderRadius: 3, bgcolor: 'primary.main' }} />
                  </Box>
                </Box>
              )
            })}
          </Box>
          {overview.data && (
            <Box sx={{ mt: 3.5, pt: 3, borderTop: 1, borderColor: 'divider' }}>
              <SectionTitle icon={<EventIcon fontSize="small" />}>Önümüzdeki 90 Günde Bitecekler</SectionTitle>
              <UpcomingMonths months={overview.data.upcoming_months} />
              {overview.data.totals.nearest_days != null && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                  En yakını {overview.data.totals.nearest_days === 0 ? 'bugün' : `${overview.data.totals.nearest_days} gün sonra`}.{' '}
                  <Box component="a" href="/certificates?f_valid=expiring"
                       onClick={(e: React.MouseEvent) => { e.preventDefault(); navigate('/certificates?f_valid=expiring') }}
                       sx={{ color: 'primary.main', fontWeight: 600 }}>
                    Yakında bitecekleri göster
                  </Box>
                </Typography>
              )}
            </Box>
          )}
        </Paper>
      </Grid>

      <Grid size={{ xs: 12, md: 7 }}>
        <Paper variant="outlined" sx={{ p: 3 }}>
          <SectionTitle icon={<WarningAmberIcon fontSize="small" sx={{ color: 'warning.main' }} />}>
            Bitiş Tarihi Yaklaşan Sertifikalar
          </SectionTitle>
          <TableContainer sx={{ overflowX: 'auto' }}>
          <Table size="small" sx={{ minWidth: 620 }}>
            <TableHead>
              <TableRow>
                <TableCell>Sertifika</TableCell>
                <TableCell>Bitiş (ValidTo)</TableCell>
                <TableCell>Domainler</TableCell>
                <TableCell>SY</TableCell>
                <TableCell>SerialNumber</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.expiring_certificates.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} align="center" sx={{ py: 5, color: 'text.secondary' }}>
                    <VerifiedIcon sx={{ color: 'success.main', mb: 0.5 }} />
                    <Typography variant="body2">Yaklaşan bitiş yok — tüm sertifikalar güncel.</Typography>
                  </TableCell>
                </TableRow>
              )}
              {data.expiring_certificates.map((cert) => (
                <TableRow key={cert.certificate_id} hover>
                  <TableCell sx={{ fontWeight: 600, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                             title={cert.name}>
                    {cert.name}
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, whiteSpace: 'nowrap' }}>
                      {cert.valid_to ? new Date(cert.valid_to).toLocaleDateString('tr-TR') : '—'}
                      {cert.days_left !== null && cert.days_left !== undefined && (
                        <Chip size="small" color={daysLeftColor(cert.days_left)}
                              label={cert.days_left < 0 ? 'Doldu' : `${cert.days_left}g`}
                              variant={cert.days_left <= 30 ? 'filled' : 'outlined'} />
                      )}
                    </Box>
                  </TableCell>
                  <TableCell title={cert.domains || ''}
                             sx={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cert.domains || '—'}
                  </TableCell>
                  <TableCell title={cert.sy_teams || ''}
                             sx={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cert.sy_teams || '—'}
                  </TableCell>
                  <TableCell title={cert.serial_number ?? ''}
                             sx={{ fontFamily: 'monospace', fontSize: 12, maxWidth: 120, color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cert.serial_number}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </TableContainer>
        </Paper>
      </Grid>
    </Grid>
    </Box>
  )
}
