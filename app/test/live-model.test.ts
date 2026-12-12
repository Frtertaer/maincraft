import { describe, expect, it } from 'vitest'
// тот же код, что в Web Worker песочницы приложения
import { createFeed, donate, frameOf, PERSONAS_EVERY } from '../src/renderer/src/live/sandbox-core.js'
import { applyBridge, applySandbox, emptyLive, KEEP, withLog, type LiveData, type SandboxFrame } from '../src/renderer/src/live/model'
import type { BridgeWireMessage } from '../src/shared/types'

type Feed = ReturnType<typeof createFeed>

/** Шаги песочницы как в воркере: speed тиков на показ, список личностей раз в PERSONAS_EVERY тиков. */
function run(feed: Feed, state: LiveData, ticks: number, speed: number, onFrame?: (s: LiveData, f: SandboxFrame) => void): LiveData {
  let lastPersonas = -PERSONAS_EVERY
  for (let done = 0; done < ticks; done += speed) {
    const events: SandboxFrame['events'] = []
    for (let i = 0; i < speed; i++) {
      const ev = feed.step()
      if (!ev) break
      events.push(...ev)
    }
    const withPersonas = feed.tick - lastPersonas >= PERSONAS_EVERY
    if (withPersonas) lastPersonas = feed.tick
    const f = frameOf(feed, events, 0, withPersonas) as SandboxFrame
    state = applySandbox(state, [f])
    onFrame?.(state, f)
  }
  return state
}

describe('песочница → модель (настоящий SandboxFeed, тот же код, что в воркере)', () => {
  it('за 8 минут игры: донаты, заказы хаоса, Директор, личности Системы A, Варден, HUD', () => {
    const feed = createFeed({ seed: 'app-model-test', deepDarkShare: 1 })
    const seen = { donations: 0, done: 0, statuses: new Set<string>(), personas: 0, phases: new Set<string>(), warden: 0, deep: false, adapt: 0, maxOrders: 0, maxMenace: 0, cards: 0 }
    const final = run(feed, emptyLive(), 8 * 60 * 20, 4, (s) => {
      seen.donations = Math.max(seen.donations, s.donations.length)
      for (const o of s.orders) seen.statuses.add(o.status)
      seen.done = Math.max(seen.done, s.orders.filter((o) => o.status === 'done').length)
      if (s.personas.length) {
        seen.personas++
        for (const p of s.personas) {
          expect(p.name.length).toBeGreaterThan(0)
          expect(p.thought.length).toBeGreaterThan(0)
          expect(p.emotion.length).toBeGreaterThan(0)
        }
      }
      if (s.card) seen.cards++
      if (s.director) {
        expect(s.director.menace).toBeGreaterThanOrEqual(0)
        expect(s.director.menace).toBeLessThanOrEqual(1)
        seen.phases.add(s.director.phaseTitle)
      }
      if (s.threat.warden) seen.warden++
      if (s.deep) seen.deep = true
      seen.adapt = Math.max(seen.adapt, s.adapt.length)
      seen.maxOrders = Math.max(seen.maxOrders, s.orders.length)
      seen.maxMenace = Math.max(seen.maxMenace, s.menace.length)
      if (s.hud.hp !== null) {
        expect(s.hud.hp).toBeGreaterThanOrEqual(0)
        expect(s.hud.hp).toBeLessThanOrEqual(20)
      }
    })
    expect(final.tick).toBe(8 * 60 * 20)
    expect(seen.donations).toBeGreaterThan(0)
    expect(seen.done).toBeGreaterThan(0)
    expect(seen.personas).toBeGreaterThan(0)
    expect(seen.cards).toBeGreaterThan(0)
    expect(seen.phases.size).toBeGreaterThan(1)
    expect(seen.deep).toBe(true)
    expect(seen.warden).toBeGreaterThan(0)
    expect(seen.adapt).toBeGreaterThan(0)
    // хвосты ограничены
    expect(seen.maxOrders).toBeLessThanOrEqual(KEEP.orders)
    expect(seen.maxMenace).toBeLessThanOrEqual(KEEP.menace)
    expect(final.donations.length).toBeLessThanOrEqual(KEEP.donations)
    expect(final.adapt.length).toBeLessThanOrEqual(KEEP.adapt)
    // счётчики ленты дошли до модели
    expect(final.counts.donations).toBeGreaterThan(0)
  })

  it('донат вручную доходит до режиссёра и в ленту донатов', () => {
    const feed = createFeed({ seed: 'app-donate-test', deepDarkShare: 0 })
    let s = run(feed, emptyLive(), 200, 4)
    expect(donate(feed, { user: 'Тестовый<script>Зритель', amount: 500, message: 'держись!' })).toBe('ok')
    expect(() => donate(feed, { user: 'x', amount: 0, message: '' })).toThrow(/больше нуля/)
    let found: LiveData['donations'][number] | undefined
    s = run(feed, s, 200, 4, (st) => {
      found ??= st.donations.find((d) => d.viewer === 'ТестовыйscriptЗритель') // <> вырезает нормализация шины
    })
    expect(found).toBeDefined()
    expect(found!.amount).toBe(500)
    expect(found!.currency).toBe('RUB')
    expect(found!.message).toBe('держись!')
    expect(s.donations.length).toBeGreaterThan(0)
  })

  it('кадр без событий не пересоздаёт неизменённые части (селекторы React не перерисовывают)', () => {
    const s0 = applySandbox(emptyLive(), [{ tick: 1, simMs: 0.1, events: [{ t: 'donation', donation: { id: 'a', viewer: 'V', amount: 100, currency: 'RUB', title: 'Насмешка', message: '' } }], director: { menace: 0.2, phase: 'scout' } }])
    const s1 = applySandbox(s0, [{ tick: 2, simMs: 0.1, events: [], director: { menace: 0.2, phase: 'scout' } }])
    expect(s1).not.toBe(s0)
    expect(s1.donations).toBe(s0.donations)
    expect(s1.orders).toBe(s0.orders)
    expect(s1.hud).toBe(s0.hud)
    expect(s1.personas).toBe(s0.personas)
    expect(applySandbox(s1, [])).toBe(s1)
    // повтор того же доната не дублирует строку
    const s2 = applySandbox(s1, [{ tick: 3, simMs: 0, events: [{ t: 'donation', donation: { id: 'a', viewer: 'V', amount: 100 } }], director: null }])
    expect(s2.donations.length).toBe(1)
  })

  it('заказ хаоса обновляется на месте по id, а не дублируется', () => {
    const order = (status: string) => ({ t: 'chaos', order: { id: 'o1', status, effect: 'nemesis', title: 'Немезида', danger: 3, donor: 'Зритель' } })
    let s = applySandbox(emptyLive(), [{ tick: 1, simMs: 0, events: [order('queued')], director: null }])
    s = applySandbox(s, [{ tick: 2, simMs: 0, events: [{ t: 'chaos', order: { id: 'o2', status: 'queued', effect: 'taunt', title: 'Насмешка' } }], director: null }])
    s = applySandbox(s, [{ tick: 3, simMs: 0, events: [order('done')], director: null }])
    expect(s.orders.map((o) => [o.id, o.status])).toEqual([
      ['o2', 'queued'],
      ['o1', 'done']
    ])
  })
})

describe('мост VPS → модель (полезные нагрузки как у плагина Paper)', () => {
  const msg = (t: string, d: unknown, tick = 100): BridgeWireMessage => ({ t, tick, d: d as Record<string, unknown> })

  it('bot.status, warden.state, chaos.event, telemetry.server', () => {
    let s = applyBridge(emptyLive(), [
      msg('bot.status', {
        username: 'Streamer',
        entityId: 7,
        health: 17.5,
        maxHealth: 20,
        food: 18,
        dimension: 'overworld',
        inventory: [
          { name: 'cobblestone', count: 64 },
          { name: 'bread', count: 5 }
        ],
        curses: ['rotten_food']
      }),
      msg('warden.state', { present: true, id: 55, anger: 72, angerLevel: 'agitated', pose: 'sniff', dist: 9.4, hunting: false }),
      msg('chaos.event', { id: 'app-1', source: 'app', effect: 'nemesis', amount: 300, viewer: 'Зритель', status: 'executed', reason: null, target: { type: 'vindicator', name: 'Зритель' } }),
      msg('chaos.event', { id: 'app-2', source: 'app', effect: 'warden_lure', viewer: null, status: 'failed', reason: 'no_warden', target: null }),
      msg('chaos.event', { id: null, source: 'server', effect: 'inventory_curse', variant: 'rotten_food', viewer: null, status: 'ended' }, 140),
      msg('telemetry.server', { tps: 19.98, mspt: { p50: 1.2, p95: 2.5, p99: 3.1 }, bridgeMs: { p50: 0.1, p95: 0.2, p99: 0.4 }, players: 1, entities: 12, clients: 2, streamer: 'Streamer' }, 160)
    ])
    expect(s.hud).toMatchObject({ hp: 17.5, maxHp: 20, food: 18, streamer: 'Streamer', dimension: 'overworld' })
    expect(s.hud.items).toBe('cobblestone ×64 • bread ×5 • еда сгнила')
    expect(s.threat.warden).toEqual({ pose: 'sniff', activity: 'agitated', anger: 72, dist: 9.4, hunting: false })
    expect(s.orders.map((o) => [o.effect, o.status, o.reason, o.target])).toEqual([
      ['inventory_curse', 'ended', null, null],
      ['warden_lure', 'failed', 'no_warden', null],
      ['nemesis', 'done', null, 'Зритель']
    ])
    expect(s.orders[2].title).toBe('Немезида')
    expect(s.orders[2].danger).toBe(3)
    expect(s.telemetry).toEqual({ tps: 19.98, msptP50: 1.2, msptP99: 3.1, bridgeP99: 0.4, players: 1, entities: 12, clients: 2, streamer: 'Streamer' })
    expect(s.tick).toBe(160)
    s = applyBridge(s, [msg('warden.state', { present: false })])
    expect(s.threat.warden).toBeNull()
  })

  it('director.state и persona.update (если сервер их шлёт), error, мусор и неизвестные типы', () => {
    let s = applyBridge(emptyLive(), [
      msg('director.state', { menace: 0.62, phase: 'peak', squads: [], adaptations: [] }),
      msg('persona.update', { entityId: 9, name: 'Гнилозуб', traits: {}, likes: ['темнота', 'тишина'], hates: ['факелы'], emotion: 'злорадство', thought: 'ещё шаг', line: 'Я слышу тебя' }),
      msg('error', { code: 'bad_type' }),
      msg('something.new', { x: 1 }),
      msg('bot.status', [1, 2, 3]),
      msg('persona.update', { name: 'без id' })
    ])
    expect(s.director).toEqual({ menace: 0.62, phase: 'peak', phaseTitle: 'пик', risk: null })
    expect(s.menace).toEqual([0.62])
    expect(s.personas).toHaveLength(1)
    expect(s.personas[0]).toMatchObject({ entityId: 9, name: 'Гнилозуб', loves: 'темнота, тишина', hates: 'факелы', thought: 'ещё шаг' })
    expect(s.card?.name).toBe('Гнилозуб')
    expect(s.log[0].text).toMatch(/bad_type/)
    expect(s.hud.hp).toBeNull()
    s = withLog(s, 'подключено', 'good')
    expect(s.log[0]).toMatchObject({ text: 'подключено', tone: 'good' })
    expect(applyBridge(s, [])).toBe(s)
  })
})
