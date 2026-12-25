import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import CloseIcon from '@mui/icons-material/Close'
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined'
import HelpOutlineIcon from '@mui/icons-material/HelpOutlineOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import KeyboardDoubleArrowLeftIcon from '@mui/icons-material/KeyboardDoubleArrowLeft'
import KeyboardDoubleArrowRightIcon from '@mui/icons-material/KeyboardDoubleArrowRight'
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined'
import RestartAltIcon from '@mui/icons-material/RestartAlt'
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined'
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined'
import ThumbDownIcon from '@mui/icons-material/ThumbDown'
import ThumbUpIcon from '@mui/icons-material/ThumbUp'
import SendIcon from '@mui/icons-material/Send'
import {
  Box, Button, ButtonBase, Chip, CircularProgress, Drawer, IconButton, Menu, MenuItem, Stack,
  TextField, ThemeProvider, Tooltip, Typography, createTheme, type Theme,
} from '@mui/material'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api, apiErrorMessage } from '../api/client'
import { useAiStatus } from '../hooks/useAiStatus'
import { AI_ASK_EVENT, type AiAskDetail, type AiFocus } from '../utils/aiAsk'
import AiLauncher from './AiLauncher'
import { AiActions, AiText } from './AiMarkdown'
import JumboAiIcon from './JumboAiIcon'
import { BRAND_DARK } from '../theme'

// AI asistanı: Ayarlar > AI Asistanı açıkken her sayfanın sağ altında simge. Sohbet bu sekmede
// (sessionStorage) tutulur; AI yalnız OKUR. Neyi görebileceğine sunucu karar verir (Ayarlar'daki
// tam erişim; kişisel bilgiler hiçbir zaman verilmez). "Nasıl yapılır" sorularını kurum wiki'sindeki
// Kullanım Kılavuzu'ndan cevaplar.
type ChatMessage = {
  role: 'user' | 'assistant'; content: string; error?: boolean; sources?: string[]
  trace?: string; vote?: 'up' | 'down'; voteMsg?: string     // öğrenme (v3.9.51)
}
type AiAnswer = { answer: string; tools_used: string[]; tool_mode: boolean; learned_used?: number; trace?: string }

const STORE_KEY = 'jumbo.ai.chat'
const BIG_KEY = 'jumbo.ai.big'
const TEAM_KEY = 'jumbo.ai.team'   // panelde seçilen ekip (v3.9.51)
const FOCUS_KEY = 'jumbo.ai.focus' // "Neden?" / "Yenileme etkisi" ile açılan kayıt (v3.9.52)
const PANEL_W = 880          // normal genişlik: değişiklik talebi penceresiyle aynı (v3.9.23)
const PANEL_W_WIDE = 1200    // "Genişlet"

// Cevabın altında "Baktığı yerler": AI'ın kullandığı araç → ekran adı
const SOURCE_LABELS: Record<string, string> = {
  sertifika_ara: 'SSL Sertifikaları', sertifika_detay: 'SSL Sertifikaları',
  domain_ara: 'Domainler', domain_detay: 'Domainler', degisiklik_talepleri: 'Değişiklik Talepleri',
  genel_durum: 'Anasayfa', kayit_gecmisi: 'Audit Log', uyum_ihlalleri: 'Uyum',
  ekip_listesi: 'Ekipler', canli_dogrulama_analizi: 'Canlı Doğrulama', yenileme_etkisi: 'Yenileme etkisi',
  zincir_kontrolu: 'Zincir Kontrolü', kilavuz_ara: 'Kullanım Kılavuzu', kilavuz_oku: 'Kullanım Kılavuzu',
  regresyon_testleri: 'Regresyon Testi', regresyon_sonucu: 'Regresyon Testi',
  veri_tablolari: 'Jumbo veritabanı', veri_sorgula: 'Jumbo veritabanı',
}

// Panel içi vurgu rengi sol menünün koyu kırmızısı (bağlantı, odak çizgisi, gönder düğmesi).
// Koyu temada koyu kırmızı yazı okunmadığı için bağlantılar açık tonda kalır; simge/başlık/balon aynı.
const brandTheme = (outer: Theme) => createTheme(outer, {
  palette: { primary: { main: outer.palette.mode === 'dark' ? '#e0707a' : BRAND_DARK } },
})

function readBig(): boolean {
  try {
    return localStorage.getItem(BIG_KEY) === '1'
  } catch {
    return false
  }
}

function readStored(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(STORE_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

export { AiText }

const PANEL_ATTR = 'data-jumbo-ai-panel'

export default function AiAssistant() {
  const location = useLocation()
  const { data: status } = useAiStatus()
  const [open, setOpen] = useState(false)
  const [wide, setWide] = useState(readBig)
  const [messages, setMessages] = useState<ChatMessage[]>(readStored)
  const [team, setTeamState] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(TEAM_KEY)
    } catch {
      return null
    }
  })
  const setTeam = (t: string | null) => {
    setTeamState(t)
    try {
      if (t) sessionStorage.setItem(TEAM_KEY, t)
      else sessionStorage.removeItem(TEAM_KEY)
    } catch { /* yalnız bellekte */ }
    if (t) inputRef.current?.focus()
  }
  // Konu (v3.9.52): sohbet bir kayıt için açıldıysa her soruda o kaydın verisi AI'a hazır gider
  const [focus, setFocusState] = useState<AiFocus | null>(() => {
    try {
      const raw = sessionStorage.getItem(FOCUS_KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })
  const setFocus = (f: AiFocus | null) => {
    setFocusState(f)
    try {
      if (f) sessionStorage.setItem(FOCUS_KEY, JSON.stringify(f))
      else sessionStorage.removeItem(FOCUS_KEY)
    } catch { /* yalnız bellekte */ }
  }
  // Kayıt penceresinin (Domain/Sertifika Detay) içinden açılınca panel pencerenin üstünde durur;
  // sayfa değişince (cevaptaki bir bağlantıya tıklanınca) normal yerine döner.
  const [onTop, setOnTop] = useState(false)
  useEffect(() => setOnTop(false), [location.pathname, location.search])
  const [input, setInput] = useState('')
  const [tipsAnchor, setTipsAnchor] = useState<HTMLElement | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Panel her zaman sayfanın üstüne açılır; sayfa daralmaz (sahibin isteği, v3.9.21)
  const width = wide ? PANEL_W_WIDE : PANEL_W
  const enabled = !!status?.enabled

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(messages.slice(-40)))
    } catch { /* depolama kapalıysa sohbet yalnız bellekte kalır */ }
    endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages, open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  // Panelin yanındaki boşluğa (sayfaya) tıklayınca panel kapanır (v3.9.54).
  // Panelin kendisi, açılan menüler ve kayıt pencereleri (Domain/Sertifika Detay vb.) kapatmaz.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target
      if (!(t instanceof Element) || t === document.documentElement) return
      if (t.closest(`[${PANEL_ATTR}], .MuiModal-root, .MuiPopover-root, .MuiPopper-root, .MuiSnackbar-root`)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const toggleWide = () => setWide((b) => {
    try {
      localStorage.setItem(BIG_KEY, b ? '0' : '1')
    } catch { /* yalnız bu oturum için */ }
    return !b
  })

  const ask = useMutation({
    mutationFn: async ({ history, about }: { history: ChatMessage[]; about: AiFocus | null }) => (await api.post<AiAnswer>('/ai/chat', {
      messages: history.filter((m) => !m.error).map(({ role, content }) => ({ role, content })),
      page: location.pathname + location.search,
      ...(team ? { team } : {}),
      ...(about ? { focus: { tur: about.tur, id: about.id } } : {}),
    })).data,
    onSuccess: (d) => setMessages((ms) => [...ms, {
      role: 'assistant', content: d.answer, trace: d.trace,
      sources: [...new Set([...(d.tools_used ?? []).map((t) => SOURCE_LABELS[t]).filter(Boolean),
                            ...(d.learned_used ? ['Öğrendikleri'] : [])])],
    }]),
    onError: (e) => setMessages((ms) => [...ms, { role: 'assistant', content: apiErrorMessage(e), error: true }]),
  })

  // Sayfalardaki "AI'a sor" düğmeleri (askAi): panel açılır, yeni sohbette soru hemen gönderilir.
  const askRef = useRef(ask)
  askRef.current = ask
  useEffect(() => {
    const onAsk = (e: Event) => {
      const detail = (e as CustomEvent<AiAskDetail | string>).detail
      const d: AiAskDetail = typeof detail === 'string' ? { question: detail } : (detail ?? { question: '' })
      const q = String(d.question ?? '').trim()
      if (!q || askRef.current.isPending) return
      const next = [{ role: 'user' as const, content: q }]
      setMessages(next)
      setFocus(d.focus ?? null)
      setOnTop(!!d.focus)
      setOpen(true)
      askRef.current.mutate({ history: next, about: d.focus ?? null })
    }
    window.addEventListener(AI_ASK_EVENT, onAsk)
    return () => window.removeEventListener(AI_ASK_EVENT, onAsk)
  }, [])

  // 👍/👎: AI işe yarayan yolu öğrenir; 👎 notu yönetici onayından sonra kullanılır (v3.9.51)
  const [noteFor, setNoteFor] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const vote = useMutation({
    mutationFn: async ({ trace, v, text }: { i: number; trace: string; v: 'up' | 'down'; text?: string }) =>
      (await api.post<{ mesaj: string }>('/ai/feedback', { trace, vote: v, note: text ?? '' })).data,
    onSuccess: (d, { i, v }) => {
      setMessages((ms) => ms.map((m, n) => (n === i ? { ...m, vote: v, voteMsg: d.mesaj } : m)))
      setNoteFor(null)
      setNote('')
    },
    onError: (e, { i }) => setMessages((ms) => ms.map((m, n) => (n === i ? { ...m, voteMsg: apiErrorMessage(e) } : m))),
  })

  if (!enabled) return null
  const learn = status.learn !== false
  const name = status.name || 'Jumbo AI'
  const suggestions = status.suggestions ?? []

  const send = (text: string) => {
    const q = text.trim()
    if (!q || ask.isPending) return
    const next = [...messages, { role: 'user' as const, content: q }]
    setMessages(next)
    setInput('')
    ask.mutate({ history: next, about: focus })
  }
  const copy = (text: string) => {
    try {
      void navigator.clipboard?.writeText(text)
    } catch { /* pano erişimi yoksa sessizce geç */ }
  }

  return (
    <ThemeProvider theme={brandTheme}>
      {/* Değişiklik talebi penceresi gibi sağdan açılır; sayfayı karartmaz, sayfa kullanılabilir kalır */}
      <Drawer anchor="right" variant="persistent" open={open}
              slotProps={{ paper: { role: 'dialog', 'aria-label': name, ...{ [PANEL_ATTR]: '' }, sx: {
                width: { xs: '100%', md: width }, maxWidth: '100%', borderLeft: 1, borderColor: 'divider',
                boxShadow: '-12px 0 32px rgba(0,0,0,0.18)',
                transition: 'width 180ms ease',
              } } }}
              sx={onTop ? { zIndex: (t) => t.zIndex.modal + 1 } : undefined}
              onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          {/* Başlık — diğer yan pencerelerle aynı düzen */}
          <Box sx={{ px: 2.5, py: 1.75, borderBottom: 1, borderColor: 'divider' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
              <JumboAiIcon size={36} />
              <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2, flexGrow: 1, minWidth: 0 }} noWrap>
                {name}
              </Typography>
              <Tooltip title="Yeni sohbet">
                <span>
                  <IconButton size="small" aria-label="Yeni sohbet" disabled={!messages.length || ask.isPending}
                              onClick={() => { setMessages([]); setTeam(null); setFocus(null) }}>
                    <RestartAltIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title={wide ? 'Daralt' : 'Genişlet'}>
                <IconButton size="small" aria-label={wide ? 'Daralt' : 'Genişlet'} onClick={toggleWide}
                            sx={{ display: { xs: 'none', md: 'inline-flex' } }}>
                  {wide ? <KeyboardDoubleArrowRightIcon fontSize="small" /> : <KeyboardDoubleArrowLeftIcon fontSize="small" />}
                </IconButton>
              </Tooltip>
              <Tooltip title="Kapat (Esc)">
                <IconButton size="small" aria-label="Kapat" onClick={() => setOpen(false)}>
                  <CloseIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          <AiActions.Provider value={{ selectTeam: setTeam, team }}>
          {/* Konuşma */}
          <Box sx={{ flexGrow: 1, overflowY: 'auto', px: 2.5, py: 2, bgcolor: 'background.default' }}>
            {!messages.length && (
              <Box sx={{ mt: 1 }}>
                <Typography sx={{ fontWeight: 700, fontSize: 17 }}>Size nasıl yardımcı olabilirim?</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
                  Jumbo'daki sertifika, domain, uygulama ve ekip kayıtlarını ya da bir işin nasıl yapılacağını
                  sorabilirsiniz. Kayıtları yalnız okurum, hiçbir şeyi değiştirmem.
                </Typography>
                {suggestions.length > 0 && (
                  <Typography variant="overline" color="text.secondary" sx={{ fontWeight: 700 }}>Hazır sorular</Typography>
                )}
                <Stack spacing={1}>
                  {suggestions.map((s) => (
                    <ButtonBase key={s} onClick={() => send(s)} sx={{
                      justifyContent: 'flex-start', textAlign: 'left', gap: 1, px: 1.5, py: 1.1,
                      borderRadius: 2, border: 1, borderColor: 'divider', bgcolor: 'background.paper',
                      fontSize: 14, '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
                    }}>
                      <LightbulbOutlinedIcon sx={{ fontSize: 18, color: 'primary.main' }} />
                      <Box sx={{ flexGrow: 1 }}>{s}</Box>
                      <ChevronRightIcon sx={{ fontSize: 18, color: 'text.disabled' }} />
                    </ButtonBase>
                  ))}
                </Stack>
              </Box>
            )}
            <Stack spacing={2}>
              {messages.map((m, i) => m.role === 'user' ? (
                <Box key={i} sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <Box sx={{ maxWidth: '85%', px: 1.75, py: 1, borderRadius: '14px 14px 4px 14px',
                             bgcolor: BRAND_DARK, color: '#fff', fontSize: 14.5, lineHeight: 1.5,
                             whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {m.content}
                  </Box>
                </Box>
              ) : (
                <Box key={i} sx={{ display: 'flex', gap: 1.25 }}>
                  <Box sx={{ mt: 0.25 }}><JumboAiIcon size={26} /></Box>
                  <Box sx={{ minWidth: 0, flexGrow: 1 }}>
                    <Box sx={{
                      px: 1.75, py: 1.25, borderRadius: '4px 14px 14px 14px', fontSize: 14.5, lineHeight: 1.55,
                      wordBreak: 'break-word', border: 1,
                      ...(m.error
                        ? { bgcolor: 'error.main', color: '#fff', borderColor: 'error.main' }
                        : { bgcolor: 'background.paper', borderColor: 'divider' }),
                    }}>
                      <AiText text={m.content} />
                    </Box>
                    {!m.error && (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5, color: 'text.secondary' }}>
                        <Typography variant="caption" sx={{ flexGrow: 1 }}>
                          {m.sources?.length ? `Baktığı yerler: ${m.sources.join(', ')}` : ''}
                        </Typography>
                        {m.voteMsg && <Typography variant="caption" color={m.vote ? 'success.main' : 'error.main'}>{m.voteMsg}</Typography>}
                        {learn && m.trace && (
                          <>
                            <Tooltip title={m.vote ? '' : 'Doğru cevap — AI bu yolu öğrenir'}>
                              <span>
                                <IconButton size="small" aria-label="Doğru cevap" disabled={!!m.vote || vote.isPending}
                                            onClick={() => vote.mutate({ i, trace: m.trace!, v: 'up' })}>
                                  {m.vote === 'up' ? <ThumbUpIcon sx={{ fontSize: 15 }} color="success" /> : <ThumbUpOutlinedIcon sx={{ fontSize: 15 }} />}
                                </IconButton>
                              </span>
                            </Tooltip>
                            <Tooltip title={m.vote ? '' : 'Yanlış ya da eksik — doğrusunu yazın'}>
                              <span>
                                <IconButton size="small" aria-label="Yanlış cevap" disabled={!!m.vote || vote.isPending}
                                            onClick={() => { setNoteFor(noteFor === i ? null : i); setNote('') }}>
                                  {m.vote === 'down' ? <ThumbDownIcon sx={{ fontSize: 15 }} color="error" /> : <ThumbDownOutlinedIcon sx={{ fontSize: 15 }} />}
                                </IconButton>
                              </span>
                            </Tooltip>
                          </>
                        )}
                        <Tooltip title="Kopyala">
                          <IconButton size="small" aria-label="Cevabı kopyala" onClick={() => copy(m.content)}>
                            <ContentCopyIcon sx={{ fontSize: 15 }} />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    )}
                    {noteFor === i && !m.vote && (
                      <Box sx={{ mt: 0.75, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' }}>
                        <TextField fullWidth size="small" multiline minRows={2} autoFocus value={note}
                                   onChange={(e) => setNote(e.target.value)}
                                   label="Doğrusu ne olmalıydı? (isteğe bağlı)"
                                   placeholder="Ör. Manuel bitiş tarihli domainleri de saymalıydı" />
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
                          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                            Yönetici onaylayınca benzer sorularda AI buna dikkat eder.
                          </Typography>
                          <Button size="small" onClick={() => setNoteFor(null)}>Vazgeç</Button>
                          <Button size="small" variant="contained" disabled={vote.isPending}
                                  onClick={() => vote.mutate({ i, trace: m.trace!, v: 'down', text: note })}>Yöneticiye gönder</Button>
                        </Box>
                      </Box>
                    )}
                  </Box>
                </Box>
              ))}
              {ask.isPending && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary', fontSize: 13, pl: 4.5 }}>
                  <CircularProgress size={14} /> Kayıtlara bakıyor…
                </Box>
              )}
              <div ref={endRef} />
            </Stack>
          </Box>

          </AiActions.Provider>
          {/* Yazma alanı */}
          <Box sx={{ px: 2, pt: 1.5, pb: 1, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
            {focus && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }} data-testid="ai-focus-bar">
                <Chip size="small" color="primary" variant="outlined" icon={<HelpOutlineIcon />}
                      label={`Konu: ${focus.label}`} onDelete={() => setFocus(null)}
                      sx={{ fontWeight: 600, maxWidth: '70%' }} />
                <Typography variant="caption" color="text.secondary">Sorular bu kayıt için cevaplanır</Typography>
              </Box>
            )}
            {team && (
              <Box sx={{ mb: 1 }} data-testid="ai-team-bar">
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.75 }}>
                  <Chip size="small" color="primary" icon={<GroupsOutlinedIcon />} label={`Ekip: ${team}`}
                        onDelete={() => setTeam(null)} sx={{ fontWeight: 600 }} />
                  <Typography variant="caption" color="text.secondary">Sorular bu ekip için cevaplanır</Typography>
                </Box>
                <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                  {[`${team} ekibinin 30 gün içinde bitecek sertifikaları`, `${team} ekibinin süresi dolmuş sertifikaları`,
                    `${team} ekibinin domainleri`, `${team} ekibinin onay bekleyen değişiklik talepleri`].map((q) => (
                    <Chip key={q} size="small" variant="outlined" label={q.replace(`${team} ekibinin `, '')}
                          onClick={() => send(q)} disabled={ask.isPending} />
                  ))}
                </Box>
              </Box>
            )}
            <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.5, border: 1, borderColor: 'divider',
                       borderRadius: 3, px: 1, py: 0.5, '&:focus-within': { borderColor: 'primary.main' } }}>
              {suggestions.length > 0 && messages.length > 0 && (
                <Tooltip title="Hazır sorular">
                  <IconButton size="small" aria-label="Hazır sorular" onClick={(e) => setTipsAnchor(e.currentTarget)}>
                    <LightbulbOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              <TextField fullWidth variant="standard" multiline minRows={1} maxRows={wide ? 10 : 6}
                         placeholder="Sorunuzu yazın…" value={input} inputRef={inputRef}
                         onChange={(e) => setInput(e.target.value)}
                         slotProps={{ input: { disableUnderline: true, sx: { fontSize: 14.5, py: 0.75 } } }}
                         onKeyDown={(e) => {
                           if (e.key === 'Enter' && !e.shiftKey) {
                             e.preventDefault()
                             send(input)
                           }
                         }} />
              <IconButton color="primary" aria-label="Gönder" disabled={!input.trim() || ask.isPending}
                          onClick={() => send(input)}>
                <SendIcon fontSize="small" />
              </IconButton>
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5, px: 0.5 }}>
              AI yanılabilir; önemli kararlardan önce kaydı açıp kontrol edin. Shift+Enter yeni satır.
            </Typography>
          </Box>
          <Menu anchorEl={tipsAnchor} open={!!tipsAnchor} onClose={() => setTipsAnchor(null)}
                anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
                transformOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                slotProps={{ paper: { sx: { maxWidth: 460 } } }}>
            {suggestions.map((s) => (
              <MenuItem key={s} sx={{ whiteSpace: 'normal', fontSize: 14 }}
                        onClick={() => { setTipsAnchor(null); send(s) }}>
                {s}
              </MenuItem>
            ))}
          </Menu>
        </Box>
      </Drawer>

      {!open && <AiLauncher name={name} onOpen={() => setOpen(true)} />}
    </ThemeProvider>
  )
}
