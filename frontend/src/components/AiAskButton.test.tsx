import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import { renderPage } from '../test/render'
import { AI_ASK_EVENT, type AiAskDetail } from '../utils/aiAsk'
import AiAskButton from './AiAskButton'

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
const apiGet = vi.mocked(api.get)
const FOCUS = { tur: 'yenileme' as const, id: 7, label: 'web · Yenileme etkisi' }

describe('AiAskButton (v3.9.52)', () => {
  beforeEach(() => apiGet.mockReset())

  it('AI kapalıyken görünmez', async () => {
    apiGet.mockResolvedValue({ data: { enabled: false, name: 'Jumbo AI' } })
    renderPage(<AiAskButton label="Yenileme etkisi" question="?" focus={FOCUS} />)
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/ai/status'))
    expect(screen.queryByRole('button', { name: 'Yenileme etkisi' })).toBeNull()
  })

  it('tıklanınca soruyu ve konuyu AI paneline gönderir', async () => {
    apiGet.mockResolvedValue({ data: { enabled: true, name: 'Fil' } })
    const seen: AiAskDetail[] = []
    const onAsk = (e: Event) => seen.push((e as CustomEvent<AiAskDetail>).detail)
    window.addEventListener(AI_ASK_EVENT, onAsk)
    renderPage(<AiAskButton label="Yenileme etkisi" question="web yenilenirse ne etkilenir?" focus={FOCUS} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Yenileme etkisi' }))
    window.removeEventListener(AI_ASK_EVENT, onAsk)
    expect(seen).toEqual([{ question: 'web yenilenirse ne etkilenir?', focus: FOCUS }])
  })
})
