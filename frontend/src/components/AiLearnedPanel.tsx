import AddIcon from '@mui/icons-material/Add'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined'
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined'
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined'
import RuleIcon from '@mui/icons-material/Rule'
import {
  Box, Button, Chip, Collapse, IconButton, Link as MuiLink, Stack, TextField, ToggleButton,
  ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { useState } from 'react'
import { api, apiErrorMessage } from '../api/client'
import { AiText } from './AiMarkdown'

// Ayarlar > AI Asistanı > AI'ın Öğrendikleri (v3.9.51). 👍 verilen cevapların "yolu" (hangi araç,
// hangi değerler) hemen etkin olur; 👎 ile gelen "doğrusu" notları yönetici onaylayınca etkin olur.
// Yönetici elle kural da ekleyebilir. Benzer bir soru gelince en uygun 3 kayıt AI'a talimat olarak eklenir.
export type Learned = {
  id: string; tur: 'yontem' | 'duzeltme'; soru: string; not?: string; durum: 'aktif' | 'bekliyor' | 'kapali'
  araclar?: { ad: string; args?: Record<string, unknown> }[]; cevap?: string; ekleyen?: string; zaman?: string
  onaylayan?: string; begeni?: number; son?: string
}

const STATUS = {
  bekliyor: { label: 'Onay bekliyor', color: 'warning' as const },
  aktif: { label: 'Etkin', color: 'success' as const },
  kapali: { label: 'Kapalı', color: 'default' as const },
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '')
const callText = (c: { ad: string; args?: Record<string, unknown> }) =>
  `${c.ad}(${Object.entries(c.args ?? {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')})`

function Item({ item }: { item: Learned }) {
  const qc = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [note, setNote] = useState(item.not ?? '')
  const [showAnswer, setShowAnswer] = useState(false)
  const done = () => qc.invalidateQueries({ queryKey: ['ai-learned'] })
  const update = useMutation({
    mutationFn: async (values: Record<string, unknown>) => (await api.put(`/ai/learned/${item.id}`, values)).data,
    onSuccess: done,
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const remove = useMutation({
    mutationFn: async () => (await api.delete(`/ai/learned/${item.id}`)).data,
    onSuccess: done,
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const st = STATUS[item.durum] ?? STATUS.kapali
  const fix = item.tur === 'duzeltme'
  const editable = fix && item.durum !== 'kapali'

  return (
    <Box sx={{ border: 1, borderColor: item.durum === 'bekliyor' ? 'warning.main' : 'divider', borderRadius: 2, p: 1.5,
               bgcolor: 'background.paper', opacity: item.durum === 'kapali' ? 0.7 : 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Chip size="small" variant="outlined"
              icon={fix ? (item.cevap !== undefined ? <ThumbDownOutlinedIcon /> : <RuleIcon />) : <ThumbUpOutlinedIcon />}
              label={fix ? (item.cevap !== undefined ? 'Düzeltme' : 'Kural') : 'Doğru yol'} />
        <Chip size="small" color={st.color} label={st.label} />
        <Typography sx={{ fontWeight: 600, flexGrow: 1, minWidth: 200 }}>{item.soru}</Typography>
        <Tooltip title="Sil">
          <IconButton size="small" aria-label="Sil" onClick={() => remove.mutate()} disabled={remove.isPending}>
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
      {!fix && (
        <Typography variant="body2" sx={{ mt: 0.75, fontFamily: 'monospace', fontSize: 12.5, color: 'text.secondary' }}>
          {(item.araclar ?? []).map(callText).join(' → ') || 'Araç gerekmedi'}
        </Typography>
      )}
      {fix && (
        <TextField fullWidth size="small" multiline minRows={1} sx={{ mt: 1 }} label="Doğrusu (AI'a verilecek talimat)"
                   value={note} onChange={(e) => setNote(e.target.value)} disabled={!editable && item.durum !== 'kapali'}
                   placeholder="Ör. Manuel bitiş tarihli domainleri de say" />
      )}
      {item.cevap !== undefined && (
        <Box sx={{ mt: 0.5 }}>
          <MuiLink component="button" variant="caption" onClick={() => setShowAnswer((b) => !b)}>
            {showAnswer ? "AI'ın cevabını gizle" : "AI'ın verdiği cevabı göster"}
          </MuiLink>
          <Collapse in={showAnswer} unmountOnExit>
            <Box sx={{ mt: 0.5, p: 1.25, bgcolor: 'action.hover', borderRadius: 1.5, fontSize: 13.5 }}>
              <AiText text={item.cevap || '(boş)'} />
            </Box>
          </Collapse>
        </Box>
      )}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1, flexWrap: 'wrap' }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
          {item.ekleyen} · {when(item.zaman)}
          {item.begeni ? ` · ${item.begeni} kez 👍` : ''}
          {item.onaylayan && item.durum === 'aktif' && fix ? ` · onaylayan: ${item.onaylayan}` : ''}
        </Typography>
        {fix && note !== (item.not ?? '') && item.durum === 'aktif' && (
          <Button size="small" onClick={() => update.mutate({ not: note })}>Kaydet</Button>
        )}
        {item.durum === 'bekliyor' && (
          <Button size="small" variant="contained" disabled={!note.trim() || update.isPending}
                  onClick={() => update.mutate({ not: note, durum: 'aktif' })}>Onayla</Button>
        )}
        {item.durum === 'aktif' && <Button size="small" onClick={() => update.mutate({ durum: 'kapali' })}>Kapat</Button>}
        {item.durum === 'kapali' && (
          <Button size="small" disabled={fix && !note.trim()}
                  onClick={() => update.mutate(fix ? { not: note, durum: 'aktif' } : { durum: 'aktif' })}>Etkinleştir</Button>
        )}
      </Box>
    </Box>
  )
}

export default function AiLearnedPanel() {
  const qc = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [filter, setFilter] = useState<'hepsi' | 'bekliyor' | 'aktif' | 'kapali'>('hepsi')
  const [adding, setAdding] = useState(false)
  const [soru, setSoru] = useState('')
  const [kural, setKural] = useState('')
  const { data } = useQuery<{ items: Learned[]; max: number }>({
    queryKey: ['ai-learned'],
    queryFn: async () => (await api.get('/ai/learned')).data,
  })
  const add = useMutation({
    mutationFn: async () => (await api.post('/ai/learned', { soru, not: kural })).data,
    onSuccess: () => {
      setSoru('')
      setKural('')
      setAdding(false)
      void qc.invalidateQueries({ queryKey: ['ai-learned'] })
    },
    onError: (e) => enqueueSnackbar(apiErrorMessage(e), { variant: 'error' }),
  })
  const items = data?.items ?? []
  const count = (s: string) => items.filter((i) => i.durum === s).length
  const shown = filter === 'hepsi' ? items : items.filter((i) => i.durum === filter)

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: 1.5 }}>
        <ToggleButtonGroup size="small" exclusive value={filter} onChange={(_, v) => v && setFilter(v)}>
          <ToggleButton value="hepsi">Hepsi ({items.length})</ToggleButton>
          <ToggleButton value="bekliyor">Onay bekleyen ({count('bekliyor')})</ToggleButton>
          <ToggleButton value="aktif">Etkin ({count('aktif')})</ToggleButton>
          <ToggleButton value="kapali">Kapalı ({count('kapali')})</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flexGrow: 1 }} />
        <Button size="small" startIcon={<AddIcon />} onClick={() => setAdding((b) => !b)}>Kural ekle</Button>
      </Box>
      <Collapse in={adding} unmountOnExit>
        <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 1.5, mb: 1.5 }}>
          <Stack spacing={1.25}>
            <TextField size="small" label="Hangi tür sorularda?" value={soru} onChange={(e) => setSoru(e.target.value)}
                       placeholder="Ör. Sertifika yenileme kime sorulur" />
            <TextField size="small" label="AI ne yapsın / neye dikkat etsin?" value={kural} multiline minRows={2}
                       onChange={(e) => setKural(e.target.value)} placeholder="Ör. Yenileme talebini PKI ekibine yönlendir" />
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
              <Button size="small" onClick={() => setAdding(false)}>Vazgeç</Button>
              <Button size="small" variant="contained" disabled={!soru.trim() || !kural.trim() || add.isPending}
                      onClick={() => add.mutate()}>Ekle</Button>
            </Box>
          </Stack>
        </Box>
      </Collapse>
      {!shown.length && (
        <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
          {items.length ? 'Bu filtrede kayıt yok.' : "Henüz öğrenilen bir şey yok. Kullanıcılar cevapların altındaki 👍 / 👎 ile öğretir."}
        </Typography>
      )}
      <Stack spacing={1}>
        {shown.map((i) => <Item key={`${i.id}-${i.durum}-${i.not ?? ''}`} item={i} />)}
      </Stack>
      {data && items.length >= data.max * 0.9 && (
        <Typography variant="caption" color="warning.main">
          {data.max} kayıt sınırına yaklaşıldı; yeni kayıtta önce en eski kapalılar silinir.
        </Typography>
      )}
    </Box>
  )
}
