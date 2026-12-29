import { describe, expect, it } from 'vitest'
import { startDomTranslation } from './domTranslate'
import { EN } from './en'
import { Translator } from './translator'

const t = new Translator({
  'Kaydet': 'Save',
  '{0} gün kaldı': '{0} days left',
  'Kayıt geçmişi: {0} · {1}': 'Record history: {0} · {1}',
  'Aktif': 'Active',
  'Durum': 'Status',
})

describe('Translator', () => {
  it('bilinen metni çevirir, boşlukları korur', () => {
    expect(t.translate('Kaydet')).toBe('Save')
    expect(t.translate('  Kaydet ')).toBe('  Save ')
  })
  it('bilinmeyen metne ve sayılara dokunmaz', () => {
    expect(t.translate('moneytalks.banka.local')).toBeNull()
    expect(t.translate('12')).toBeNull()
  })
  it('şablonları ve yakalanan parçaları çevirir', () => {
    expect(t.translate('12 gün kaldı')).toBe('12 days left')
    expect(t.translate('Kayıt geçmişi: Aktif · x.com')).toBe('Record history: Active · x.com')
  })
  it('ayraçla birleşik metni parça parça çevirir', () => {
    expect(t.translate('Durum: Aktif')).toBe('Status: Active')
  })
  it('Türkçe kısa ay adlarını çevirir', () => {
    expect(t.translate('29 Ara 2026')).toBe('29 Dec 2026')
  })
})

describe('İngilizce sözlük', () => {
  it('yer tutucular iki tarafta aynı', () => {
    for (const [tr, en] of Object.entries(EN)) {
      const a = (tr.match(/\{\d+\}/g) ?? []).sort().join()
      const b = (en.match(/\{\d+\}/g) ?? []).sort().join()
      expect(b, tr).toBe(a)
    }
  })
  it('menü başlıkları çevrili', () => {
    expect(EN['SSL Sertifikaları']).toBe('SSL Certificates')
    expect(EN['Değişiklik Talepleri']).toBe('Change Requests')
  })
})

describe('Sayfa çevirisi', () => {
  it('metinleri ve öznitelikleri çevirir, data-i18n-skip alanına dokunmaz', async () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Kaydet</p><input placeholder="Durum"><div data-i18n-skip>Kaydet</div>'
    document.body.appendChild(root)
    const stop = startDomTranslation(t, root)
    expect(root.querySelector('p')!.textContent).toBe('Save')
    expect(root.querySelector('input')!.getAttribute('placeholder')).toBe('Status')
    expect(root.querySelector('[data-i18n-skip]')!.textContent).toBe('Kaydet')
    // Sonradan değişen metin de çevrilir (React güncellemesi gibi)
    root.querySelector('p')!.firstChild!.nodeValue = '3 gün kaldı'
    const added = document.createElement('span')
    added.textContent = 'Aktif'
    root.appendChild(added)
    await new Promise((r) => setTimeout(r, 0))
    expect(root.querySelector('p')!.textContent).toBe('3 days left')
    expect(added.textContent).toBe('Active')
    stop()
    root.remove()
  })
})

describe('Translator özel durumlar', () => {
  const t2 = new Translator({ '{0} sertifika': '{0} certificates', 'Altında {0} sertifika': '{0} certificates below', 'varsayılan süre': 'default period' })
  it('daha belirgin şablonu seçer', () => {
    expect(t2.translate('Altında 6 sertifika')).toBe('6 certificates below')
  })
  it('baştaki ayracı korur', () => {
    expect(t2.translate('· varsayılan süre')).toBe('· default period')
  })
  it('ay + yıl', () => {
    expect(t2.translate('Şubat 2027')).toBe('February 2027')
    expect(t2.translate('%69')).toBe('69%')
  })
})

describe('Tekil/çoğul', () => {
  const t3 = new Translator({ '{0} gün kaldı': '{0} days left', '{0} sertifika': '{0} certificates' })
  it('1 için tekil, diğer sayılarda çoğul', () => {
    expect(t3.translate('1 gün kaldı')).toBe('1 day left')
    expect(t3.translate('11 gün kaldı')).toBe('11 days left')
    expect(t3.translate('1 sertifika')).toBe('1 certificate')
  })
})
