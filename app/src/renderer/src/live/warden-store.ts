import { create } from 'zustand'

/**
 * Стор страницы «Варден»: матч (HUD обновляется кадрами воркера, 20 Гц) и тренер CEM. Положения для холста —
 * в wardenView вне React: холст рисует их сам в своём кадре с интерполяцией.
 */

export type WeightsChoice = 'shipped' | 'default' | 'trained'

export interface MatchView {
  tick: number
  sec: number
  bot: { x: number; y: number; z: number; yaw: number; hp: number; absorption: number; food: number; totems: number }
  warden: { x: number; y: number; z: number; pose: string; anger: number; hp: number; alive: boolean }
  projectiles: Array<[number, number, number]>
  phase: string | null
  mode: string | null
  plan: string | null
  outcome: string | null
}

export interface MatchInfo {
  seed: string
  tier: string
  difficulty: string
  sx: number
  sz: number
  shrieker: [number, number, number]
  totems: number
  weights: WeightsChoice
}

export interface MatchEvent {
  t: number
  type: string
  dealt?: number
  dmg?: number
  hp?: number
}

export interface MatchResult {
  outcome: string
  ticks: number
  sec: number
  killSec: number | null
  damageTaken: number
  totemsUsed: number
  wardenHp: number
  plan: string | null
}

export interface TrainRow {
  iteration: number
  seeds: number
  replayed: number
  meanScore: number
  meanWinrate: number
  bestScore: number
  bestWinrate: number
  sigma: number
  replayPool: number
}

export interface RunsSummary {
  n: number
  wins: number
  winrate: number
  outcomes: Record<string, number>
  meanScore: number | null
  killSecP50: number | null
  killSecMean: number | null
  damageMean: number | null
  totemsUsed: number
}

export interface TrainSettings {
  init: 'default' | 'shipped'
  iterations: number
  popSize: number
  seedsPerIter: number
  maxReplay: number
  valSeeds: number
}

interface TrainerState {
  running: boolean
  rows: TrainRow[]
  progress: { phase: string; done: number; total: number } | null
  best: { score: number; winrate: number; iteration: number | null } | null
  weights: Record<string, unknown> | null
  val: { seeds: number; trained: RunsSummary; shipped: RunsSummary } | null
  error: string | null
}

interface WardenState {
  pool: { workers: number; nested: boolean } | null
  seed: string
  weights: WeightsChoice
  speed: number
  info: MatchInfo | null
  view: MatchView | null
  events: MatchEvent[]
  result: MatchResult | null
  running: boolean
  settings: TrainSettings
  trainer: TrainerState
  hasTrained: boolean
  setSeed(seed: string): void
  setWeights(w: WeightsChoice): void
  setSpeed(n: number): void
  startMatch(): void
  stopMatch(): void
  setSettings(patch: Partial<TrainSettings>): void
  startTrain(): void
  stopTrain(): void
}

/** Положения матча для холста: два последних вида и срез карты. */
export const wardenView = {
  prev: null as MatchView | null,
  cur: null as MatchView | null,
  at: 0,
  slice: null as { y: number; cells: Uint8Array } | null,
  sliceVersion: 0,
  info: null as MatchInfo | null
}

type WorkerOut =
  | { pool: { workers: number; nested: boolean } }
  | { matchStart: MatchInfo; view: MatchView; slice: { y: number; cells: Uint8Array } | null }
  | { matchFrame: { view: MatchView; events: MatchEvent[]; slice: { y: number; cells: Uint8Array } | null } }
  | { matchEnd: MatchResult }
  | { trainRow: TrainRow }
  | { trainProgress: { phase: string; done: number; total: number } }
  | { trainDone: { history: TrainRow[]; best: { score: number; winrate: number; iteration: number | null }; weights: Record<string, unknown> } }
  | { valDone: { seeds: number; trained: RunsSummary; shipped: RunsSummary } }
  | { trainError: string }
  | { error: string }

const KEEP_EVENTS = 14
let worker: Worker | null = null

const idleTrainer = (): TrainerState => ({ running: false, rows: [], progress: null, best: null, weights: null, val: null, error: null })

export const useWarden = create<WardenState>((set, get) => {
  function onMessage(m: WorkerOut): void {
    if ('matchFrame' in m) {
      const f = m.matchFrame
      wardenView.prev = wardenView.cur
      wardenView.cur = f.view
      wardenView.at = performance.now()
      if (f.slice) {
        wardenView.slice = f.slice
        wardenView.sliceVersion++
      }
      set((s) => ({ view: f.view, events: f.events.length ? [...f.events.reverse(), ...s.events].slice(0, KEEP_EVENTS) : s.events }))
    } else if ('matchStart' in m) {
      wardenView.info = m.matchStart
      wardenView.prev = null
      wardenView.cur = m.view
      wardenView.at = performance.now()
      wardenView.slice = m.slice
      wardenView.sliceVersion++
      set({ info: m.matchStart, view: m.view, events: [], result: null, running: true })
    } else if ('matchEnd' in m) {
      set({ result: m.matchEnd, running: false })
    } else if ('trainRow' in m) {
      set((s) => ({ trainer: { ...s.trainer, rows: [...s.trainer.rows, m.trainRow] } }))
    } else if ('trainProgress' in m) {
      set((s) => ({ trainer: { ...s.trainer, progress: m.trainProgress } }))
    } else if ('trainDone' in m) {
      set((s) => ({ hasTrained: true, trainer: { ...s.trainer, best: m.trainDone.best, weights: m.trainDone.weights, running: get().settings.valSeeds > 0, progress: null } }))
    } else if ('valDone' in m) {
      set((s) => ({ trainer: { ...s.trainer, val: m.valDone, running: false, progress: null } }))
    } else if ('trainError' in m) {
      set((s) => ({ trainer: { ...s.trainer, running: false, progress: null, error: m.trainError } }))
    } else if ('pool' in m) {
      set({ pool: m.pool })
    } else if ('error' in m) {
      set((s) => ({ trainer: { ...s.trainer, error: m.error } }))
    }
  }

  function ensure(): Worker {
    if (worker) return worker
    worker = new Worker(new URL('./warden.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<WorkerOut>) => onMessage(e.data)
    worker.onerror = (e) => set((s) => ({ running: false, trainer: { ...s.trainer, running: false, error: e.message || 'воркер Вардена упал' } }))
    return worker
  }

  return {
    pool: null,
    seed: 'val0',
    weights: 'shipped',
    speed: 2,
    info: null,
    view: null,
    events: [],
    result: null,
    running: false,
    settings: { init: 'default', iterations: 3, popSize: 8, seedsPerIter: 4, maxReplay: 2, valSeeds: 20 },
    trainer: idleTrainer(),
    hasTrained: false,

    setSeed: (seed) => set({ seed }),
    setWeights: (weights) => set({ weights }),
    setSpeed(n) {
      set({ speed: n })
      worker?.postMessage({ matchSpeed: n })
    },
    startMatch() {
      const { seed, weights, speed } = get()
      set({ result: null, events: [] })
      ensure().postMessage({ match: { seed: seed.trim() || 'val0', weights, speed } })
    },
    stopMatch() {
      worker?.postMessage({ matchStop: true })
      set({ running: false })
    },
    setSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
    startTrain() {
      if (get().trainer.running) return
      set({ trainer: { ...idleTrainer(), running: true } })
      ensure().postMessage({ pool: true, train: get().settings })
    },
    stopTrain() {
      worker?.postMessage({ trainStop: true })
    }
  }
})
