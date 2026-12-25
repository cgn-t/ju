import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { renderPage } from '../test/render'
import AiAssistant from './AiAssistant'
import { askAi } from '../utils/aiAsk'
import { act } from 'react'

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
const apiGet = vi.mocked(api.get)
const apiPost = vi.mocked(api.post)
const ON = { enabled: true, name: 'Fil', suggestions: ['Onay bekleyen değişiklik talepleri neler?', 'Bitecekler?'] }

describe('AiAssistant', () => {
  beforeEach(() => {
    apiGet.mockReset()
    apiPost.mockReset()
    sessionStorage.clear()
    localStorage.removeItem('jumbo.ai.big')
    localStorage.removeItem('jumbo.ai.launcherBottom')
  })

  it('AI kapalıyken simge görünmez', async () => {
    apiGet.mockResolvedValue({ data: { enabled: false, name: 'Jumbo AI' } })
    renderPage(<AiAssistant />)
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/ai/status'))
    expect(screen.queryByRole('button', { name: /sor$/ })).toBeNull()
  })

  it('askAi paneli açar ve soruyu yeni sohbette gönderir', async () => {
    sessionStorage.setItem('jumbo.ai.chat', JSON.stringify([{ role: 'user', content: 'eski soru' }]))
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: { answer: 'Adım 1: Ayarlar > SMTP', tools_used: ['kilavuz_ara'], tool_mode: true } })
    renderPage(<AiAssistant />, { url: '/regression' })
    await screen.findByRole('button', { name: "Fil'a sor" })
    act(() => askAi('Senaryo MAIL-A1 nasıl yapılır?'))
    expect(await screen.findByText('Adım 1: Ayarlar > SMTP')).toBeTruthy()
    expect(screen.queryByText('eski soru')).toBeNull()
    expect(apiPost).toHaveBeenCalledWith('/ai/chat', {
      messages: [{ role: 'user', content: 'Senaryo MAIL-A1 nasıl yapılır?' }], page: '/regression' })
  })

  it('Neden? konusu: kayıt her soruda gider, Yeni sohbet konuyu kaldırır (v3.9.52)', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: { answer: 'Kısaca: ara sertifika eksik.', tools_used: ['canli_dogrulama_analizi'], tool_mode: true } })
    renderPage(<AiAssistant />, { url: '/domains?domain=5' })
    await screen.findByRole('button', { name: "Fil'a sor" })
    act(() => askAi('web.firma.local için Canlı Doğrulama uyarı veriyor. Neden?',
                    { tur: 'canli', id: 5, label: 'web.firma.local · Canlı Doğrulama' }))
    expect(await screen.findByText('Kısaca: ara sertifika eksik.')).toBeTruthy()
    expect(screen.getByText('Konu: web.firma.local · Canlı Doğrulama')).toBeTruthy()
    expect(screen.getByText('Baktığı yerler: Canlı Doğrulama')).toBeTruthy()
    expect(apiPost).toHaveBeenLastCalledWith('/ai/chat', expect.objectContaining({ focus: { tur: 'canli', id: 5 } }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Hangi sunucu?{Enter}')
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2))
    expect(apiPost).toHaveBeenLastCalledWith('/ai/chat', expect.objectContaining({ focus: { tur: 'canli', id: 5 } }))
    await userEvent.click(screen.getByRole('button', { name: 'Yeni sohbet' }))
    expect(screen.queryByTestId('ai-focus-bar')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Onay bekleyen değişiklik talepleri neler?' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(3))
    expect(apiPost.mock.calls[2][1]).not.toHaveProperty('focus')
  })

  it('soruyu gönderir, cevaptaki kayıt bağlantısını gösterir', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: {
      answer: '1 sertifika var:\n- [web.firma.local](/certificates?cert=7) — **12 gün** kaldı',
      tools_used: ['sertifika_ara', 'kilavuz_ara', 'veri_sorgula', 'veri_tablolari'], tool_mode: true } })
    renderPage(<AiAssistant />, { url: '/domains' })
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Bitecekler?{Enter}')
    const link = await screen.findByRole('link', { name: 'web.firma.local' })
    expect(link.getAttribute('href')).toBe('/certificates?cert=7')
    expect(screen.getByText('12 gün').tagName).toBe('B')
    expect(screen.getByText('Baktığı yerler: SSL Sertifikaları, Kullanım Kılavuzu, Jumbo veritabanı')).toBeTruthy()
    expect(screen.queryByText(/Bu sayfa/)).toBeNull()   // v3.9.16: panelde sayfa adı yazmaz (AI'a yine gider)
    expect(apiPost).toHaveBeenCalledWith('/ai/chat', {
      messages: [{ role: 'user', content: 'Bitecekler?' }], page: '/domains' })
  })

  it('👍 yolu öğretir, 👎 notu yöneticiye gönderir', async () => {
    apiGet.mockResolvedValue({ data: { ...ON, learn: true } })
    apiPost.mockImplementation(async (url: string) => (url === '/ai/chat'
      ? { data: { answer: 'Cevap', tools_used: ['sertifika_ara'], tool_mode: true, learned_used: 1, trace: 'iz-1' } }
      : { data: { durum: 'aktif', mesaj: 'Teşekkürler, bu yolu öğrendim.' } }))
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Bitecekler?{Enter}')
    expect(await screen.findByText('Baktığı yerler: SSL Sertifikaları, Öğrendikleri')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Doğru cevap' }))
    expect(await screen.findByText('Teşekkürler, bu yolu öğrendim.')).toBeTruthy()
    expect(apiPost).toHaveBeenCalledWith('/ai/feedback', { trace: 'iz-1', vote: 'up', note: '' })
    expect((screen.getByRole('button', { name: 'Yanlış cevap' }) as HTMLButtonElement).disabled).toBe(true)

    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Dolmuşlar?{Enter}')
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Yanlış cevap' })).toHaveLength(2))
    await userEvent.click(screen.getAllByRole('button', { name: 'Yanlış cevap' })[1])
    await userEvent.type(screen.getByLabelText('Doğrusu ne olmalıydı? (isteğe bağlı)'), 'Pasifleri sayma')
    await userEvent.click(screen.getByRole('button', { name: 'Yöneticiye gönder' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/ai/feedback', { trace: 'iz-1', vote: 'down', note: 'Pasifleri sayma' }))
  })

  it('cevaptaki ekibe tıklayınca ekip seçilir, sonraki sorular o ekiple gider', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: {
      answer: 'Bulamadım, şunu mu kastettiniz?\n- [MoneyTalks](#ekip=MoneyTalks)\n- [Ödeme Sistemleri](#ekip=%C3%96deme%20Sistemleri)',
      tools_used: ['sertifika_ara'], tool_mode: true } })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Monytalk sertifikaları{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'Ödeme Sistemleri ekibini seç' }))
    expect(screen.getByText('Ekip: Ödeme Sistemleri')).toBeTruthy()
    await userEvent.click(screen.getByText('süresi dolmuş sertifikaları'))
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/ai/chat', expect.objectContaining({
      team: 'Ödeme Sistemleri',
      messages: expect.arrayContaining([{ role: 'user', content: 'Ödeme Sistemleri ekibinin süresi dolmuş sertifikaları' }]) })))
    // Seçim kaldırılınca ekip gitmez
    await userEvent.click(within(screen.getByTestId('ai-team-bar')).getByTestId('CancelIcon'))
    expect(screen.queryByText('Ekip: Ödeme Sistemleri')).toBeNull()
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Genel?{Enter}')
    await waitFor(() => expect(apiPost.mock.calls.at(-1)?.[1]).not.toHaveProperty('team'))
  })

  it('kılavuz cevabındaki wiki linki yeni sekmede açılır', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: {
      answer: '1. **Domainler** > **Yeni Domain**\nAyrıntı: [Domain ekleme](https://wiki.firma.local/display/JUMBO/Domain+ekleme)',
      tools_used: ['kilavuz_ara'], tool_mode: true } })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'Domain nasıl eklenir?{Enter}')
    const link = await screen.findByRole('link', { name: 'Domain ekleme' })
    expect(link.getAttribute('href')).toBe('https://wiki.firma.local/display/JUMBO/Domain+ekleme')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(screen.getByText('Baktığı yerler: Kullanım Kılavuzu')).toBeTruthy()
  })

  it('servis hatasını sohbet içinde gösterir', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockRejectedValue({ isAxiosError: true, response: { data: { detail: 'AI servisi anahtarı kabul etmedi' } } })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.click(screen.getByText('Onay bekleyen değişiklik talepleri neler?'))
    expect(await screen.findByText(/anahtarı kabul etmedi/)).toBeTruthy()
  })

  it('hazır sorular Ayarlar\'dan gelir, sohbet sırasında menüden de sorulur; Genişlet paneli genişletir', async () => {
    apiGet.mockResolvedValue({ data: ON })
    apiPost.mockResolvedValue({ data: { answer: 'tamam', tools_used: [], tool_mode: true } })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    expect(screen.getByText('Bitecekler?')).toBeTruthy()
    await userEvent.click(screen.getByText('Bitecekler?'))
    await screen.findByText('tamam')
    await userEvent.click(screen.getByRole('button', { name: 'Hazır sorular' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Onay bekleyen değişiklik talepleri neler?' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2))
    expect(apiPost.mock.calls[1][1]).toMatchObject({ messages: [
      { role: 'user', content: 'Bitecekler?' }, { role: 'assistant', content: 'tamam' },
      { role: 'user', content: 'Onay bekleyen değişiklik talepleri neler?' }] })
    await userEvent.click(screen.getByRole('button', { name: 'Genişlet' }))
    expect(screen.getByRole('button', { name: 'Daralt' })).toBeTruthy()
    expect(localStorage.getItem('jumbo.ai.big')).toBe('1')
  })

  it('yandaki boşluğa tıklayınca panel kapanır; panelin içi ve kayıt pencereleri kapatmaz (v3.9.54)', async () => {
    apiGet.mockResolvedValue({ data: ON })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    const panel = screen.getByRole('dialog', { name: 'Fil' })
    fireEvent.mouseDown(screen.getByPlaceholderText('Sorunuzu yazın…'))
    fireEvent.mouseDown(panel)
    const modal = document.createElement('div')
    modal.className = 'MuiModal-root'
    const inner = document.createElement('button')
    modal.appendChild(inner)
    document.body.appendChild(modal)
    fireEvent.mouseDown(inner)
    expect(screen.queryByRole('button', { name: "Fil'a sor" })).toBeNull()
    modal.remove()
    fireEvent.mouseDown(document.body)
    expect(await screen.findByRole('button', { name: "Fil'a sor" })).toBeTruthy()
  })

  it('hazır soru yoksa öneri ve menü düğmesi görünmez', async () => {
    apiGet.mockResolvedValue({ data: { ...ON, suggestions: [] } })
    apiPost.mockResolvedValue({ data: { answer: 'tamam', tools_used: [], tool_mode: true } })
    renderPage(<AiAssistant />)
    await userEvent.click(await screen.findByRole('button', { name: "Fil'a sor" }))
    await userEvent.type(screen.getByPlaceholderText('Sorunuzu yazın…'), 'selam{Enter}')
    await screen.findByText('tamam')
    expect(screen.queryByRole('button', { name: 'Hazır sorular' })).toBeNull()
  })

  it('düğme sürüklenince panel açılmaz, sağ kenarda bırakıldığı yükseklikte kalır; sağ tıkla varsayılana döner', async () => {
    apiGet.mockResolvedValue({ data: ON })
    renderPage(<AiAssistant />)
    const btn = await screen.findByRole('button', { name: "Fil'a sor" })
    btn.getBoundingClientRect = () => ({ left: 900, right: 968, top: 600, bottom: 668, width: 68, height: 68, x: 900, y: 600, toJSON: () => ({}) })
    fireEvent.pointerDown(btn, { button: 0, clientX: 930, clientY: 630, pointerId: 1 })
    fireEvent.pointerMove(btn, { clientX: 300, clientY: 330, pointerId: 1 })
    fireEvent.pointerUp(btn, { clientX: 300, clientY: 330, pointerId: 1 })
    expect(screen.queryByRole('textbox')).toBeNull()
    // üst kenar 300'e taşındı → alta uzaklık = pencere yüksekliği - 300 - 68
    expect(Number(localStorage.getItem('jumbo.ai.launcherBottom'))).toBe(window.innerHeight - 300 - 68)
    expect(btn.style.right || getComputedStyle(btn).right).toBe('24px')
    fireEvent.contextMenu(btn)
    await userEvent.click(await screen.findByText('Varsayılan yere taşı (sağ alt)'))
    expect(localStorage.getItem('jumbo.ai.launcherBottom')).toBeNull()
  })
})
