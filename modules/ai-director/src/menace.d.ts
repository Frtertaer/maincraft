/** Типы шкалы угрозы ИИ-Директора для TypeScript (приложение). Реализация — menace.js. */

export type Phase = 'scout' | 'pressure' | 'peak' | 'relief'

export declare const PHASES: readonly Phase[]
export declare const PHASE_TITLES: Readonly<Record<Phase, string>>
export declare const PHASE_BUDGET: Readonly<Record<Phase, { rate: number; maxCost: number }>>
export declare const MENACE: Readonly<Record<string, number>>

export declare class MenaceGauge {
  menace: number
  phase: Phase
  phaseTime: number
  time: number
  history: Array<[number, Phase]>
  peakMenace: number
  /** Новая фаза при смене, иначе null. */
  update(dt: number, s: { damage?: number; hpFrac?: number; near?: number; found?: boolean }): Phase | null
  /** Новая фаза при смене, иначе null. */
  surge(amount: number): Phase | null
  budget(): { rate: number; maxCost: number }
}
