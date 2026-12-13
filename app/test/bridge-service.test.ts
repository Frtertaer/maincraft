import { afterEach, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
// JS-модули без типов: vitest не проверяет типы, а в сборку приложения сервер моста не входит
// @ts-expect-error нет .d.ts у сервера моста (он только для Node-тестов и песочницы)
import { startBridgeServer, issueToken } from '@modules/bridge/src/server.js'
import { BridgeService, CHAOS_EFFECTS, STATUS_MS, normalizeBridgeUrl, parseBridgeToken, type TokenVault, type UrlStore } from '../src/main/services/bridge'
import type { BridgeBatch, BridgeStatus } from '../src/shared/types'

class MemVault implements TokenVault {
  encrypted = true
  value: string | null = null
  has(): boolean {
    return this.value !== null
  }
  get(): string | null {
    return this.value
  }
  set(v: string | null): void {
    this.value = v
  }
}

class MemUrls implements UrlStore {
  value = { url: '' }
  get(): { url: string } {
    return this.value
  }
  set(v: { url: string }): void {
    this.value = v
  }
}

// секрет — только на время теста, в репозиторий не попадает
const SECRET = randomBytes(32).toString('hex')
const nowSec = () => Math.floor(Date.now() / 1000)

function waitFor<T>(svc: BridgeService, event: 'state' | 'batch', pred: (x: T) => boolean, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      svc.off(event, on)
      reject(new Error(`нет события ${event} за ${ms} мс`))
    }, ms)
    const on = (x: T) => {
      if (!pred(x)) return
      clearTimeout(timer)
      svc.off(event, on)
      resolve(x)
    }
    svc.on(event, on)
  })
}

describe('адрес и токен моста', () => {
  it('принимает wss:// и ws:// только к loopback, без логина и параметров', () => {
    expect(normalizeBridgeUrl('wss://bridge.example.org/bridge')).toBe('wss://bridge.example.org/bridge')
    expect(normalizeBridgeUrl('  ws://127.0.0.1:8765/bridge ')).toBe('ws://127.0.0.1:8765/bridge')
    expect(normalizeBridgeUrl('ws://[::1]:8765/bridge')).toBe('ws://[::1]:8765/bridge')
    expect(normalizeBridgeUrl('')).toBe('')
    expect(() => normalizeBridgeUrl('ws://bridge.example.org/bridge')).toThrow(/SSH/)
    expect(() => normalizeBridgeUrl('https://bridge.example.org/bridge')).toThrow(/wss/)
    expect(() => normalizeBridgeUrl('wss://user:pass@bridge.example.org/bridge')).toThrow(/токен/)
    expect(() => normalizeBridgeUrl('wss://bridge.example.org/bridge?token=abc')).toThrow(/параметр/)
    expect(() => normalizeBridgeUrl('не адрес')).toThrow()
  })

  it('берёт токены ролей operator и app с будущим сроком и не отдаёт их в статусе', () => {
    const svc = new BridgeService(new MemUrls(), new MemVault())
    const exp = nowSec() + 3600
    const op = issueToken(SECRET, { role: 'operator', exp })
    expect(svc.setToken(op).tokenRole).toBe('operator')
    const app = issueToken(SECRET, { role: 'app', exp })
    expect(parseBridgeToken(app)).toEqual({ role: 'app', exp })
    const st = svc.setToken(app)
    expect(st.hasToken).toBe(true)
    expect(st.tokenRole).toBe('app')
    expect(st.tokenExpiresAt).toBe(exp * 1000)
    expect(JSON.stringify(st)).not.toContain(app)
    expect(() => svc.setToken(issueToken(SECRET, { role: 'overlay', exp }))).toThrow(/overlay/)
    expect(() => svc.setToken('просто-строка')).toThrow(/не токен/)
    expect(svc.setToken(null).hasToken).toBe(false)
    expect(() => svc.connect()).toThrow(/адрес/)
  })

  it('не подключается с просроченным токеном', () => {
    let clock = Date.now()
    const urls = new MemUrls()
    const vault = new MemVault()
    const svc = new BridgeService(urls, vault, { now: () => clock })
    svc.setUrl('ws://127.0.0.1:9/bridge')
    svc.setToken(issueToken(SECRET, { role: 'app', exp: nowSec() + 60 }))
    clock += 120_000
    expect(() => svc.connect()).toThrow(/истёк/)
    expect(svc.status().state).toBe('idle')
  })
})

describe('мост приложения против настоящего сервера моста (Node, RFC 6455)', () => {
  let stop: (() => Promise<void>) | null = null
  afterEach(async () => {
    await stop?.()
    stop = null
  })

  it('open → пакеты мира и каналов не чаще раза в 50 мс → control.chaos с ack → отключение', async () => {
    const executed: Array<Record<string, unknown>> = []
    const srv = await startBridgeServer({
      secret: SECRET,
      controls: {
        'control.chaos': (d: Record<string, unknown>) => {
          executed.push(d)
          return d.effect === 'nemesis' ? { ok: true, target: 'Зритель' } : { ok: false, reason: 'no_spot' }
        }
      }
    })
    let tick = 0
    const timer = setInterval(() => {
      tick++
      srv.hub.tick = tick
      srv.hub.world([
        { id: 7, type: 'player', x: Math.sin(tick / 10) * 3, y: 64, z: 0, yaw: tick % 360, hp: 20, maxHp: 20, flags: 0 },
        { id: 9, type: 'zombie', x: 5, y: 64, z: tick / 20, yaw: 0, hp: 20, maxHp: 20, flags: 1 }
      ])
      if (tick % 10 === 0) srv.hub.publish('bot.status', { username: 'Streamer', entityId: 7, health: 18, maxHealth: 20, food: 17 })
      if (tick % 20 === 0) srv.hub.publish('telemetry.server', { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: 2 })
      srv.hub.flush()
      srv.hub.sweep()
    }, 50)
    stop = async () => {
      clearInterval(timer)
      await srv.close()
    }

    const urls = new MemUrls()
    const svc = new BridgeService(urls, new MemVault())
    svc.setUrl(srv.url)
    // консоль владельца: режим clean ↔ show меняет только роль operator
    svc.setToken(issueToken(SECRET, { role: 'operator', exp: nowSec() + 600 }))
    const batches: Array<{ at: number; b: BridgeBatch }> = []
    svc.on('batch', (b: BridgeBatch) => batches.push({ at: Date.now(), b }))
    const opened = waitFor<BridgeStatus>(svc, 'state', (s) => s.state === 'open')
    expect(svc.connect().state).toBe('connecting')
    const st = await opened
    expect(st.sessionId).toBeTruthy()
    expect(st.channels).toContain('control')

    const withStatus = await waitFor<BridgeBatch>(svc, 'batch', (b) => b.msgs.some((m) => m.t === 'bot.status'))
    expect(withStatus.msgs.find((m) => m.t === 'bot.status')?.d).toMatchObject({ username: 'Streamer', health: 18 })
    await waitFor<BridgeBatch>(svc, 'batch', (b) => b.msgs.some((m) => m.t === 'telemetry.server'))
    const world = batches.map((x) => x.b.world).filter((w) => w !== null)
    expect(world.length).toBeGreaterThan(5)
    const last = world[world.length - 1]!
    expect(last.entities.map((e) => e.type).sort()).toEqual(['player', 'zombie'])
    expect(last.entities.find((e) => e.id === 9)?.flags).toBe(1)
    // пакеты не чаще FLUSH_MS (допуск на таймер)
    for (let i = 1; i < batches.length; i++) expect(batches[i].at - batches[i - 1].at).toBeGreaterThanOrEqual(40)
    // пока открыто, статус (RTT, счётчики) приходит в интерфейс сам, не чаще раза в STATUS_MS
    const states: Array<{ at: number; s: BridgeStatus }> = []
    const onState = (s: BridgeStatus) => states.push({ at: Date.now(), s })
    svc.on('state', onState)
    await new Promise((r) => setTimeout(r, 2300))
    svc.off('state', onState)
    expect(states.length).toBeGreaterThanOrEqual(2)
    expect(states.length).toBeLessThanOrEqual(3)
    for (const x of states) expect(x.s.state).toBe('open')
    for (let i = 1; i < states.length; i++) expect(states[i].at - states[i - 1].at).toBeGreaterThanOrEqual(STATUS_MS - 60)
    expect(states[states.length - 1].s.stats!.messages).toBeGreaterThan(states[0].s.stats!.messages)

    // режим сервера: по умолчанию CLEAN RUN, воздействия отклоняются до обработчика
    expect(svc.status().serverMode).toMatchObject({ mode: 'clean', label: 'CLEAN RUN' })
    const refusedClean = await svc.chaos('nemesis', { kind: 'zombie', donor: 'Зритель' })
    expect(refusedClean).toMatchObject({ ok: false, reason: 'clean_mode' })
    expect(executed).toHaveLength(0)
    await expect(svc.setMode('party')).rejects.toThrow(/clean или show/)
    const modeState = waitFor<BridgeBatch>(svc, 'batch', (b) => b.msgs.some((m) => m.t === 'mode.state'))
    const toShow = await svc.setMode('show')
    expect(toShow).toMatchObject({ ok: true, reason: null, mode: 'show', changed: true, error: null })
    expect(svc.status().serverMode).toMatchObject({ mode: 'show', label: 'SHOW MODE', source: 'control' })
    expect((await modeState).msgs.find((m) => m.t === 'mode.state')?.d).toMatchObject({ mode: 'show', label: 'SHOW MODE' })
    expect(await svc.setMode('show')).toMatchObject({ ok: true, changed: false })

    const ok = await svc.chaos('nemesis', { kind: 'zombie', donor: 'Зритель', hpMul: 2, bad_key: 1, nested: { x: 1 } as never }, 300)
    expect(ok).toMatchObject({ ok: true, reason: null })
    expect(executed[0]).toMatchObject({ effect: 'nemesis', source: 'app', amount: 300, params: { kind: 'zombie', donor: 'Зритель', hpMul: 2 } })
    expect((executed[0].params as Record<string, unknown>).nested).toBeUndefined()
    expect((executed[0].params as Record<string, unknown>).bad_key).toBeUndefined()
    const refused = await svc.chaos('warden_lure', {})
    expect(refused).toMatchObject({ ok: false, reason: 'no_spot' })
    await expect(svc.chaos('vote_torture', {})).rejects.toThrow(/Неизвестное/)
    expect(CHAOS_EFFECTS).not.toContain('vote_torture')

    expect(await svc.setMode('clean')).toMatchObject({ ok: true, mode: 'clean', changed: true })
    expect(await svc.chaos('taunt', { text: 'x' })).toMatchObject({ ok: false, reason: 'clean_mode' })

    const closed = svc.disconnect()
    expect(closed.state).toBe('stopped')
    expect(closed.serverMode).toBeNull()
    const n = batches.length
    await new Promise((r) => setTimeout(r, 300))
    expect(batches.length).toBe(n)
  })

  it('токен роли app: воздействия — да, смену режима приложение не отправляет, и сервер её тоже отклонил бы', async () => {
    const srv = await startBridgeServer({ secret: SECRET, controls: { 'control.chaos': () => ({ ok: true }) } })
    const timer = setInterval(() => {
      srv.hub.tick++
      srv.hub.world([{ id: 1, type: 'player', x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 }])
      srv.hub.flush()
      srv.hub.sweep()
    }, 50)
    stop = async () => {
      clearInterval(timer)
      await srv.close()
    }
    const svc = new BridgeService(new MemUrls(), new MemVault())
    svc.setUrl(srv.url)
    svc.setToken(issueToken(SECRET, { role: 'app', exp: nowSec() + 600 }))
    const opened = waitFor<BridgeStatus>(svc, 'state', (s) => s.state === 'open')
    svc.connect()
    const st = await opened
    expect(st.channels).toContain('control')
    await expect(svc.setMode('show')).rejects.toThrow(/operator/)
    expect(srv.hub.mode).toBe('clean')
    expect(await svc.chaos('taunt', { text: 'x' })).toMatchObject({ ok: false, reason: 'clean_mode' })
    svc.dispose()
  })

  it('чужой токен: сервер закрывает 4401, приложение не переподключается', async () => {
    const srv = await startBridgeServer({ secret: SECRET })
    stop = () => srv.close()
    const svc = new BridgeService(new MemUrls(), new MemVault())
    svc.setUrl(srv.url)
    svc.setToken(issueToken(randomBytes(32).toString('hex'), { role: 'app', exp: nowSec() + 600 }))
    const denied = waitFor<BridgeStatus>(svc, 'state', (s) => s.state === 'unauthorized')
    svc.connect()
    const st = await denied
    expect(st.info).toMatch(/4401/)
    await new Promise((r) => setTimeout(r, 1200))
    expect(svc.status().state).toBe('unauthorized')
    expect(svc.status().stats?.connects).toBe(1)
    svc.dispose()
  })
})
