import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Vec3 } from 'vec3';

const root = new URL('../../', import.meta.url), src = new URL('agent/src/', root);
const nether = new URL('stages/nether/', src);
const read = url => readFileSync(url, 'utf8');
const biome = read(new URL('biome-exit.js', nether)), travel = read(new URL('travel.js', nether));
const urlOf = code => 'data:text/javascript;base64,' + Buffer.from(code.replace(/from "(\.[^"]+|vec3)"/g,
  (_, id) => 'from "' + (id === 'vec3' ? import.meta.resolve(id) : new URL(id, nether).href) + '"')).toString('base64');
function change(code, from, to) {
  assert.equal(code.split(from).length, 2, 'expected one site for ' + from);
  return code.replace(from, () => to);
}

// Keep the real scout, search, candidate checks and budget accounting. Spy at call boundaries.
async function load(b = biome, t = travel) {
  const leaf = urlOf(b);
  t = change(t, '"./biome-exit.js"', JSON.stringify(leaf));
  t = change(t, 'import { executeAction }', 'import { executeAction as runAction }');
  t = change(t, ', directCarveStep,', ', directCarveStep as carve,');
  t = change(t, 'function scoutBfsReachable(', 'function bfs(');
  t = change(t, 'function scoutGoto(', 'function go(');
  const route = await import(urlOf(t + `
    let clock;
    export function useClock(c) { clock = c; }
    const Date = { now: () => clock ? clock.now() : globalThis.Date.now() };
    function scoutBfsReachable(bot, ...args) {
      const start = Date.now(), result = bfs(bot, ...args);
      bot.search.push({ start, deadline: args[4], elapsed: Date.now() - start, cells: result.cells });
      return result;
    }
    function scoutGoto(bot, ctx, target, ...args) {
      bot.gotos.push(target);
      return go(bot, ctx, target, ...args);
    }
    function executeAction(bot, action, data) {
      bot.actions.push(action);
      return bot.failPath ? Promise.resolve({ok:false, message:"no path"}) : runAction(bot, action, data);
    }
    async function directCarveStep(bot, state, course, opts) {
      bot.carves.push(opts.preferredDir);
      const result = bot.reply ? bot.reply(opts) : await carve(bot, state, course, opts);
      bot.results.push(result);
      return result;
    }
  `));
  return { ...await import(leaf), ...route };
}

const W = { dx: -1, dz: 0 }, E = { dx: 1, dz: 0 }, flank = { dx: -1, dz: 1 };
const dirs = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dz => ({ dx, dz }))).filter(d => d.dx || d.dz);
const key = d => d.dx + ',' + d.dz, radius = (x, z) => Math.max(Math.abs(x), Math.abs(z));
const Y = 82, delta = 'basalt_deltas', label = 'biome-exit', base = 1_900_000_000_000;
const point = (x = 0, z = 0) => new Vec3(x + 0.5, Y, z + 0.5);
const map = (ds, until = base + 60000) => new Map(ds.map(d => [key(d), until]));
const flat = (_x, h) => h < 0 ? 'basalt' : 'air';
function world(tile = flat, c = {}) {
  const logs = [], pick = { name: 'stone_pickaxe', maxDurability: 131, durabilityUsed: 2, slot: 36, count: 1 };
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: point(), height: 1.8, onGround: true }, health: 20, game: { dimension: 'the_nether' },
    entities: {}, heldItem: pick, inventory: { items: () => [pick] }, equip: async () => {},
    setControlState() {}, clearControlStates() {}, lookAt: async () => {}, canDigBlock: () => true,
    goals: [], digs: [], gotos: [], carves: [], results: [], search: [], actions: [], unloaded: [],
    async dig(b) { this.digs.push(b.position); if (this.refuse) throw new Error('dig interrupted'); (this.mined ??= new Set()).add(String(b.position)); },
    world: { getColumnAt(p) { if (bot.missing?.(p.x, p.z)) { bot.unloaded.push(p); return null; } return {}; } },
    pathfinder: { movements: { canDig: true }, setGoal(g) {
      bot.goals.push(g);
      if (g) queueMicrotask(() => {
        bot.entity.position = new Vec3(Math.floor(g.x) + 0.5, g.y, Math.floor(g.z) + 0.5);
        bot.emit('goal_reached', g);
      });
    } },
    tile, blockAt(p) {
      const pos = p.floored(), { x, y, z } = pos, name = this.mined?.has(String(pos)) ? 'air' : this.tile(x, y - Y, z, radius(x, z));
      const solid = !/^(air|lava|fire|soul_fire)$/.test(name);
      return { position: pos, name, boundingBox: solid ? 'block' : 'empty', diggable: solid,
        biome: this.crimson?.(x, z) ? 'crimson_forest' : delta };
    }
  });
  const ctx = { state: { _plannerScoutCourse: c }, log: msg => logs.push(msg), gotoBudget: { count: 0, max: 2 } };
  return { bot, c, ctx, logs };
}
const choose = (m, { bot, c, ctx }, now = base, biomeName = delta) =>
  m.ensureBiomeExitCourse(bot, ctx.state, c, biomeName, { now, log: ctx.log });
const step = (m, { bot, ctx }, opts) => m.scoutStep(bot, ctx, { label, ...opts });
const idle = bot => assert.deepEqual([bot.carves, bot.gotos, bot.goals, bot.digs, bot.actions], [[], [], [], [], []]);
const ring = (x, h, z, r) => h === 0 && (r === 2 || r === 3) ? 'lava' :
  r === 1 && (h === 0 || h === 1) ? 'basalt' : flat(x, h);
function tierTwo(m) {
  const w = world(ring);
  for (const d of dirs) assert.equal(m.dirSafe(w.bot, point(), d), false);
  const d = choose(m, w);
  assert.ok(d, 'Tier 2 lost all dry walls');
  assert.equal(w.c._biomeExitTier, 'tier2');
  assert.equal(w.c.biomeExitBannedDirs.size, 0);
  assert.ok(!w.logs.some(s => s.includes('dir=none')));
  return d;
}
function traps(m) {
  for (const [level, block] of [[1, 'lava'], [1, 'fire'], [1, 'obsidian'], [0, 'obsidian'], [0, 'bedrock'], [-2, 'lava']]) {
    const w = world((x, h, z, r) => r !== 1 ? ring(x, h, z, r) :
      h === level ? block : level < 0 && h >= -1 ? 'air' : flat(x, h));
    assert.equal(choose(m, w), null, block + ' at ' + level);
  }
  for (const dist of [1, 3]) {
    const w = world((x, h, z, r) => x === dist && z === 0 && !h ? 'lava' : ring(x, h, z, r));
    w.bot.crimson = (x, z) => x === 16 && z === 0;
    assert.notDeepEqual(choose(m, w), E);
    assert.equal(w.c.biomeExitBannedDirs.get(key(E)), base + 180000);
    assert.ok(w.logs.some(s => s.includes('dir=1,0 cause=hazard bans=1/8')));
  }
}
async function allBanned(m, faults) {
  for (const explicit of [true, false]) {
    const bans = map(dirs);
    bans.set(key(W), base + 100);
    const w = world(flat, { biomeExitBannedDirs: bans, biomeExitDir: E, biomeExitDirLockedUntil: base + 5000,
      pfTimeoutStreak: explicit ? [base, base] : [] }), saved = [...bans];
    const result = await step(m, w, explicit ? { preferredDir: W } : {});
    assert.equal(result.reason, 'biome-exit-all-banned');
    assert.equal(w.c.biomeExitDir, null);
    idle(w.bot);
    assert.deepEqual([...bans], saved);
    assert.equal(choose(m, w, base + 99), null);
    assert.deepEqual(choose(m, w, base + 100), W);
    assert.deepEqual(bans, map(dirs.filter(d => d.dx !== -1 || d.dz)));
  }
  // The piglin caller also uses the biome course in basalt after two pathfinder timeouts.
  for (const hard of [false, true]) {
    const w = march(true), bans = w.c.biomeExitBannedDirs = map(dirs);
    if (hard) w.bot.tile = (x, h, z, r) => x === -1 && !z && !h ? 'obsidian' : wall(x, h, z, r);
    w.bot.refuse = true;
    const res = await step(m, w, { label: 'piglin' });
    if (res.reason !== 'biome-exit-all-banned' || w.bot.carves.length || bans.get(key(W)) !== base + 60000)
      faults.push('piglin/basalt 8 bans: ' + res.reason + ', digs=' + w.bot.digs.length + ', TTL=' + (bans.get(key(W)) - base));
    else { idle(w.bot); assert.deepEqual(bans, map(dirs)); }
  }
}
const lavaGate = (x, h, z, r) => r === 1 && !(x === 1 && !z) && h === 0;
function corridor(end = 8, tail) {
  return world((x, h, z, r) => {
    if (lavaGate(x, h, z, r)) return 'lava';
    if (tail && x >= 3) return tail(x, h, z);
    return z || x < 0 || x > end ? 'basalt' : flat(x, h);
  }, { biomeExitBannedDirs: map([E]), biomeExitMacroHeading: W });
}
async function escape(m, w) {
  const saved = [...w.c.biomeExitBannedDirs];
  assert.equal(choose(m, w), null);
  const result = await step(m, w);
  assert.equal(result.reason, 'biome-exit-dry-escape');
  assert.deepEqual([...w.c.biomeExitBannedDirs], saved);
  assert.deepEqual([w.bot.carves, w.bot.digs], [[], []]);
  return result.status;
}
async function dry(m) {
  const w = corridor();
  w.bot.missing = x => x >= 5;
  assert.equal(await escape(m, w), 'acted');
  assert.ok(w.bot.unloaded.length);
  assert.equal(w.bot.search.length, 1);
  assert.ok(w.bot.search[0].cells.every(c => c.x < 5));
  assert.equal(w.bot.gotos.length, 1);
  assert.deepEqual(w.bot.gotos[0], { ...point(3) });
  assert.ok(w.bot.entity.position.distanceTo(point()) >= 3);
  assert.equal(w.ctx.gotoBudget.count, 1);
  assert.equal(w.bot.actions[0].allowWet, false);
  const spent = corridor(), unloaded = corridor();
  spent.ctx.gotoBudget.count = 2;
  unloaded.bot.missing = x => x >= 3;
  for (const x of [spent, unloaded, corridor(2), corridor(8, () => 'air'),
    corridor(8, (x, h) => !h ? 'lava' : flat(x, h)), corridor(8, (x, h, z) => z ? 'air' : flat(x, h))]) {
    assert.equal(await escape(m, x), 'blocked');
    idle(x.bot);
  }
  assert.equal(spent.bot.search.length, 0);
  assert.ok(unloaded.bot.unloaded.length);
  for (const used of [0, 1]) {
    const v = corridor();
    v.bot.failPath = true;
    v.ctx.gotoBudget = { used, max: 9 };
    assert.equal(await escape(m, v), 'blocked');
    assert.equal(v.bot.gotos.length, 2 - used);
    assert.equal(v.ctx.gotoBudget.count, 2);
  }
}

async function limits(m, faults) {
  const v = corridor();
  delete v.ctx.gotoBudget;
  v.bot.failPath = true;
  assert.equal(await escape(m, v), 'blocked');
  if (v.bot.gotos.length > 2) faults.push('missing budget: ' + v.bot.gotos.length + ' goto attempts');
  // One block read costs 80 microseconds. A hot ceiling rejects every distant candidate.
  let reads = 0;
  const clock = { now: () => base + Math.floor(reads * 0.08) };
  const w = world((x, h, z, r) => {
    reads++;
    return lavaGate(x, h, z, r) || (r >= 2 && h === 2) ? 'lava' : flat(x, h);
  }, { biomeExitBannedDirs: map([E]) });
  m.useClock(clock);
  try {
    assert.equal(await escape(m, w), 'blocked');
    idle(w.bot);
    assert.equal(w.bot.search.length, 1);
    const { start, deadline, elapsed, cells } = w.bot.search[0], total = clock.now() - start;
    assert.equal(deadline - start, 40);
    assert.ok(elapsed <= 41 && cells.some(c => c.x >= 3));
    if (total > 50) faults.push('dry search + checks: ' + total + ' ms (BFS ' + elapsed + ' ms)');
  } finally { m.useClock({ now: () => base }); }
}
async function hardWalls(m, faults) {
  for (const name of ['nether_bricks', 'gilded_blackstone']) for (const level of [0, 1]) {
    const w = world((x, h, z, r) => r === 1 && x === 1 && !z && h === level ? name :
      lavaGate(x, h, z, r) ? 'lava' : ring(x, h, z, r));
    const d = choose(m, w);
    if (!d) continue;
    assert.deepEqual(d, E);
    assert.equal(w.c._biomeExitTier, 'tier2');
    assert.equal((await step(m, w)).reason, 'biome-exit-dir-ban');
    idle(w.bot);
    faults.push('Tier 2 selected hard-block ' + name + ' at y+' + level);
  }
}

function hemisphere(m) {
  const w = world((x, h, z, r) => r === 3 && (x <= 0 || z) && !h ? 'lava' : flat(x, h), { biomeExitMacroHeading: W });
  for (const d of dirs) assert.equal(m.dirSafe(w.bot, point(), d), key(d) === key(E));
  assert.ok(choose(m, w)?.dx <= 0, 'rear Tier 1 beat forward Tier 2');
  assert.equal(w.c._biomeExitTier, 'tier2');
}
function compass(m, faults) {
  const w = world(flat, { _biomeExitPrevDir: W }), { c, bot } = w;
  assert.deepEqual(choose(m, w), W);
  assert.deepEqual(c.biomeExitMacroHeading, W);
  const origin = { ...c.biomeExitMacroOrigin };
  bot.tile = (x, h, z, r) => r === 1 && z < 0 && !h ? 'lava' : flat(x, h);
  for (const d of [W, flank, { dx: 0, dz: 1 }]) {
    assert.deepEqual(c.biomeExitDir, d);
    m.banBiomeExitDir(c, d, base);
    if (!d.dx) bot.tile = flat;
    const next = choose(m, w);
    assert.ok(next && next.dx <= 0 && !c.biomeExitBannedDirs.has(key(next)));
    assert.deepEqual(c.biomeExitMacroHeading, W);
  }
  for (const d of dirs.filter(d => d.dx <= 0 && d.dz < 0)) m.banBiomeExitDir(c, d, base);
  assert.equal(c.biomeExitBannedDirs.size, 5);
  assert.equal(choose(m, w).dx, 1);
  bot.entity.position = point(6);
  choose(m, w, base + 50, 'soul_sand_valley');
  assert.deepEqual(c.biomeExitMacroHeading, W);
  assert.deepEqual(c.biomeExitMacroOrigin, origin);
  bot.crimson = (x, z) => x === 38 && !z;
  assert.deepEqual(choose(m, w, base + 60, 'soul_sand_valley'), E);
  assert.deepEqual(c.biomeExitMacroHeading, E);
  m.resetBiomeExitCourse(c);
  assert.equal(c.biomeExitMacroHeading, null);
  assert.equal(c.biomeExitMacroOrigin, null);
  const old = world(flat, { biomeExitDir: W, biomeExitDirLockedUntil: base + 1000 });
  assert.deepEqual(choose(m, old), W);
  if (!old.c.biomeExitMacroHeading) faults.push('no macro heading on entry with existing course');
  const reserve = world(flat, { biomeExitMacroHeading: W, biomeExitBannedDirs: map(dirs.filter(d => d.dx <= 0), base + 100) });
  assert.equal(choose(m, reserve).dx, 1);
  const reopened = choose(m, reserve, base + 100);
  assert.equal(reserve.c.biomeExitBannedDirs.size, 0);
  if (reopened.dx > 0) faults.push('locked rear course after front bans expire');
}
function reclaim(m, faults) {
  const origin = { ...point(15, -15) }, macro = { ...point(32) };
  const w = world(flat, { biomeExitDir: flank, biomeExitMacroHeading: W, biomeExitMacroOrigin: { ...macro },
    biomeExitOrigin: { ...origin }, biomeExitLastBiome: delta, biomeExitDirLockedUntil: base + 1000,
    biomeExitBannedDirs: map([W], base + 10), biomeMarchBestProj: 20, biomeMarchCarveStalls: 2, biomeMarchNoProgressTicks: 3 });
  const { c, bot } = w;
  for (const t of [0, 10]) {
    if (t) bot.tile = (x, h, z) => x === -3 && !z && !h ? 'lava' : flat(x, h);
    assert.equal(m.dirSafe(bot, point(), W), !t);
    assert.deepEqual(choose(m, w, base + t), flank);
    assert.deepEqual(c.biomeExitOrigin, origin);
    assert.equal(c.biomeMarchBestProj, 20);
  }
  bot.tile = flat;
  assert.deepEqual(choose(m, w, base + 11), W);
  assert.deepEqual(c.biomeExitOrigin, { ...point() });
  assert.deepEqual(c.biomeExitMacroOrigin, macro);
  assert.deepEqual(c.biomeExitMacroHeading, W);
  assert.deepEqual([c.biomeMarchCarveStalls, c.biomeMarchNoProgressTicks], [0, 0]);
  assert.ok(c.biomeMarchBestProj === null || c.biomeMarchBestProj === 0);
  bot.entity.position = point(-25);
  c.biomeMarchBestProj = 25;
  for (const t of [100, 90012]) {
    assert.deepEqual(choose(m, w, base + t), W);
    assert.deepEqual(c.biomeExitOrigin, { ...point() });
    if (c.biomeMarchBestProj !== 25) faults.push('straight march reset at +' + t + ' ms');
  }
}

const wall = (x, h, z, r) => !r && h >= 0 && h <= 1 ? 'air' : r === 3 && !h ? 'lava' : 'basalt';
function march(pf) {
  const w = world(wall, { biomeExitDir: W, biomeExitMacroHeading: W, biomeExitLastBiome: delta,
    biomeExitOrigin: { ...point(32) }, biomeExitDirLockedUntil: base + 90000, biomeExitBannedDirs: new Map(),
    pfTimeoutStreak: pf ? [base - 200, base - 100] : [] });
  return w;
}
async function soft(m, pf) {
  const w = march(pf);
  assert.equal(m.dirSafe(w.bot, point(), W), false);
  assert.deepEqual(choose(m, w), W);
  w.bot.refuse = true;
  for (let i = 1; i <= 3; i++) {
    const res = await step(m, w);
    assert.equal(w.bot.results.at(-1)?.reason, 'direct-carve-dig');
    assert.equal(res.reason, 'biome-exit-carve-fail', 'premature dig ban');
    assert.equal(w.c.biomeMarchCarveStalls, i);
    assert.equal(w.c.biomeExitBannedDirs.size, 0);
    assert.deepEqual(w.c.biomeExitDir, W);
    assert.equal(w.bot.carves.length, i);
    assert.ok(w.bot.digs.length >= i);
  }
  return w;
}
function banned(w, cause, n = 1) {
  assert.equal(w.c.biomeExitBannedDirs.get(key(W)), base + 180000);
  assert.ok(w.logs.includes('[nether-route] biome-exit ban dir=-1,0 cause=' + cause + ' bans=' + n + '/8'));
  assert.ok(w.c.biomeExitDir && w.c.biomeExitDir.dx <= 0);
  assert.notDeepEqual(w.c.biomeExitDir, W);
}
function counters(w, faults, tag) {
  const c = w.c, values = [c.biomeMarchCarveStalls, c.biomeMarchNoProgressTicks, c.biomeMarchBestProj];
  if (values.some(v => v !== 0)) faults.push(tag + ' [stalls,noProg,best]=' + JSON.stringify(values));
}
async function storm(m, pf, faults) {
  const tag = pf ? 'pf' : 'escalate', ok = march(pf);
  assert.equal(m.dirSafe(ok.bot, point(), W), false);
  assert.equal((await step(m, ok)).reason, 'direct-carve');
  assert.ok(ok.bot.digs.length && ok.bot.results[0].acted);
  assert.equal(key(ok.bot.results[0].dir), key(W));
  assert.equal(ok.bot.search.length > 0, !pf);
  assert.deepEqual(ok.bot.carves, [W]);
  assert.equal(ok.c.biomeExitBannedDirs.size, 0);
  const w = await soft(m, pf);
  assert.equal((await step(m, w)).reason, 'biome-exit-dir-ban');
  assert.equal(w.bot.results[3].reason, 'direct-carve-dig');
  assert.equal(w.bot.search.length, pf ? 0 : 4);
  banned(w, 'carveStalls');
  counters(w, faults, tag + ' fourth refusal');
  const next = w.c.biomeExitDir;
  assert.equal((await step(m, w)).reason, 'biome-exit-carve-fail');
  assert.deepEqual(w.bot.carves[4], next);
  assert.equal(w.c.biomeMarchCarveStalls, 1);
  assert.deepEqual(w.c.biomeExitBannedDirs, map([W], base + 180000));
  assert.ok(w.bot.entity.position.equals(point()));
  if (w.c.biomeMarchBestProj !== 0) faults.push(tag + ' stationary projection ' + w.c.biomeMarchBestProj);
  const stalls = [w.c.biomeMarchCarveStalls];
  for (let i = 0; i < 3; i++) {
    await step(m, w, { preferredDir: W });
    assert.deepEqual(w.bot.carves.at(-1), next);
    assert.equal(w.bot.results.at(-1).reason, 'direct-carve-dig');
    stalls.push(w.c.biomeMarchCarveStalls);
  }
  if (!w.c.biomeExitBannedDirs.has(key(next))) faults.push(tag + ' same course, stale preference: stalls=' + stalls);
  else assert.deepEqual(stalls, [1, 2, 3, 0]);
  for (const cause of ['hard-block', 'bridge', 'noProg']) {
    const v = march(pf), { c, bot } = v;
    c.biomeExitBannedDirs = map([E]);
    c.biomeExitBannedDirs.set('1,1', base);
    if (cause === 'hard-block') bot.tile = (x, h, z, r) => x === -1 && !z && h === 1 ? 'obsidian' : wall(x, h, z, r);
    if (cause === 'bridge') bot.reply = () => ({ acted: true, dug: 1, dir: { dx: 0, dz: 1 } });
    if (cause === 'noProg') {
      Object.assign(c, { biomeMarchBestProj: 32, biomeMarchNoProgressTicks: 5, biomeMarchCarveStalls: 2 });
      bot.reply = opts => ({ acted: true, dug: 1, dir: opts.preferredDir });
    }
    const result = await step(m, v);
    banned(v, cause, 2);
    if (cause === 'hard-block') {
      idle(bot);
      assert.equal(result.reason, 'biome-exit-dir-ban');
      const d = c.biomeExitDir;
      bot.tile = (x, h, z, r) => x === d.dx && z === d.dz && !h ? 'obsidian' : wall(x, h, z, r);
      m.useClock({ now: () => base + 1000 });
      try { assert.equal((await step(m, v)).reason, 'biome-exit-dir-ban'); }
      finally { m.useClock({ now: () => base }); }
      assert.equal(c.biomeExitBannedDirs.get(key(d)), base + 181000);
      if (!v.logs.includes('[nether-route] biome-exit ban dir=' + key(d) + ' cause=hard-block bans=3/8'))
        faults.push(tag + ' second distinct hard-block ban missing from telemetry');
    } else assert.equal(result.reason, 'direct-carve');
    if (cause === 'noProg') counters(v, faults, tag + ' noProg');
  }
}

function audit() {
  const diff = (...args) => {
    assert.match(args.join(' '), /^(?:--numstat |--name-only )?(?:ee9c3a9|875ed33) 4cfca0f(?: -- |$)/);
    return execFileSync('git', ['diff', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  };
  const expected = ['biome-exit', 'travel'].map(n => 'agent/src/stages/nether/' + n + '.js');
  const stats = diff('--numstat', 'ee9c3a9', '4cfca0f', '--', 'agent/src/');
  assert.deepEqual(stats.trim().split('\n').map(l => l.split('\t')[2]), expected);
  assert.deepEqual(diff('--name-only', 'ee9c3a9', '4cfca0f').trim().split('\n'), expected);
  const frozen = ['progression', 'selftest', 'insurance'].map(n => ':(glob)agent/src/**/' + n + '.js');
  assert.equal(diff('ee9c3a9', '4cfca0f', '--', ...frozen), '');
  assert.equal(diff('875ed33', '4cfca0f', '--', ...frozen), '');
  assert.doesNotMatch(diff('ee9c3a9', '4cfca0f'), /-(?:44|70|21|37)\b|8,\s*54,\s*-47|-55,\s*49,\s*-56/);
  const lines = code => code.split('\n').length - 1;
  assert.ok(lines(biome) <= 160);
  assert.deepEqual([lines(biome), lines(travel)], [148, 496]);
  const pins = { 'direct-carve': 180, barter: 377, 'cavern-escape': 196, 'gold-route': 199, 'gold-scan': 145,
    'tunnel-recovery': 134, 'tunnel-escape': 319, 'nether-survival': 348, 'combat-reflex': 1386 };
  const file = n => ['stages/nether/', 'stages/', '', 'core/'].map(dir => new URL(dir + n + '.js', src)).find(existsSync);
  for (const [n, count] of Object.entries(pins)) {
    assert.ok(file(n), n);
    assert.equal(lines(read(file(n))), count, n);
  }
  const imports = code => Array.from(code.matchAll(/\b(?:import|export)\s+(?:(?:\*[^'";]*|\{[^}]*\}|\w+)\s+from\s+)?['"]([^'"]+)['"]/g), m => m[1]);
  assert.deepEqual(imports(biome), ['vec3', '../../planner/snapshot.js']);
  assert.doesNotMatch(biome, /pathfinder|goals|scoutGoto/i);
  const graph = new Map(), done = new Set();
  for (const name of readdirSync(nether).filter(n => n.endsWith('.js'))) {
    const url = new URL(name, nether);
    graph.set(url.href, imports(read(url)).map(id => new URL(id, url).href));
  }
  function visit(id, stack) {
    if (done.has(id) || !graph.has(id)) return;
    assert.ok(!stack.includes(id), 'cycle ' + [...stack, id].join(' -> '));
    for (const dep of graph.get(id)) visit(dep, [...stack, id]);
    done.add(id);
  }
  for (const id of graph.keys()) visit(id, []);
  const self = read(new URL(import.meta.url));
  assert.ok(lines(self) <= 500 && /\S\n$/.test(self));
  assert.doesNotMatch(self, /setTimeout\s*\(|[ \t]+$/m);
  for (const bad of ['HE' + 'AD', 'server/' + 'speedrun1', 'git diff ' + '4cfca0f']) assert.ok(!self.includes(bad));
  assert.equal(self.match(/execFileSync\(/g).length, 1);
  return file('combat-reflex');
}

describe('m2s-17 cross-model adversarial QA', () => {
  const warnings = [], onWarning = w => warnings.push(w.message);
  let live;
  before(async () => {
    process.on('warning', onWarning);
    live = await load();
    live.useClock({ now: () => base });
  });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener('warning', onWarning);
    assert.deepEqual(warnings, []);
  });
  it('[QA-1] first step, bounded dry escape and eight active bans', async () => {
    const faults = [];
    tierTwo(live);
    traps(live);
    await allBanned(live, faults);
    await hardWalls(live, faults);
    await limits(live, faults);
    await dry(live);
    assert.deepEqual(faults, []);
  });
  it('[QA-2] macro heading, hemisphere and reclaim', () => {
    const faults = [];
    hemisphere(live);
    compass(live, faults);
    reclaim(live, faults);
    assert.deepEqual(faults, []);
  });
  it('[QA-3] dig refusals, rotations and ban telemetry in both branches', async () => {
    const faults = [];
    for (const pf of [false, true]) await storm(live, pf, faults);
    assert.deepEqual(faults, []);
  });
  it('[QA-4] three independent mutations must fail the same passing probes', async () => {
    const mutants = [
      [tierTwo, 'Tier 2 lost all dry walls', change(biome, 't2 = bansActive < 8', 't2 = false'), travel],
      [hemisphere, 'rear Tier 1 beat forward Tier 2', change(biome, 'front = !macro ||', 'front = true ||'), travel],
      [m => soft(m, true), 'premature dig ban', biome, change(travel,
        'const soft = dc.reason === "direct-carve-dig", hard = !soft || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6; if (hard)',
        'const soft = dc.reason === "direct-carve-dig", hard = !soft || !dirSafe(bot, me, runDir) || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6; if (hard)')]
    ];
    for (const [probe, message, b, t] of mutants) {
      await probe(live);
      const mutant = await load(b, t);
      mutant.useClock({ now: () => base });
      await assert.rejects(async () => probe(mutant), { code: 'ERR_ASSERTION', message: new RegExp(message) });
    }
  });
  it('[QA-5] fixed revisions, frozen files, prototype, static DAG and hygiene', async () => {
    const { CombatReflex } = await import(audit());
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length, 165);
    const digest = s => createHash('sha256').update(s).digest('hex');
    assert.equal(digest(JSON.stringify(names)), 'c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea');
  });
});
