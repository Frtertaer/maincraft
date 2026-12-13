import { EventEmitter } from 'node:events'
import { BridgeClient, type BridgeClientState, type BridgeMessage } from '@modules/bridge/src/client.js'
import type { BridgeAck, BridgeBatch, BridgeEntity, BridgeModeAck, BridgeServerMode, BridgeStatus, BridgeWireMessage, ServerModeName } from '@shared/types'

/**
 * Live VPS Bridge in the main process: BridgeClient (role "app") to the server's bridge.
 *
 * - The token lives only here, encrypted by the OS keychain; the UI learns whether it is set, its role and expiry.
 * - Channel messages are coalesced and sent to the UI at most every FLUSH_MS (one IPC message instead of dozens).
 * - The world (keyframe + deltas) is kept by the client; the UI gets the entity list only when it changed.
 * - control.chaos goes through the client: unacknowledged commands are re-sent after a reconnect with the
 *   same requestId, the server never runs them twice.
 */

export interface TokenVault {
  readonly encrypted: boolean
  has(): boolean
  get(): string | null
  set(value: string | null): void
}

export interface UrlStore {
  get(): { url: string }
  set(value: { url: string }): unknown
}

export const FLUSH_MS = 50
/** While the link is open, the UI also gets its status (RTT, counters) with the batches, at most this often. */
export const STATUS_MS = 1000
/** Messages per batch at most; above that the oldest are dropped and counted. */
export const MAX_BATCH = 512
/** Effects the server runs (vote_torture is decided by the director, not by the server). */
export const CHAOS_EFFECTS = Object.freeze(['taunt', 'menace_surge', 'inventory_curse', 'boss_mutation', 'warden_lure', 'nemesis'])

export const SERVER_MODES: readonly ServerModeName[] = Object.freeze(['clean', 'show'])

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const TOKEN_RE = /^([A-Za-z0-9_-]{8,1024})\.([A-Za-z0-9_-]{43})$/
const SKIP = new Set(['welcome', 'pong', 'control.ack', 'world.keyframe', 'world.delta'])

/** wss://host[:port]/path; plain ws:// only to a loopback address (an SSH tunnel). Empty string clears it. */
export function normalizeBridgeUrl(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  let u: URL
  try {
    u = new URL(text)
  } catch {
    throw new Error('Адрес моста: нужен вид wss://сервер/bridge')
  }
  if (u.protocol !== 'wss:' && u.protocol !== 'ws:') throw new Error('Адрес моста начинается с wss://')
  if (u.protocol === 'ws:' && !LOOPBACK.has(u.hostname)) throw new Error('Без TLS (ws://) — только к 127.0.0.1 через SSH-туннель, к серверу — wss://')
  if (u.username || u.password) throw new Error('Логин и пароль в адресе не нужны: доступ даёт токен')
  if (u.search || u.hash) throw new Error('Адрес моста без ?параметров и #: токен задаётся отдельно')
  return u.toString()
}

export interface TokenClaims {
  role: string
  exp: number
}

/**
 * Roles the app accepts: operator is the owner's console (show + clean ↔ show switching); app drives the show but
 * cannot switch the server mode — that token is meant for a website backend, the app takes it for viewing and effects.
 */
export const APP_TOKEN_ROLES = ['operator', 'app'] as const

/** Shape check and claims of a bridge token (base64url JSON {role, exp} + "." + HMAC). The signature is the server's to check. */
export function parseBridgeToken(raw: unknown): TokenClaims {
  const text = String(raw ?? '').trim()
  const m = TOKEN_RE.exec(text)
  if (!m) throw new Error('Это не токен моста: ожидается строка из scripts/bridge-token.mjs (две части через точку)')
  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
  } catch {
    throw new Error('Токен моста повреждён')
  }
  const c = claims as Partial<TokenClaims>
  if (!c || typeof c.role !== 'string' || !Number.isInteger(c.exp)) throw new Error('Токен моста повреждён')
  return { role: c.role, exp: c.exp as number }
}

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** Server mode from welcome.mode or a mode.state payload; anything else — null. */
export function readServerMode(raw: unknown, fallback: Partial<BridgeServerMode> = {}): BridgeServerMode | null {
  const d = (raw && typeof raw === 'object' ? raw : { mode: raw }) as Record<string, unknown>
  const mode = d.mode
  if (mode !== 'clean' && mode !== 'show') return null
  return {
    mode,
    label: mode === 'show' ? 'SHOW MODE' : 'CLEAN RUN',
    since: typeof d.since === 'number' && Number.isFinite(d.since) ? d.since : (fallback.since ?? null),
    source: typeof d.source === 'string' ? d.source.slice(0, 32) : (fallback.source ?? null)
  }
}

export class BridgeService extends EventEmitter {
  private client: BridgeClient | null = null
  private state: BridgeStatus['state'] = 'idle'
  private info: string | null = null
  private outbox: BridgeWireMessage[] = []
  private dropped = 0
  private worldDirty = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private statusAt = 0
  private serverMode: BridgeServerMode | null = null

  constructor(
    private readonly urls: UrlStore,
    private readonly vault: TokenVault,
    private readonly opts: { WebSocketImpl?: unknown; now?: () => number; flushMs?: number } = {}
  ) {
    super()
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now()
  }

  private claims(): TokenClaims | null {
    const token = this.vault.get()
    if (!token) return null
    try {
      return parseBridgeToken(token)
    } catch {
      return null
    }
  }

  status(): BridgeStatus {
    const c = this.client
    const claims = this.claims()
    const s = c?.stats
    return {
      state: this.state,
      url: this.urls.get().url,
      hasToken: this.vault.has(),
      tokenEncrypted: this.vault.encrypted,
      tokenRole: claims?.role ?? null,
      tokenExpiresAt: claims ? claims.exp * 1000 : null,
      info: this.info,
      sessionId: c?.sessionId ?? null,
      channels: Array.isArray(c?.welcome?.channels) ? (c?.welcome?.channels as unknown[]).map(String) : [],
      serverMode: c ? this.serverMode : null,
      stats: s
        ? {
            connects: s.connects,
            reconnects: s.reconnects,
            resumed: s.resumed,
            messages: s.messages,
            keyframes: s.keyframes,
            deltas: s.deltas,
            errors: s.errors,
            rttMs: s.rttMs,
            acks: s.acks,
            resent: s.resent
          }
        : null
    }
  }

  setUrl(raw: unknown): BridgeStatus {
    const url = normalizeBridgeUrl(raw)
    this.urls.set({ url })
    return this.status()
  }

  setToken(raw: unknown): BridgeStatus {
    if (raw === null || raw === undefined || String(raw).trim() === '') {
      this.vault.set(null)
      return this.status()
    }
    const token = String(raw).trim()
    const c = parseBridgeToken(token)
    if (!(APP_TOKEN_ROLES as readonly string[]).includes(c.role)) {
      throw new Error(`Токен для роли ${c.role}: приложению нужен токен роли operator (консоль владельца) или app (без смены режима)`)
    }
    if (c.exp * 1000 <= this.now()) throw new Error('Срок токена уже истёк: выпусти новый')
    this.vault.set(token)
    return this.status()
  }

  connect(): BridgeStatus {
    const url = this.urls.get().url
    if (!url) throw new Error('Сначала укажи адрес моста')
    const token = this.vault.get()
    if (!token) throw new Error('Сначала сохрани токен моста')
    const c = parseBridgeToken(token)
    if (c.exp * 1000 <= this.now()) throw new Error('Срок токена истёк: выпусти новый (scripts/bridge-token.mjs на сервере)')
    this.stopClient()
    this.outbox = []
    this.dropped = 0
    this.worldDirty = false
    const client = new BridgeClient({
      url,
      token,
      role: c.role,
      ...(this.opts.WebSocketImpl ? { WebSocketImpl: this.opts.WebSocketImpl } : {}),
      onMessage: (msg) => {
        if (this.client === client) this.onMessage(msg)
      },
      onState: (state, info) => {
        if (this.client === client) this.onState(state, info)
      }
    })
    this.client = client
    client.start()
    return this.status()
  }

  disconnect(): BridgeStatus {
    this.stopClient()
    this.state = 'stopped'
    this.info = null
    this.emitStatus()
    return this.status()
  }

  async chaos(effect: unknown, params: unknown, amount?: unknown): Promise<BridgeAck> {
    const client = this.client
    if (!client) throw new Error('Мост не подключён')
    const name = String(effect ?? '')
    if (!CHAOS_EFFECTS.includes(name)) throw new Error(`Неизвестное воздействие: ${name}`)
    const clean: Record<string, string | number> = {}
    if (params && typeof params === 'object') {
      for (const [k, v] of Object.entries(params as Record<string, unknown>).slice(0, 8)) {
        if (!/^[a-zA-Z]{1,24}$/.test(k)) continue
        if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v
        else if (typeof v === 'string') clean[k] = v.slice(0, 160)
      }
    }
    const d: Record<string, unknown> = { effect: name, params: clean, source: 'app' }
    if (typeof amount === 'number' && Number.isFinite(amount) && amount >= 0) d.amount = amount
    const ack = await client.control('control.chaos', d)
    return { requestId: String(ack.requestId), ok: Boolean(ack.ok), reason: ack.reason == null ? null : String(ack.reason) }
  }

  /** control.mode: the server switches and announces mode.state to every client (overlay included). */
  async setMode(mode: unknown): Promise<BridgeModeAck> {
    const client = this.client
    if (!client || this.state !== 'open') throw new Error('Мост не подключён')
    const name = String(mode ?? '')
    if (!SERVER_MODES.includes(name as ServerModeName)) throw new Error(`Режим: clean или show, а не «${name}»`)
    // сервер всё равно ответит forbidden; здесь — понятная причина до отправки
    if (this.claims()?.role !== 'operator') {
      throw new Error('Режим clean ↔ show меняет только консоль владельца: нужен токен роли operator (node scripts/bridge-token.mjs --role operator)')
    }
    const ack = await client.control('control.mode', { mode: name })
    const data = readServerMode(ack.data)
    if (ack.ok && data && this.client === client) {
      this.serverMode = data
      this.emitStatus()
    }
    return {
      requestId: String(ack.requestId),
      ok: Boolean(ack.ok),
      reason: ack.reason == null ? null : String(ack.reason),
      mode: data?.mode ?? null,
      changed: Boolean((ack.data as Record<string, unknown> | undefined)?.changed),
      error: typeof ack.error === 'string' ? ack.error : null
    }
  }

  dispose(): void {
    this.stopClient()
    this.removeAllListeners()
  }

  private emitStatus(): void {
    this.statusAt = this.now()
    this.emit('state', this.status())
  }

  private stopClient(): void {
    const c = this.client
    this.client = null
    this.serverMode = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    c?.stop()
  }

  private onState(state: BridgeClientState, info?: Record<string, unknown>): void {
    this.state = state
    if (state === 'open') {
      // welcome несёт только имя режима: время и источник остаются от прошлого, если режим тот же
      const prev = this.serverMode
      const m = readServerMode(this.client?.welcome?.mode)
      this.serverMode = m ? (prev && prev.mode === m.mode ? { ...m, since: prev.since, source: prev.source } : m) : prev
    }
    if (state === 'open') this.info = info?.resumed ? 'сессия продолжена (resume)' : 'новая сессия'
    else if (state === 'reconnecting') this.info = `разрыв ${num(info?.code, 1006)}: повтор через ${(num(info?.delay) / 1000).toFixed(1)} с`
    else if (state === 'unauthorized') this.info = 'сервер не принял токен (4401): проверь секрет и срок'
    else if (state === 'protocol_error') this.info = 'ошибка протокола (4400): версии приложения и моста не совпадают?'
    else if (state === 'connecting') this.info = null
    this.emitStatus()
    if (state === 'open') this.worldDirty = true
  }

  private onMessage(msg: BridgeMessage): void {
    if (msg.t === 'mode.state') {
      const m = readServerMode(msg.d)
      if (m) {
        this.serverMode = m
        this.emitStatus()
      }
    }
    if (msg.t === 'world.keyframe' || msg.t === 'world.delta') this.worldDirty = true
    else if (!SKIP.has(msg.t)) {
      this.outbox.push({ t: msg.t, tick: num(msg.tick), d: msg.d ?? {} })
      if (this.outbox.length > MAX_BATCH) {
        this.outbox.shift()
        this.dropped++
      }
    }
    if (!this.timer) this.timer = setTimeout(() => this.flush(), this.opts.flushMs ?? FLUSH_MS)
  }

  /** One IPC message: channel messages since the last flush and the world if it changed. */
  flush(): void {
    this.timer = null
    const c = this.client
    if (!c) return
    if (this.state === 'open' && this.now() - this.statusAt >= STATUS_MS) this.emitStatus()
    let world: BridgeBatch['world'] = null
    if (this.worldDirty && c.world.ready) {
      const entities: BridgeEntity[] = []
      for (const e of c.world.entities.values()) {
        entities.push({ id: num(e.id), type: String(e.type ?? '?'), x: num(e.x), y: num(e.y), z: num(e.z), yaw: num(e.yaw), hp: num(e.hp), maxHp: num(e.maxHp), flags: num(e.flags) })
      }
      world = { tick: c.world.tick, entities }
      this.worldDirty = false
    }
    if (!this.outbox.length && !world) return
    const batch: BridgeBatch = { msgs: this.outbox, world, dropped: this.dropped }
    this.outbox = []
    this.dropped = 0
    this.emit('batch', batch)
  }
}
