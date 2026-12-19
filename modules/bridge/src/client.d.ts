/** Типы клиента моста для TypeScript (приложение: main-процесс Electron). Реализация — client.js. */
import type { WorldState } from './protocol.js'

/** Сообщение сервера после разбора батча: конверт протокола. */
export interface BridgeMessage {
  v: number
  t: string
  seq?: number
  tick?: number
  ts?: number
  d: Record<string, unknown>
}

/** Ответ сервера на control.*: requestId, итог и причина отказа. */
export interface ControlAck {
  requestId: string
  ok: boolean
  reason: string | null
  [key: string]: unknown
}

export interface BridgeClientStats {
  connects: number
  welcomes: number
  resumed: number
  reconnects: number
  messages: number
  frames: number
  keyframes: number
  deltas: number
  seqBackwards: number
  errors: number
  rttMs: number | null
  acks: number
  resent: number
}

/** Состояния: idle, connecting, open, reconnecting, unauthorized, protocol_error, stopped. */
export type BridgeClientState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'unauthorized' | 'protocol_error' | 'stopped'

export interface BridgeTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

export declare class BridgeClient {
  constructor(o: {
    url: string
    token: string
    role?: string
    want?: string[]
    WebSocketImpl?: unknown
    now?: () => number
    timers?: BridgeTimers
    limits?: Record<string, number>
    onMessage?: (msg: BridgeMessage) => void
    onState?: (state: BridgeClientState, info?: Record<string, unknown>) => void
  })
  readonly url: string
  readonly state: BridgeClientState
  readonly sessionId: string | null
  readonly lastSeq: number
  readonly welcome: Record<string, unknown> | null
  readonly world: WorldState
  readonly stats: BridgeClientStats
  start(): void
  stop(): void
  control(t: string, d?: Record<string, unknown>, o?: { timeoutMs?: number; requestId?: string }): Promise<ControlAck>
}
