import { useEffect, useRef } from 'react'
import { Badge, Button, CopyText, Field, Segmented, Slider, TextInput, XpBar } from '../components/ui'
import { FrameHud } from '../components/FrameHud'
import { useWarden, wardenView, type MatchEvent, type MatchView, type RunsSummary, type TrainRow, type WeightsChoice } from '../live/warden-store'

const OUTCOME: Record<string, { label: string; tone: 'emerald' | 'redstone' | 'torch' | 'neutral' }> = {
  win: { label: 'Варден убит', tone: 'emerald' },
  death: { label: 'бот погиб', tone: 'redstone' },
  timeout: { label: 'время вышло', tone: 'torch' },
  dug: { label: 'Варден закопался', tone: 'torch' },
  crash: { label: 'сбой симуляции', tone: 'redstone' }
}
const POSE: Record<string, string> = { standing: 'стоит', emerging: 'вылезает', digging: 'закапывается', roaring: 'рычит', sniffing: 'нюхает' }
const PLAN: Record<string, string> = { pillar: 'столб', tunnel: 'тоннель', none: 'без укрытия' }
const EVENT: Record<string, (e: MatchEvent) => string> = {
  boom: (e) => `звуковой удар по боту: −${(e.dealt ?? 0).toFixed(1)} HP`,
  melee: (e) => `удар Вардена: −${(e.dealt ?? 0).toFixed(1)} HP`,
  fall: (e) => `падение: −${(e.dealt ?? 0).toFixed(1)} HP`,
  'arrow-hit': (e) => `стрела попала: −${(e.dmg ?? 0).toFixed(1)}, у Вардена ${Math.round(e.hp ?? 0)}`,
  heard: () => 'Варден услышал вибрацию',
  charge: () => 'Варден заряжает звуковой удар'
}
const WARDEN_MAX_HP = 500

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Арена сверху: срез на высоте головы бота (стены, постройки, блоки бота, скалк), бот, Варден, снаряды. */
function WardenArena() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    const map = document.createElement('canvas')
    const mctx = map.getContext('2d')
    let sliceVersion = -1
    let w = 0
    let h = 0
    let dpr = 1
    let raf = 0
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
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#121314'
      ctx.fillRect(0, 0, w, h)
      const info = wardenView.info
      const cur = wardenView.cur
      if (!info || !cur || !w || !h) return
      // срез карты — в отдельный холст при изменении (1 пиксель = 1 блок)
      if (wardenView.slice && sliceVersion !== wardenView.sliceVersion && mctx) {
        sliceVersion = wardenView.sliceVersion
        map.width = info.sx
        map.height = info.sz
        const img = mctx.createImageData(info.sx, info.sz)
        const cells = wardenView.slice.cells
        for (let i = 0; i < cells.length; i++) {
          const c = cells[i]
          const o = i * 4
          const rgb = c === 0 ? [24, 26, 28] : c === 1 ? [58, 60, 66] : c === 2 ? [176, 132, 74] : [20, 92, 104]
          img.data[o] = rgb[0]
          img.data[o + 1] = rgb[1]
          img.data[o + 2] = rgb[2]
          img.data[o + 3] = 255
        }
        mctx.putImageData(img, 0, 0)
      }
      const s = Math.min(w / info.sx, h / info.sz)
      const ox = (w - info.sx * s) / 2
      const oy = (h - info.sz * s) / 2
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(map, ox, oy, info.sx * s, info.sz * s)
      const prev = wardenView.prev ?? cur
      const a = Math.max(0, Math.min(1, (now - wardenView.at) / 50))
      const px = (x: number) => ox + x * s
      const pz = (z: number) => oy + z * s
      // вопилка
      ctx.fillStyle = '#2fb0c0'
      ctx.fillRect(px(info.shrieker[0]), pz(info.shrieker[2]), s, s)
      // снаряды текущего кадра
      ctx.fillStyle = '#e8e2d2'
      for (const p of cur.projectiles) ctx.fillRect(px(p[0]) - 1.5, pz(p[1]) - 1.5, 3, 3)
      // Варден
      if (cur.warden.alive) {
        const wx = px(lerp(prev.warden.x, cur.warden.x, a))
        const wz = pz(lerp(prev.warden.z, cur.warden.z, a))
        const anger = Math.min(1, cur.warden.anger / 150)
        ctx.strokeStyle = `rgba(230, 72, 60, ${0.2 + 0.7 * anger})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(wx, wz, Math.max(6, s * 0.9) + 4, 0, Math.PI * 2 * Math.max(0.02, anger))
        ctx.stroke()
        ctx.fillStyle = '#1fb7a8'
        ctx.beginPath()
        ctx.arc(wx, wz, Math.max(6, s * 0.9), 0, Math.PI * 2)
        ctx.fill()
      }
      // бот: yaw Minecraft (градусы), направление (−sin, cos)
      const bx = px(lerp(prev.bot.x, cur.bot.x, a))
      const bz = pz(lerp(prev.bot.z, cur.bot.z, a))
      const r = (cur.bot.yaw * Math.PI) / 180
      const fx = -Math.sin(r)
      const fz = Math.cos(r)
      const k = Math.max(5, s * 0.8)
      ctx.fillStyle = '#f2a53a'
      ctx.beginPath()
      ctx.moveTo(bx + fx * k * 1.6, bz + fz * k * 1.6)
      ctx.lineTo(bx - fx * k - fz * k, bz - fz * k + fx * k)
      ctx.lineTo(bx - fx * k + fz * k, bz - fz * k - fx * k)
      ctx.closePath()
      ctx.fill()
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])
  return <canvas ref={ref} className="warden-arena" role="img" aria-label="Арена боя с Варденом сверху" />
}

function MatchHud({ v }: { v: MatchView }) {
  return (
    <div className="hud-strip">
      <div className="hud-cell">
        <span className="eyebrow">Бот</span>
        <div className="meter">
          <div className={`meter-fill ${v.bot.hp < 7 ? 'is-bad' : ''}`} style={{ width: `${(v.bot.hp / 20) * 100}%` }} />
        </div>
        <span className="mono">
          {v.bot.hp.toFixed(1)} HP{v.bot.absorption > 0 && ` +${v.bot.absorption.toFixed(1)}`} · еда {v.bot.food} · тотемов {v.bot.totems}
        </span>
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Варден</span>
        <div className="meter">
          <div className="meter-fill is-warden" style={{ width: `${(v.warden.hp / WARDEN_MAX_HP) * 100}%` }} />
        </div>
        <span className="mono" data-warden-hp={v.warden.hp}>
          {v.warden.hp} / {WARDEN_MAX_HP} · гнев {v.warden.anger} · {POSE[v.warden.pose] ?? v.warden.pose}
        </span>
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Тактика (Система B)</span>
        <span className="mono">
          {v.plan ? (PLAN[v.plan] ?? v.plan) : '—'} · {v.phase ?? '—'}
          {v.mode ? ` · ${v.mode}` : ''}
        </span>
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Время боя</span>
        <span className="mono" data-tick={v.tick}>
          {v.sec.toFixed(1)} с · тик {v.tick}
        </span>
      </div>
    </div>
  )
}

function Simulator() {
  const seed = useWarden((s) => s.seed)
  const weights = useWarden((s) => s.weights)
  const speed = useWarden((s) => s.speed)
  const info = useWarden((s) => s.info)
  const view = useWarden((s) => s.view)
  const events = useWarden((s) => s.events)
  const result = useWarden((s) => s.result)
  const running = useWarden((s) => s.running)
  const hasTrained = useWarden((s) => s.hasTrained)
  const st = useWarden.getState()
  return (
    <section className="panel">
      <header className="panel-head">
        <h3>Симулятор боя</h3>
        {info && (
          <Badge tone="lapis">
            {info.tier} · {info.difficulty === 'hard' ? 'сложная' : 'обычная'}
          </Badge>
        )}
      </header>
      <div className="live-controls">
        <div className="grid-2">
          <Field label="Сид арены" hint="val0… — те же арены, что в проверке на 500 сидах">
            <TextInput mono value={seed} maxLength={32} onChange={(e) => st.setSeed(e.target.value)} disabled={running} />
          </Field>
          <Field label="Скорость">
            <Segmented size="sm" value={String(speed)} onChange={(v) => st.setSpeed(Number(v))} options={[1, 2, 4, 8].map((n) => ({ value: String(n), label: `×${n}` }))} />
          </Field>
        </div>
        <Field label="Веса тактики">
          <Segmented<WeightsChoice>
            size="sm"
            value={weights}
            onChange={st.setWeights}
            options={[
              { value: 'shipped', label: 'веса модуля' },
              { value: 'default', label: 'по умолчанию' },
              ...(hasTrained ? [{ value: 'trained' as const, label: 'обученные здесь' }] : [])
            ]}
          />
        </Field>
        <div className="live-buttons">
          {running ? (
            <Button icon="stop" onClick={st.stopMatch}>
              Остановить
            </Button>
          ) : (
            <Button variant="primary" icon="sword" onClick={st.startMatch}>
              Начать бой
            </Button>
          )}
          {result && (
            <Badge tone={OUTCOME[result.outcome]?.tone ?? 'neutral'} dot>
              {OUTCOME[result.outcome]?.label ?? result.outcome}
              {result.killSec !== null ? ` за ${result.killSec} с` : ` · ${result.sec} с`} · урон боту {result.damageTaken} · тотемов {result.totemsUsed}
            </Badge>
          )}
        </div>
      </div>
      <WardenArena />
      {view ? <MatchHud v={view} /> : <p className="muted">Арена появится после старта: генерация пещеры и разбор укрытий — в воркере.</p>}
      {events.length > 0 && (
        <ul className="log-list compact">
          {events.map((e, i) => (
            <li key={`${e.t}-${e.type}-${i}`}>
              <span className="mono muted">{(e.t / 20).toFixed(1)} с</span> {EVENT[e.type]?.(e) ?? e.type}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function TrainChart({ rows }: { rows: TrainRow[] }) {
  const W = 420
  const H = 110
  if (!rows.length) return null
  const lo = Math.min(...rows.map((r) => r.meanScore), ...rows.map((r) => r.bestScore))
  const hi = Math.max(...rows.map((r) => r.bestScore), lo + 1)
  const x = (i: number) => (rows.length === 1 ? W / 2 : (i / (rows.length - 1)) * (W - 16) + 8)
  const y = (v: number) => H - 8 - ((v - lo) / (hi - lo)) * (H - 16)
  const line = (k: 'meanScore' | 'bestScore') => rows.map((r, i) => `${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join(' ')
  return (
    <svg className="train-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Оценка по поколениям">
      <polyline points={line('meanScore')} className="train-mean" />
      <polyline points={line('bestScore')} className="train-best" />
      {rows.map((r, i) => (
        <circle key={r.iteration} cx={x(i)} cy={y(r.bestScore)} r={3} className="train-dot" />
      ))}
    </svg>
  )
}

function ValTable({ val }: { val: { seeds: number; trained: RunsSummary; shipped: RunsSummary } }) {
  const rows: Array<[string, (s: RunsSummary) => string]> = [
    ['побед', (s) => `${s.wins} из ${s.n} (${Math.round(s.winrate * 100)} %)`],
    ['убийство, p50', (s) => (s.killSecP50 !== null ? `${s.killSecP50} с` : '—')],
    ['урон боту, среднее', (s) => (s.damageMean !== null ? `${s.damageMean} HP` : '—')],
    ['тотемов потрачено', (s) => String(s.totemsUsed)],
    ['оценка, среднее', (s) => (s.meanScore !== null ? String(s.meanScore) : '—')]
  ]
  return (
    <table className="val-table" data-seeds={val.seeds}>
      <thead>
        <tr>
          <th>на {val.seeds} сидах val</th>
          <th>обученные здесь</th>
          <th>веса модуля</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, f]) => (
          <tr key={label}>
            <td>{label}</td>
            <td className="mono">{f(val.trained)}</td>
            <td className="mono">{f(val.shipped)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Trainer() {
  const settings = useWarden((s) => s.settings)
  const trainer = useWarden((s) => s.trainer)
  const pool = useWarden((s) => s.pool)
  const st = useWarden.getState()
  const episodes = settings.iterations * settings.popSize * (settings.seedsPerIter + settings.maxReplay)
  return (
    <section className="panel">
      <header className="panel-head">
        <h3>Тренер (CEM)</h3>
        <Badge tone="neutral">{pool ? `${pool.workers} ${pool.nested ? 'воркера оценки' : 'поток'}` : 'вне главного потока'}</Badge>
      </header>
      <div className="live-controls">
        <Field label="Начать с">
          <Segmented
            size="sm"
            value={settings.init}
            onChange={(v) => st.setSettings({ init: v })}
            options={[
              { value: 'default', label: 'параметров по умолчанию' },
              { value: 'shipped', label: 'весов модуля' }
            ]}
          />
        </Field>
        <div className="grid-2">
          <Field label="Поколений">
            <Slider value={settings.iterations} min={1} max={10} onChange={(v) => st.setSettings({ iterations: v })} />
          </Field>
          <Field label="Кандидатов в поколении">
            <Slider value={settings.popSize} min={4} max={16} onChange={(v) => st.setSettings({ popSize: v })} />
          </Field>
          <Field label="Новых сидов train на поколение">
            <Slider value={settings.seedsPerIter} min={1} max={16} onChange={(v) => st.setSettings({ seedsPerIter: v })} />
          </Field>
          <Field label="Повтор трудных сидов">
            <Slider value={settings.maxReplay} min={0} max={8} onChange={(v) => st.setSettings({ maxReplay: v })} />
          </Field>
        </div>
        <Field label="Проверка после обучения" hint="Обученные веса и веса модуля на одних и тех же сидах val">
          <Slider value={settings.valSeeds} min={0} max={60} step={4} onChange={(v) => st.setSettings({ valSeeds: v })} format={(v) => (v ? `${v} сидов` : 'без проверки')} />
        </Field>
        <p className="muted">
          До {episodes} эпизодов обучения (~{Math.round(episodes * 0.14)} с на одном ядре). Те же train() и сиды train0…, что у scripts/bench/warden-train.mjs; веса модуля обучены там на 10 × 12 × (16 + 8).
        </p>
        <div className="live-buttons">
          {trainer.running ? (
            <Button icon="stop" onClick={st.stopTrain}>
              Остановить
            </Button>
          ) : (
            <Button variant="primary" icon="bolt" onClick={st.startTrain}>
              Обучить
            </Button>
          )}
        </div>
        {trainer.progress && (
          <div className="train-progress" data-done={trainer.progress.done} data-total={trainer.progress.total}>
            <span className="muted">
              {trainer.progress.phase}: {trainer.progress.done} из {trainer.progress.total} эпизодов
            </span>
            <XpBar value={trainer.progress.done} max={trainer.progress.total} />
          </div>
        )}
        {trainer.error && <p className="is-error">{trainer.error}</p>}
      </div>
      <TrainChart rows={trainer.rows} />
      {trainer.rows.length > 0 && (
        <table className="val-table train-rows" data-rows={trainer.rows.length}>
          <thead>
            <tr>
              <th>поколение</th>
              <th>оценка: среднее / лучший</th>
              <th>побед: среднее / лучший</th>
              <th>σ</th>
            </tr>
          </thead>
          <tbody>
            {trainer.rows.map((r) => (
              <tr key={r.iteration}>
                <td className="mono">{r.iteration + 1}</td>
                <td className="mono">
                  {r.meanScore} / {r.bestScore}
                </td>
                <td className="mono">
                  {Math.round(r.meanWinrate * 100)} % / {Math.round(r.bestWinrate * 100)} %
                </td>
                <td className="mono">{r.sigma}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {trainer.best && (
        <p className="train-best-line">
          Лучший кандидат: поколение {trainer.best.iteration !== null ? trainer.best.iteration + 1 : '—'}, оценка {trainer.best.score.toFixed(1)}, побед {Math.round(trainer.best.winrate * 100)} % на сидах обучения
        </p>
      )}
      {trainer.val && <ValTable val={trainer.val} />}
      {trainer.weights && (
        <div className="button-stack">
          <CopyText text={JSON.stringify(trainer.weights, null, 2)} label="Скопировать веса (warden-tactics/1)" />
        </div>
      )}
    </section>
  )
}

export function WardenPage() {
  return (
    <div className="page page-scroll">
      <header className="page-head">
        <div>
          <h1>Варден</h1>
          <p className="page-lead">
            <span>Бой с Варденом 1.21.1 — чистая математика (Система B): симулятор механики, тактика и обучение весов</span>
          </p>
        </div>
        <div className="page-actions">
          <FrameHud compact />
        </div>
      </header>
      <div className="warden-grid">
        <Simulator />
        <Trainer />
      </div>
    </div>
  )
}
