import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { Vec3 } from 'vec3';
import { CombatReflex } from '../src/combat-reflex.js';
import { directCarveStep, directCarveBore, directCarveKey as key } from '../src/stages/nether/direct-carve.js';
import { syncGoldReachabilityBans as sync, pickTunnelGoldTarget as pick } from '../src/stages/nether/gold-route.js';
import { scanGoldCached } from '../src/stages/nether/gold-scan.js';
import { scoutStep, scoutDryBfs } from '../src/stages/nether/travel.js';

const src = new URL('../src/', import.meta.url), nether = 'stages/nether/', magma = 'combat/magma-burn.js';
const read = file => readFileSync(new URL(file, src), 'utf8');
const imports = /\b(?:from|import)\s*['"]([^'"]+)['"]/g;
function moduleURL(file, code, overrides = {}) {
  const full = code.replace(imports, (match, spec) => match.replace(spec, overrides[spec] ??
    (spec.startsWith('.') ? new URL(spec, new URL(file, src)).href : import.meta.resolve(spec))));
  return 'data:text/javascript;base64,' + Buffer.from(full).toString('base64');
}
async function checks(cases) {
  const failures = [];
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); } catch (e) {
      if (!(e instanceof assert.AssertionError)) throw e;
      failures.push(name + ': ' + e.message);
    }
  }
  if (failures.length) assert.fail(failures.join('\n'));
}

const gold = 'nether_gold_ore', stone = 'stone_pickaxe', sword = 'iron_sword', rock = 'netherrack';
const ironUses = [];
const vec = (x, y, z) => new Vec3(x, y, z);
const north = d => vec(0, 48, 0.5 - d);
function world(me = vec(0, 48, 0.5), terrain = () => rock) {
  const blocks = new Map(), ores = [], reads = new Map(), slots = [];
  const calls = { equips: [], switches: [], locks: [], digs: [], goals: 0, moves: 0, scans: [], logs: [] };
  const ctx = { state: {}, log: msg => calls.logs.push(msg), gotoBudget: { count: 0, max: 2 } };
  const course = ctx.state._plannerGoldScout = { slot: 0, ring: 0 };
  const set = (p, name) => blocks.set(key(p), name);
  function vein(p, open = 0) {
    ores.push(p); set(p, gold);
    if (open) set(p.offset(0, 1, 0), 'air');
    if (open === 2) set(p.offset(1, 0, 0), 'air');
    return p;
  }
  function commit(p, stalls = 0) {
    course.committedGoldTarget = { ...p, at: Date.now(), bestDist: me.distanceTo(p), stalls };
  }
  for (const y of [48, 49]) for (const x of me.x === 0 ? [-1, 0] : [0]) set(vec(x, y, 0), 'air');
  for (const [slot, name] of [[36, sword], [37, 'iron_pickaxe'], [44, stone], [45, 'shield']])
    slots[slot] = { slot, name, count: 1, maxDurability: 131, durabilityUsed: 7 };
  let aim, lock = false;
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: me, onGround: true, yaw: 0, velocity: vec(0, 0, 0) },
    entities: {}, game: { dimension: 'the_nether', minY: 0 }, health: 20, food: 20,
    inventory: { slots, items: () => slots.filter(i => i && i.slot !== 45) },
    quickBarSlot: 0, heldItem: slots[36], clearControlStates() {}, deactivateItem() { this.usingHeldItem = false; },
    pathfinder: { movements: {}, setGoal(g) { calls.goals++; if (g) queueMicrotask(() => bot.emit('goal_reached', g)); } },
    blockAt(p) {
      const k = key(p), position = vec(...k.split(',').map(Number));
      reads.set(k, (reads.get(k) || 0) + 1);
      const name = blocks.get(k) ?? terrain(position);
      return { name, position, boundingBox: ['air', 'lava'].includes(name) ? 'empty' : 'block' };
    },
    findBlocks(q) {
      calls.scans.push(q);
      return ores.filter(p => p.distanceTo(me) <= q.maxDistance && q.matching(this.blockAt(p))).slice(0, q.count);
    },
    async equip(item) {
      if (item.name === 'iron_pickaxe') ironUses.push(item.slot);
      calls.equips.push(item.name);
      if (this.quickBarSlot !== item.slot - 36) calls.switches.push(item.name);
      this.quickBarSlot = item.slot - 36; this.heldItem = item;
    },
    async dig(b) { calls.digs.push(key(b.position)); set(b.position, 'air'); },
    async lookAt(p) { aim = p; },
    setControlState(k, on) {
      if (on && k === 'forward') {
        calls.moves++;
        if (aim) this.entity.position = vec(aim.x, Math.round(aim.y - 1.62), aim.z);
      }
    },
  });
  Object.defineProperty(bot, '_toolLock', { get: () => lock, set(v) { calls.locks.push(v); lock = v; } });
  function cube(d, attrs = {}, dy = 0, vy = 0) {
    return bot.entities[2] = { name: 'magma_cube', id: 2, type: 'mob', health: 8, isValid: true,
      position: me.offset(Math.sqrt(d*d - dy*dy), dy, 0), velocity: vec(0, vy, 0), ...attrs };
  }
  const scout = () => scoutStep(bot, ctx, { label: 'gold', key: '_plannerGoldScout', timeoutMs: 100 });
  return { me, bot, calls, ctx, course, cube, set, vein, commit, reads, scout };
}
const idle = w => [w.calls.digs.length, w.calls.moves, w.ctx.gotoBudget.count, w.calls.goals];
const carve = (w, target) => directCarveStep(w.bot, w.ctx.state, w.course, { target, mode: 'gold', stepWait: 0, log: w.ctx.log });

async function shield(Reflex = CombatReflex) {
  for (const [d, blocking, change, dy, vy, reported = d] of [
    [3.2,true,false], [5.5,true,false], [5.5,true,false,0,0,5.6], [5.6,true,false,0,0,5.5],
    [5.6,true,true,0,0.12], [3.2,false,true], [6.5,false,true], [5.8,true,false,0.56], [5.8,true,false,0,0.13],
  ]) {
    const { bot, calls, cube } = world();
    bot.quickBarSlot = 8; bot.heldItem = bot.inventory.slots[44];
    const self = new Reflex({ bot }); self._blocking = bot._shieldUseActive = bot.usingHeldItem = blocking;
    await self._magmaCloseCounter(cube(d, {}, dy, vy), reported, Date.now(), true);
    const expected = change ? [sword] : [];
    assert.deepEqual([calls.equips, calls.switches, bot._combatReflexShieldInterrupts.slot?.itemName],
      [expected, expected, expected[0]], 'shield d=' + d + ' blocking=' + blocking);
  }
}
function stopCaller() {
  const { bot, ctx, calls, cube } = world(); cube(3);
  const self = new CombatReflex({ bot, log: ctx.log });
  for (const reason of ['cooldown', 'unknown']) {
    self._blocking = bot._shieldUseActive = bot.usingHeldItem = true;
    if (reason === 'cooldown') self._stopBlock(reason); else self._stopBlock();
    assert.equal(self._lastStopBlockCaller, reason);
    self._lastHurtAt += 2000;
    assert.ok(self._logCombatHurt(self._lastHurtAt));
    assert.match(calls.logs.at(-1), new RegExp('^\\[combat-hurt\\].*dropReason=stopBlock stopCaller=' + reason + '\\b'));
  }
}
async function yieldCase(hp, d, flag, attrs, active) {
  const w = world(), { bot, calls } = w; bot.health = hp;
  if (flag) bot[flag] = { _blocking: true }; else w.cube(d, attrs);
  const out = await carve(w, w.vein(north(16.5)));
  if (!active) {
    assert.ok(out.acted && out.dug > 0 && calls.equips.includes(stone), 'expected carve, got ' + out.reason);
    return;
  }
  assert.deepEqual(out, { acted: false, dug: 0, stepped: false, reason: 'combat-yield' });
  assert.deepEqual([calls.equips, calls.locks, calls.digs], [[], [], []]);
}
async function combatScout(stall, shieldUp) {
  const w = world(vec(0.5, 48, 0.5)), { bot, course, calls } = w;
  if (shieldUp) bot._combatReflexInstance = { _blocking: true }; else w.cube(5);
  if (stall) course.pfTimeoutStreak = [Date.now()-400, Date.now()-100];
  else w.commit(w.vein(vec(0, 48, -16)));
  const out = await w.scout();
  assert.deepEqual([calls.equips, calls.switches, calls.locks, ...idle(w)], [[], [], [], 0, 0, 0, 0], out.message);
  assert.doesNotMatch(out.reason || '', /tunnel/);
  if (!stall) assert.match(out.message, /combat-yield/);
}

function clocked(run) {
  const saved = Date.now;
  let time = 1_000_000;
  Date.now = () => time;
  try { run(ms => { time += ms; }); } finally { Date.now = saved; }
}
function cache() {
  clocked(advance => {
    const { bot, ctx, course, me, calls, set, vein } = world(), a = vein(north(10.5)), b = vein(north(15.5));
    const query = count => {
      sync(bot, ctx, scoutDryBfs);
      const target = pick(bot, ctx);
      assert.equal(calls.scans.length, count);
      assert.ok(calls.scans.every(q => q.maxDistance >= 40 && q.count >= 128));
      return target && key(target);
    };
    assert.equal(query(1), key(a));
    advance(11999); set(a, 'basalt'); assert.equal(query(1), key(b));
    set(b, 'air'); assert.equal(query(1), null);
    set(a, gold); advance(2); assert.equal(query(2), key(a));
    me.x += 6; query(3);
    course._lastCarveAt = Date.now(); query(4);
    bot.inventory.slots[38] = { name: 'gold_nugget', slot: 38, count: 1 }; query(5);
    bot.inventory.slots[38].count++; query(6);
  });
}
function cold() {
  for (const flag of [null, '_combatReflex', '_combatReflexInstance']) {
    const { bot, ctx, calls, cube, vein, reads } = world(); vein(north(8.5));
    if (flag) bot[flag] = { _blocking: true }; else cube(8.5);
    let bfs = 0;
    sync(bot, ctx, () => { bfs++; return { cells: [] }; });
    assert.equal(pick(bot, ctx), null);
    assert.deepEqual([calls.scans.length, bfs, reads.size], [0, 0, 0]);
  }
}
function deadCubeScan() {
  const { bot, ctx, calls, cube, vein } = world(), ore = vein(north(10.5));
  cube(5, { health: 0 });
  sync(bot, ctx, scoutDryBfs);
  const target = pick(bot, ctx);
  assert.deepEqual([calls.scans.length, target && key(target)], [1, key(ore)]);
}
function palette(mode) {
  const { bot, me, ctx, vein, set, calls } = world(vec(0.5, 48, 0.5));
  const columns = new Map(), hits = new Map(), live = new Set(), ores = [], id = 703;
  bot.registry = { blocksByStateId: {}, blocksByName: { [gold]: { minStateId: id, maxStateId: id } } };
  bot.world = { getColumn: (x, z) => columns.get(x + ',' + z) };
  function section(cx, cy, cz, label, palette) {
    const k = cx + ',' + cz;
    if (!columns.has(k)) columns.set(k, { minY: -64, sections: [] });
    const sections = columns.get(k).sections;
    const getBlockStateId = p => {
      hits.set(label, (hits.get(label) || 0) + 1);
      return live.has([16*cx+p.x, 16*cy+p.y, 16*cz+p.z].join(',')) ? id : 1;
    };
    sections[cy + 4] ??= { palette, get: getBlockStateId, getBlockStateId };
  }
  function put(x, y, z, label = 'local', palette = [1, id]) {
    section(x >> 4, y >> 4, z >> 4, label, palette);
    const p = vein(vec(x, y, z)); live.add(key(p));
    if (y >= 32 && y <= 66 && p.offset(0.5, 0, 0.5).distanceTo(me) <= 40) ores.push(p);
  }
  section(0, 2, 1, 'empty', [1]); put(0, 80, 0, 'outside');
  if (mode === 'dense') {
    for (let x = -7; x <= 7; x++) for (let z = -7; z <= 7; z++) put(x, 52, z);
  } else {
    put(1, 49, 1); put(16, 32, 1); put(1, 66, -1); put(1, 67, -1);
    put(-40, 48, 0, 'global', null); put(40, 48, 0, 'typed', new Uint16Array([1,id]));
    put(40, 48, 1); put(24, 48, -32); put(-25, 48, -32);
  }
  const dist = p => Math.hypot(p.x+0.5-me.x, p.y-me.y, p.z+0.5-me.z);
  const scan = () => scanGoldCached(bot, me, ctx.state, Date.now(), () => bot.findBlocks({
    matching: b => b.name === gold, maxDistance: 41, count: 128,
  }).filter(p => p.y >= 32 && p.y <= 66 && dist(p) <= 40).sort((a,b) => dist(a)-dist(b)));
  const out = scan();
  assert.deepEqual([hits.get('empty') ?? 0, hits.get('outside') ?? 0], [0, 0]);
  if (mode === 'dense') {
    assert.equal(calls.scans.length, 0);
    assert.equal(new Set(out.map(key)).size, 128);
    const nearest = ores.map(dist).sort((a,b) => a-b).slice(0,128);
    assert.deepEqual([Math.max(...out.map(dist)), out.findIndex((p,i) => dist(p) !== nearest[i])], [nearest[127], -1]);
  } else {
    assert.ok(calls.scans.length === 1 || (hits.get('global') && hits.get('typed')));
    assert.deepEqual(out.map(key).sort(), ores.map(key).sort());
    assert.deepEqual(out.map(dist), ores.map(dist).sort((a,b) => a-b));
    set(ores[0], 'air');
    assert.ok(!scan().some(p => key(p) === key(ores[0])));
  }
}
function blind() {
  const { bot, me, ctx, vein, set } = world(), p = vein(north(10.5)), at = bot.blockAt;
  // The initial hits are temporarily unverifiable. The column reloads without the ore.
  bot.blockAt = () => null;
  scanGoldCached(bot, me, ctx.state, Date.now(), () => [p]);
  bot.blockAt = at; set(p, 'basalt');
  const stale = pick(bot, ctx);
  assert.equal(stale && key(stale), null);
}
function bfsProbe(bfs = scoutDryBfs) {
  clocked(advance => {
    const { bot, me, reads } = world(vec(0.5,48,0.5), p => p.y < 48 ? rock : 'air');
    assert.equal(bfs(bot, me, null, 64).cells.length, 64);
    assert.ok(reads.size > 64 && Math.max(...reads.values()) === 1);
    const at = bot.blockAt; let count = 0;
    bot.blockAt = p => { if (++count === 2) advance(41); return at(p); };
    const out = bfs(bot, me, null, 256);
    assert.deepEqual([out.exhausted, out.reached, out.cells.length, count], [false, false, 1, 2], 'BFS deadline');
  });
}
function perf(empty) {
  clocked(advance => {
    const { bot, ctx, calls, vein } = world(), find = bot.findBlocks;
    if (!empty) vein(north(10.5));
    bot.findBlocks = q => { advance(251); return find.call(bot, q); };
    for (const wait of [0, 100, 10000]) {
      advance(wait); delete ctx.state._goldOreScan; sync(bot, ctx, scoutDryBfs);
    }
    assert.deepEqual(calls.logs, Array(2).fill('[nether-perf] slow=syncGoldReachabilityBans ms=251'));
  });
}

async function bore(d, scout = scoutStep, edge = false) {
  const w = world(edge ? vec(0.5,48,0.5) : undefined), { bot, me, ctx, course, calls } = w;
  const near = w.vein(edge ? vec(0,48,-20) : north(d));
  const east = w.vein(vec(edge ? 36 : 35,48,0), 2);
  assert.equal(edge ? me.distanceTo(near.offset(0.5,0,0.5)) : me.distanceTo(near), d);
  if (!edge) assert.equal(me.distanceTo(east.offset(0.5,0,0.5)), 35.5);
  w.set(vec(3,48,0), 'lava');
  const possible = directCarveBore(bot, me, ctx.state, near, course);
  assert.ok(possible && possible.d <= 20);
  const out = await scout(bot, ctx, { label: 'gold', key: '_plannerGoldScout', timeoutMs: 100 });
  assert.equal(out.reason, 'direct-carve', 'direct bore at ' + d + ': ' + out.message + ' ' + calls.logs.join(' '));
  assert.equal(key(course.committedGoldTarget), key(near));
  assert.ok(course._lastCarveAt > 0);
  if (!edge) assert.ok(calls.logs.some(l => l.includes(' d=' + d + ' open=0 mode=direct')));
  assert.match(calls.logs.join('\n'), /\[nether-route\] gold-commit .*open=0 mode=direct/);
  assert.match(calls.logs.join('\n'), /direct-carve dir=0,0,-1 .*mode=gold/);
  assert.deepEqual(calls.digs.sort(), ['0,48,-1', '0,49,-1']);
  assert.deepEqual([calls.goals, ctx.gotoBudget.count, calls.equips], [0, 0, [stone]]);
}
function hysteresis() {
  for (const d of [14.5, 13.5, 12]) {
    const { bot, ctx, course, commit, vein } = world();
    const old = vein(north(16.5)), other = vein(d === 12 ? vec(12,48,0) : north(d), 2);
    commit(old);
    const expected = key(d + 3 < 16.5 ? other : old);
    assert.equal(key(pick(bot, ctx)), expected);
    assert.equal(key(course.committedGoldTarget), expected);
  }
}
async function exclude(rule) {
  const w = world(), { ctx, course, calls } = w, p = w.vein(north(rule === 'range' ? 20.5 : 16.5));
  w.commit(p, rule === 'stalls' ? 4 : 0);
  const origin = vec(0,48,-12);
  if (rule === 'statePortal') ctx.state.portalPos = origin;
  if (['macroEscapeOrigin','portalPos'].includes(rule)) course[rule] = origin;
  if (rule === 'ban') course.goldTunnelBans = { [key(p)]: Date.now()+180000 };
  if (rule !== 'range') course.tunnelActive = true;
  const out = await w.scout();
  assert.ok(!calls.equips.includes('iron_pickaxe'));
  assert.notEqual(out.reason, 'direct-carve', out.message);
  assert.doesNotMatch(calls.logs.join('\n'), /mode=direct/);
  if (rule === 'range') assert.match(calls.logs.join('\n'), /mode=(tunnel|scout)/);
  else assert.ok(!course.committedGoldTarget || key(course.committedGoldTarget) !== key(p));
}
async function cliff(step, walls, held = true) {
  const w = world(vec(0.5,48,0.5), p => p.z === -step && p.y <= 50 ? 'air' : walls);
  const p = w.vein(vec(0,48,-16)); if (held) w.commit(p);
  const start = Date.now(), out = await w.scout(), until = w.course.goldTunnelBans?.[key(p)];
  const banned = until >= start+180000 && until <= Date.now()+180000;
  assert.deepEqual([banned, !!w.course.committedGoldTarget, ...idle(w)], [true, false, 0, 0, 0, 0], out.reason);
}
async function bridge(below) {
  const w = world(vec(0.5,48,0.5), p => {
    if (p.z !== -1) return rock;
    if (p.x === 0 && p.y === 47) return rock;
    if (p.x === 0 && p.y === 49) return rock;
    return p.y <= 46 ? below : 'air';
  });
  const p = w.vein(vec(0,48,-16)); w.commit(p);
  const out = await w.scout();
  assert.equal(w.calls.moves, 0, out.message + ' forward onto bridge over ' + below);
  assert.deepEqual(idle(w), [0,0,0,0]);
}
async function lava() {
  for (const delta of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
    const w = world(vec(0.5,48,0.5), () => 'bedrock'), p = w.vein(vec(0,48,-2));
    for (const y of [48,49]) w.set(vec(0,y,-1), 'air');
    w.set(p.offset(...delta), 'lava');
    await carve(w, p);
    assert.deepEqual(idle(w), [0,0,0,0], delta.join(','));
    const tunnel = world(vec(0.5,48,0.5), () => 'bedrock'), face = vec(0,48,-1);
    tunnel.set(face, rock); tunnel.set(face.offset(0,1,0), rock);
    tunnel.set(face.offset(...delta), 'lava');
    await carve(tunnel, tunnel.vein(vec(0,48,-16)));
    assert.deepEqual(idle(tunnel), [0,0,0,0], 'bore ' + delta.join(','));
  }
}

async function mutate(file, pattern, replacement, probe, expected) {
  const code = read(file), changed = code.replace(pattern, replacement);
  assert.notEqual(changed, code, file);
  await probe(moduleURL(file, code));
  await assert.rejects(() => probe(moduleURL(file, changed)),
    e => e instanceof assert.AssertionError && expected.test(e.message), file);
}
async function mutants() {
  await mutate(magma, /<= 5\.5/g, '<= 2.4', async url => {
    class Variant extends CombatReflex {}
    (await import(url)).installMagmaBurn(Variant.prototype);
    await shield(Variant);
  }, /shield d=3\.2/);
  const travel = nether + 'travel.js';
  await mutate(travel, /Date\.now\(\) - t0 >= 40/g, 'false', async url =>
    bfsProbe((await import(url)).scoutDryBfs), /BFS deadline/);
  await mutate(nether+'direct-carve.js', 'd > 20.0', 'd > 14.0', async url => {
    const variant = moduleURL(travel, read(travel), { './direct-carve.js': url });
    await bore(16.5, (await import(variant)).scoutStep);
  }, /direct bore at 16\.5/);
}

const root = new URL('../../', import.meta.url);
function git(...args) {
  return execFileSync('git', ['diff', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','inherit'] });
}
function oldURL(file, overrides) {
  const patch = git('-U10000','5a7ba53','11a10f6','--','agent/src/'+file);
  const lines = patch.slice(patch.indexOf('\n@@ ')).split('\n').slice(2);
  return moduleURL(file, lines.filter(s => /^[ -]/.test(s)).map(s => s.slice(1)).join('\n'), overrides);
}
async function pins() {
  const sizes = { 'combat-reflex.js': 1500, [magma]: 1500, 'combat/shield-eat.js': 1500,
    [nether+'direct-carve.js']: 180, [nether+'gold-route.js']: 220, [nether+'cavern-escape.js']: 200,
    [nether+'gold-scan.js']: 160, [nether+'travel.js']: Infinity };
  const stat = git('--numstat','5a7ba53','11a10f6','--','agent/src/');
  assert.deepEqual(stat.trim().split('\n').map(l => l.split('\t')[2]).sort(),
    Object.keys(sizes).map(f => 'agent/src/'+f).sort());
  assert.equal(git('5a7ba53','11a10f6','--','agent/test/'), '');
  const frozen = ['progression','insurance','selftest'].map(s => ':(glob)agent/src/**/'+s+'.js');
  assert.equal(git('875ed33','11a10f6','--',...frozen), '');
  const diff = git('5a7ba53','11a10f6','--','agent/src/');
  assert.doesNotMatch(diff.split('\n').filter(l => /^[+-]/.test(l)).join('\n').replace(/\s/g,''),
    /(?:27,49,0|28,46,-18|28,47,-17|27,47,-17|52,49,-22|64,47,-11|65,48,-11)\b/);
  const wc = f => read(f).split('\n').length - 1;
  for (const [file, max] of Object.entries(sizes)) assert.ok(wc(file) <= max, file);
  for (const [name,n] of [['tunnel-recovery',134],['tunnel-escape',319],['nether-survival',348]]) {
    const file = [nether,'stages/',''].map(dir => dir+name+'.js').find(f => existsSync(new URL(f,src)));
    assert.ok(file, name); assert.equal(wc(file), n);
  }
  const facade = 'combat-reflex.js';
  const base = await import(oldURL(facade, { ['./'+magma]: oldURL(magma), './combat/shield-eat.js': oldURL('combat/shield-eat.js') }));
  const hash = C => {
    const names = Object.getOwnPropertyNames(C.prototype);
    assert.equal(names.length, 165);
    return createHash('sha256').update(JSON.stringify(names)).digest('hex');
  };
  assert.equal(hash(CombatReflex), hash(base.CombatReflex));
  assert.deepEqual([...read(facade).matchAll(/^install(\w+)\(CombatReflex\.prototype\);/gm)].map(m => m[1]),
    ['ShieldEat','Threats','Movement','MagmaBurn','Melee']);
}
function structure() {
  const files = dir => readdirSync(new URL(dir, src)).filter(f => f.endsWith('.js'));
  for (const f of files('combat/')) {
    const code = read('combat/'+f);
    assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s|['"][^'"]*\/combat-reflex\.js['"]/m, f);
  }
  const deps = f => [...read(nether+f).matchAll(imports)].map(m => m[1]);
  assert.deepEqual(deps('gold-scan.js'), ['../../planner/snapshot.js']);
  assert.doesNotMatch(read(nether+'direct-carve.js'), /pathfinder|goals|scoutGoto/);
  assert.deepEqual(deps('direct-carve.js').sort(),
    ['vec3','../../planner/snapshot.js','./tunnel-recovery.js','./gold-route.js','../../core/equip.js'].sort());
  const graph = new Map(files(nether).map(f => [f, deps(f).map(d => new URL(d,new URL(nether,src)).href)]));
  const done = new Set(), cycles = [], prefix = new URL(nether,src).href;
  function walk(f, path) {
    if (path.includes(f)) return cycles.push([...path, f]);
    if (done.has(f)) return;
    for (const url of graph.get(f)) if (url.startsWith(prefix) && graph.has(url.slice(prefix.length)))
      walk(url.slice(prefix.length), [...path,f]);
    done.add(f);
  }
  for (const file of graph.keys()) walk(file, []);
  assert.deepEqual(cycles, []);
}
function hygiene() {
  const code = readFileSync(new URL(import.meta.url), 'utf8');
  assert.ok(code.endsWith('\n') && !/\s\n$/.test(code) && !/[ \t]+$/m.test(code) && code.split('\n').length <= 501);
  for (const banned of ['HE'+'AD','server/'+'speedrun1','set'+'Timeout(']) assert.ok(!code.includes(banned));
  const calls = [...code.matchAll(/\bgit\(([^)\n]+)\)/g)].map(m => m[1]).filter(x => x !== '...args');
  assert.equal(calls.length, 5);
  for (const args of calls) assert.match(args, /'(5a7ba53|875ed33)','11a10f6','--'/);
  assert.doesNotMatch(code, /git\s+diff\b/);
}

describe('m2s-12 independent adversarial QA', () => {
  const warnings = [], onWarning = w => warnings.push(w.message);
  before(() => process.on('warning', onWarning));
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.removeListener('warning', onWarning);
    assert.deepEqual(warnings, []);
    assert.deepEqual(ironUses, []);
  });
  it('[QA-1] shield, yield, stall recovery and hurt attribution', async () => {
    const cases = { shield, stopCaller, cubeScout: () => combatScout(false,false), shieldScout: () => combatScout(false,true),
      timeoutShield: () => combatScout(true,true), timeoutCube: () => combatScout(true,false) };
    for (const [hp,d,active] of [[20,6.5,true],[15,8.5,true],[20,6.6,false],[15.1,7,false],[15,8.6,false]])
      cases[hp+'hp/'+d] = () => yieldCase(hp,d,null,{},active);
    for (const flag of ['_combatReflex','_combatReflexInstance']) cases[flag] = () => yieldCase(20,0,flag,{},true);
    for (const attrs of [{dead:true},{isValid:false},{health:0}])
      cases[JSON.stringify(attrs)] = () => yieldCase(20,5,null,attrs,false);
    await checks(cases);
  });
  it('[QA-2] shared cache, palettes, combat, BFS and slow logs', () => checks({
    cache, cold, deadCubeScan, blind, palette, nearest128: () => palette('dense'), bfsProbe,
    perf: () => perf(false), emptyPerf: () => perf(true),
  }));
  it('[QA-3] bore selection, hysteresis, cliffs, lava and vetoes', async () => {
    const cases = { near: () => bore(16.5), far: () => bore(19.5), edge: () => bore(20,scoutStep,true),
      hysteresis, lava, freshCliff: () => cliff(2,'bedrock',false),
      voidBridge: () => bridge('air'), lavaBridge: () => bridge('lava') };
    for (const rule of ['range','macroEscapeOrigin','portalPos','statePortal','stalls','ban']) cases[rule] = () => exclude(rule);
    for (const step of [1,2]) for (const wall of [rock,'bedrock']) cases['cliff '+step+' '+wall] = () => cliff(step,wall);
    await checks(cases);
  });
  it('[QA-4] three independent live baselines and in-memory regressions', mutants);
  it('[QA-5] fixed revisions, prototype, DAG and hygiene', () => checks({ pins, structure, hygiene }));
});
