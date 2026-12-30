import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Vec3 } from 'vec3'
import * as biome from '../src/stages/nether/biome-exit.js'
import { barterStep } from '../src/stages/nether/barter.js'
import { directCarveStep } from '../src/stages/nether/direct-carve.js'
import { scoutStep, scoutDryBfs } from '../src/stages/nether/travel.js'

const nether = new URL('../src/stages/nether/', import.meta.url)
const read = url => readFileSync(url, 'utf8')
const source = name => read(new URL(name + '.js', nether))
const basalt = 'basalt_deltas', exit = 'biome-exit', key = '_plannerPiglinScout'
const east = { dx: 1, dz: 0 }, north = { dx: 0, dz: -1 }
const flat = (x, y) => y < 0 ? 'stone' : 'air'
const rock = (x, y, z) => !x && !z && (y === 0 || y === 1) ? 'air' : 'netherrack'
const cell = p => [p.x, p.y, p.z].map(Math.floor)
const stone = 'stone_pickaxe', iron = 'iron_pickaxe'
const noop = () => {}

function world(terrain = flat, region = () => basalt, height = 60) {
  const pos = new Vec3(114, height, 208), holes = new Set(), logs = []
  const tools = [iron, stone].map(name => ({ name, count: 1, maxDurability: 131, durabilityUsed: 7 }))
  const items = [...tools, { name: 'gold_ingot', type: 87, count: 3 }]
  const course = { slot: 0, ring: 0 }, state = { [key]: course }
  const ctx = { state, log: line => logs.push(line), gotoBudget: { count: 0, max: 8 },
    snapshot: { dimension: 'the_nether', armor: { hasGoldHelmet: true }, inventory: { exact: { gold_ingot: 3 } } } }
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: pos.clone() }, game: { dimension: 'the_nether' }, health: 20, entities: {},
    inventory: { slots: [], items: () => items }, registry: { biomes: {} }, world: { getColumnAt: () => ({}) },
    goals: [], equips: [], digs: [], steps: [], offers: [], routes: [], tunnels: 0,
    blockAt(p) {
      const q = p.floored(), args = cell(q.minus(pos))
      const name = holes.has(String(q)) ? 'air' : terrain(...args)
      if (name == null) return null
      return { position: q, name, biome: region(...args), boundingBox: /^(air|lava)$/.test(name) ? 'empty' : 'block' }
    },
    async toss(...args) { this.offers.push(args) },
    async equip(item, slot) { this.equips.push([item.name, slot, this._toolLock]); this.heldItem = item },
    async dig(b) { this.digs.push([cell(b.position.minus(pos)), this.heldItem?.name, this._toolLock]); holes.add(String(b.position)) },
    async lookAt(p) { this.look = p },
    clearControlStates: noop,
    setControlState(k, on) {
      if (k === 'forward' && on) {
        this.entity.position = this.look.offset(0, -1.62, 0)
        this.steps.push(cell(this.entity.position.minus(pos)))
      }
    },
    pathfinder: { movements: { canDig: true }, setGoal(goal) {
      bot.goals.push(goal)
      if (!goal) return
      if (bot.fail) throw Object.assign(new Error(bot.fail), { stack: bot.fail })
      bot.entity.position = new Vec3(goal.x, goal.y, goal.z)
      queueMicrotask(() => bot.emit('goal_reached', goal))
    } }
  })
  return { bot, pos, ctx, course, items, logs }
}

const scout = ({ bot, ctx }, label = exit, preferredDir = east, run = scoutStep) =>
  run(bot, ctx, { label, key, radius: 14, preferredDir, timeoutMs: 200 })
const choose = ({ bot, ctx, course }, now = Date.now()) =>
  biome.ensureBiomeExitCourse(bot, ctx.state, course, basalt, { now, log: ctx.log })
const recent = () => [Date.now() - 15000, Date.now() - 500]
const idle = ({ bot, ctx }) => assert.deepEqual([bot.goals, ctx.gotoBudget.count, bot.equips, bot.digs, bot.steps, bot.tunnels], [[], 0, [], [], [], 0])

// Collect independent counterexamples without skipping later probes after the first assertion.
async function probes(cases) {
  const failures = []
  for (const [name, run] of Object.entries(cases)) {
    try { await run() } catch (e) {
      if (e.code !== 'ERR_ASSERTION') throw e
      failures.push(name + ' — ' + e.message)
    }
  }
  if (failures.length) assert.fail(failures.join('\n'))
}

// Import an in-memory copy, resolving dependencies relative to the real module.
async function load(name, edit = s => s) {
  const src = source(name), body = edit(src)
  if (name === 'travel') {
    const trace = body.replace('const lock = locked ===', 'bot.routes.push(target); const lock = locked ===')
      .replace('attempted = true;', 'bot.tunnels++; attempted = true;')
    return compile(trace + '\nexport { trimLoadedTarget, scoutGoto, scoutBfsAlt, isOpenCavernExposed, recordMacroStall }')
  }
  return compile(body)
}
function compile(body) {
  const code = body.replace(/from "([^"]+)"/g, (_, dep) => 'from "' +
    (dep.startsWith('.') ? new URL(dep, nether).href : import.meta.resolve(dep)) + '"')
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

function detection(api) {
  for (const [name, bad] of [[basalt, true], ['warped_forest', true], ['soul_sand_valley', true],
    ['nether_wastes', false], ['crimson_forest', false]]) {
    const entry = { name: 'minecraft:' + name }
    assert.equal(api.isNonPiglinBiome(entry.name), bad, 'classification ' + name)
    for (const raw of [entry, name, 47, { id: 47 }]) {
      const { bot } = world(flat, () => raw)
      bot.registry.biomes[47] = entry
      assert.equal(api.detectNetherBiome(bot), name)
    }
  }
  assert.equal(api.isNonPiglinBiome('unknown'), false)
  const fallback = (expected, ...parts) => {
    const grid = parts.flatMap(([n, block]) => Array(n).fill(block))
    const { bot } = world((x, y, z) => grid[(x / 3 + 2) * 25 + (z / 3 + 2) * 5 + y + 2] ?? 'air', () => undefined)
    assert.equal(api.detectNetherBiome(bot), expected, JSON.stringify(parts))
  }
  fallback(basalt, [15, 'basalt'], [15, 'blackstone'], [15, 'magma_block'], [55, 'stone'])
  fallback('unknown', [44, 'basalt'], [56, 'stone'])
  fallback('soul_sand_valley', [17, 'soul_sand'], [18, 'soul_soil'], [65, 'stone'])
  fallback('unknown', [34, 'soul_soil'], [66, 'stone'])
  fallback('warped_forest', [2, 'warped_nylium'], [1, 'warped_stem'], [122, 'stone'])
  fallback('crimson_forest', [1, 'crimson_nylium'], [124, 'stone'])
  fallback('nether_wastes', [60, 'netherrack'], [24, 'blackstone'], [16, 'stone'])
  fallback('unknown', [60, 'netherrack'], [25, 'blackstone'], [15, 'stone'])
  fallback('unknown', [59, 'netherrack'], [41, 'stone'])
  fallback('unknown')
}

function courseChecks() {
  const w = world(), t = 500000, first = { ...choose(w, t) }
  assert.ok(w.course.biomeExitDirLockedUntil >= t + 90000)
  for (let i = 1; i < 90; i++) {
    w.course.slot = i % 2 ? 6 : 2
    w.bot.entity.position = w.pos.offset(i / 10, 0, 0)
    assert.deepEqual(choose(w, t + i * 1000), first)
  }
  assert.equal(w.logs.length, 9)
  for (const msg of w.logs) assert.match(msg, /^\[nether-route\] biome-exit biome=basalt_deltas dir=1,0 /)
  for (const k of ['portalPos', 'macroEscapeOrigin', 'biomeExitOrigin']) {
    const v = world()
    Object.assign(v.course, { biomeExitLastBiome: basalt, biomeExitOrigin: v.pos, [k]: v.pos.offset(12, 0, 0) })
    const { dx, dz } = choose(v)
    assert.ok(Math.hypot(dx * 4 - 12, dz * 4) > 12, k)
  }
  for (const name of ['crimson_forest', 'nether_wastes']) {
    let visible = false
    const v = world(flat, (x, y, z) => visible && z === -32 && !x ? 'minecraft:' + name : basalt)
    assert.deepEqual(choose(v, t), east)
    visible = true
    assert.deepEqual(choose(v, t + 1), north)
    visible = false
    v.course.slot = 2
    assert.deepEqual(choose(v, t + 90000), north)
  }
}

async function transitions() {
  for (const next of ['crimson_forest', 'nether_wastes', undefined]) {
    let region = basalt
    const w = world(flat, () => region)
    assert.match((await barterStep(w.bot, w.ctx)).reason, /^exiting_basalt_deltas_for_piglin\b/)
    assert.ok(w.course.biomeExitDir)
    region = next
    const result = await barterStep(w.bot, w.ctx)
    assert.equal(w.course.biomeExitDir, null)
    assert.equal(result.phase, 'piglin', JSON.stringify(result))
    assert.equal(result.status, 'acted')
  }
  for (const edge of [false, true]) {
    const { bot, ctx, logs } = world(flat, x => edge && x >= 2 ? 'nether_wastes' : basalt)
    bot.entities.p = { id: 21, name: 'piglin', health: 16, isValid: true, position: bot.entity.position.offset(2, 0, 0) }
    const result = await barterStep(bot, ctx)
    assert.equal(result.milestone, 'BARTER_OFFER')
    assert.deepEqual(bot.offers, [[87, null, 1]])
    assert.equal(ctx.state._plannerBarter.piglinId, 21)
    assert.deepEqual([logs, bot.goals], [[], []])
  }
}

function edgeWorld(kind, all = false) {
  const edge = (x, z) => all ? Math.hypot(x, z) > 1 : x >= 14
  const w = world((x, y, z) => edge(x, z) && (kind === 'feet' && y === 0 || kind === 'floor' && y === -1) ? null : flat(x, y))
  if (kind === 'column') w.bot.world.getColumnAt = p => edge(p.x - w.pos.x, p.z - w.pos.z) ? null : {}
  return w
}
async function unloaded(api) {
  for (const kind of ['feet', 'floor', 'column']) {
    const w = edgeWorld(kind), { bot, pos, ctx } = w, raw = pos.offset(14, 0, 0)
    assert.equal(biome.isChunkLoadedAt(bot, raw.x, raw.y - Number(kind === 'floor'), raw.z), false)
    const result = await api.scoutGoto(bot, ctx, raw, 200)
    assert.equal(result.message, 'unloaded target')
    idle(w)
    assert.deepEqual(bot.routes.pop(), raw)
    const q = api.trimLoadedTarget(bot, pos, raw)
    assert.ok(q && q.x < raw.x && q.x > pos.x && q.z === pos.z)
    await scout(w, exit, east, api.scoutStep)
    assert.ok(bot.goals.some(Boolean))
    for (const p of [...bot.routes, ...bot.goals.filter(Boolean)]) assert.ok(p.x < raw.x)
    const shut = edgeWorld(kind, true)
    await scout(shut, 'piglin', east, api.scoutStep)
    idle(shut)
    assert.deepEqual(shut.bot.routes, [])
  }
}
function farthest(api) {
  const ranges = ['feet', 'floor', 'column'].map(kind => {
    const { bot, pos } = edgeWorld(kind)
    const p = api.trimLoadedTarget(bot, pos, pos.offset(14, 0, 0))
    return p.x - pos.x
  })
  assert.deepEqual(ranges, [13,13,13], 'last dry block at r=13 (feet, floor, column)')
}
async function bfsBorder(api) {
  // The straight route is blocked. The longest BFS detour crosses the northern chunk seam.
  const w = world((x,y,z) => x >= 8 && x <= 11 && z >= 0 && y >= 0 ? 'basalt' : flat(x,y))
  w.bot.world.getColumnAt = p => p.z < w.pos.z ? null : {}
  const real = Date.now, t = real()
  try { Date.now = () => t; await scout(w, exit, east, api.scoutStep) } finally { Date.now = real }
  const missing = p => p && !w.bot.world.getColumnAt(p)
  assert.ok(!w.bot.goals.some(missing))
  if (!w.bot.goals.some(Boolean)) assert.equal(w.ctx.gotoBudget.count, 0)
  assert.deepEqual(w.bot.routes.filter(missing), [], 'BFS sent unloaded alternative to scoutGoto')
}
async function timeoutBans(api, label, failure) {
  const w = world(), { bot, course, pos, ctx } = w, now = Date.now(), real = Date.now
  bot.fail = failure
  try {
    let time = now
    Date.now = () => time
    const run = () => scout(w, label, east, api.scoutStep)
    const result = await run()
    assert.match(result.message, new RegExp(failure))
    const [x, y, z] = cell(bot.routes[0]), slot = (Math.round(Math.atan2(z + .5 - pos.z, x + .5 - pos.x) * 4 / Math.PI) + 8) % 8
    const bans = {}
    for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) for (const k of [-1, 0, 1]) bans[[x+i, y+j, z+k]] = now + 120000
    assert.deepEqual(course.timeoutCellBans, bans, 'timeout cube')
    assert.equal(course.scoutBearingBans[slot], now + 90000)
    assert.deepEqual(course.pfTimeoutStreak, [now])
    assert.equal(course.macroStall?.fails, 1)
    assert.equal(bot.goals.filter(Boolean).length, 1)
    const cells = [{ x, y, z }, { x: x - 1, y, z }]
    const alt = map => api.scoutBfsAlt(cells, bot, pos, slot, false, null, false, map)
    assert.ok(alt(null))
    assert.equal(alt(bans), null)
    // Inside the BFS radius the main candidate is reachable. No slot ban can mask a cell-ban regression.
    const short = world()
    short.course.timeoutCellBans = bans
    const radius = x - pos.x + 1
    assert.ok(api.scoutBfsAlt(cells, short.bot, pos, slot, false))
    await api.scoutStep(short.bot, short.ctx, { label, key, radius, preferredDir: east, timeoutMs: 200 })
    assert.ok(short.bot.routes.length && short.bot.routes.every(p => !bans[cell(p)]))
    time++
    await run()
    assert.equal(bot.routes.length, 2)
    assert.ok(!bans[cell(bot.routes[1])])
    assert.equal(course.macroStall.fails, 2)
    assert.deepEqual(course.pfTimeoutStreak, [now, time])
    time = now + 91000
    course.slot = course.ring = ctx.gotoBudget.count = 0
    await run()
    assert.ok(!bans[cell(bot.routes[2])])
    assert.equal(course.scoutBearingBans[slot], time + 180000)
    time = now + 120000
    assert.ok(alt(bans))
  } finally { Date.now = real }
}
async function carve(api, label = exit, macro = false) {
  const w = world(rock), { bot, pos, course, ctx } = w
  assert.ok(!api.isOpenCavernExposed(bot, pos))
  if (macro) {
    for (let i = 0; i < 4; i++) api.recordMacroStall(course, pos, label, Date.now())
    assert.equal(course.macroStall.fails, 4)
  } else course.pfTimeoutStreak = recent()
  bot.entities.c = { name: 'magma_cube', position: pos.offset(1,0,0), health: 0, isValid: true }
  const r = await scout(w, label, north, api.scoutStep)
  assert.equal(r.reason, 'direct-carve', 'carve intercept')
  assert.deepEqual([bot.goals, ctx.gotoBudget.count, bot.tunnels, course.pfTimeoutStreak], [[], 0, 0, []])
  assert.deepEqual(bot.equips, [[stone, 'hand', true]])
  assert.deepEqual(bot.digs, [0,1].map(y => [[0,y,-1], stone, true]))
  assert.deepEqual(bot.steps, [[0,0,-1]])
  assert.ok(!bot._toolLock)
}
async function combat(api) {
  for (const label of [exit, 'piglin']) {
    const stale = world()
    const fresh = Date.now() - 10
    stale.course.pfTimeoutStreak = [Date.now() - 30001, fresh]
    stale.ctx.gotoBudget.max = 0
    assert.notEqual((await scout(stale, label)).reason, 'direct-carve')
    assert.deepEqual(stale.course.pfTimeoutStreak, [fresh])
    idle(stale)
    for (const [hp, reach] of [[20,6.5],[15,8.5],[20,0]]) {
      const w = world(rock)
      w.bot.health = hp
      if (reach) w.bot.entities.c = { name: 'magma_cube', position: w.pos.offset(reach,0,0), health: 1, isValid: true }
      else w.bot._combatReflex = { _blocking: true }
      w.course.pfTimeoutStreak = recent()
      assert.equal((await scout(w, label, east, api.scoutStep)).reason, 'combat-yield')
      idle(w)
    }
  }
}

const direct = w => directCarveStep(w.bot, w.ctx.state, w.course, { preferredDir: east, mode: 'biome', log: w.ctx.log, stepWait: 0 })
function wall(hazard, alternate = false) {
  return world((x,y,z) => {
    if (hazard === 'bridge' && x === 1 && Math.abs(z) === 1) return 'air'
    if (x === 2 && !z && hazard !== 'bridge') return hazard === 'lava' && !y ? 'lava' : 'air'
    if (x === 1 && !z && (y === 0 || y === 1)) return 'basalt'
    if (alternate && z === -1 && !x && (y === 0 || y === 1)) return 'basalt'
    return flat(x,y)
  })
}
async function deadEnd(hazard) {
  const w = wall(hazard), { course } = w
  Object.assign(course, { biomeExitDir: east, biomeExitDirLockedUntil: Date.now() + 90000, pfTimeoutStreak: recent() })
  assert.equal((await direct(w)).reason, 'direct-carve-no-safe-dir')
  idle(w)
  const t = Date.now()
  await scout(w)
  const until = course.biomeExitBannedDirs?.get('1,0')
  assert.ok(until >= t + 180000 && until <= Date.now() + 180000)
  const dir = choose(w)
  assert.ok(dir && (dir.dx !== 1 || dir.dz !== 0))
  assert.deepEqual([w.bot.digs, w.bot.steps], [[], []])
}
async function safety() {
  const stopped = async w => {
    assert.equal((await direct(w)).acted, false)
    idle(w)
  }
  for (const [a,b,c] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
    await stopped(world((x,y,z) => x === 1+a && y === b && z === c ? 'lava' : x === 1 && !z && !y ? 'basalt' : flat(x,y)))
  }
  const down = h => world((x,y,z) => x === 1 && !z && y === -1 ? 'basalt' : x >= 2 && !z && y === -1 ? 'air' : flat(x,y), undefined, h)
  const up = h => world((x,y,z) => x === 1 && !z && !y ? 'obsidian' : y === 1 && x === 1 && !z ? 'basalt' :
    (x >= 2 || x === 1 && z) && !y ? 'stone' : flat(x,y), undefined, h)
  assert.equal((await direct(down(48))).dir?.dy, -1)
  await stopped(down(47))
  assert.equal((await direct(up(65))).dir?.dy, 1)
  await stopped(up(73))
  for (const h of [72,73]) {
    const w = up(h)
    const r = await directCarveStep(w.bot, w.ctx.state, w.course, { preferredDir: east, mode: 'biome',
      target: w.pos.offset(3, 2, 0), stepWait: 0, log: w.ctx.log })
    if (h === 72) assert.equal(r.dir?.dy, 1)
    else { assert.equal(r.acted, false); idle(w) }
  }
  const bare = world(rock)
  bare.items.splice(1,1)
  assert.equal((await direct(bare)).reason, 'direct-carve-no-pick')
  idle(bare)
}

async function bounds(api) {
  const w = world(), { pos, bot, course, ctx } = w
  const t = Date.now()
  for (const dx of [-1,0,1]) for (const dz of [-1,0,1]) if (dx || dz) biome.banBiomeExitDir(course, { dx, dz }, t)
  assert.equal(course.biomeExitBannedDirs.size, 8)
  const dir = choose(w, t + 1)
  assert.ok(dir == null || !course.biomeExitBannedDirs.has([dir.dx,dir.dz].join()))
  assert.ok((await scout(w, exit, dir)).status)
  assert.ok(choose(w, t + 180000))
  for (let i = 0; i < 3; i++) await api.scoutGoto(bot, ctx, pos.offset(32 + i * 10,0,0), 200)
  assert.equal(ctx.gotoBudget.count, 2)
  assert.equal(bot.goals.filter(Boolean).length, 2)
  const real = Date.now
  try {
    let n = 0
    Date.now = () => t + n++
    const bfs = scoutDryBfs(bot, pos, null)
    assert.ok(n >= 41 && n <= 45 && bfs.cells.length < 256 && !bfs.exhausted)
  } finally { Date.now = real }
}

async function mutations(t) {
  for (const [file, text, replacement, check, message] of [
    ['biome-exit', 'NON_PIGLIN_BIOMES.has(normalizeName(name))', 'false', detection, 'classification basalt_deltas'],
    ['travel', 'banTimeoutCell(course, target, Date.now())', 'void 0', api => timeoutBans(api, 'piglin', 'no path'), 'timeout cube'],
    ['travel', 'if (raceLabel && (racePf >= 2', 'if (label !== "biome-exit" && raceLabel && (racePf >= 2', carve, 'carve intercept']
  ]) {
    await check(await load(file))
    const mutant = await load(file, src => {
      assert.equal(src.split(text).length, 2)
      return src.replace(text, replacement)
    })
    await assert.rejects(async () => check(mutant), { code: 'ERR_ASSERTION', message: new RegExp(message) })
    t.diagnostic(message + ' baseline PASS → mutant FAIL')
  }
}

function pins() {
  const git = (...args) => {
    const offset = args[0] === '--numstat' ? 1 : 0
    assert.ok(['0f5b110','875ed33'].includes(args[offset]) && args[offset+1] === '7cd0a45')
    return execFileSync('git', ['diff', ...args], { cwd: new URL('../../', import.meta.url), encoding: 'utf8', stdio: ['ignore','pipe','inherit'] })
  }
  const stats = git('--numstat', '0f5b110', '7cd0a45', '--', 'agent/src/').trim().split('\n').map(s => s.split('\t'))
  assert.deepEqual(stats.map(row => row[2]), ['barter','biome-exit','direct-carve','travel'].map(s => 'agent/src/stages/nether/' + s + '.js'))
  assert.equal(stats[3][0] - stats[3][1], 0)
  const frozen = ['progression','selftest','insurance'].map(n => ':(glob)agent/src/**/' + n + '.js')
  assert.equal(git('0f5b110', '7cd0a45', '--', 'agent/test/', ...frozen), '')
  assert.equal(git('875ed33', '7cd0a45', '--', ...frozen), '')
  const diff = git('0f5b110', '7cd0a45')
  assert.doesNotMatch(diff.replace(/\s+/g,''), /(?:7,52,-60|1,51,-72|6,52,-62|4,54,-67)\b/)
}
function dag() {
  const graph = new Map(), sizes = {}
  for (const name of readdirSync(nether).filter(f => f.endsWith('.js'))) {
    const src = read(new URL(name, nether))
    sizes[name] = src.split('\n').length - 1
    const deps = [...src.matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/g)].map(m => m[1])
    graph.set(name, deps.filter(s => s.startsWith('./')).map(s => s.slice(2)))
    if (['biome-exit.js','direct-carve.js'].includes(name)) {
      assert.doesNotMatch(src, /\b(?:pathfinder|goals|scoutGoto)\b/)
      const pure = ['vec3','../../planner/snapshot.js']
      assert.deepEqual(deps, name === 'biome-exit.js' ? pure : [...pure,'./tunnel-recovery.js','./gold-route.js','../../core/equip.js'])
    }
  }
  const done = new Set(), cycles = []
  function visit(name, path) {
    if (path.includes(name)) { cycles.push([...path, name]); return }
    if (done.has(name)) return
    for (const d of graph.get(name) || []) visit(d, [...path, name])
    done.add(name)
  }
  for (const name of graph.keys()) visit(name, [])
  assert.deepEqual(cycles, [])
  assert.ok(sizes['biome-exit.js'] <= 160 && sizes['direct-carve.js'] <= 180)
  for (const [file,n] of Object.entries({ travel:496, 'cavern-escape':196, 'gold-route':199, 'gold-scan':145, 'tunnel-recovery':134, 'tunnel-escape':319 })) {
    assert.equal(sizes[file + '.js'], n, file)
  }
  assert.equal(sizes['nether-survival.js'] ?? read(new URL('../../nether-survival.js', nether)).split('\n').length - 1, 348)
}
async function audit() {
  pins()
  dag()
  const { CombatReflex } = await import('../src/combat-reflex.js')
  const methods = Object.getOwnPropertyNames(CombatReflex.prototype)
  assert.equal(methods.length, 165)
  assert.equal(createHash('sha256').update(JSON.stringify(methods)).digest('hex'), 'c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea')
  const self = read(new URL(import.meta.url))
  assert.ok(self.endsWith('\n') && self.split('\n').length <= 501)
  assert.doesNotMatch(self, /[ \t]+$|\n\n$|setTimeout\s*\(|HE[A]D|server\/speedrun[1]|git diff [\da-f]+\s*--/m)
}

describe('m2s-13 cross-model adversarial QA', () => {
  const warnings = [], listen = w => warnings.push(w.message)
  let api
  before(async () => { process.on('warning', listen); api = await load('travel') })
  after(() => { process.removeListener('warning', listen); assert.deepEqual(warnings, []) })
  it('[QA-1] biome, course, barter', () => probes({
    detection: () => detection(biome), courseChecks, transitions,
    portal: async () => {
      const w = world()
      w.ctx.state.portalPos = w.pos.offset(20,0,0)
      await barterStep(w.bot, w.ctx)
      assert.ok(w.course.biomeExitDir.dx <= 0, 'first lock heads back to state.portalPos')
    },
    radius: () => {
      const w = world(flat, (x,y,z) => x === 24 && z === 24 ? 'nether_wastes' : !x && z === -32 ? 'crimson_forest' : basalt)
      assert.deepEqual(choose(w), north)
    },
    visible: () => {
      const w = world(flat, (x,y,z) => x === 4 && !z || !x && z === -16 ? 'nether_wastes' : basalt)
      biome.banBiomeExitDir(w.course, east)
      assert.deepEqual(choose(w), north)
    }
  }))
  it('[QA-2] loaded targets, timeout cube, escalation, combat', async () => {
    const cases = { bfsBorder: () => bfsBorder(api), unloaded: () => unloaded(api), farthest: () => farthest(api), combat: () => combat(api) }
    for (const label of [exit, 'piglin']) {
      for (const fail of ['pathfinder timeout','no path']) cases[label + ' ' + fail] = () => timeoutBans(api, label, fail)
      for (const macro of [false,true]) cases[label + (macro ? ' stall' : ' timeouts')] = () => carve(api, label, macro)
    }
    await probes(cases)
  })
  it('[QA-3] dead ends, carve safety, deadlines', () => probes({
    lava: () => deadEnd('lava'), cliff: () => deadEnd('cliff'), bridge: () => deadEnd('bridge'),
    safety, bounds: () => bounds(api),
    lavaAhead: () => {
      const w = world((x,y,z) => x === 2 && !z && !y ? 'lava' : flat(x,y), (x,y,z) => x === 8 && !z ? 'crimson_forest' : basalt)
      const now = Date.now()
      Object.assign(w.course, { biomeExitDir: east, biomeExitDirLockedUntil: now + 90000 })
      const picked = choose(w, now)
      assert.deepEqual([w.course.biomeExitBannedDirs.get('1,0'), picked?.dx === 1 && picked?.dz === 0], [now + 180000, false])
    },
    detour: async () => {
      const w = wall('bridge', true), t = Date.now()
      Object.assign(w.course, { biomeExitDir: east, biomeExitDirLockedUntil: Date.now() + 90000, pfTimeoutStreak: recent() })
      await barterStep(w.bot, w.ctx)
      assert.deepEqual(w.bot.steps, [[0,0,-1]])
      assert.ok(w.bot.digs.length && w.bot.digs.every(([[x]]) => !x))
      const until = w.course.biomeExitBannedDirs.get('1,0')
      assert.ok(until >= t + 180000 && until <= Date.now() + 180000, 'unsafe bridge left locked after side carve')
      assert.notDeepEqual(choose(w), east)
    }
  }))
  it('[QA-4] three independent mutation controls', mutations)
  it('[QA-5] pinned scope, sizes, DAG, prototype, hygiene', audit)
})
