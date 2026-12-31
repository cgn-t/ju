import { Box, Paper, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { ReactNode } from 'react'

/** Kurumsal KPI kartı: solda tint'li ikon kutusu, kalın değer + tek satır etiket.
 *  `alert`: sorun sayısı (ör. süresi dolmuş) 0'dan büyükse kart o rengin açık tonuyla dolar
 *  ve çerçevesi renklenir — durum rengi yalnız anlam taşıdığında görünür. `hint`: alt bilgi satırı. */
export default function StatCard({ icon, label, value, color, onClick, alert, hint }: {
  icon?: ReactNode
  label: string
  value: number | string
  color: string
  onClick?: () => void
  alert?: boolean
  hint?: string
}) {
  return (
    <Paper
      variant="outlined" onClick={onClick}
      sx={{
        p: 2.25, display: 'flex', alignItems: 'center', gap: 2, height: '100%',
        cursor: onClick ? 'pointer' : 'default',
        ...(alert && { bgcolor: alpha(color, 0.07), borderColor: alpha(color, 0.55) }),
        transition: 'border-color .15s ease, transform .15s ease, box-shadow .15s ease',
        ...(onClick && {
          '&:hover': {
            borderColor: color, transform: 'translateY(-2px)',
            boxShadow: `0 6px 20px ${alpha(color, 0.18)}`,
          },
        }),
      }}
    >
      {icon && (
        <Box sx={{ flexShrink: 0, width: 46, height: 46, borderRadius: 2.5, display: 'grid',
                   placeItems: 'center', color: alert ? '#fff' : color,
                   bgcolor: alert ? color : alpha(color, 0.14) }}>
          {icon}
        </Box>
      )}
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" color="text.secondary" title={label}
                    sx={{ fontWeight: 600, mb: 0.25, lineHeight: 1.3 }}>
          {label}
        </Typography>
        <Typography sx={{ fontWeight: 700, fontSize: 30, lineHeight: 1.1, letterSpacing: '-0.02em',
                          fontVariantNumeric: 'tabular-nums',
                          color: alert ? color : icon ? 'text.primary' : color }}>
          {value}
        </Typography>
        {hint && (
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', mt: 0.25 }}>
            {hint}
          </Typography>
        )}
      </Box>
    </Paper>
  )
}
