import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Vec3 } from 'vec3'
import { ensureBiomeExitCourse, resetBiomeExitCourse, dirSafe, logBiomeExit } from '../src/stages/nether/biome-exit.js'

const nether = new URL('../src/stages/nether/', import.meta.url)
const read = file => readFileSync(new URL(file, nether), 'utf8')
const source = read('travel.js')
const west = { dx: -1, dz: 0 }, nw = { dx: -1, dz: -1 }, biome = 'basalt_deltas'
const start = new Vec3(0.5, 64, 0.5)
const T = 1_800_000_000_000
let now = T

// Keep real imports (including actions.goto), exposing private predicates only in memory.
async function loadTravel(code = source) {
  const body = code.replace(/from "([^"]+)"/g, (_, id) =>
    `from "${id.startsWith('.') ? new URL(id, nether) : import.meta.resolve(id)}"`)
  const probes = 'export { biomeSlotForward, biomeMarchTick, biomeBfsAlt, trimLoadedTarget, isOpenCavernExposed, macroStallFails, directCarveStep }'
  return import('data:text/javascript;base64,' + Buffer.from(body + '\n' + probes).toString('base64'))
}
let live
const wall = (x, z) => x < 0
const bypass = (x, z) => x < 0 && !(z === -1 && x >= -9)
const flat = () => false
const cell = p => `${Math.floor(p.x / 2)},${Math.floor(p.z / 2)}`
const project = (p, dir) => ((p.x - start.x) * dir.dx + (p.z - start.z) * dir.dz) / Math.hypot(dir.dx, dir.dz)

function world(solid = wall, dir = west) {
  const c = { slot: 0, ring: 0, biomeExitOrigin: start.clone(), biomeExitDir: dir,
    biomeExitLastBiome: biome, biomeExitDirLockedUntil: now + 90_000, _biomeExitMode: 'walk' }
  const goals = [], tools = [], digs = [], logs = [], steps = [], removed = new Set()
  const ctx = { state: { _plannerPiglinScout: c }, gotoBudget: { count: 0 }, log: msg => logs.push(msg) }
  const bot = new EventEmitter()
  const f = { bot, c, ctx, goals, tools, digs, logs, steps, rock: 'blackstone', pick: true, roof: true, goalCalls: 0 }
  const pick = name => ({ name, count: 1, durabilityUsed: 7, maxDurability: 131 })
  Object.assign(bot, {
    entity: { position: start.clone(), yaw: 0, onGround: true }, game: { dimension: 'the_nether' },
    health: 20, entities: {}, world: { getColumnAt: () => ({}) },
    inventory: { items: () => [pick('iron_pickaxe'), ...(f.pick ? [pick('stone_pickaxe')] : [])] },
    blockAt(p) {
      const position = p.floored(), { x, y, z } = position
      const name = f.override?.(x, y, z) ?? (removed.has(String(position)) ? 'air'
        : y < 64 ? 'soul_soil' : (f.roof && y >= 67) || solid(x, z) ? f.rock : 'air')
      return { position, name, biome: f.biomeAt?.(x, z) ?? biome, boundingBox: /^(air|lava)$/.test(name) ? 'empty' : 'block' }
    },
    equip(item) { tools.push([item.name, bot._toolLock]); bot.heldItem = item },
    dig(b) { digs.push([bot.heldItem?.name, bot._toolLock, b.name]); removed.add(String(b.position)) },
    lookAt(p) { f.aim = p },
    setControlState(key, value) {
      if (key !== 'forward' || !value) return
      const p = new Vec3(f.aim.x, Math.round(f.aim.y - 1.62), f.aim.z)
      steps.push(p); bot.entity.position = p
    },
    clearControlStates() {},
    pathfinder: { movements: { canDig: true }, setGoal(goal) {
      f.goalCalls++
      bot.pathfinder.goal = goal
      if (!goal) return
      goals.push(goal)
      queueMicrotask(() => {
        bot.entity.position = f.land ?? new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)
        bot.emit('goal_reached', goal)
      })
    } },
  })
  return f
}
function scout(f, api = live, label = 'biome-exit') {
  return api.scoutStep(f.bot, f.ctx, { key: '_plannerPiglinScout', label, radius: label === 'piglin' ? 8 : 14, timeoutMs: 200,
    preferredDir: label === 'biome-exit' ? f.c.biomeExitDir : null })
}
function ensure(f) {
  return ensureBiomeExitCourse(f.bot, f.ctx.state, f.c, biome, { ctx: f.ctx, now })
}
function resetCheck(c) {
  assert.deepEqual([c.biomeMarchBestProj, c.biomeMarchNoProgressTicks, c.biomeMarchCarveStalls,
    c.biomeMarchStuckAtProgress, c.biomeMarchRecentCells, c._biomeMarchAt, c._biomeMarchLastOk],
  [null, 0, 0, 0, [], 0, undefined])
}
function history(c, extra = {}) {
  Object.assign(c, { biomeMarchBestProj: 0, biomeMarchNoProgressTicks: 0, biomeMarchCarveStalls: 0,
    biomeMarchStuckAtProgress: 0, _biomeMarchAt: now - 1, ...extra })
}
// Report independent failures together, including on a rejected revision.
async function cases(entries) {
  const failures = []
  for (const [name, run] of Object.entries(entries)) {
    now = T
    try { await run() } catch (e) { failures.push(`${name} — ${e.message.slice(0, 500)}`) }
  }
  if (failures.length) assert.fail(failures.join('\n'))
}

async function bearings(api) {
  // A lateral ray snaps to a dry pocket two blocks west. Projection alone cannot reject that slot.
  const side = world((x, z) => z <= -9 ? x !== -2 : x < 0)
  const r = await scout(side, api)
  assert.equal(side.goals.length, 0, 'QA-1a lateral slot selected')
  assert.equal(r.reason, 'direct-carve')
  for (const dir of [west, nw]) {
    const f = world((x, z) => x * dir.dx + z * dir.dz > 0, dir)
    const result = await scout(f, api)
    assert.ok(f.goals.every(g => project(g, dir) >= 1.5))
    assert.equal(f.goals.length, 0)
    assert.equal(result.reason, 'direct-carve')
    assert.ok(f.steps.length && f.steps.every(p => project(p, dir) > 0))
    for (let i = 0; i < 8; i++) {
      const dot = Math.round(Math.cos(i * Math.PI / 4)) * dir.dx + Math.round(Math.sin(i * Math.PI / 4)) * dir.dz
      assert.equal(api.biomeSlotForward(i, dir), dot > 0, 'QA-1a slot ' + i)
    }
  }
}
async function trimmed() {
  const f = world(x => x < -1), me = f.bot.entity.position = new Vec3(0, 64, 0.9)
  f.bot.world.getColumnAt = p => p.x >= -1 ? {} : null
  const base = live.trimLoadedTarget(f.bot, me, new Vec3(-10, 64, -9))
  assert.ok(base && me.x - base.x < 1.5)
  const near = live.nearestSafePassableCell(f.bot, base)
  assert.equal(me.x - near.x, 0.5)
  const result = await scout(f)
  assert.equal(f.goals.length + f.ctx.gotoBudget.count, 0)
  assert.match(result.reason, /^(direct-carve|biome-exit-dir-ban)$/)
}
function progress() {
  const f = world(flat), { c } = f
  const tick = x => live.biomeMarchTick(c, start.offset(-x, 0, 0), west, now++)
  c.stuck = 3
  tick(8)
  assert.deepEqual([c.biomeMarchBestProj, c.biomeMarchNoProgressTicks, c.biomeMarchStuckAtProgress], [8, 0, 3])
  tick(9.49); tick(7)
  assert.deepEqual([c.biomeMarchBestProj, c.biomeMarchNoProgressTicks], [8, 2])
  c.stuck = 5; c.biomeMarchCarveStalls = 3
  tick(9.5)
  assert.deepEqual([c.biomeMarchBestProj, c.biomeMarchNoProgressTicks, c.biomeMarchCarveStalls, c.biomeMarchStuckAtProgress], [9.5, 0, 0, 5])
  for (const change of [true, false]) {
    tick(8); c.biomeMarchCarveStalls = 2; c._biomeMarchLastOk = true
    if (change) {
      f.biomeAt = x => x >= 4 ? 'nether_wastes' : biome
      assert.deepEqual(ensure(f), { dx: 1, dz: 0 })
    } else resetBiomeExitCourse(c)
    resetCheck(c)
  }
  const g = world()
  g.c.biomeMarchNoProgressTicks = 2
  for (const dt of [0, 9999, 10000]) logBiomeExit(g.ctx, g.c, biome, nw, start.offset(-3, 0, -4), T + dt)
  assert.deepEqual(g.logs, Array(2).fill('[nether-route] biome-exit biome=basalt_deltas dir=-1,-1 dist=5 proj=5 noProg=2 mode=walk'))
}
function newOrigin() {
  const f = world(flat), { c } = f
  f.bot.entity.position = start.offset(-8, 0, 0)
  live.biomeMarchTick(c, f.bot.entity.position, west, now++)
  f.biomeAt = () => 'warped_forest'
  assert.deepEqual(ensureBiomeExitCourse(f.bot, f.ctx.state, c, 'warped_forest', { ctx: f.ctx, now }), west)
  assert.equal(c.biomeExitOrigin.x, f.bot.entity.position.x)
  live.biomeMarchTick(c, f.bot.entity.position, west, now++)
  live.biomeMarchTick(c, f.bot.entity.position.offset(-2, 0, 0), west, now++)
  assert.deepEqual([c.biomeMarchBestProj, c.biomeMarchNoProgressTicks], [2, 0], 'new biome origin, same locked direction')
}

async function walk(api, f = world(bypass)) {
  ensure(f)
  const result = await scout(f, api)
  assert.equal(f.goals.length, 1, 'QA-2a bypass ' + result.reason)
  assert.equal(f.goals[0].z, -1)
  assert.ok(project(f.goals[0], west) >= 1.5)
  assert.equal(f.c._biomeMarchLastOk, true, JSON.stringify(result))
  assert.equal(f.digs.length, 0)
  assert.ok(f.logs.some(s => s.endsWith('mode=walk')))
}
function guards() {
  const f = world(bypass), p = { x: -7, y: 64, z: -1 }
  const alt = () => live.biomeBfsAlt([p], f.bot, start, 4, west, f.c, now)
  assert.equal(alt()?.x, -6.5)
  f.bot.world.getColumnAt = q => q.x === p.x ? null : {}
  assert.equal(alt(), null)
  assert.ok(!live.scoutDryBfs(f.bot, start, p).cells.some(q => q.x <= p.x))
  f.bot.world.getColumnAt = () => ({})
  for (const name of ['timeoutCellBans', 'zeroMoveBans']) {
    f.c[name] = { '-7,64,-1': now + 1 }
    assert.equal(alt(), null); now++; assert.ok(alt())
  }
  f.c.biomeMarchRecentCells = [{ k: cell(p), at: now - 90_000 }]
  assert.equal(alt(), null); now++; assert.ok(alt())
  for (const danger of ['lava', 'air', 'bridge']) {
    f.override = (x, y, z) => x <= -3 && y <= 65 && (danger === 'bridge' ? z !== -1 : z === -1) ? (danger === 'lava' ? 'lava' : 'air') : null
    assert.equal(alt(), null, danger)
  }
}
function deadline() {
  const f = world(flat)
  f.override = () => { now++ }
  const bfs = live.scoutDryBfs(f.bot, start, new Vec3(-30, 64, 0))
  assert.deepEqual([now - T, bfs.reached, bfs.exhausted], [40, false, false])
}
function altDeadline() {
  const f = world(flat), { cells } = live.scoutDryBfs(f.bot, start, null)
  let reads = 0
  f.override = () => { now = T + Math.floor(++reads / 50) } // Simulate 20 microseconds per block.
  live.biomeBfsAlt(cells, f.bot, start, 4, west, f.c, now)
  assert.ok(now - T <= 40, `biomeBfsAlt cost ${now - T} ms after the flood fill`)
}
function adjacentHazard(danger) {
  const f = world(bypass), p = { x: -7, y: 64, z: -1 }
  f.override = (x, y, z) => x === p.x && z === -2 && y <= 65 ? danger : null
  assert.ok(live.scoutDryBfs(f.bot, start, p).reached)
  assert.equal(live.biomeBfsAlt([p], f.bot, start, 4, west, f.c, now), null, 'unsafe edge next to ' + danger)
}
async function sealed() {
  const f = world(x => x === -1)
  const bfs = live.scoutDryBfs(f.bot, start, null)
  assert.ok(bfs.cells.every(p => p.x >= 0))
  assert.ok(bfs.cells.some(p => p.x >= 9))
  await carve(f)
}
async function earlyBan() {
  const f = world(bypass)
  history(f.c, { biomeMarchBestProj: 5, biomeMarchNoProgressTicks: 1 })
  for (let i = 0; i < 3; i++, now += 1000) {
    assert.equal((await scout(f)).reason, 'direct-carve')
    assert.deepEqual(f.bot.entity.position, start.offset(-i - 1, 0, 0))
    assert.ok(dirSafe(f.bot, f.bot.entity.position, west))
  }
  assert.equal(f.steps.length, 3)
  assert.ok(!f.c.biomeExitBannedDirs?.has('-1,0'), 'ban after only 4 stagnant ticks and 3 carves')
  assert.equal(f.c.biomeMarchNoProgressTicks, 4)
}
async function diagonalStuck() {
  const f = world((x, z) => x + z < 0, nw)
  history(f.c, { stuck: 3, biomeMarchStuckAtProgress: 1 })
  assert.ok(dirSafe(f.bot, start, nw))
  await carve(f)
  assert.ok(project(f.bot.entity.position, nw) > 0 && dirSafe(f.bot, f.bot.entity.position, nw))
  assert.ok(!f.c.biomeExitBannedDirs?.has('-1,-1'),
    `safe diagonal banned for ${f.c.biomeExitBannedDirs?.get('-1,-1') - now} ms after first forward carve`)
}
async function carve(f, api = live) {
  assert.ok(!api.isOpenCavernExposed(f.bot, start))
  const r = await scout(f, api)
  assert.equal(f.goalCalls + f.ctx.gotoBudget.count, 0,
    `expected direct carve, setGoal=${f.goalCalls}, budget=${f.ctx.gotoBudget.count}, x=${f.goals[0]?.x}`)
  assert.equal(r.reason, 'direct-carve', JSON.stringify(r))
  assert.ok(f.tools.length && f.digs.length)
  assert.ok(f.digs.every(([, , block]) => block === f.rock))
  for (const [name, locked] of [...f.tools, ...f.digs]) assert.deepEqual([name, locked], ['stone_pickaxe', true])
  assert.ok(!f.bot._toolLock)
  assert.ok(f.logs.some(s => /biome-exit .*mode=carve$/.test(s)))
  assert.ok(!f.c.biomeExitBannedDirs?.has('-1,0'))
}
async function oscillation(age, ok) {
  const f = world(bypass)
  now = T - age
  f.land = start.offset(-6, 0, -1)
  await scout(f)
  assert.equal(f.c._biomeMarchLastOk, true)
  now = T - 1; f.land = null
  f.ctx.gotoBudget.count = ok ? 0 : 2
  await scout(f)
  assert.equal(f.c._biomeMarchLastOk, ok)
  assert.deepEqual(f.c.biomeMarchRecentCells.map(e => e.k), [cell(start), '-3,-1'])
  // A knockback returns the bot to A before the next observation.
  now = T; f.bot.entity.position = start.clone()
  f.ctx.gotoBudget.count = f.goals.length = f.goalCalls = 0
  return age <= 90_000 && ok ? carve(f) : walk(live, f)
}
async function combat() {
  for (const mode of ['cube', 'blocking', 'dead']) {
    const f = world()
    if (mode === 'blocking') f.bot._combatReflex = { _blocking: true }
    else f.bot.entities[1] = { name: 'magma_cube', position: start.offset(6.5, 0, 0), health: mode === 'dead' ? 0 : 4, isValid: true }
    if (mode === 'dead') { await carve(f); continue }
    const dc = await live.directCarveStep(f.bot, f.ctx.state, f.c, { preferredDir: west, mode: 'biome' })
    assert.deepEqual([dc.acted, dc.reason], [false, 'combat-yield'])
    const r = await scout(f)
    assert.equal(r.reason, 'combat-yield')
    assert.equal(r.status, 'blocked')
    assert.equal(f.tools.length + f.digs.length + f.steps.length + f.goalCalls + f.ctx.gotoBudget.count, 0)
    assert.ok(!f.c.tunnelActive && !f.logs.some(s => s.includes('tunnel')))
  }
}

async function rotate(api, reason) {
  const f = world(), { c } = f
  history(c, { biomeMarchStuckAtProgress: 1, biomeMarchCarveStalls: ['stalls', 'timeouts'].includes(reason) ? 3 : 1,
    biomeMarchNoProgressTicks: reason === 'ticks' ? 5 : 1, biomeMarchRecentCells: [{ k: '3,0', at: now - 1 }] })
  if (reason === 'bedrock') f.rock = 'bedrock'
  if (reason === 'timeouts') c.pfTimeoutStreak = [now - 1000, now - 500]
  if (reason === 'lava') f.override = (x, y) => x === -2 && y >= 64 ? 'lava' : null
  if (reason === 'no pick' || reason === 'all') f.pick = false
  if (reason === 'all') {
    c.biomeExitBannedDirs = new Map()
    for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
      if ((x || z) && !(x === -1 && z === 0)) c.biomeExitBannedDirs.set(`${x},${z}`, now + 90_000)
    }
  }
  const r = await scout(f, api)
  assert.equal(c.biomeExitBannedDirs?.get('-1,0'), now + 180_000, 'QA-3a direction ban')
  resetCheck(c)
  if (reason === 'all') {
    assert.equal(c.biomeExitBannedDirs.size, 8)
    assert.equal(ensure(f), null); assert.equal(c.biomeExitDir, null)
  } else {
    assert.notDeepEqual(c.biomeExitDir, west)
    assert.ok(c.biomeExitDir && dirSafe(f.bot, f.bot.entity.position, c.biomeExitDir))
  }
  assert.equal(f.goals.length + f.ctx.gotoBudget.count, 0)
  assert.ok(f.tools.every(([name]) => name === 'stone_pickaxe'))
  if (['stalls', 'ticks', 'timeouts'].includes(reason)) assert.equal(r.reason, 'direct-carve')
  else assert.equal(f.steps.length + f.digs.length, 0)
}
async function exposed() {
  const f = world(flat), { c } = f
  f.roof = false
  f.override = (x, y, z) => y < 64 && (Math.abs(z) > 1 || x > 1 || x < -5) ? 'air' : null
  assert.ok(dirSafe(f.bot, start, west))
  assert.ok(live.isOpenCavernExposed(f.bot, start), 'exposure fixture')
  f.ctx.gotoBudget.max = 0 // Other actions spent this tick's pathfinding budget.
  history(c, { biomeMarchNoProgressTicks: 1, stuck: 2 })
  for (let i = 0; i < 8 && c.biomeExitDir?.dx === -1; i++, now += 1000) {
    ensure(f)
    f.ctx.gotoBudget.count = 0
    await scout(f)
    if (c.biomeExitBannedDirs?.has('-1,0')) break
  }
  assert.ok(c.biomeExitBannedDirs?.get('-1,0') > now,
    `exposed=1, mode=${c._biomeExitMode}, noProg=${c.biomeMarchNoProgressTicks}, dir=${JSON.stringify(c.biomeExitDir)}`)
}
async function piglin(age, fail = false, adjacent = false) {
  const f = world(flat), { c } = f
  const visit = async (slot, land) => {
    Object.assign(c, { slot, ring: 0, bearing: slot })
    f.ctx.gotoBudget.count = f.fail ? 2 : 0; f.land = land
    const r = await scout(f, live, 'piglin')
    assert.equal(r.status, f.fail ? 'blocked' : 'acted', JSON.stringify(r))
    return f.goals.at(-1)
  }
  const a = await visit(0, start.offset(8, 0, 0))
  assert.equal(c.piglinRecentCells[0].k, cell(a))
  assert.equal(cell(f.bot.entity.position), cell(a))
  now += 1000
  if (adjacent) f.bot.entity.position = start.offset(1, 0, 0)
  else {
    const b = await visit(4, start.clone())
    assert.notEqual(cell(b), cell(a))
  }
  now = T + age; f.fail = fail
  const prior = live.macroStallFails(c, now)
  const target = await visit(0, start.offset(adjacent ? 9 : 8, 0, 0))
  if (fail) { assert.equal(c.piglinRecentCells.length, 2); assert.ok(!c.timeoutCellBans); return }
  if (adjacent) assert.notEqual(a.x, target.x)
  assert.equal(cell(target), cell(a))
  assert.equal(cell(f.bot.entity.position), cell(a))
  const hits = c.piglinRecentCells.filter(e => e.k === cell(a))
  if (age > 60_000) {
    assert.equal(hits.length, 1); assert.equal(Object.keys(c.timeoutCellBans ?? {}).length, 0)
    assert.equal(live.macroStallFails(c, now), prior); return
  }
  assert.equal(hits.length, 2)
  const bans = {}
  for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
    bans[`${target.x + dx},${target.y + dy},${target.z + dz}`] = now + 120_000
  }
  assert.equal(Object.keys(c.timeoutCellBans ?? {}).length, 27, 'piglin duplicate did not ban 27 cells')
  assert.deepEqual(c.timeoutCellBans, bans)
  assert.equal(live.macroStallFails(c, now), prior + 1)
}

async function kill(pattern, replacement, oracle, expected) {
  await oracle(live)
  const changed = source.replace(pattern, replacement)
  assert.notEqual(changed, source, 'missing mutation site')
  const mutant = await loadTravel(changed)
  await assert.rejects(oracle(mutant), e => e.code === 'ERR_ASSERTION' && expected.test(e.message))
}

function pinned() {
  const git = (...args) => execFileSync('git', args, { cwd: new URL('../../', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const stats = git('diff', '--numstat', 'd1b55f9', 'fe4689e', '--', 'agent/src/')
  const paths = stats.trim().split('\n').map(s => s.split('\t')[2])
  assert.deepEqual(paths, ['agent/src/stages/nether/biome-exit.js', 'agent/src/stages/nether/travel.js'])
  const frozen = ['progression', 'selftest', 'insurance'].map(n => ':(glob)**/' + n + '.js')
  assert.equal(git('diff', '875ed33', 'fe4689e', '--', ...frozen), '')
  assert.equal(git('diff', 'd1b55f9', 'fe4689e', '--', ...frozen, 'agent/test/'), '')
  const delta = git('diff', 'd1b55f9', 'fe4689e')
  assert.doesNotMatch(delta.replace(/\s/g, ''), /-(?:7,49|16,48|18|20|25),-79\b|-18,49,-78\b/)
}
function graph() {
  const graph = new Map(), done = new Set(), cycles = []
  const sizes = { 'direct-carve.js': 180, 'barter.js': 377, 'cavern-escape.js': 196, 'gold-route.js': 199,
    'gold-scan.js': 145, 'tunnel-recovery.js': 134, 'tunnel-escape.js': 319, 'nether-survival.js': 348 }
  for (const file of readdirSync(nether).filter(n => n.endsWith('.js'))) {
    const code = read(file)
    const deps = [...code.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g)].map(m => m[1])
    graph.set(file, deps.filter(id => id.startsWith('.')).map(id => new URL(id, nether).href)
      .filter(id => id.startsWith(nether.href)).map(id => id.slice(nether.href.length)))
    if (file === 'biome-exit.js') assert.deepEqual(deps.sort(), ['../../planner/snapshot.js', 'vec3'])
    if (['biome-exit.js', 'direct-carve.js'].includes(file)) assert.doesNotMatch(code, /pathfinder|\bgoals\b|scoutGoto/i)
    const lines = code.split('\n').length - 1
    if (sizes[file]) assert.equal(lines, sizes[file], file)
    if (file === 'travel.js' || file === 'biome-exit.js') assert.ok(lines <= (file === 'travel.js' ? 550 : 160))
  }
  function visit(file, stack) {
    if (stack.includes(file)) return cycles.push([...stack, file])
    if (done.has(file)) return
    for (const dep of graph.get(file) ?? []) visit(dep, [...stack, file])
    done.add(file)
  }
  for (const file of graph.keys()) visit(file, [])
  assert.deepEqual(cycles, [])
  assert.deepEqual(graph.get('biome-exit.js'), [])
  assert.ok(graph.has('travel.js') && graph.has('direct-carve.js'))
}
function hygiene() {
  const self = readFileSync(new URL(import.meta.url), 'utf8')
  assert.ok(self.split('\n').length - 1 <= 500 && /[^\s]\n$/.test(self))
  assert.doesNotMatch(self, /H[E]AD|server[/]speedrun1|setTimeout\s*\(/)
  const calls = [...self.matchAll(/git\('diff', ([^\n]*)/g)]
  assert.equal(calls.length, 4)
  for (const [, args] of calls) assert.match(args, /^(?:'--numstat', )?'(?:d1b55f9|875ed33)', 'fe4689e'/)
}
async function prototype() {
  const { CombatReflex } = await import('../src/combat-reflex.js')
  const names = Object.getOwnPropertyNames(CombatReflex.prototype)
  assert.equal(names.length, 165)
  assert.equal(createHash('sha256').update(JSON.stringify(names)).digest('hex'), 'c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea')
}

describe('m2s-14 independent adversarial QA', () => {
  const warnings = [], onWarning = w => warnings.push(w.message)
  const clock = Date.now
  before(async () => {
    process.on('warning', onWarning)
    live = await loadTravel().catch(e => { throw new Error(e.message.slice(0, 400)) })
    Date.now = () => now
  })
  after(async () => {
    Date.now = clock
    await new Promise(resolve => setImmediate(resolve))
    process.removeListener('warning', onWarning)
    assert.deepEqual(warnings, [])
  })
  it('[QA-1] forward slots, trimmed ray, progress, resets and logs', () => cases({
    bearings: () => bearings(live), trimmed, progress, newOrigin,
  }))
  it('[QA-2] dry bypass, guards, four pathfinder-free triggers and combat priority', () => cases({
    bypass: () => walk(live), guards, deadline, altDeadline, wall: () => carve(world()), sealed,
    lavaEdge: () => adjacentHazard('lava'), cliffEdge: () => adjacentHazard('air'),
    noProgress: () => { const f = world(bypass); f.rock = 'basalt'; history(f.c, { biomeMarchNoProgressTicks: 1 }); return carve(f) },
    stuck: () => { const f = world(bypass); history(f.c, { stuck: 4, biomeMarchStuckAtProgress: 2 }); return carve(f) },
    revisit: () => oscillation(90_000, true), stale: () => oscillation(90_001, true),
    failed: () => oscillation(2000, false), combat,
  }))
  it('[QA-3] course rotation, exposed stagnation and piglin revisit bans', () => cases({
    ...Object.fromEntries(['bedrock', 'lava', 'no pick', 'stalls', 'ticks', 'timeouts', 'all'].map(k => [k, () => rotate(live, k)])),
    exposed, earlyBan, diagonalStuck, piglin: () => piglin(60_000),
    stale: () => piglin(60_001), failed: () => piglin(2000, true),
    consecutive: () => piglin(2000, false, true),
  }))
  it('[QA-4] three independent in-memory mutants must fail the same passing oracles', () => cases({
    slots: () => kill(/(function biomeSlotForward\b[^\n]+) > 0;/, '$1 >= -2;', bearings, /QA-1a lateral slot selected/),
    bypass: () => kill('alt = biomeBfsAlt(', 'alt = false && biomeBfsAlt(', walk, /QA-2a bypass/),
    ban: () => kill('banBiomeExitDir(course, prefDir, escNow); ensureBiomeExitCourse', 'ensureBiomeExitCourse',
      api => rotate(api, 'stalls'), /QA-3a direction ban/),
  }))
  it('[QA-5] fixed revisions, frozen files, ordered combat API, DAG and hygiene', () =>
    cases({ pinned, graph, hygiene, prototype }))
})
