import { Box } from '@mui/material'
import { useId } from 'react'

/** Küçük trend çizgisi (alan dolgulu, Yaver'den uyarlandı). Çizgi bir kez soldan sağa çizilir;
 *  "hareketi azalt" açıksa animasyonsuz. Son nokta (bugün) vurgulu. */
export default function Sparkline({ data, color, height = 34, width = 120 }: {
  data: number[]; color: string; height?: number; width?: number
}) {
  const id = useId()
  const min = Math.min(...data)
  const max = Math.max(...data)
  const span = Math.max(1, max - min)
  const step = width / Math.max(1, data.length - 1)
  // Düz çizgi (hiç değişim yok) ortada dursun; değişim varsa alt-üst aralığa yayılsın
  const y = (v: number) => (max === min ? height / 2 : height - 3 - ((v - min) / span) * (height - 6))
  const pts = data.map((v, i) => [i * step, y(v)] as const)
  const line = pts.map(([x, yy], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${yy.toFixed(1)}`).join(' ')
  const area = `${line} L${width},${height} L0,${height} Z`
  return (
    <Box component="svg" width={width} height={height} viewBox={`-3 -3 ${width + 6} ${height + 6}`}
         preserveAspectRatio="none" aria-hidden
         sx={{ display: 'block', '& .spark-line': { strokeDasharray: 1, strokeDashoffset: 1,
                                                   animation: 'spark-draw .9s cubic-bezier(.22,1,.36,1) forwards' },
               '@keyframes spark-draw': { to: { strokeDashoffset: 0 } },
               '@media (prefers-reduced-motion: reduce)': { '& .spark-line': { animation: 'none', strokeDashoffset: 0 } } }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".22" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path className="spark-line" d={line} pathLength={1} fill="none" stroke={color} strokeWidth="1.75"
            vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
      {pts.length > 0 && <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.5" fill={color} />}
    </Box>
  )
}
