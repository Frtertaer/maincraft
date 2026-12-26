export declare const FRAME_BUDGET_MS: number
export declare const FREEZE_MS: number
export declare const SNAPSHOT_STRIDE: number

export interface PercentileSummary {
  p50: number
  p95: number
  p99: number
  max: number
  mean: number
}

export interface FrameSummary {
  frames: number
  elapsedMs: number
  fps: number
  gaps: number
  interval: PercentileSummary
  work: PercentileSummary
  overBudget: number
  overFreeze: number
  dropped: number
  freezes: number
  worstIntervalMs: number
  worstWorkMs: number
}

export declare class FrameProfiler {
  constructor(opts?: { capacity?: number; now?: () => number; targetHz?: number })
  /** Первые фризы со временем начала и длительностью (мс performance.now). */
  readonly freezeLog: { kind: 'interval' | 'work'; at: number; ms: number }[]
  reset(): void
  beginFrame(ts?: number): void
  endFrame(): void
  markGap(): void
  summary(): FrameSummary
  check(opts?: { p99WorkMs?: number; maxFreezes?: number; maxDropped?: number; minFps?: number }): string[]
}

export declare class EventLoopMonitor {
  constructor(opts?: { periodMs?: number; capacity?: number; now?: () => number; timers?: unknown })
  start(): void
  stop(): void
  summary(): { samples: number; p50: number; p95: number; p99: number; max: number }
}

export declare class RafBatcher<K = string, V = unknown, I = unknown> {
  constructor(apply: (keyed: Map<K, V>, list: I[]) => void, opts?: { schedule?: (cb: () => void) => unknown; maxList?: number })
  put(key: K, value: V): void
  append(item: I): void
  flush(): void
  readonly flushes: number
  readonly items: number
  readonly dropped: number
}

export interface SnapshotEntity {
  id: number
  type?: number
  x: number
  y: number
  z: number
  yaw?: number
  hp?: number
  flags?: number
}

export declare function encodeSnapshot(tick: number, entities: SnapshotEntity[], out?: Float32Array): Float32Array
export declare function decodeSnapshot(buf: Float32Array): { tick: number; entities: Required<SnapshotEntity>[] }

export declare class Interpolator {
  constructor(maxEntities?: number)
  push(snapshot: Float32Array): void
  sample(alpha: number): Float32Array
  /** Забыть оба тика (новая сцена, переподключение): следующий push начнёт интерполяцию заново. */
  reset(): void
}
