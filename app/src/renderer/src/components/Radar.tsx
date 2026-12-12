import { useEffect, useRef } from 'react'
import { arena, BOT_TYPE, F, HEADER, STRIDE } from '../live/arena'

/** Флаги сущности снапшота (modules/bridge FLAGS, stream-overlay FLAGS). */
const FLAG = { near: 1, chaos: 2, nemesis: 4, hunting: 8, director: 16 }

const KIND_COLOR: Record<string, string> = {
  zombie: '#7fbf5f',
  husk: '#c9a35a',
  drowned: '#4fa3a8',
  skeleton: '#d6d3cc',
  stray: '#a9c4d6',
  spider: '#a0645c',
  cave_spider: '#5c7fa0',
  creeper: '#56d36b',
  enderman: '#b98ae0',
  witch: '#9d63c4',
  pillager: '#9c9c78',
  vindicator: '#7f9cbf',
  warden: '#1fb7a8',
  player: '#f2efe8'
}
const OTHER = '#c7a06a'

/**
 * Радар сверху: бот в центре, кольца через треть дальности. Рисует свой кадр сам (rAF) из интерполятора арены —
 * движение мобов не трогает React. data-count на холсте — число сущностей (для проверок), меняется только при смене.
 */
export function Radar({ range = 24 }: { range?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    let w = 0
    let h = 0
    let dpr = 1
    let raf = 0
    let lastCount = -1
    const resize = () => {
      dpr = window.devicePixelRatio || 1
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
    }
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      if (!w || !h) return
      const buf = arena.sample(now)
      const count = buf[1]
      if (count !== lastCount) {
        lastCount = count
        canvas.dataset.count = String(count)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#121314'
      ctx.fillRect(0, 0, w, h)
      // центр — бот, если он есть
      let cx = 0
      let cz = 0
      for (let i = 0; i < count; i++) {
        const o = HEADER + i * STRIDE
        if (buf[o + F.type] === BOT_TYPE) {
          cx = buf[o + F.x]
          cz = buf[o + F.z]
          break
        }
      }
      const r = Math.min(w, h) / 2 - 6
      const scale = r / range
      const mx = w / 2
      const my = h / 2
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(242, 239, 232, 0.07)'
      for (let k = 1; k <= 3; k++) {
        ctx.beginPath()
        ctx.arc(mx, my, (r * k) / 3, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(mx - r, my)
      ctx.lineTo(mx + r, my)
      ctx.moveTo(mx, my - r)
      ctx.lineTo(mx, my + r)
      ctx.stroke()
      const pulse = 0.5 + 0.5 * Math.sin(now / 140)
      for (let i = 0; i < count; i++) {
        const o = HEADER + i * STRIDE
        const type = buf[o + F.type]
        const dx = (buf[o + F.x] - cx) * scale
        const dz = (buf[o + F.z] - cz) * scale
        if (dx * dx + dz * dz > (r + 8) * (r + 8)) continue
        const px = mx + dx
        const py = my + dz
        const flags = buf[o + F.flags]
        if (type === BOT_TYPE) {
          const a = buf[o + F.yaw]
          const fx = Math.cos(a)
          const fz = Math.sin(a)
          ctx.fillStyle = '#f2a53a'
          ctx.beginPath()
          ctx.moveTo(px + fx * 9, py + fz * 9)
          ctx.lineTo(px - fx * 5 - fz * 6, py - fz * 5 + fx * 6)
          ctx.lineTo(px - fx * 5 + fz * 6, py - fz * 5 - fx * 6)
          ctx.closePath()
          ctx.fill()
          continue
        }
        const kind = arena.kinds[type] ?? ''
        const warden = kind === 'warden'
        const rad = warden ? 7 : 4
        if (warden && flags & FLAG.hunting) {
          ctx.strokeStyle = `rgba(230, 72, 60, ${0.35 + 0.55 * pulse})`
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.arc(px, py, rad + 4 + 3 * pulse, 0, Math.PI * 2)
          ctx.stroke()
          ctx.lineWidth = 1
        }
        ctx.fillStyle = KIND_COLOR[kind] ?? OTHER
        ctx.beginPath()
        ctx.arc(px, py, rad, 0, Math.PI * 2)
        ctx.fill()
        if (flags & (FLAG.chaos | FLAG.nemesis)) {
          ctx.strokeStyle = flags & FLAG.chaos ? '#e05ad0' : '#f2c94c'
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.arc(px, py, rad + 3, 0, Math.PI * 2)
          ctx.stroke()
          ctx.lineWidth = 1
        } else if (flags & FLAG.director) {
          // моб живого Директора (SHOW MODE): тонкое кольцо
          ctx.strokeStyle = '#4fc3f7'
          ctx.beginPath()
          ctx.arc(px, py, rad + 2.5, 0, Math.PI * 2)
          ctx.stroke()
        }
      }
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [range])
  return <canvas ref={ref} className="radar" role="img" aria-label="Радар: бот, мобы и Варден сверху" />
}

export const RADAR_LEGEND: Array<{ label: string; color: string; ring?: boolean }> = [
  { label: 'бот', color: '#f2a53a' },
  { label: 'Варден', color: KIND_COLOR.warden },
  { label: 'немезида зрителя', color: '#e05ad0', ring: true },
  { label: 'немезида Директора', color: '#f2c94c', ring: true }
]
