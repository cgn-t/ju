import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { ChecklistItem, DomainChecklist } from '../api/types'
import { renderPage } from '../test/render'
import DomainChecklistTab, { ChecklistMini } from './DomainChecklist'

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
const apiGet = vi.mocked(api.get)

const it_ = (key: string, group: string, status: ChecklistItem['status'], result: string, action: ChecklistItem['action'] = null): ChecklistItem =>
  ({ key, group, label: `Madde ${key}`, status, result, detail: `Açıklama ${key}`, action })

function data(unreachable: boolean): DomainChecklist {
  const items = [
    it_('sy_team', 'owner', 'ok', 'Tamam'),
    it_('app_linked', 'owner', 'warn', 'Eksik', 'apps'),
    it_('caa', 'dns', 'bad', 'Uyumsuz', 'live'),
    it_('live_match', 'live', unreachable ? 'na' : 'ok', unreachable ? 'Ulaşılamadı' : 'Tamam'),
  ]
  const c = (s: string) => items.filter((i) => i.status === s).length
  return {
    items,
    groups: [{ key: 'owner', label: 'Sahiplik ve iletişim' }, { key: 'dns', label: 'DNS ve erişim' },
             { key: 'cert', label: 'Sertifika' }, { key: 'live', label: 'Canlı bağlantı' }],
    summary: { ok: c('ok'), warn: c('warn'), bad: c('bad'), na: c('na'), total: 4, checked: 4 - c('na'),
               percent: Math.round((100 * c('ok')) / (4 - c('na'))), first_issue: 'Madde caa: Uyumsuz', first_issue_status: 'bad' },
    reach: { unreachable, error: unreachable ? 'Bağlantı zaman aşımı' : null, checked_at: '2026-12-29T07:00:00+03:00', skipped: unreachable ? 1 : 0 },
  }
}

describe('Domain Kontrol Çizelgesi', () => {
  beforeEach(() => apiGet.mockReset())

  it('maddeleri durum ikonlarıyla gösterir ve düzeltme bağlantısı çalışır', async () => {
    apiGet.mockResolvedValue({ data: data(false) })
    const onAction = vi.fn()
    renderPage(<DomainChecklistTab domainId={7} domainName="x.test" onAction={onAction} onRecheck={vi.fn()} rechecking={false} />)
    expect(await screen.findByText('Domain hazır değil')).toBeInTheDocument()
    expect(apiGet).toHaveBeenCalledWith('/domains/7/checklist')
    expect(screen.getByTestId('checklist-caa')).toHaveAttribute('data-status', 'bad')
    expect(screen.getByText('%50')).toBeInTheDocument()            // 2 / 4 tamam
    expect(screen.queryByTestId('checklist-unreachable')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Uygulamalar/ }))
    expect(onAction).toHaveBeenCalledWith('apps')
  })

  it('erişilemeyen domainde gri bant çıkar, canlı madde yüzdeye katılmaz', async () => {
    apiGet.mockResolvedValue({ data: data(true) })
    const onRecheck = vi.fn()
    renderPage(<DomainChecklistTab domainId={8} domainName="y.test" onAction={vi.fn()} onRecheck={onRecheck} rechecking={false} />)
    expect(await screen.findByText('Jumbo bu domaine bağlanamıyor')).toBeInTheDocument()
    expect(screen.getByText('Bağlantı zaman aşımı')).toBeInTheDocument()
    expect(screen.getByTestId('checklist-live_match')).toHaveAttribute('data-status', 'na')
    expect(screen.getByText('%33')).toBeInTheDocument()            // 1 / 3 kontrol edilebilen
    await userEvent.click(screen.getByRole('button', { name: 'Tekrar dene' }))
    expect(onRecheck).toHaveBeenCalled()
  })

  it('liste özeti ilk sorunu yazar', () => {
    renderPage(<ChecklistMini s={data(false).summary} />)
    expect(screen.getByText('2/4')).toBeInTheDocument()
    expect(screen.getByText('Madde caa: Uyumsuz')).toBeInTheDocument()
  })
})
