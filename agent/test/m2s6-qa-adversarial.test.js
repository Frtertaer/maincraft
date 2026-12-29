import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { Vec3 } from 'vec3'
import * as gold from '../src/stages/nether/gold-route.js'
import { findTunnelFrontier, chooseTunnelVector } from '../src/stages/nether/tunnel-escape.js'

const root = new URL('../../', import.meta.url)
const nether = 'agent/src/stages/nether/'
const dir = new URL(nether, root)
const moduleUrl = js => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64')
const file = name => new URL(name + '.js', dir).href

// Only tagged importers get the fake I/O boundary. Shared module caches stay clean.
async function load(label, replacement) {
  const tag = '?m2s6-' + label
  const actions = moduleUrl('export * from "' + new URL('../../actions.js', dir) + '";' +
    'export async function executeAction(bot, action) { return bot.act(action) }')
  const tap = moduleUrl('import { tunnelEscapeStep as step } from "' + file('tunnel-escape') + '";' +
    'export function tunnelEscapeStep(bot, ctx, env) { bot.tunnels.push(env); return step(bot, ctx, env) }')
  const hook = registerHooks({
    resolve(spec, ctx, next) {
      if (!ctx.parentURL?.endsWith(tag)) return next(spec, ctx)
      const url = {
        '../../actions.js': actions, './equipment.js': file('equipment') + tag,
        './travel.js': file('travel') + tag, './tunnel-escape.js': tap, './gold-route.js': replacement,
      }[spec]
      return url ? { url, shortCircuit: true } : next(spec, ctx)
    },
  })
  try {
    const travel = await import(file('travel') + tag)
    if (replacement) return travel
    const stage = (await import(file('expedition') + tag)).createNetherExpeditionStage()
    return { ...travel, stage }
  } finally { hook.deregister() }
}
const { stage, scoutStep, scoutDryBfs } = await load('live')
const scout = { key: '_plannerGoldScout', label: 'gold', radius: 14 }
const pos = (x = 0, dy = 0, z = 0) => new Vec3(120 + x, 55 + dy, 240 + z)
const key = p => [p.x, p.y, p.z].join(',')
const base = (x, y) => y < 0 ? 'netherrack' : 'air'
const wall = (x, y) => x === 3 ? 'netherrack' : base(x, y)
const A = pos(1, -18), B = pos(8), C = pos(-2, 0, 2), D = pos(0, 0, -3)

function world(ores = [], terrain = base, extra = {}, dimension = 'the_nether') {
  const me = pos(0.5, 0, 0.5), edits = new Map(), calls = [], digs = []
  const exact = { stone_pickaxe: 1, iron_pickaxe: 1, shield: 1, bread: 40, iron_sword: 1,
    diamond_helmet: 1, diamond_chestplate: 1, diamond_leggings: 1, diamond_boots: 1, bucket: 1,
    crafting_table: 1, cobblestone: 64, oak_planks: 32, stick: 16, flint_and_steel: 1, ...extra }
  const items = Object.entries(exact).map(([name, count], i) => ({
    name, count, slot: 9 + i, type: i + 1, durabilityUsed: 7, maxDurability: i === 1 ? 250 : 131,
  }))
  const slots = []
  for (let i = 5; i <= 8; i++) items[i].slot = i
  items[2].slot = 45
  for (const i of items) slots[i.slot] = i
  const registry = { itemsByName: { golden_helmet: { id: 110 }, gold_ingot: { id: 111 }, gold_nugget: { id: 112 } },
    blocksByName: { crafting_table: { id: 113 } } }
  const bot = {
    entity: { position: me }, game: { dimension }, health: 20, food: 20, heldItem: items[1], registry,
    inventory: { items: () => items, slots }, pathfinder: { movements: { canDig: true } }, tunnels: [],
    blockAt(p) {
      const q = p.floored()
      const name = edits.get(key(q)) ?? (ores.some(o => o.equals(q)) ? 'nether_gold_ore'
        : terrain(q.x - 120, q.y - 55, q.z - 240))
      return { position: q, name, boundingBox: /^(air|lava)$/.test(name) ? 'empty' : 'block' }
    },
    findBlocks({ matching }) { return ores.filter(o => matching(bot.blockAt(o))) },
    findBlock(opts) {
      const table = { name: 'crafting_table', type: 113, position: pos(-1) }
      if (typeof opts.matching !== 'function') return opts.matching === table.type ? table : null
      if (opts.matching(table)) return table
      const p = bot.findBlocks(opts)[0]
      return p && bot.blockAt(p)
    },
    act(a) { calls.push(a); return bot.result ?? { ok: true } },
    async equip(item) { bot.heldItem = item },
    async dig(b) {
      digs.push({ tool: bot.heldItem.name, lock: bot._toolLock, p: b.position })
      bot.heldItem.durabilityUsed++
      edits.set(key(b.position), 'air')
    },
  }
  const course = { slot: 0, ring: 0 }
  const state = { memory: {}, _plannerGoldScout: course }
  const armor = { points: 20, shieldOffhand: true, hasGoldHelmet: false,
    slots: { head: items[5], torso: items[6], legs: items[7], feet: items[8] } }
  const snapshot = { dimension, hp: 20, food: 20, inventory: { exact, items, foodPoints: 200 }, armor, position: me }
  const ctx = { state, snapshot, gotoBudget: { count: 0, max: 2 }, mcData: registry }
  return { bot, ctx, state, course, me, items, edits, calls, digs }
}

function checkMask(route) {
  const ores = [A, B, C, D]
  const { bot, ctx, state, me, edits } = world(ores, wall)
  const foreign = Date.now() + 501_000
  const fail = state._oreFailBan = { [key(D)]: foreign }
  const memory = state.memory.unreachableIronOres = { ...fail }
  const adjacent = o => scoutDryBfs(bot, me, null).cells.filter(c =>
    Math.abs(c.y - o.y) <= 3 && o.distanceTo(c) <= 4.2).length
  const sync = () => route.syncGoldReachabilityBans(bot, ctx, scoutDryBfs)
  assert.equal(A.y - me.y, -18)
  assert.equal(adjacent(B), 0)
  assert.ok(adjacent(C) && adjacent(D))
  const start = Date.now()
  sync()
  const until = fail[key(A)]
  assert.ok(until >= start + 300_000 && until <= Date.now() + 300_000)
  const bans = { [key(A)]: until, [key(B)]: until, [key(D)]: foreign }
  for (const map of [fail, memory]) assert.deepEqual(map, bans)
  assert.deepEqual(state._goldRouteMaskedKeys, { [key(A)]: true, [key(B)]: true })
  for (const y of [0, 1]) edits.set(key(pos(3, y)), 'air')
  assert.ok(adjacent(B) > 0)
  sync()
  for (const map of [fail, memory, state._goldRouteMaskedKeys]) {
    assert.ok(!Object.hasOwn(map, key(B)), 'QA-1b stale mask')
    assert.ok(map[key(A)])
  }
  assert.equal(fail[key(D)], foreign)
  assert.equal(memory[key(D)], foreign)
  ores.length = 0
  sync()
  for (const map of [fail, memory]) assert.deepEqual(map, { [key(D)]: foreign })
  assert.deepEqual(state._goldRouteMaskedKeys, {})
  // A dig failure replaced just one half of our overlay between scans.
  ores.push(A)
  sync()
  fail[key(A)] = foreign
  ores.length = 0
  sync()
  assert.deepEqual(state._goldRouteMaskedKeys, {})
  assert.deepEqual(fail, { [key(A)]: foreign, [key(D)]: foreign })
  assert.deepEqual(memory, { [key(D)]: foreign })
}

async function checkBearing(step, result) {
  const { bot, ctx, course, calls } = world()
  bot.result = result
  const start = Date.now()
  const r = await step(bot, ctx, scout)
  assert.equal(r.reason, 'gold-scout')
  assert.equal(r.status, 'blocked')
  assert.equal(calls.length, 1)
  const slot = p => (8 + Math.round(Math.atan2(p.z - 240.5, p.x - 120.5) * 4 / Math.PI)) % 8
  assert.equal(slot(calls[0]), 0)
  const until = course.scoutBearingBans?.[0]
  assert.ok(until >= start + 90_000 && until <= Date.now() + 90_000, 'QA-2a missing bearing ban')
  assert.equal(course.goldScoutTimeouts, 1)
  assert.equal(course.bearing, 1)
  assert.equal(gold.nextUnbannedBearing(course, 0, until - 1), 1)
  assert.equal(gold.nextUnbannedBearing(course, 0, until), 0)
  course.bearing = 0
  await step(bot, ctx, scout)
  assert.equal(slot(calls[1]), 1)
}

function checkBelt(route) {
  const { bot, ctx } = world([A])
  assert.equal(route.pickTunnelGoldTarget(bot, ctx), null, 'QA-3a lava belt')
}

describe('m2s-6 isolated Nether gold QA', () => {
  const warnings = []
  const listen = w => warnings.push(w)
  before(() => process.on('warning', listen))
  after(async () => {
    await new Promise(resolve => setImmediate(resolve))
    process.off('warning', listen)
    assert.deepEqual(warnings, [])
  })

  it('[QA-1] owns only BFS masks and yields to helmet crafting and the Overworld', async () => {
    checkMask(gold)
    const w = world([A, B], wall)
    assert.equal(stage.estimate(w.ctx.snapshot, w.ctx).goal, 'gold_helmet')
    const r = await stage.step(w.bot, w.ctx)
    assert.deepEqual(w.state._goldRouteMaskedKeys, { [key(A)]: true, [key(B)]: true })
    assert.equal(r.reason, 'gold-scout')
    assert.equal(w.state._goldOreApproach, undefined)
    assert.deepEqual(w.calls.map(a => [a.type, a.timeoutMs]), [['goto', 6500]])
    for (const [bars, nuggets] of [[5, 0], [0, 45], [3, 18]]) {
      for (let i = 0; i <= nuggets / 9; i++) {
        const f = world([A, B], wall, { gold_ingot: bars + i, gold_nugget: nuggets - i * 9 })
        const res = await stage.step(f.bot, f.ctx)
        assert.equal(res.status, 'acted')
        const item = bars + i === 5 ? 'golden_helmet' : 'gold_ingot'
        assert.deepEqual(f.calls, [{ type: 'craft', item, count: 1 }])
        assert.equal(f.state._goldRouteMaskedKeys, undefined)
      }
    }
    const ow = world([A, B], wall, {}, 'overworld')
    ow.ctx.snapshot.armor.shieldOffhand = false
    await stage.step(ow.bot, ow.ctx)
    assert.equal(ow.state._goldRouteMaskedKeys, undefined)
    assert.equal(ow.state._oreFailBan, undefined)
    assert.equal(ow.state.memory.unreachableIronOres, undefined)
  })

  it('[QA-2] rotates failed bearings, counts shelf stalls and carves via local BFS', async () => {
    for (const result of [{ ok: false, message: 'pathfinder timeout' }, { ok: false, reason: 'no path' }, { ok: true }]) {
      await checkBearing(scoutStep, result)
    }
    const now = Date.now(), c = {}
    const stalled = () => gold.isShelfStalled(c, now)
    c.goldScoutTimeouts = 1
    assert.equal(stalled(), false)
    c.goldScoutTimeouts++
    assert.equal(stalled(), true)
    c.goldScoutTimeouts = 0
    const tick = (x, total = 8) => gold.updateShelfProgress(c, pos(x), total, now)
    for (const x of [0, 7.99, -7, 6]) tick(x)
    assert.equal(stalled(), false)
    tick(-2)
    assert.equal(stalled(), true)
    c.goldScoutTimeouts = 2
    tick(8)
    const reset = course => assert.deepEqual([course.shelfProgress.steps, course.goldScoutTimeouts], [0, 0])
    reset(c)
    assert.equal(c.shelfProgress.x, pos(8).x)
    const total = extra => gold.scoutGoldTotal(world([], base, extra).bot)
    assert.equal(total({ gold_ingot: 3, gold_nugget: 18 }), 45)
    c.goldScoutTimeouts = 2
    tick(8, total({ gold_nugget: 8 }))
    assert.ok(stalled())
    tick(8, total({ gold_ingot: 1 }))
    reset(c)
    assert.equal(c.shelfProgress.lastGold, 9)
    for (let i = 0; i < 6; i++) gold.banScoutBearing(c, i, now)
    assert.equal(stalled(), true)
    c.scoutBearingBans[5] = now
    assert.equal(stalled(), false)

    const fresh = world()
    Object.assign(fresh.course, { tunnelActive: true, tunnelOrigin: pos(), tunnelDir: { dx: 1, dz: 0 } })
    assert.equal(scoutDryBfs(fresh.bot, fresh.me, null).exhausted, false)
    await scoutStep(fresh.bot, fresh.ctx, scout)
    const { tunnelActive, tunnelOrigin, tunnelDir } = fresh.course
    assert.deepEqual([tunnelActive, tunnelOrigin, tunnelDir], [false, null, null])
    assert.equal(fresh.bot.tunnels.length, 0)
    for (const lock of [undefined, { owner: 'prior' }]) {
      const { bot, ctx, me, items, course, calls, digs } = world([B], wall)
      if (lock) bot._toolLock = lock
      course.goldScoutTimeouts = 2
      assert.equal(scoutDryBfs(bot, me, null).exhausted, false)
      const local = scoutDryBfs(bot, me, null, 96)
      assert.equal(local.cells.length, 96)
      bot.act = action => {
        calls.push(action)
        bot.entity.position = new Vec3(action.x, action.y, action.z)
        return { ok: true }
      }
      const result = await scoutStep(bot, ctx, scout)
      assert.equal(bot.tunnels.length, 1)
      const [{ bfs, goldTarget }] = bot.tunnels
      assert.ok(bfs.local && bfs.exhausted)
      assert.deepEqual(bfs.cells, local.cells)
      assert.equal(goldTarget, B)
      assert.equal(result.status, 'acted')
      assert.equal(result.reason, 'tunnel-escape')
      assert.ok(result.carved > 0 && result.carved === digs.length)
      assert.ok(digs.every(d => d.tool === 'stone_pickaxe' && d.lock === true && d.p.x === pos(3).x))
      assert.deepEqual(items.slice(0, 2).map(i => i.durabilityUsed), [7 + digs.length, 7])
      assert.equal(ctx.gotoBudget.count, calls.length)
      assert.ok(calls.length > 0 && calls.length <= 2)
      assert.equal(Object.hasOwn(bot, '_toolLock'), !!lock)
      assert.equal(bot._toolLock, lock)
      reset(course)
    }
  })

  it('[QA-3] filters targets, stays inland and retires a stalled tunnel target for 180s', async () => {
    checkBelt(gold)
    const flat = pos(28, 3), down = pos(2, -5), up = pos(18, 14)
    const pick = (ores, course = {}) => {
      const { bot, ctx } = world(ores)
      return gold.pickTunnelGoldTarget(bot, ctx, Date.now(), course)
    }
    assert.equal(pick([down]), down)
    assert.equal(pick([down, up, flat]), flat)
    assert.equal(pick([down, up]), up)
    const buried = pos(-12, 14)
    const faces = world([buried, up], (x, y, z) =>
      Math.abs(x + 12) + Math.abs(y - 14) + Math.abs(z) === 1 ? 'netherrack' : base(x, y))
    assert.equal(gold.pickTunnelGoldTarget(faces.bot, faces.ctx), up)
    const back = pos(-5), forward = pos(15)
    for (const anchor of ['macroEscapeOrigin', 'portalPos']) {
      const course = { [anchor]: pos(-11.5, 0, 0.5) }
      assert.equal(pick([back], course), null)
      assert.equal(pick([back, forward], course), forward)
      course[anchor].x += 0.01
      assert.equal(pick([back], course), back)
    }

    const target = pos(10, -10)
    const edge = world([target], (x, y, z) => {
      if (x === 3 && (z === 0 || z === 1)) return y >= -16 ? 'air' : 'lava'
      return !x && !z && y >= -10 ? 'air' : 'netherrack'
    })
    edge.me.y = 45
    const cells = scoutDryBfs(edge.bot, edge.me, null).cells
    const frontier = findTunnelFrontier(edge.bot, edge.me, cells)
    const risky = frontier.filter(f => f.dx === 1)
    assert.ok(risky.length && risky.every(f => f.ny <= 46 && f.abyssExposure === 2 && f.solidMass === 7))
    assert.equal(gold.pickTunnelGoldTarget(edge.bot, edge.ctx), target)
    const safe = chooseTunnelVector(edge.bot, edge.me, cells, edge.course, Date.now(), null, frontier, target)
    assert.deepEqual([safe.abyssExposure, safe.solidMass, safe.dy], [0, 9, 1])
    assert.notEqual(safe.dx, 1)
    const escape = await scoutStep(edge.bot, edge.ctx, scout)
    assert.equal(edge.bot.tunnels[0].goldTarget, target)
    assert.ok(escape.carved > 0 && edge.digs.length === escape.carved)
    assert.ok(edge.digs.every(d => d.p.x <= edge.me.x))
    assert.deepEqual(edge.course.tunnelDir, { dx: safe.dx, dz: safe.dz, dy: 1 })

    const alt = pos(-14)
    const w = world([alt, B], (x, y, z) => !x && !z && y >= 0 ? 'air' : 'netherrack')
    w.bot.result = { ok: false, message: 'no path' }
    let start
    for (let i = 1; i <= 3; i++) {
      w.ctx.gotoBudget.count = 0
      start = Date.now()
      const r = await scoutStep(w.bot, w.ctx, scout)
      assert.equal(w.bot.tunnels.at(-1).goldTarget, B)
      assert.ok(r.carved || r.reason === 'tunnel-approach')
      if (i < 3) {
        assert.equal(w.course.goldTunnelProgress.stalls, i)
        assert.equal(w.course.goldTunnelBans?.[key(B)], undefined)
      }
    }
    assert.ok(w.digs.length)
    const until = w.course.goldTunnelBans[key(B)]
    assert.ok(until >= start + 180_000 && until <= Date.now() + 180_000)
    assert.equal(w.course.tunnelDir, null)
    assert.equal(gold.pickTunnelGoldTarget(w.bot, w.ctx), alt)
    assert.equal(gold.pickTunnelGoldTarget(w.bot, w.ctx, until - 1), alt)
    assert.equal(gold.pickTunnelGoldTarget(w.bot, w.ctx, until), B)
    const t = Date.now()
    gold.recordGoldTunnel(w.course, B, w.me, w.bot, { reason: 'tunnel-approach' }, t)
    assert.equal(w.course.goldTunnelBans[key(B)], t + 180_000)
  })

  it('[QA-4] each live baseline passes and its single in-memory mutation fails the same assertion', async () => {
    const src = readFileSync(new URL('gold-route.js', dir), 'utf8')
    const mutate = (before, after) => {
      assert.equal(src.split(before).length, 2)
      return moduleUrl(src.replace(before, after).replace(/from "(\.[^"]+)"/g, (_, path) => 'from "' + new URL(path, dir) + '"'))
    }
    checkMask(gold)
    const stale = await import(mutate('delete state._oreFailBan[key]', 'void 0'))
    assert.throws(() => checkMask(stale), { code: 'ERR_ASSERTION', message: /QA-1b stale mask/ })

    const timeout = step => checkBearing(step, { ok: false, message: 'pathfinder timeout' })
    await timeout(scoutStep)
    const unbanned = await load('no-ban', mutate('banScoutBearing(course, slot, now);', 'void 0;'))
    await assert.rejects(timeout(unbanned.scoutStep), { code: 'ERR_ASSERTION', message: /QA-2a missing bearing ban/ })

    checkBelt(gold)
    const low = await import(mutate('ore.y < 44', 'false'))
    assert.throws(() => checkBelt(low), { code: 'ERR_ASSERTION', message: /QA-3a lava belt/ })
  })

  it('[QA-5] pins both ranges, bounds churn, checks the Nether DAG and test hygiene', () => {
    const base = 'b0e674e', tip = '4d27bc9', frozen = '875ed33'
    function git(...args) {
      if (args[0] === 'diff') {
        assert.ok([base, frozen].includes(args[2]))
        assert.deepEqual(args.slice(3, 5), [tip, '--'])
      }
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    }
    const stats = git('diff', '--numstat', base, tip, '--', 'agent/src/')
    const net = {}
    for (const row of stats.trim().split('\n')) {
      const [plus, minus, path] = row.split('\t')
      assert.ok(path.startsWith(nether))
      net[path.slice(nether.length)] = Number(plus) - Number(minus)
    }
    assert.deepEqual(Object.keys(net).sort(), ['expedition.js', 'gold-route.js', 'travel.js', 'tunnel-escape.js'])
    assert.ok(net['expedition.js'] <= 20 && net['travel.js'] <= 40)
    const lines = name => git('show', tip + ':' + nether + name + '.js').split('\n').length - 1
    assert.ok(lines('gold-route') <= 220)
    assert.equal(lines('tunnel-escape'), 319)

    // The complete src allowlist also freezes all other files, including the cast and economy constants.
    assert.equal(git('diff', '--name-only', base, tip, '--', 'agent/test/'), '')
    const cores = ['progression', 'selftest', 'insurance'].map(n => ':(glob)agent/**/' + n + '.js')
    for (const from of [base, frozen]) assert.equal(git('diff', '--name-only', from, tip, '--', ...cores), '')
    const counts = git('grep', '-c', '^', tip, '--', nether + 'nether-survival.js', nether + 'tunnel-recovery.js')
    assert.match(counts, /nether-survival\.js:348$/m)
    assert.match(counts, /tunnel-recovery\.js:134$/m)

    // Extract only static import edges at the reviewed revision, including multiline declarations.
    const imports = git('grep', '-oE', "(from|import|require)[[:space:](]*['\"]\\.\\.?/[^'\"]+['\"]",
      tip, '--', nether + '*.js')
    const graph = new Map()
    for (const row of imports.trim().split('\n')) {
      const [, path, spec] = row.match(/^[^:]+:([^:]+):[^'"]+['"]([^'"]+)['"]$/)
      const dep = new URL(spec, new URL(path, root)).href
      if (!dep.startsWith(dir.href)) continue
      const name = path.slice(nether.length)
      if (!graph.has(name)) graph.set(name, new Set())
      graph.get(name).add(dep.slice(dir.href.length))
    }
    const route = graph.get('gold-route.js')
    assert.ok(route.has('tunnel-recovery.js'))
    for (const name of ['travel', 'expedition', 'tunnel-escape', 'nether-survival', 'equipment']) {
      assert.ok(!route.has(name + '.js'))
    }
    assert.ok(graph.get('travel.js').has('tunnel-escape.js'))
    assert.ok(!graph.get('tunnel-escape.js').has('travel.js'))
    const cycles = [], done = new Set()
    function visit(name, stack) {
      if (stack.includes(name)) { cycles.push([...stack, name]); return }
      if (done.has(name)) return
      for (const dep of graph.get(name) || []) visit(dep, [...stack, name])
      done.add(name)
    }
    for (const name of graph.keys()) visit(name, [])
    assert.deepEqual(cycles, [])

    const changes = git('diff', '-U0', base, tip, '--', 'agent/src/').split('\n')
      .filter(s => /^\+[^+]/.test(s)).map(s => s.slice(1)).join('\n')
    const compact = changes.replace(/["'\s]/g, '').replace(/[xyz]:/gi, '')
    for (const triple of ['45,53,-20', '27,67,-15', '21,55,-32', '29,37,-13', '23,55,-30', '12,55,-45', '8,47,-40']) {
      assert.ok(!compact.includes(triple))
    }
    assert.doesNotMatch(compact, /(?:^|[^\d])-?\d+,(?:[3-7]\d),-\d+(?!\d)/)
    const self = readFileSync(new URL(import.meta.url), 'utf8')
    assert.ok(self.split('\n').length - 1 <= 500)
    assert.match(self, /[^\s]\n$/)
    assert.doesNotMatch(self, /[ \t]+$/m)
    for (const word of ['HE' + 'AD', 'server/' + 'speedrun1', 'set' + 'Timeout(', 'git' + ' diff ']) {
      assert.ok(!self.includes(word))
    }
    assert.equal(process.listeners('warning').filter(fn => fn === listen).length, 1)
    assert.deepEqual(warnings, [])
  })
})
