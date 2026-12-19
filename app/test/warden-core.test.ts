import { describe, expect, it } from 'vitest'
// тот же код, что в Web Worker Варден-тренажёра приложения
import { evaluateJob, Match, slim, summarizeRuns, trainSession, validationSeeds, weightsParams, episodeScore, TPS } from '../src/renderer/src/live/warden-core.js'
import { summarize } from '../../modules/warden-killer/src/sim.js'
import { DEFAULT_PARAMS } from '../../modules/warden-killer/src/controller.js'
import { clampParams } from '../../modules/warden-killer/src/learn.js'
import { parseWeights } from '../../modules/warden-killer/src/weights-format.js'
import shipped from '../../modules/warden-killer/weights/warden-tactics.json'

type Params = Record<string, number>
type Job = { seed: string; params: Params }

const POSES = new Set(['standing', 'emerging', 'digging', 'roaring', 'sniffing'])

describe('веса для показа и обучения', () => {
  it('модуль, параметры по умолчанию и обученные', () => {
    const fromModule = weightsParams('shipped')
    expect(fromModule).toEqual(parseWeights(shipped).params)
    const def = weightsParams('default')
    expect(def).toEqual(DEFAULT_PARAMS)
    expect(def).not.toBe(DEFAULT_PARAMS)
    const trained = { ...def, retreatHp: 9 }
    expect(weightsParams('trained', trained)).toBe(trained)
    // «обученные» без обучения — веса модуля
    expect(weightsParams('trained', null)).toEqual(fromModule)
  })

  it('сиды проверки — те же val0…, что у CLI', () => {
    expect(validationSeeds(3)).toEqual(['val0', 'val1', 'val2'])
  })
})

describe('матч по тикам (как в воркере)', () => {
  it('шаги кусками дают тот же эпизод, что runEpisode; срез карты, вид и события честные', () => {
    const params = weightsParams('shipped')
    const m = new Match({ seed: 'val0', params })
    const info = m.info()
    expect(info.seed).toBe('val0')
    expect(info.sx).toBeGreaterThan(8)
    expect(info.sz).toBeGreaterThan(8)

    const first = m.slice()
    expect(first).not.toBeNull()
    expect(first!.cells.length).toBe(info.sx * info.sz)
    const codes = new Set(first!.cells)
    expect(codes.has(0)).toBe(true) // воздух арены
    expect(codes.has(1)).toBe(true) // стены
    for (const c of codes) expect([0, 1, 2, 3]).toContain(c)
    // ничего не изменилось — среза нет
    expect(m.slice()).toBeNull()

    const events: { t: number; type: string }[] = []
    let slices = 1
    let lastTick = 0
    let steps = 0
    while (!m.done) {
      const version = m.ep.world.version
      const y = Math.floor(m.ep.body.y) + 1
      events.push(...m.step(7))
      steps++
      const s = m.slice()
      const changed = m.ep.world.version !== version || Math.floor(m.ep.body.y) + 1 !== y
      expect(s !== null).toBe(changed)
      if (s) slices++
      const v = m.view()
      expect(v.tick).toBeGreaterThan(lastTick)
      expect(v.tick - lastTick).toBeLessThanOrEqual(7)
      lastTick = v.tick
      expect(v.sec).toBeCloseTo(v.tick / TPS, 9)
      expect(v.bot.hp).toBeLessThanOrEqual(20)
      expect(POSES.has(v.warden.pose)).toBe(true)
      for (const p of v.projectiles) expect(p).toHaveLength(3)
      expect(steps).toBeLessThan(2000)
    }

    const ref = evaluateJob({ seed: 'val0', params })
    expect(slim(summarize(m.ep, m.ctl))).toEqual(ref)
    const r = m.result()
    expect(r.outcome).toBe(ref.outcome)
    expect(r.ticks).toBe(ref.ticks)
    expect(r.wardenHp).toBe(ref.wardenHp)
    expect(r.totemsUsed).toBe(ref.totemsUsed)
    expect(r.damageTaken).toBeCloseTo(ref.damageTaken, 1)
    // веса модуля выигрывают на val0 (проверено CLI на 500 сидах проверки)
    expect(r.outcome).toBe('win')
    expect(r.killSec).toBeCloseTo(ref.killTick / TPS, 1)
    expect(m.view().warden.alive).toBe(false)

    // каждое событие журнала эпизода отдано ровно один раз, плюс «услышал» и «рывок» Вардена
    const logged = events.filter((e) => e.type !== 'heard' && e.type !== 'charge')
    expect(logged).toEqual(m.ep.eventLog)
    expect(events.some((e) => e.type === 'heard')).toBe(true)
    expect(logged.some((e) => ['melee', 'boom', 'arrow-hit'].includes(e.type))).toBe(true)
    expect(slices).toBeGreaterThan(1)
  })
})

describe('сводка прогонов', () => {
  const base = { tier: 'A', difficulty: 'hard', hp: 20, itemsUsed: {}, blocksPlaced: 0, arrowsShot: 0, arrowsHit: 0, plan: null }
  const rs = [
    { ...base, seed: 'a', outcome: 'win', ticks: 410, killTick: 400, damageTaken: 3, totemsUsed: 0, wardenHp: 0 },
    { ...base, seed: 'b', outcome: 'win', ticks: 610, killTick: 600, damageTaken: 9, totemsUsed: 1, wardenHp: 0 },
    { ...base, seed: 'c', outcome: 'death', ticks: 900, killTick: null, damageTaken: 60, totemsUsed: 2, wardenHp: 250 },
  ]

  it('доля побед, медиана и среднее времени убийства, урон, тотемы, оценка', () => {
    const s = summarizeRuns(rs)
    expect(s.n).toBe(3)
    expect(s.wins).toBe(2)
    expect(s.winrate).toBeCloseTo(2 / 3, 9)
    expect(s.outcomes).toEqual({ win: 2, death: 1 })
    expect(s.killSecP50).toBe(30)
    expect(s.killSecMean).toBe(25)
    expect(s.damageMean).toBe(24)
    expect(s.totemsUsed).toBe(3)
    const mean = rs.reduce((a, r) => a + episodeScore(r), 0) / 3
    expect(s.meanScore).toBeCloseTo(mean, 1)
    // поражение с половиной HP Вардена — 150, победы — выше 600
    expect(episodeScore(rs[2])).toBeCloseTo(150, 9)
  })

  it('пустой набор', () => {
    expect(summarizeRuns([])).toEqual({ n: 0, wins: 0, winrate: 0, outcomes: {}, meanScore: null, killSecP50: null, killSecMean: null, damageMean: null, totemsUsed: 0 })
  })
})

describe('обучение CEM в приложении', () => {
  it('одно поколение: сиды train0…, честные эпизоды, детерминизм, веса читаются обратно', async () => {
    const seen: string[][] = []
    const evaluate = async (jobs: Job[]) => {
      seen.push([...new Set(jobs.map((j) => j.seed))])
      return jobs.map((j) => evaluateJob(j))
    }
    const settings = { iterations: 1, popSize: 4, seedsPerIter: 2, maxReplay: 1, init: weightsParams('default') }
    const rows: unknown[] = []
    const a = await trainSession({ ...settings, evaluate, onRow: (r: unknown) => rows.push(r) })
    expect(seen[0]).toEqual(['train0', 'train1'])
    expect(rows).toHaveLength(1)
    expect(a.history).toEqual(rows)
    const row = a.history[0]
    expect(row.iteration).toBe(0)
    expect(row.seeds).toBe(2)
    expect(row.bestScore).toBeGreaterThanOrEqual(row.meanScore - 1e-9)
    expect(a.best.iteration).toBe(0)
    expect(clampParams(a.best.params)).toEqual(a.best.params)

    const w = parseWeights(JSON.parse(JSON.stringify(a.weights)))
    expect(w.params).toEqual(a.best.params)
    expect(a.weights.training.method).toBe('CEM')
    expect(a.weights.training.popSize).toBe(4)

    // тот же сид обучения — тот же результат
    const b = await trainSession({ ...settings, evaluate: async (jobs: Job[]) => jobs.map((j) => evaluateJob(j)), onRow: () => {} })
    expect(b.history).toEqual(a.history)
    expect(b.best.params).toEqual(a.best.params)
  }, 30_000)
})
