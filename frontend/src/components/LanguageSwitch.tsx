import TranslateIcon from '@mui/icons-material/Translate'
import { Box, ToggleButton, ToggleButtonGroup } from '@mui/material'
import { getLang, setLang, type Lang } from '../i18n'

/** Türkçe / English seçimi. Seçim tarayıcıda saklanır; değişince sayfa yenilenir. */
export default function LanguageSwitch({ compact = false }: { compact?: boolean }) {
  const lang = getLang()
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }} translate="no">
      {!compact && <TranslateIcon fontSize="small" sx={{ color: 'text.secondary' }} />}
      <ToggleButtonGroup size="small" exclusive value={lang} aria-label="Dil / Language"
                         onChange={(_, v: Lang | null) => { if (v && v !== lang) setLang(v) }}
                         sx={{ '& .MuiToggleButton-root': { px: 1.25, py: 0.25, fontSize: 12.5, fontWeight: 600 } }}>
        <ToggleButton value="tr" aria-label="Türkçe">TR</ToggleButton>
        <ToggleButton value="en" aria-label="English">EN</ToggleButton>
      </ToggleButtonGroup>
    </Box>
  )
}
