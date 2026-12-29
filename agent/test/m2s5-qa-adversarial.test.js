import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Vec3 } from 'vec3';
import { CombatReflex } from '../src/combat-reflex.js';

const src = new URL('../src/', import.meta.url);
const read = path => readFileSync(new URL(path, src), 'utf8');
const facade = 'combat-reflex.js', magma = 'combat/magma-burn.js', shield = 'combat/shield-eat.js';
const sword = 'iron_sword', materials = ['basalt', 'cobblestone'];
const charge = c => Math.max(c.cfg.cooldownMs, c._weaponChargeMs());
function clock(t) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  return ms => { now += ms; };
}

// One strip of solid ground with a drop on either side. The gap cases have
// good landing cells beyond the first unsafe step.
function arena(C, { hp = 20, d = 2.5, dy = 0, shielded = false, terrain = 'strip',
                    food = 20, held = 'iron_pickaxe', name = 'magma_cube' } = {}) {
  const pos = new Vec3(0.5, 96, 0.5), y0 = pos.y;
  const foe = { id: 2, name, type: 'mob', kind: 'Hostile mobs', isValid: true, height: 1,
    position: pos.offset(Math.sqrt(d*d - dy*dy), dy, 0), velocity: new Vec3(0, 0.3, 0), health: 16 };
  function blockAt(p) {
    const position = p.floored(), { x, z } = position, y = position.y - y0;
    let solid = y === -1 && z === 0;
    if (terrain === 'gap' && x === -1) solid = false;
    if (terrain === 'corner' && y === -1 && x < 0) solid = x === -Math.abs(z);
    if (['tunnel', 'noRoof', 'leftOpen', 'rightOpen'].includes(terrain) && x >= 0 && x <= 4) {
      if (z === 0 && y === 2 && terrain !== 'noRoof') solid = true;
      if ((y === 0 || y === 1) && ((z === -1 && terrain !== 'leftOpen') ||
          (z === 1 && terrain !== 'rightOpen'))) solid = true;
    }
    const lava = terrain === 'lava' && x === -1 && y === 0 && !z;
    return { position, name: solid ? 'netherrack' : lava ? 'lava' : 'air',
      boundingBox: solid ? 'block' : 'empty', shapes: solid ? [[0,0,0,1,1,1]] : [], type: solid ? 1 : lava ? 10 : 0 };
  }
  const slots = Array(46).fill(null);
  ['iron_pickaxe', 'stone_sword', sword, ...materials, 'cooked_porkchop'].forEach((name, i) => {
    slots[36+i] = { name, slot: 36+i, count: 1, type: i+1 };
  });
  if (shielded) slots[45] = { name: 'shield', slot: 45, count: 1 };
  const events = [], hits = [], goals = [], walls = [], changes = [], controls = [];
  let slot = slots.findIndex(i => i?.name === held) - 36;
  const bot = {
    entity: { id: 1, position: pos, velocity: new Vec3(0,0,0), height: 1.8, onGround: true, metadata: [] },
    entities: { 2: foe }, game: { dimension: 'the_nether' }, health: hp, food, blockAt,
    inventory: { slots, items: () => slots.slice(9,45).filter(Boolean) },
    get quickBarSlot() { return slot; },
    set quickBarSlot(i) {
      if (slot !== i) changes.push(slots[i+36]?.name);
      slot = i;
    },
    get heldItem() { return slots[36 + this.quickBarSlot]; },
    setQuickBarSlot(i) { this.quickBarSlot = i; },
    async equip(item, dest) {
      if (dest === 'hand') this.setQuickBarSlot(item.slot - 36);
      events.push('equip:' + item.name);
    },
    pathfinder: { setGoal(g) { if (g) goals.push(g); } },
    setControlState(k, v) { if (v) controls.push(k); }, clearControlStates() {},
    async lookAt(p) { events.push('aim'); this.onAim?.(p); },
    activateItem(off) { events.push(off ? 'block' : 'use'); this.usingHeldItem = true; },
    deactivateItem() { events.push('release'); this.usingHeldItem = false; },
    async consume() { events.push('eat'); this.food = 20; },
    async attack(e) {
      events.push('hit');
      hits.push([this.heldItem.name, e.id, e.position.distanceTo(pos), Date.now()]);
    }
  };
  const c = new C({ bot, cfg: { combat: { enabled: true } }, log() {} });
  // Observe even an attempted wall, including the slot it would consume.
  c._threatWall = async (p, item) => {
    walls.push(item.name);
    await bot.equip(item, 'hand');
    return 1;
  };
  const tick = async () => {
    try { await c._tick(); } finally { clearTimeout(c._magmaSneakOff); }
  };
  return { c, bot, foe, tick, events, hits, goals, walls, changes, controls };
}

function noWall(a, why) {
  assert.deepEqual(a.walls, [], why);
  assert.deepEqual(a.changes.filter(x => materials.includes(x)), [], why);
}
function dry(a) {
  assert.ok(a.goals.length > 0, 'missing retreat');
  for (const g of a.goals) {
    assert.ok(g.x < 0 && g.z === 0 && g.y === a.bot.entity.position.y);
    for (let x = -1; x >= g.x; x--) {
      const p = new Vec3(x, g.y, g.z);
      assert.equal(a.bot.blockAt(p.offset(0,-1,0)).name, 'netherrack');
      assert.equal(a.bot.blockAt(p).name, 'air');
    }
  }
}

async function bare(C) {
  const a = arena(C);
  await a.tick();
  assert.deepEqual(a.hits, [[sword, 2, 2.5, Date.now()]], 'QA-1a sword');
  assert.deepEqual(a.changes, [sword]);
  assert.ok(a.events.indexOf('aim') >= 0 && a.events.indexOf('aim') < a.events.indexOf('hit'));
  noWall(a, 'QA-1a');
  dry(a);
  return a;
}
async function openDoor(C) {
  for (const terrain of ['noRoof', 'leftOpen', 'rightOpen', 'strip']) {
    const a = arena(C, { hp: 12, terrain });
    a.c._lastHitAt = Date.now();
    await a.tick();
    noWall(a, 'QA-2b ' + terrain);
    assert.equal(a.bot.heldItem.name, sword);
    dry(a);
    a.c._lastHitAt -= charge(a.c);
    await a.tick();
    assert.equal(a.hits[0]?.[0], sword);
    noWall(a, terrain);
  }
}
async function reassert(C, eat = false) {
  const a = arena(C, { shielded: true, d: 4.1, held: sword });
  const { c, bot, events } = a;
  await c._startBlock();
  const up = c._shieldUpAt;
  assert.equal(up, Date.now());
  c._blockSince = c._shieldUpAt = c._lastShieldRaiseAt = up - 300;
  bot.usingHeldItem = false;
  assert.equal(c._shieldDropState().reason, 'entityStatusFalse');
  events.length = 0;
  if (eat) bot._eating = true;
  await c._startBlock();
  if (eat) {
    assert.equal(c._eatLockActive(), true);
    assert.deepEqual(events, []);
    return;
  }
  assert.deepEqual(events, ['block'], 'QA-3b immediate');
  assert.equal(bot.usingHeldItem, true);
  assert.deepEqual([c._blockSince, c._shieldUpAt], [up-300, up-300]);
  assert.equal(c._shieldReady(), true);
}

// Resolve imports from their real parents, replacing only the requested modules.
function moduleUrl(path, code, overrides = {}) {
  const linked = code.replace(/(\bfrom\s*)["']([^"']+)["']/g, (_, prefix, spec) => {
    const url = spec.startsWith('.') ? new URL(spec, new URL(path, src)).href : import.meta.resolve(spec);
    return prefix + JSON.stringify(overrides[url] ?? url);
  });
  return 'data:text/javascript;base64,' + Buffer.from(linked).toString('base64');
}
async function load(files) {
  const overrides = {};
  for (const path of [magma, shield]) {
    if (files[path]) overrides[new URL(path, src).href] = moduleUrl(path, files[path]);
  }
  return (await import(moduleUrl(facade, files[facade] ?? read(facade), overrides))).CombatReflex;
}
async function kill(path, from, to, probe, symptom) {
  const code = read(path);
  assert.equal(code.split(from).length, 2);
  await probe(CombatReflex);
  const mutant = await load({ [path]: code.replace(from, to) });
  await assert.rejects(() => probe(mutant), e => e.code === 'ERR_ASSERTION' && e.message.includes(symptom));
}

describe('m2s-5 magma contact', () => {
  const warnings = [], onWarning = w => warnings.push(w.message);
  before(() => process.on('warning', onWarning));
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.off('warning', onWarning);
    assert.deepEqual(warnings, []);
  });

  it('[QA-1] charged sword, dry retreat, food, shield counters and wither control', async t => {
    const advance = clock(t), a = await bare(CombatReflex);
    advance(charge(a.c)-1);
    await a.tick();
    assert.equal(a.hits.length, 1);
    advance(1);
    await a.tick();
    assert.equal(a.hits.length, 2);
    for (const [x, y] of [[3.61, 0], [1, 2.61]]) {
      const b = arena(CombatReflex, { held: sword });
      // Move only during the awaited swing aim, after the initial facing.
      b.c._faceThreat = () => {};
      b.bot.onAim = () => { b.foe.position = b.bot.entity.position.offset(x, y, 0); };
      await b.tick();
      assert.ok(b.events.includes('aim'));
      assert.deepEqual(b.hits, []);
    }
    for (const terrain of ['lava', 'gap', 'corner']) {
      const b = arena(CombatReflex, { terrain });
      await b.tick();
      assert.deepEqual(b.goals, [], terrain);
      assert.deepEqual(b.controls.filter(k => k !== 'sneak'), [], terrain);
      assert.ok(b.controls.includes('sneak'), terrain);
      assert.equal(b.hits[0]?.[0], sword);
    }
    for (const [hp,d,eat] of [[12,2.6,true], [7,2.4,true], [8,2.4,false], [13,2.6,false]]) {
      const b = arena(CombatReflex, { hp, d, food: 12 });
      b.c._lastHitAt = Date.now();
      await b.tick();
      assert.equal(b.events.includes('eat'), eat, JSON.stringify(b.events));
      assert.equal(b.c._eatLockActive(), false);
      assert.equal(b.bot.heldItem.name, sword);
    }
    const b = arena(CombatReflex, { hp: 9, d: 3.5, shielded: true });
    await b.tick();
    advance(249);
    await b.tick();
    assert.deepEqual(b.hits, []);
    for (const delay of [1, charge(b.c)]) {
      advance(delay);
      await b.tick();
      assert.deepEqual(b.events.slice(-3), ['release','hit','block']);
      assert.ok(b.c._blocking && b.bot._shieldUseActive);
    }
    assert.deepEqual(b.hits.map(h => h[0]), [sword,sword]);
    assert.ok(b.hits[1][3] - b.hits[0][3] >= charge(b.c));
    b.bot.health = 8;
    advance(charge(b.c));
    await b.tick();
    assert.equal(b.hits.length, 2);
    assert.ok(b.c._blocking && b.bot._shieldUseActive);
    const w = arena(CombatReflex, { name: 'wither_skeleton', hp: 12 });
    assert.equal(await w.c._witherSkeletonTactic(w.foe, 2.5, 12, Date.now()), true);
    assert.equal(w.walls.length, 1);
    assert.deepEqual(w.hits, []);
    assert.equal(w.bot._combatInterruptTarget, 'wither_skeleton');
    assert.equal(await w.c._witherSkeletonTactic(a.foe, 2.5, 12, Date.now()), false);
  });

  it('[QA-2] no material swaps except unshielded cooldown inside a 1x2 choke', async t => {
    const advance = clock(t);
    for (const terrain of ['tunnel', 'strip', 'gap']) {
      for (const hp of [4,8,12]) {
        const a = arena(CombatReflex, { shielded: true, terrain, hp, d: 2.2 });
        await a.tick();
        advance(300);
        await a.tick();
        noWall(a, 'QA-2a');
        if (hp < 9) assert.deepEqual(a.hits, []);
        assert.ok(a.c._blocking && a.bot._shieldUseActive);
      }
    }
    await openDoor(CombatReflex);
    for (const [hp,d,cooling,allowed] of [[12,2.2,true,true], [12,2.19,true,false],
      [13,2.2,true,false], [12,2.2,false,false]]) {
      const a = arena(CombatReflex, { terrain: 'tunnel', hp, d });
      if (cooling) a.c._lastHitAt = Date.now();
      await a.tick();
      if (allowed) {
        assert.equal(a.walls.length, 1);
        assert.ok(materials.includes(a.walls[0]));
        assert.deepEqual(a.changes, [sword, a.walls[0], sword]);
      } else noWall(a, 'QA-2c');
      assert.equal(a.hits.length, cooling ? 0 : 1);
    }
  });

  it('[QA-3] early shield, surviving false status and eating lock', async t => {
    clock(t);
    for (const [d,dy,block] of [[5.5,0,true], [6,3.5,true], [6.8,0,false], [5.5,4.2,false]]) {
      const a = arena(CombatReflex, { shielded: true, d, dy, held: sword });
      await a.tick();
      assert.equal(a.events.includes('block'), block, JSON.stringify([d, dy, a.events]));
      assert.equal(a.c._blocking, block);
      assert.deepEqual(a.hits, []);
    }
    await reassert(CombatReflex);
    await reassert(CombatReflex, true);
    const a = arena(CombatReflex, { d: 5.5, shielded: true, held: 'cooked_porkchop' });
    a.bot._eating = true;
    await a.tick();
    assert.ok(a.c._eatLockActive());
    assert.deepEqual(a.events.filter(e => e !== 'aim'), []);
  });

  it('[QA-4] each baseline passes and its single in-memory mutant fails', async t => {
    clock(t);
    await kill(magma, 'if (dist > reach ||', 'if (!shielded || dist > reach ||', bare, 'QA-1a sword');
    await kill(magma, '&& fullBlock(at(0, 2))', '&& true', openDoor, 'QA-2b noRoof');
    await kill(shield, 'if (cube || now -', 'if (now -', reassert, 'QA-3b immediate');
  });

  it('[QA-5] fixed revisions, method contract, module graph and hygiene', async () => {
    assert.ok(process.listeners('warning').includes(onWarning));
    await audit();
  });
});

const pair = ['bd8a3e7', '693ac5a'], frozenPair = ['875ed33', '693ac5a'];
function diff(refs, flag, ...paths) {
  assert.ok(refs === pair || refs === frozenPair);
  return execFileSync('git', ['diff', flag, ...refs, '--', ...paths], {
    cwd: new URL('../../', import.meta.url), encoding: 'utf8', stdio: ['ignore','pipe','pipe']
  });
}

// Undo just the pinned hunks in memory to compare the actual prototype names.
function prior(path, patch) {
  const lines = read(path).split('\n');
  const chunks = patch.split(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@.*\n/m);
  assert.ok(chunks.length > 1);
  while (chunks.length > 1) {
    const body = chunks.pop().trimEnd().split('\n');
    const count = Number(chunks.pop() ?? 1);
    const start = Number(chunks.pop()) - Number(count > 0);
    const content = sign => body.filter(s => s.startsWith(sign)).map(s => s.slice(1));
    assert.deepEqual(lines.splice(start, count, ...content('-')), content('+'));
  }
  return lines.join('\n');
}

function graph() {
  const edges = new Map(), cycles = [], done = new Set();
  for (const file of readdirSync(new URL('combat/', src)).filter(f => f.endsWith('.js'))) {
    const path = 'combat/' + file, code = read(path), imports = [];
    assert.doesNotMatch(code, /^(?:export\s+)?(?:let|var)\s/m, path);
    for (const m of code.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
      const url = new URL(m[1], new URL(path, src));
      assert.notEqual(url.href, new URL(facade, src).href, path);
      if (url.href.startsWith(src.href + 'combat/')) imports.push(url.href.slice(src.href.length));
    }
    edges.set(path, imports);
  }
  function visit(path, stack) {
    if (stack.includes(path)) return cycles.push([...stack, path]);
    if (done.has(path)) return;
    for (const next of edges.get(path)) visit(next, [...stack, path]);
    done.add(path);
  }
  for (const path of edges.keys()) visit(path, []);
  assert.deepEqual(cycles, []);
}

async function audit() {
  const paths = [facade, magma, shield], expected = paths.map(p => 'agent/src/' + p).sort();
  const stat = diff(pair, '--numstat', 'agent/src/');
  assert.deepEqual(stat.trim().split('\n').map(l => l.split('\t')[2]).sort(), expected);
  assert.deepEqual(diff(pair, '--name-only').trim().split('\n').sort(), expected);
  const frozen = ['progression', 'selftest', 'insurance'].map(n => ':(glob)**/' + n + '.js');
  for (const refs of [pair, frozenPair]) assert.equal(diff(refs, '--name-only', ...frozen), '');
  const old = {};
  for (const path of paths) {
    assert.ok(read(path).trimEnd().split('\n').length <= 1500);
    const patch = diff(pair, '--unified=0', 'agent/src/' + path);
    for (const line of patch.split('\n').filter(l => l.startsWith('+'))) {
      for (const xyz of line.matchAll(/(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\b/g)) {
        // Only relative at(dx,dy,dz) probes of the cell and its neighbours.
        assert.ok(line.slice(0,xyz.index).endsWith('at(') &&
          xyz.slice(1).every(n => Math.abs(n) <= 2), line);
      }
    }
    old[path] = prior(path, patch);
  }
  const names = C => Object.getOwnPropertyNames(C.prototype).sort();
  const priorClass = await load(old);
  const live = names(CombatReflex), base = names(priorClass);
  assert.equal(live.length, 165);
  assert.deepEqual(live, base);
  assert.equal(String(CombatReflex.prototype._witherSkeletonTactic),
    String(priorClass.prototype._witherSkeletonTactic));
  const code = read(facade);
  const anchors = [...code.matchAll(/^(install\w+)\(CombatReflex\.prototype\);$/gm)].map(m => m[1]);
  assert.deepEqual(anchors, ['installShieldEat','installThreats','installMovement','installMagmaBurn','installMelee']);
  const checked = code.replace(/^installShieldEat\(/m, `
const checked = new Proxy(CombatReflex.prototype, {
  set(proto, name, value) {
    if (Object.hasOwn(proto, name)) throw Error('method collision ' + name);
    return Reflect.set(proto, name, value);
  }
});
installShieldEat(`).replace(/^(install\w+)\(CombatReflex\.prototype\);$/gm, '$1(checked);');
  assert.deepEqual(names(await load({ [facade]: checked })), live);
  graph();

  const self = read(import.meta.url);
  assert.ok(self.split('\n').length-1 <= 480);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+$/m);
  for (const forbidden of ['HE'+'AD', 'server/'+'speedrun1', 'set'+'Timeout(', 'git'+' diff']) {
    assert.ok(!self.includes(forbidden));
  }
  assert.equal(self.match(/execFileSync\(/g)?.length, 1);
  assert.match(self, /execFileSync\('git', \['diff', flag, \.\.\.refs, '--'/);
}
