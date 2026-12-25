import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import { Button, IconButton, Tooltip, type ButtonProps } from '@mui/material'
import { useAiStatus } from '../hooks/useAiStatus'
import { askAi, type AiFocus } from '../utils/aiAsk'

// "Neden?" / "Yenileme etkisi" düğmesi (v3.9.52): AI panelini o kaydın konusuyla açar, soruyu
// hemen gönderir. AI kapalıysa (Ayarlar > AI Asistanı) hiç görünmez.
export default function AiAskButton({ label, question, focus, hint, icon = false, ...rest }: {
  label: string; question: string; focus: AiFocus; hint?: string; icon?: boolean
} & Omit<ButtonProps, 'onClick'>) {
  const { data } = useAiStatus()
  if (!data?.enabled) return null
  const tip = hint ?? `${data.name || 'Jumbo AI'} açıklasın`
  if (icon) {
    return (
      <Tooltip title={tip}>
        <IconButton size="small" aria-label={label} onClick={(e) => { e.stopPropagation(); askAi(question, focus) }}>
          <AutoAwesomeIcon sx={{ fontSize: 17 }} />
        </IconButton>
      </Tooltip>
    )
  }
  return (
    <Tooltip title={tip} describeChild>
      <Button size="small" variant="outlined" startIcon={<AutoAwesomeIcon />} {...rest}
              onClick={(e) => { e.stopPropagation(); askAi(question, focus) }}>
        {label}
      </Button>
    </Tooltip>
  )
}
