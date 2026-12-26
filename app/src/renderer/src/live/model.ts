/**
 * Состояние «живого» режима: что показывают страницы Стрим, Директор и плашка кадра. Два источника — песочница
 * (Web Worker с SandboxFeed) и мост VPS (сообщения каналов из main-процесса) — сводятся к одной модели чистыми
 * функциями. Стор применяет их раз за кадр (rAF), а не на каждое сообщение.
 */
import type { BridgeWireMessage } from '@shared/types'
import { CATALOG, ARCHETYPE_TITLES, CURSE_TITLES } from '@modules/chaos-director/src/catalog.js'
import { PHASE_TITLES, type Phase } from '@modules/ai-director/src/menace.js'

export const KEEP = Object.freeze({ orders: 40, donations: 30, adapt: 40, taunts: 8, menace: 240, log: 40, personas: 24 })
/** Шкала угрозы в песочнице: точка раз в 10 тиков (0,5 с игры). */
export const MENACE_EVERY_TICKS = 10

export type Tone = 'info' | 'good' | 'warn' | 'bad'

export interface HudView {
  hp: number | null
  maxHp: number | null
  food: number | null
  deaths: number
  attempts: number
  items: string
  streamer: string | null
  dimension: string | null
}

export interface WardenView {
  pose: string
  activity: string | null
  anger: number
  dist: number | null
  hunting: boolean
}

export interface ThreatView {
  risk: number | null
  warden: WardenView | null
}

export interface DirectorView {
  menace: number
  phase: string
  phaseTitle: string
  risk: number | null
}

export interface PersonaView {
  entityId: number
  name: string
  type: string
  badge: string
  emotion: string
  loves: string
  hates: string
  thought: string
  hp: number | null
  maxHp: number | null
  chaos: boolean
  nemesis: boolean
}

export interface OrderView {
  key: string
  id: string
  status: string
  effect: string
  title: string
  danger: number | null
  donor: string | null
  text: string
  counterplay: string
  reason: string | null
  target: string | null
  inSec: number | null
  at: number
}

export interface DonationView {
  id: string
  viewer: string
  amount: number
  currency: string
  title: string
  message: string
  at: number
}

export interface VoteView {
  status: string
  id: string
  options: Array<{ n: number; title: string }>
  tally: number[]
  voters: number
  left: number | null
  winner: number | null
}

export interface PoolView {
  effect: string
  title: string
  value: number
  price: number | null
  contributors: number | null
  closed: boolean
}

export interface TelemetryView {
  tps: number | null
  msptP50: number | null
  msptP99: number | null
  bridgeP99: number | null
  players: number | null
  entities: number | null
  clients: number | null
  streamer: string | null
}

export interface LogEntry {
  id: number
  at: number
  text: string
  tone: Tone
}

export interface TauntView {
  id: number
  name: string | null
  text: string
  donor: string | null
  at: number
}

export interface LiveData {
  /** Тик источника: игровой тик песочницы или тик сервера. */
  tick: number
  /** Песочница: время симуляции одного показа, мс (в воркере, не в главном потоке). */
  simMs: number | null
  scene: number
  deep: boolean
  hud: HudView
  threat: ThreatView
  director: DirectorView | null
  menace: number[]
  menaceAt: number
  personas: PersonaView[]
  card: PersonaView | null
  orders: OrderView[]
  donations: DonationView[]
  adapt: LogEntry[]
  taunts: TauntView[]
  vote: VoteView | null
  pools: Record<string, PoolView>
  telemetry: TelemetryView | null
  counts: Record<string, number>
  log: LogEntry[]
  seq: number
}

/** Кадр песочницы (sandbox.worker.js). */
export interface SandboxFrame {
  tick: number
  simMs: number
  events: Array<Record<string, unknown> & { t: string }>
  director: { menace: number; phase: string; phaseTitle?: string; risk?: number; scene?: number; deep?: boolean } | null
  personas?: Array<Record<string, unknown>>
  counts?: Record<string, number>
}

export function emptyLive(): LiveData {
  return {
    tick: 0,
    simMs: null,
    scene: 0,
    deep: false,
    hud: { hp: null, maxHp: null, food: null, deaths: 0, attempts: 1, items: '', streamer: null, dimension: null },
    threat: { risk: null, warden: null },
    director: null,
    menace: [],
    menaceAt: -Infinity,
    personas: [],
    card: null,
    orders: [],
    donations: [],
    adapt: [],
    taunts: [],
    vote: null,
    pools: {},
    telemetry: null,
    counts: {},
    log: [],
    seq: 0
  }
}

// ---------------------------------------------------------------- приведение типов (данные извне — не доверяем)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown, max = 200): string | null => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : null)
const list = (v: unknown, max = 8): string => (Array.isArray(v) ? v.slice(0, max).map((x) => str(x, 40) ?? '').filter(Boolean).join(', ') : (str(v) ?? ''))

export function phaseTitle(phase: string): string {
  return (PHASE_TITLES as Record<string, string>)[phase as Phase] ?? phase
}

export function effectTitle(effect: string): string {
  return CATALOG[effect]?.title ?? effect
}

function pushCapped<T>(arr: T[], item: T, keep: number): T[] {
  const next = [item, ...arr]
  return next.length > keep ? next.slice(0, keep) : next
}

function note(s: LiveData, text: string, tone: Tone, at: number, into: 'adapt' | 'log'): void {
  s.seq++
  s[into] = pushCapped(s[into], { id: s.seq, at, text, tone }, into === 'adapt' ? KEEP.adapt : KEEP.log)
}

function upsertOrder(orders: OrderView[], o: OrderView): OrderView[] {
  const i = orders.findIndex((x) => x.key === o.key)
  if (i < 0) return pushCapped(orders, o, KEEP.orders)
  const next = orders.slice()
  next[i] = { ...o, at: orders[i].at }
  return next
}

function persona(raw: Record<string, unknown>): PersonaView | null {
  const id = num(raw.entityId)
  const name = str(raw.name, 60)
  if (id === null || !name) return null
  return {
    entityId: id,
    name,
    type: str(raw.type ?? raw.kind, 30) ?? '',
    badge: str(raw.badge, 80) ?? (str(raw.archetype) ? (ARCHETYPE_TITLES[str(raw.archetype)!] ?? str(raw.archetype)!) : ''),
    emotion: str(raw.emotion, 80) ?? '',
    loves: str(raw.loves, 120) ?? list(raw.likes),
    hates: str(raw.hates, 120) ?? list(raw.hates),
    thought: str(raw.thought, 240) ?? str(raw.line, 240) ?? '',
    hp: num(raw.hp),
    maxHp: num(raw.maxHp),
    chaos: raw.chaos === true,
    nemesis: raw.nemesis === true
  }
}

// ---------------------------------------------------------------- песочница

/** Применить кадры песочницы (по порядку). Возвращает новое состояние; неизменённые части — те же объекты. */
export function applySandbox(prev: LiveData, frames: SandboxFrame[], now = Date.now()): LiveData {
  if (!frames.length) return prev
  const s: LiveData = { ...prev }
  for (const f of frames) {
    s.tick = f.tick
    s.simMs = f.simMs
    if (f.counts) s.counts = f.counts
    if (f.director) {
      const d = f.director
      s.director = { menace: d.menace, phase: d.phase, phaseTitle: d.phaseTitle ?? phaseTitle(d.phase), risk: num(d.risk) }
      if (f.tick - s.menaceAt >= MENACE_EVERY_TICKS) {
        s.menaceAt = f.tick
        const m = s.menace.length >= KEEP.menace ? s.menace.slice(1 - KEEP.menace) : s.menace.slice()
        m.push(d.menace)
        s.menace = m
      }
    }
    if (f.personas) s.personas = f.personas.map(persona).filter((p): p is PersonaView => p !== null).slice(0, KEEP.personas)
    for (const e of f.events) sandboxEvent(s, e, f.tick, now)
  }
  return s
}

function sandboxEvent(s: LiveData, e: Record<string, unknown> & { t: string }, tick: number, now: number): void {
  switch (e.t) {
    case 'scene':
      s.scene = num(e.scene) ?? s.scene + 1
      s.deep = e.deep === true
      s.personas = []
      s.card = null
      s.threat = { risk: s.threat.risk, warden: null }
      note(s, `Сцена ${s.scene}${s.deep ? ' — Глубокая тьма, рядом Варден' : ''}`, 'info', now, 'adapt')
      return
    case 'death':
      s.hud = { ...s.hud, deaths: num(e.deaths) ?? s.hud.deaths + 1, attempts: num(e.attempts) ?? s.hud.attempts + 1 }
      note(s, `Бот погиб (смертей: ${s.hud.deaths})`, 'bad', now, 'adapt')
      return
    case 'hud': {
      const h = isObj(e.hud) ? e.hud : {}
      s.hud = { ...s.hud, hp: num(h.hp), maxHp: 20, food: num(h.food), deaths: num(h.deaths) ?? s.hud.deaths, attempts: num(h.attempts) ?? s.hud.attempts, items: str(h.items, 200) ?? '' }
      return
    }
    case 'threat': {
      const t = isObj(e.threat) ? e.threat : {}
      const w = isObj(t.warden) ? t.warden : null
      s.threat = { risk: num(t.risk), warden: w ? { pose: str(w.pose) ?? '', activity: str(w.activity), anger: num(w.anger) ?? 0, dist: num(w.dist), hunting: w.hunting === true } : null }
      return
    }
    case 'card': {
      const p = isObj(e.card) ? persona(e.card) : null
      if (p) s.card = p
      return
    }
    case 'donation': {
      const d = isObj(e.donation) ? e.donation : {}
      const id = str(d.id) ?? `d${tick}`
      if (s.donations.some((x) => x.id === id)) return
      s.donations = pushCapped(s.donations, { id, viewer: str(d.viewer, 40) ?? '?', amount: num(d.amount) ?? 0, currency: str(d.currency, 8) ?? 'RUB', title: str(d.title, 80) ?? '', message: str(d.message, 200) ?? '', at: now }, KEEP.donations)
      return
    }
    case 'chaos': {
      const o = isObj(e.order) ? e.order : {}
      const id = str(o.id) ?? `c${tick}`
      const effect = str(o.effect) ?? ''
      s.orders = upsertOrder(s.orders, {
        key: id,
        id,
        status: str(o.status) ?? '',
        effect,
        title: str(o.title, 80) ?? effectTitle(effect),
        danger: num(o.danger),
        donor: str(o.donor, 40),
        text: str(o.text, 240) ?? '',
        counterplay: str(o.counterplay, 200) ?? '',
        reason: str(o.reason, 80),
        target: str(o.target, 60),
        inSec: num(o.inSec),
        at: now
      })
      return
    }
    case 'vote': {
      const v = isObj(e.vote) ? e.vote : {}
      const options = Array.isArray(v.options) ? v.options.filter(isObj).map((o) => ({ n: num(o.n) ?? 0, title: str(o.title, 60) ?? '' })) : []
      s.vote = { status: str(v.status) ?? '', id: str(v.id) ?? '', options, tally: Array.isArray(v.tally) ? v.tally.map((x) => num(x) ?? 0) : [], voters: num(v.voters) ?? 0, left: num(v.left), winner: num(v.winner) }
      return
    }
    case 'pool': {
      const p = isObj(e.pool) ? e.pool : {}
      const effect = str(p.effect) ?? ''
      if (!effect) return
      s.pools = { ...s.pools, [effect]: { effect, title: str(p.title, 60) ?? effectTitle(effect), value: num(p.value) ?? 0, price: num(p.price), contributors: num(p.contributors), closed: p.closed === true } }
      return
    }
    case 'pools': {
      const values = isObj(e.pools) ? e.pools : {}
      const next: Record<string, PoolView> = {}
      for (const [effect, v] of Object.entries(values)) {
        const value = num(v)
        if (value === null) continue
        const old = s.pools[effect]
        next[effect] = old ? { ...old, value } : { effect, title: effectTitle(effect), value, price: null, contributors: null, closed: false }
      }
      s.pools = next
      return
    }
    case 'taunt': {
      const t = isObj(e.taunt) ? e.taunt : {}
      s.seq++
      s.taunts = pushCapped(s.taunts, { id: s.seq, name: str(t.name, 60), text: str(t.text, 200) ?? '', donor: str(t.donor, 40), at: now }, KEEP.taunts)
      return
    }
    case 'adapt': {
      const text = str(e.text, 200)
      if (text) note(s, text, text.startsWith('Директор распознал') ? 'warn' : 'info', now, 'adapt')
      return
    }
    default:
      return
  }
}

// ---------------------------------------------------------------- мост VPS

function inventory(v: unknown): string {
  if (!Array.isArray(v)) return ''
  return v
    .filter(isObj)
    .slice(0, 5)
    .map((it) => `${str(it.name, 40) ?? '?'} ×${num(it.count) ?? 0}`)
    .join(' • ')
}

const CHAOS_STATUS: Record<string, string> = { executed: 'done', failed: 'failed', ended: 'ended' }

/** Применить сообщения каналов моста. Неизвестные типы пропускаются (сервер новее приложения). */
export function applyBridge(prev: LiveData, msgs: BridgeWireMessage[], now = Date.now()): LiveData {
  if (!msgs.length) return prev
  const s: LiveData = { ...prev }
  for (const m of msgs) {
    const d = isObj(m.d) ? m.d : {}
    if (typeof m.tick === 'number' && m.tick > s.tick) s.tick = m.tick
    switch (m.t) {
      case 'bot.status': {
        const curses = Array.isArray(d.curses) ? d.curses.map((c) => CURSE_TITLES[String(c)] ?? String(c)) : []
        const items = [inventory(d.inventory), ...curses].filter(Boolean).join(' • ')
        s.hud = { ...s.hud, hp: num(d.health), maxHp: num(d.maxHealth), food: num(d.food), items, streamer: str(d.username, 40), dimension: str(d.dimension, 20) }
        break
      }
      case 'warden.state':
        s.threat = {
          risk: s.threat.risk,
          warden: d.present === false ? null : { pose: str(d.pose) ?? '', activity: str(d.angerLevel), anger: num(d.anger) ?? 0, dist: num(d.dist), hunting: d.hunting === true }
        }
        break
      case 'director.state': {
        const menace = num(d.menace)
        const phase = str(d.phase) ?? ''
        if (menace === null) break
        s.director = { menace, phase, phaseTitle: phaseTitle(phase), risk: num(d.risk) }
        const arr = s.menace.length >= KEEP.menace ? s.menace.slice(1 - KEEP.menace) : s.menace.slice()
        arr.push(menace)
        s.menace = arr
        break
      }
      case 'persona.update': {
        const p = persona(d)
        if (!p) break
        const rest = s.personas.filter((x) => x.entityId !== p.entityId)
        s.personas = [p, ...rest].slice(0, KEEP.personas)
        s.card = p
        break
      }
      case 'chaos.event': {
        const effect = str(d.effect) ?? ''
        const id = str(d.id)
        const status = CHAOS_STATUS[str(d.status) ?? ''] ?? str(d.status) ?? ''
        const key = id ?? `${effect}:${status}:${m.tick}:${str(d.variant) ?? ''}`
        const target = isObj(d.target) ? (str(d.target.name, 60) ?? str(d.target.type, 30)) : str(d.target, 60)
        s.orders = upsertOrder(s.orders, {
          key,
          id: id ?? key,
          status,
          effect,
          title: effectTitle(effect),
          danger: CATALOG[effect]?.danger ?? null,
          donor: str(d.viewer, 40),
          text: str(d.variant, 40) ?? '',
          counterplay: '',
          reason: str(d.reason, 80),
          target,
          inSec: null,
          at: now
        })
        break
      }
      case 'telemetry.server': {
        const mspt = isObj(d.mspt) ? d.mspt : {}
        const br = isObj(d.bridgeMs) ? d.bridgeMs : {}
        s.telemetry = { tps: num(d.tps), msptP50: num(mspt.p50), msptP99: num(mspt.p99), bridgeP99: num(br.p99), players: num(d.players), entities: num(d.entities), clients: num(d.clients), streamer: str(d.streamer, 40) }
        break
      }
      case 'error':
        note(s, `мост: ошибка ${str(d.code, 40) ?? '?'}${str(d.message, 120) ? ` — ${str(d.message, 120)}` : ''}`, 'bad', now, 'log')
        break
      default:
        break
    }
  }
  return s
}

/** Записать строку в журнал источника (подключение, отказ команды). */
export function withLog(prev: LiveData, text: string, tone: Tone, now = Date.now()): LiveData {
  const s = { ...prev }
  note(s, text, tone, now, 'log')
  return s
}
