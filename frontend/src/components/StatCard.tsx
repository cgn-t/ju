import NorthEastIcon from '@mui/icons-material/NorthEast'
import SouthEastIcon from '@mui/icons-material/SouthEast'
import { Box, Paper, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { ReactNode } from 'react'
import Sparkline from './Sparkline'

/** 14 günlük değişim rozeti: ↗ +3 (yeşil/kırmızı, goodWhenUp'a göre); değişim yoksa "0". */
export function TrendDelta({ trend, goodWhenUp = true }: { trend: number[]; goodWhenUp?: boolean }) {
  const delta = trend[trend.length - 1] - trend[0]
  const good = delta === 0 ? null : (delta > 0) === goodWhenUp
  return (
    <Box component="span" title="Son 14 günde değişim" sx={(t) => ({
      display: 'inline-flex', alignItems: 'center', gap: 0.25, px: 0.6, height: 20, borderRadius: 1.25,
      fontSize: 12, fontWeight: 700, flexShrink: 0, fontVariantNumeric: 'tabular-nums',
      color: good === null ? 'text.secondary' : good ? 'success.main' : 'error.main',
      bgcolor: good === null ? 'action.hover' : alpha(good ? t.palette.success.main : t.palette.error.main, 0.12) })}>
      {delta > 0 ? <NorthEastIcon sx={{ fontSize: 12 }} /> : delta < 0 ? <SouthEastIcon sx={{ fontSize: 12 }} /> : null}
      {delta > 0 ? '+' : ''}{delta}
    </Box>
  )
}

/** Kurumsal KPI kartı: ikon + etiket, büyük değer, isteğe bağlı 14 günlük trend çizgisi ve değişim.
 *  `alert`: sorun sayısı (ör. süresi dolmuş) 0'dan büyükse kart o rengin açık tonuyla dolar.
 *  `trend`: eskiden yeniye günlük değerler (son = bugün); değişim = bugün − ilk gün.
 *  `goodWhenUp=false`: artış kötü (süresi dolmuş) → artış kırmızı, azalış yeşil.
 *  `hint`: trend yoksa alt bilgi satırı. */
export default function StatCard({ icon, label, value, color, onClick, alert, hint, trend, goodWhenUp = true }: {
  icon?: ReactNode
  label: string
  value: number | string
  color: string
  onClick?: () => void
  alert?: boolean
  hint?: string
  trend?: number[]
  goodWhenUp?: boolean
}) {
  const delta = trend && trend.length > 1 ? trend[trend.length - 1] - trend[0] : undefined
  return (
    <Paper
      variant="outlined" onClick={onClick}
      role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={(e) => { if (onClick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } }}
      sx={{
        p: 2.25, height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column',
        cursor: onClick ? 'pointer' : 'default',
        ...(alert && { bgcolor: alpha(color, 0.07), borderColor: alpha(color, 0.55) }),
        transition: 'border-color .15s ease, transform .15s ease, box-shadow .15s ease',
        ...(onClick && {
          '&:hover, &:focus-visible': {
            borderColor: color, transform: 'translateY(-2px)',
            boxShadow: `0 10px 24px -10px ${alpha(color, 0.45)}`,
          },
        }),
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, mb: 1.25, minWidth: 0 }}>
        {icon && (
          <Box sx={{ flexShrink: 0, width: 30, height: 30, borderRadius: 2, display: 'grid', placeItems: 'center',
                     color: alert ? '#fff' : color, bgcolor: alert ? color : alpha(color, 0.14), '& svg': { fontSize: 18 } }}>
            {icon}
          </Box>
        )}
        <Typography variant="body2" color="text.secondary" title={label} sx={{ fontWeight: 600, lineHeight: 1.25 }}>
          {label}
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 1, mt: 'auto' }}>
        <Typography sx={{ fontWeight: 700, fontSize: 32, lineHeight: 1, letterSpacing: '-0.03em',
                          fontVariantNumeric: 'tabular-nums', color: alert ? color : 'text.primary' }}>
          {value}
        </Typography>
        {trend && trend.length > 1 && (
          <Box sx={{ flexShrink: 0, width: '48%', maxWidth: 120, '& svg': { width: '100%' } }}>
            <Sparkline data={trend} color={color} />
          </Box>
        )}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 1.25, minHeight: 20, minWidth: 0 }}>
        {trend && trend.length > 1 && <TrendDelta trend={trend} goodWhenUp={goodWhenUp} />}
        <Typography variant="caption" color="text.secondary" noWrap>
          {delta !== undefined ? (hint ? `son 14 gün · ${hint}` : 'son 14 gün') : hint}
        </Typography>
      </Box>
    </Paper>
  )
}
