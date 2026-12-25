import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderPage } from '../test/render'
import { AiText, parseBlocks } from './AiMarkdown'

const TABLE = [
  '3 sertifika yakında bitiyor:',
  '',
  '| Sertifika | Ekip | ValidTo | Kalan Gün | Aktif |',
  '| --- | --- | --- | ---: | --- |',
  '| [a.firma.local](/certificates?cert=1) | Ödeme | 2026-12-30 | 12 | Evet |',
  '| [b.firma.local](/certificates?cert=2) | Kart | 2026-12-10 | -8 | Hayır |',
  '| [c.firma.local](/certificates?cert=3) | Ödeme | 2027-03-01 | 73 | Evet |',
  '',
  '> Süresi dolan 1 sertifika var.',
].join('\n')

describe('AiMarkdown', () => {
  it('Markdown tablosunu gerçek tabloya çevirir', () => {
    expect(parseBlocks(TABLE).map((b) => b.kind)).toEqual(['para', 'gap', 'table', 'gap', 'quote'])
    renderPage(<AiText text={TABLE} />)
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(within(table).getByRole('link', { name: 'a.firma.local' }).getAttribute('href')).toBe('/certificates?cert=1')
    expect(screen.queryByText(/\| ---/)).toBeNull()
    // Kalan gün renkli etiket; eksi olan "doldu" yazar
    expect(screen.getByText('-8 (doldu)')).toBeTruthy()
    expect(screen.getByText('3 satır')).toBeTruthy()
    expect(screen.getByText('Süresi dolan 1 sertifika var.')).toBeTruthy()
  })

  it('başlığa tıklayınca sıralar', async () => {
    renderPage(<AiText text={TABLE} />)
    await userEvent.click(screen.getByRole('button', { name: 'Kalan Gün' }))
    const firstCells = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    expect(firstCells).toEqual(['b.firma.local', 'a.firma.local', 'c.firma.local'])
    await userEvent.click(screen.getByRole('button', { name: 'Kalan Gün' }))
    const desc = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0].textContent)
    expect(desc).toEqual(['c.firma.local', 'a.firma.local', 'b.firma.local'])
  })

  it('sayım tablosunda grafik düğmesi çıkar, diğerinde çıkmaz', async () => {
    const counts = '| Ekip | Domain |\n|---|---|\n| Ödeme | 12 |\n| Kart | 7 |\n| Mobil | 3 |'
    const { unmount } = renderPage(<AiText text={counts} />)
    await userEvent.click(screen.getByRole('button', { name: 'Grafik olarak göster' }))
    expect(screen.getByTestId('ai-chart')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Tablo olarak göster' }))
    expect(screen.getByRole('table')).toBeTruthy()
    unmount()
    renderPage(<AiText text={TABLE} />)
    expect(screen.queryByRole('button', { name: 'Grafik olarak göster' })).toBeNull()
  })

  it('iç içe madde ve kod bloğu', () => {
    renderPage(<AiText text={'- üst\n  - alt\n```\nkod satırı\n```'} />)
    expect(screen.getByText('◦')).toBeTruthy()
    expect(screen.getByText('kod satırı').tagName).toBe('PRE')
  })
})
