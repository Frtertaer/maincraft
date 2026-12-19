/** Типы протокола моста для TypeScript (только то, что берёт приложение). Реализация — protocol.js. */

export declare const PROTO: string
export declare const VERSION: number
export declare const CHANNELS: readonly string[]
/** Роль протокола (только собственные роли, не ключи прототипа объекта). */
export declare function isRole(role: unknown): boolean
export declare const LIMITS: Readonly<Record<string, number>>
export declare const CLOSE: Readonly<{ normal: number; goingAway: number; protocol: number; unauthorized: number; timeout: number }>
/** Флаги сущности: near 1, chaos 2, nemesis 4, hunting 8, director 16. */
export declare const FLAGS: Readonly<{ near: number; chaos: number; nemesis: number; hunting: number; director: number }>

/** Сущность мира моста: тип — строка вида ("zombie", "warden", "player"). */
export interface BridgeWorldEntity {
  id: number
  type: string
  x: number
  y: number
  z: number
  yaw: number
  hp: number
  maxHp: number
  flags: number
}

/** Мир клиента: keyframe по частям, затем delta. */
export declare class WorldState {
  entities: Map<number, BridgeWorldEntity>
  tick: number
  keyframes: number
  deltas: number
  /** Был хотя бы один полный keyframe. */
  ready: boolean
  applyKeyframe(d: unknown, tick?: number): boolean
  applyDelta(d: unknown, tick?: number): boolean
}
