import { useEffect, useRef, useState } from 'react'
import { FrameProfiler } from '@modules/telemetry/src/index.js'

/** Окно сводки, мс: цифры обновляются раз в секунду (React — раз в секунду, график — каждый кадр). */
const WINDOW_MS = 1000
const GRAPH = 120

export interface FrameStats {
  fps: number
  p95: number
  p99: number
  worst: number
  /** Кадров с интервалом > 33,3 мс (фриз) за окно. */
  freezes: number
  /** Long tasks главного потока (> 50 мс) за окно. */
  longTasks: number
}

/**
 * Плашка кадра: FPS и интервалы между кадрами (то, что видит зритель) по FrameProfiler из modules/telemetry,
 * long tasks главного потока и график последних 120 интервалов. Окно скрыто — разрыв, а не фриз (markGap).
 */
export function FrameHud({ compact = false }: { compact?: boolean }) {
  const [s, setS] = useState<FrameStats | null>(null)
  const graph = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const prof = new FrameProfiler({ capacity: 600 })
    const ring = new Float32Array(GRAPH)
    let n = 0
    let last = 0
    let windowStart = performance.now()
    let longTasks = 0
    let raf = 0
    let obs: PerformanceObserver | null = null
    try {
      obs = new PerformanceObserver((list) => {
        longTasks += list.getEntries().length
      })
      obs.observe({ type: 'longtask', buffered: false })
    } catch {
      obs = null // нет longtask в этом движке
    }
    const onVis = () => {
      if (document.hidden) prof.markGap()
    }
    document.addEventListener('visibilitychange', onVis)
    const c = graph.current
    const ctx = c?.getContext('2d') ?? null

    const frame = (ts: number) => {
      raf = requestAnimationFrame(frame)
      prof.beginFrame(ts)
      if (last) ring[n++ % GRAPH] = ts - last
      last = ts
      if (ctx && c) {
        const w = c.width
        const h = c.height
        ctx.clearRect(0, 0, w, h)
        // линии 16,7 и 33,3 мс
        const y = (ms: number) => h - Math.min(1, ms / 50) * h
        ctx.fillStyle = 'rgba(242, 239, 232, 0.12)'
        ctx.fillRect(0, y(16.7), w, 1)
        ctx.fillStyle = 'rgba(230, 72, 60, 0.35)'
        ctx.fillRect(0, y(33.3), w, 1)
        const bw = w / GRAPH
        const count = Math.min(n, GRAPH)
        for (let i = 0; i < count; i++) {
          const v = ring[(n - count + i) % GRAPH]
          ctx.fillStyle = v > 33.3 ? '#e6483c' : v > 20 ? '#f2a53a' : '#56b36b'
          const top = y(v)
          ctx.fillRect(i * bw, top, Math.max(1, bw - 0.5), h - top)
        }
      }
      prof.endFrame()
      if (ts - windowStart >= WINDOW_MS) {
        const sum = prof.summary()
        setS({ fps: sum.fps, p95: sum.interval.p95, p99: sum.interval.p99, worst: sum.worstIntervalMs, freezes: sum.freezes, longTasks })
        prof.reset()
        longTasks = 0
        windowStart = ts
      }
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      obs?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  const tone = !s ? '' : s.fps >= 58 && s.freezes === 0 ? 'is-good' : s.fps >= 45 ? 'is-warn' : 'is-bad'
  return (
    <div
      className={`frame-hud ${compact ? 'is-compact' : ''} ${tone}`}
      data-fps={s ? s.fps.toFixed(1) : ''}
      data-p99={s ? s.p99.toFixed(2) : ''}
      data-freezes={s ? s.freezes : ''}
      title="Кадры приложения: FPS и интервалы между кадрами за последнюю секунду"
    >
      <span className="frame-hud-fps mono">{s ? Math.round(s.fps) : '—'}</span>
      <span className="frame-hud-unit">FPS</span>
      {!compact && (
        <span className="frame-hud-detail mono">
          p95 {s ? s.p95.toFixed(1) : '—'} · p99 {s ? s.p99.toFixed(1) : '—'} мс · фризов {s?.freezes ?? '—'} · long tasks {s?.longTasks ?? '—'}
        </span>
      )}
      <canvas ref={graph} className="frame-hud-graph" width={GRAPH} height={28} aria-hidden />
    </div>
  )
}
