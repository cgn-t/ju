import CableIcon from '@mui/icons-material/Cable'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined'
import { Alert, Box, Button, Collapse, Link, TextField, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { useEffect, useState } from 'react'
import { api, apiErrorMessage } from '../api/client'
import { StatusPill } from '../components/DetailCards'
import { Panel } from '../components/TeamSummaryKit'
import { MONO_FONT } from '../theme'
import { ResultView, type OracleInfo, type RunResult } from './DbChanges'

// Veritabanı Değişiklikleri > Oracle sekmesi (v3.9.47): Oracle'dan veri çekmek için bağlantı
// bilgisi, bağlantı testi ve yalnız okuma (SELECT / WITH) sorgusu. Şifre ekrana geri gelmez.
type OracleCfg = { host: string; port: number; service_name: string; user: string; password: string;
                   dsn: string; timeout_seconds: number }
type TestResult = { success: boolean; message: string }

const EMPTY: OracleCfg = { host: '', port: 1521, service_name: '', user: '', password: '', dsn: '', timeout_seconds: 30 }

export default function OracleTab({ info, sql, setSql }: { info?: OracleInfo; sql: string; setSql: (v: string) => void }) {
  const { enqueueSnackbar } = useSnackbar()
  const qc = useQueryClient()
  const saved = useQuery<OracleCfg>({ queryKey: ['settings', 'oracle'], queryFn: async () => (await api.get('/settings/oracle')).data })
  const [cfg, setCfg] = useState<OracleCfg>(EMPTY)
  const [advanced, setAdvanced] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const hasPassword = saved.data?.password === '********'

  useEffect(() => {
    if (saved.data) {
      setCfg({ ...EMPTY, ...saved.data })
      if (saved.data.dsn) setAdvanced(true)
    }
  }, [saved.data])

  const set = (k: keyof OracleCfg) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setCfg((c) => ({ ...c, [k]: k === 'port' || k === 'timeout_seconds' ? Number(e.target.value) || 0 : e.target.value }))
    setTest(null)
  }

  const testConn = useMutation({
    mutationFn: async () => (await api.post<TestResult>('/db-console/oracle/test', cfg)).data,
    onSuccess: setTest,
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const save = useMutation({
    // Şifre kutusu boşsa kayıtlı şifre korunur (maskeli değer geri gönderilir)
    mutationFn: async () => (await api.put<OracleCfg>('/settings/oracle',
      { ...cfg, password: cfg.password || (hasPassword ? '********' : '') })).data,
    onSuccess: (d) => {
      setCfg({ ...EMPTY, ...d })
      qc.setQueryData(['settings', 'oracle'], d)
      qc.invalidateQueries({ queryKey: ['db-console'] })
      enqueueSnackbar('Oracle bağlantı bilgisi kaydedildi', { variant: 'success' })
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const run = useMutation({
    mutationFn: async () => (await api.post<RunResult>('/db-console/oracle/run', { sql })).data,
    onSuccess: (r) => { setResult(r); qc.invalidateQueries({ queryKey: ['db-console'] }) },
    onError: (e) => { setResult(null); enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }) },
  })

  const ready = !!sql.trim() && !run.isPending && !!info?.configured

  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1.6fr 1fr' }, alignItems: 'start' }}>
      <Panel title="Oracle sorgusu"
             aside={info?.configured
               ? <StatusPill size="small" tone="success" label={`${info.user} @ ${info.target}`} />
               : <StatusPill size="small" tone="warning" label="Bağlantı bilgisi girilmedi" />}>
        {!info?.configured && (
          <Alert severity="info" sx={{ mb: 1.5 }}>
            Önce sağdaki <b>Oracle bağlantısı</b> bölümüne sunucu, servis adı, kullanıcı ve şifreyi girip kaydedin.
          </Alert>
        )}
        <TextField fullWidth multiline minRows={8} maxRows={24} value={sql} label="SQL (yalnız SELECT / WITH)"
                   placeholder={'SELECT * FROM tablo_adi WHERE ROWNUM <= 50'}
                   onChange={(e) => { setSql(e.target.value); setResult(null) }}
                   onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ready) run.mutate() }}
                   slotProps={{ input: { sx: { fontFamily: MONO_FONT, fontSize: 13 } } }} />
        <Box sx={{ display: 'flex', gap: 1, mt: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
          <Button variant="contained" startIcon={<PlayArrowIcon />} disabled={!ready} onClick={() => run.mutate()}>
            Sorguyu çalıştır
          </Button>
          <Typography variant="caption" color="text.secondary">Ctrl+Enter = Çalıştır</Typography>
        </Box>
        {run.isPending && <Typography variant="body2" sx={{ mt: 1.5 }}>Çalışıyor…</Typography>}
        {result && <ResultView r={result} />}
      </Panel>

      <Box sx={{ display: 'grid', gap: 2 }}>
        <Panel title="Oracle bağlantısı">
          <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: '1fr 110px' }}>
            <TextField size="small" label="Sunucu" placeholder="oracle.firma.local" value={cfg.host} onChange={set('host')} disabled={advanced && !!cfg.dsn} />
            <TextField size="small" label="Port" type="number" value={cfg.port} onChange={set('port')} disabled={advanced && !!cfg.dsn} />
            <TextField size="small" label="Servis adı" placeholder="ör. ORCLPDB1" value={cfg.service_name} onChange={set('service_name')}
                       disabled={advanced && !!cfg.dsn} sx={{ gridColumn: '1 / -1' }} />
            <TextField size="small" label="Kullanıcı" value={cfg.user} onChange={set('user')} sx={{ gridColumn: '1 / -1' }}
                       autoComplete="off" />
            <TextField size="small" label="Şifre" type="password" autoComplete="new-password" sx={{ gridColumn: '1 / -1' }}
                       value={cfg.password === '********' ? '' : cfg.password} onChange={set('password')}
                       placeholder={hasPassword ? 'Kayıtlı (değiştirmek için yazın)' : ''}
                       helperText={hasPassword ? 'Kayıtlı şifre gösterilmez; boş bırakırsanız aynen kalır.' : 'Şifreli saklanır, ekrana geri gelmez.'} />
          </Box>
          <Link component="button" variant="caption" onClick={() => setAdvanced((a) => !a)} sx={{ mt: 1 }}>
            {advanced ? 'Gelişmiş ayarları gizle' : 'Gelişmiş: tam bağlantı tanımı (TNS), süre sınırı'}
          </Link>
          <Collapse in={advanced}>
            <Box sx={{ display: 'grid', gap: 1.5, mt: 1.5 }}>
              <TextField size="small" multiline minRows={2} label="Bağlantı tanımı (isteğe bağlı)" value={cfg.dsn} onChange={set('dsn')}
                         placeholder="(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=...)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=...)))"
                         helperText="Doluysa sunucu/port/servis yerine bu kullanılır. DBA'nın verdiği TNS tanımını yapıştırabilirsiniz."
                         slotProps={{ input: { sx: { fontFamily: MONO_FONT, fontSize: 12 } } }} />
              <TextField size="small" label="Süre sınırı (sn)" type="number" value={cfg.timeout_seconds} onChange={set('timeout_seconds')}
                         helperText="Bağlanma ve sorgu için en fazla bekleme" sx={{ maxWidth: 200 }} />
            </Box>
          </Collapse>
          <Box sx={{ display: 'flex', gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
            <Button variant="outlined" startIcon={<CableIcon />} disabled={testConn.isPending} onClick={() => testConn.mutate()}>
              {testConn.isPending ? 'Deneniyor…' : 'Bağlantıyı test et'}
            </Button>
            <Button variant="contained" startIcon={<SaveOutlinedIcon />} disabled={save.isPending} onClick={() => save.mutate()}>
              Kaydet
            </Button>
          </Box>
          {test && <Alert severity={test.success ? 'success' : 'error'} sx={{ mt: 1.5 }}>{test.message}</Alert>}
        </Panel>
        <Panel title="Bilmeniz gerekenler">
          <Box component="ul" sx={{ m: 0, pl: 2.5, '& li': { mb: 0.75 }, typography: 'body2' }}>
            <li>Oracle'da yalnız okuma sorgusu (SELECT / WITH) çalışır; INSERT, UPDATE, DELETE, DDL ve PL/SQL reddedilir.</li>
            <li>Oturum salt okunur açılır ve sonunda geri alınır; Oracle'da hiçbir şey değişmez.</li>
            <li>Her sorgunun ilk 200 satırı gösterilir; birden çok sorguyu ; ile ayırabilirsiniz.</li>
            <li>"Bağlantıyı test et" kaydetmeden önce de denenebilir.</li>
            <li>Her sorgu aşağıdaki Geçmiş'e ve Audit Log'a yazılır.</li>
          </Box>
        </Panel>
      </Box>
    </Box>
  )
}
