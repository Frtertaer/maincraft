/**
 * Радар: снапшоты сущностей (Float32Array из telemetry/pipeline) и интерполяция между ними на 60 Гц.
 * Живёт вне React: источник кладёт снапшот, холст радара читает его в своём кадре — ни одной перерисовки React
 * на движение мобов.
 *
 * Угол в снапшоте — как в мире охотника: atan2(dz, dx), радианы. Мост VPS шлёт yaw Minecraft в градусах
 * (0 — юг, +Z; 90 — запад, −X): переводится в encodeBridgeWorld.
 */
import { Interpolator, encodeSnapshot, SNAPSHOT_STRIDE } from '@modules/telemetry/src/index.js'
import type { BridgeEntity } from '@shared/types'

/** Тип бота в снапшоте (у мобов — индекс в списке видов). */
export const BOT_TYPE = -1
export const HEADER = 2
export const STRIDE = SNAPSHOT_STRIDE
export const F = Object.freeze({ id: 0, type: 1, x: 2, y: 3, z: 4, yaw: 5, hp: 6, flags: 7 })

export class Arena {
  readonly interp = new Interpolator(512)
  kinds: string[] = []
  private index = new Map<string, number>()
  /** Время последнего снапшота и период между ними (интерполяция идёт на этот интервал). */
  lastPush = 0
  periodMs = 50
  pushes = 0
  private scratch: Array<{ id: number; type: number; x: number; y: number; z: number; yaw: number; hp: number; flags: number }> = []
  private buf: Float32Array | undefined

  setKinds(kinds: readonly string[]): void {
    this.kinds = [...kinds]
    this.index = new Map(this.kinds.map((k, i) => [k, i]))
  }

  /** Индекс вида для мира моста: новые виды дописываются в конец. */
  kindIndex(kind: string): number {
    let i = this.index.get(kind)
    if (i === undefined) {
      i = this.kinds.length
      this.kinds.push(kind)
      this.index.set(kind, i)
    }
    return i
  }

  push(snapshot: Float32Array, now = performance.now()): void {
    if (this.pushes > 0) {
      const gap = now - this.lastPush
      // период сглаживается: сеть и таймеры дрожат, а интерполяция должна идти ровно
      if (gap > 5 && gap < 1000) this.periodMs = this.periodMs * 0.8 + gap * 0.2
    }
    this.interp.push(snapshot)
    this.lastPush = now
    this.pushes++
  }

  /** Мир моста → снапшот: бот — сущность стримера (entityId из bot.status), yaw Minecraft → угол охотника. */
  pushBridge(tick: number, entities: BridgeEntity[], streamerId: number | null, now = performance.now()): void {
    const out = this.scratch
    out.length = 0
    for (const e of entities) {
      const r = (e.yaw * Math.PI) / 180
      out.push({ id: e.id, type: e.id === streamerId ? BOT_TYPE : this.kindIndex(e.type), x: e.x, y: e.y, z: e.z, yaw: Math.atan2(Math.cos(r), -Math.sin(r)), hp: e.hp, flags: e.flags })
    }
    this.buf = encodeSnapshot(tick, out, this.buf)
    this.push(this.buf, now)
  }

  /** Состояние на момент now: доля пути от предыдущего снапшота к последнему. */
  sample(now = performance.now()): Float32Array {
    const alpha = this.pushes > 0 ? (now - this.lastPush) / this.periodMs : 1
    return this.interp.sample(alpha < 0 ? 0 : alpha > 1 ? 1 : alpha)
  }

  reset(): void {
    this.interp.reset()
    this.pushes = 0
    this.lastPush = 0
    this.periodMs = 50
  }
}

/** Один радар на приложение: источник у стора один. */
export const arena = new Arena()
