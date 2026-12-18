// Живой Директор (live/): срез рельефа → карта, кадры плагину, подтверждения, события, переезд карты, Система A.
// «Плагин» здесь — кинематический мир с той же семантикой кадра, что DirectorHost.java: engage — идти к стримеру
// и бить (дальний бой), move — идти к точке, hold — стоять, windup — стоять и предупреждать, lunge — рывок с одним
// ударом (только после 10 тиков предупреждения, как StrikeGuard); события mob_hurt/mob_died/bot_hurt уходят в ack.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveDirector, LIVE, KIND_TITLES } from "../live/live-director.js";
import { LiveTerrain, decodeSlice, CELL } from "../live/terrain.js";
import { SOLID, WATER } from "../src/grid.js";
import { AIDirector } from "../src/director.js";
import { CharacterEngine } from "../../character-engine/src/engine.js";

// Пороги времени: жёсткие — только в замере (npm run test:perf, по одному файлу, MAINCRAFT_PERF=1); в общем
// параллельном прогоне npm test — запас ×10, чтобы ловить поломку, а не соседей по ядрам (внешний критик, раунд 0).
const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Срез как у TerrainSlice.toJson(): cls(x, z) → класс, floor(x, z) → абсолютный пол. */
function slice({ x0, z0, w = 112, d = 112, refY = 64, cls = () => CELL.floor, floor = () => refY }) {
  const c = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      c[i] = cls(x0 + gx, z0 + gz);
      if (c[i] <= CELL.lava) {
        dy[i] = floor(x0 + gx, z0 + gz) - refY;
        reached++;
      }
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: b64(c), dy: b64(new Uint8Array(dy.buffer)) };
}

/** Мир «плагина»: стример, мобы Директора, кадры и события. */
class FakePaper {
  constructor({ wall = null, immortal = true, senses = null } = {}) {
    this.tick = 0;
    this.senses = senses; // состояние стримера в ack (плагин M16) или null (старый плагин)
    this.noiseQueue = [];
    this.refused = 0;
    this.allowed = 0;
    this.nextId = 1000;
    this.streamer = { id: 1, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
    this.mobs = new Map();
    this.events = [];
    this.wall = wall;
    this.immortal = immortal;
    this.frames = [];
    this.spawnedKinds = {};
    this.labels = new Map();
    this.modes = {};
    this.hidden = new Set(); // в мире есть, но в снимок не попадают (дальше радиуса моста)
  }

  entities() {
    const m = new Map([[1, { ...this.streamer }]]);
    for (const e of this.mobs.values()) if (!this.hidden.has(e.id)) m.set(e.id, { id: e.id, type: e.kind, x: e.x, y: e.y, z: e.z, yaw: 0, hp: e.hp, maxHp: e.maxHp, flags: 16 });
    return m;
  }

  frame(f) {
    this.frames.push(f);
    const spawned = [];
    const failed = [];
    for (const id of f.despawn) this.mobs.delete(id);
    for (const s of f.spawn) {
      if (this.wall && this.wall(Math.floor(s.x), Math.floor(s.z))) {
        failed.push({ did: s.did, reason: "no_spot" });
        continue;
      }
      const id = this.nextId++;
      this.mobs.set(id, { id, did: s.did, kind: s.kind, x: s.x, y: s.y, z: s.z, hp: 20, maxHp: 20, mode: "engage", goal: null, speed: 1, cd: 0 });
      this.spawnedKinds[s.kind] = (this.spawnedKinds[s.kind] ?? 0) + 1;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of f.orders) {
      const m = this.mobs.get(o.id);
      if (!m) {
        missing.push(o.id);
        continue;
      }
      if (o.mode === "windup" && m.mode !== "windup") m.windupAt = this.tick;
      if (o.mode === "lunge" && m.mode !== "lunge") {
        m.armedAt = m.windupAt != null ? Math.max(this.tick, m.windupAt + 10) : Infinity;
        m.struck = false;
      }
      if (o.mode !== "windup" && o.mode !== "lunge") m.windupAt = null;
      m.mode = o.mode;
      if (o.look) m.look = o.look;
      if (o.ability) (this.abilities ??= []).push({ id: o.id, ...o.ability });
      if (o.mode === "move") m.goal = { x: o.x, y: o.y, z: o.z };
      if (o.label) this.labels.set(o.id, o.label);
      this.modes[o.mode] = (this.modes[o.mode] ?? 0) + 1;
    }
    const events = this.events;
    this.events = [];
    const ack = { spawned, failed, missing, alive: this.mobs.size, events, dirty: false };
    if (this.senses) ack.streamer = { ...this.senses };
    return ack;
  }

  step() {
    this.tick++;
    const s = this.streamer;
    for (const m of this.mobs.values()) {
      let tx = null;
      let tz = null;
      const lunging = m.mode === "lunge" && this.tick >= m.armedAt && !m.struck;
      if (m.mode === "engage" || lunging) {
        tx = s.x;
        tz = s.z;
      } else if (m.mode === "move" && m.goal) {
        tx = m.goal.x;
        tz = m.goal.z;
      }
      if (tx !== null) {
        const dx = tx - m.x;
        const dz = tz - m.z;
        const d = Math.hypot(dx, dz);
        const v = Math.min(d, 0.12 * m.speed);
        if (d > 1e-6) {
          const nx = m.x + (dx / d) * v;
          const nz = m.z + (dz / d) * v;
          if (!this.wall || !this.wall(Math.floor(nx), Math.floor(nz))) {
            m.x = nx;
            m.z = nz;
          }
        }
      }
      if (m.cd > 0) m.cd--;
      if ((m.mode === "engage" || m.mode === "lunge") && Math.hypot(s.x - m.x, s.z - m.z) < 1.6 && m.cd === 0) {
        // StrikeGuard: ближний удар — только в окне рывка после 10 тиков предупреждения, один за рывок
        const melee = !["skeleton", "pillager", "witch", "creeper"].includes(m.kind);
        if (melee && !(m.mode === "lunge" && this.tick >= m.armedAt && this.tick <= m.armedAt + 20 && !m.struck)) {
          this.refused++;
          continue;
        }
        if (m.mode === "lunge") m.struck = true;
        this.allowed++;
        m.cd = 20;
        this.events.push({ type: "bot_hurt", by: m.id, amount: 1.5, via: "melee" });
        if (!this.immortal) s.hp = Math.max(0, s.hp - 1.5);
      }
    }
  }

  /** Стример бьёт ближайшего моба (для mob_hurt и mob_died). */
  strike(amount) {
    let best = null;
    for (const m of this.mobs.values()) if (!best || Math.hypot(m.x - this.streamer.x, m.z - this.streamer.z) < Math.hypot(best.x - this.streamer.x, best.z - this.streamer.z)) best = m;
    if (!best) return null;
    best.hp -= amount;
    this.events.push({ type: "mob_hurt", id: best.id, amount, byBot: true, via: "melee" });
    if (best.hp <= 0) {
      this.mobs.delete(best.id);
      this.events.push({ type: "mob_died", id: best.id, byBot: true, x: best.x, y: best.y, z: best.z });
    }
    return best;
  }
}

/** Связка: адаптер + мир, синхронно, со своими часами (50 мс на тик). */
function rig({ stressMobs = 24, seed = "live-test", wall = null, engine = null, labels = true, style = "alien", senses = null, profile = null } = {}) {
  let ms = 0;
  const live = new LiveDirector({ seed, stressMobs, engine, labels, now: () => ms, style, profile });
  const paper = new FakePaper({ wall, senses });
  const terrainFor = (req) =>
    slice({ x0: req.x0, z0: req.z0, w: req.w, d: req.d, cls: (x, z) => (wall && wall(x, z) ? CELL.wall : CELL.floor) });
  const out = { live, paper, terrains: 0, frames: 0, ms: () => ms };
  out.run = (ticks, onTick = null) => {
    for (let k = 0; k < ticks; k++) {
      ms += 50;
      paper.step();
      live.observe({ entities: paper.entities(), streamerId: 1, tick: paper.tick });
      const r = live.step();
      if (r.terrain) {
        out.terrains++;
        live.setTerrain(terrainFor(r.terrain));
      }
      if (r.frame) {
        out.frames++;
        live.applyAck(paper.frame(r.frame));
      }
      if (onTick) onTick(k, r);
    }
  };
  return out;
}

test("LiveTerrain: классы → карта, высота над местной землёй, столб и обрыв", () => {
  // плато x ≥ 20 на +1 (ступень), столб стримера в (5, 5) на +3, вода в x 10..12, стена z = 30
  const s = slice({
    x0: 0,
    z0: 0,
    w: 40,
    d: 40,
    cls: (x, z) => (z === 30 ? CELL.wall : x >= 10 && x <= 12 ? CELL.water : CELL.floor),
    floor: (x, z) => (x === 5 && z === 5 ? 67 : x >= 20 ? 65 : 64),
  });
  const t = LiveTerrain.fromData(s);
  const g = t.grid;
  assert.equal(g.h[g.idx(0, 0)], 0);
  assert.equal(g.h[g.idx(5, 5)], 3, "столб в 3 блока над соседями — стена для пешего");
  assert.equal(g.h[g.idx(20, 0)], 1, "край ступени — h 1");
  assert.equal(g.h[g.idx(25, 0)], 0, "середина плато — ровный пол");
  assert.equal(g.liquid[g.idx(11, 0)], WATER);
  assert.equal(g.h[g.idx(3, 30)], SOLID);
  assert.equal(t.relY(5.5, 67, 5.5), 3, "стример на столбе: y 3 над землёй");
  assert.equal(t.relY(25.5, 65, 0.5), 0);
  assert.equal(t.floorOf(g.idx(3, 30)), null);
  assert.equal(t.floorOf(g.idx(25, 0)), 65);
  // тот же срез ещё раз (плагин освежает срез раз в refreshMs и без изменений): версия карты не растёт,
  // поля путей и цены клеток из кеша остаются верными
  const v0 = g.version;
  assert.equal(t.update(decodeSlice(s)), false);
  assert.equal(g.version, v0, "освежение без изменений не меняет версию карты");
  assert.equal(t.unchanged, 1);
  // та же область с другим рельефом — заливка с ростом версии; другая — исключение
  const v = g.version;
  assert.equal(t.update(decodeSlice(slice({ x0: 0, z0: 0, w: 40, d: 40 }))), true);
  assert.ok(g.version > v);
  assert.equal(g.h[g.idx(5, 5)], 0);
  assert.equal(g.liquid[g.idx(11, 0)], 0, "вода ушла вместе с прежним срезом");
  assert.equal(t.updates, 2);
  assert.equal(t.unchanged, 1);
  assert.throws(() => t.update(decodeSlice(slice({ x0: 8, z0: 0, w: 40, d: 40 }))));
});

test("Выход из воды на живом рельефе: пруд на блок ниже берега, клетка берега у воды — ступень (h 1), и она годится", () => {
  // как пруд director-alien.mjs и любой пруд вровень с травой: ноги пловца — в верхнем блоке воды, на блок ниже
  // пола берега; в срезе пол воды 63, берега 64
  const pond = (x, z) => x >= 20 && x <= 26 && z >= 20 && z <= 26;
  const s = slice({ x0: 0, z0: 0, w: 48, d: 48, cls: (x, z) => (pond(x, z) ? CELL.water : CELL.floor), floor: (x, z) => (pond(x, z) ? 63 : 64) });
  const g = LiveTerrain.fromData(s).grid;
  assert.equal(g.h[g.idx(19, 23)], 1, "берег у воды — ступень над водой");
  assert.equal(g.h[g.idx(17, 23)], 0);
  const d = new AIDirector({ seed: "bank", grid: g, spawn: () => null, style: "alien" });
  const east = d.waterExit(21.5, 23.5, 0.1, 0);
  assert.ok(east && east.x === 27.5 && Math.abs(east.z - 23.5) <= 1, `плывёт на восток — восточный берег у воды: ${JSON.stringify(east)}`);
  const still = d.waterExit(23.5, 21.5, 0, 0);
  assert.ok(still && still.z === 19.5, `стоит у северного края — северный берег: ${JSON.stringify(still)}`);
  for (const p of [east, still]) assert.equal(g.liquid[g.cellAt(p.x, p.z)], 0);
});

test("Освежение среза без изменений: поля путей Директора не строятся заново", () => {
  const W = 48;
  const live = new LiveDirector({ seed: 3, now: () => 0, maxAlive: 4 });
  const s = slice({ x0: 0, z0: 0, w: W, d: W, cls: (x, z) => (x === 20 && z > 4 && z < 40 ? CELL.wall : CELL.floor) });
  live.setTerrain(s);
  const dir = live.dir;
  const goal = dir.grid.idx(30, 24);
  const f = dir.fieldFor("walker", goal);
  assert.ok(f, "поле построено");
  const built = dir.fieldsBuilt;
  live.setTerrain(slice({ x0: 0, z0: 0, w: W, d: W, cls: (x, z) => (x === 20 && z > 4 && z < 40 ? CELL.wall : CELL.floor) }));
  assert.equal(dir.fieldFor("walker", goal, false), f, "тот же срез: поле берётся из кеша");
  assert.equal(dir.fieldsBuilt, built);
  // стену проломили: срез другой — версия выросла, старое поле больше не подходит
  live.setTerrain(slice({ x0: 0, z0: 0, w: W, d: W, cls: (x, z) => (x === 20 && z > 4 && z < 40 && z !== 24 ? CELL.wall : CELL.floor) }));
  assert.equal(dir.fieldFor("walker", goal, false), null, "рельеф изменился: поле из кеша не берётся");
  assert.equal(live.terrain.updates, 2);
  assert.equal(live.terrain.unchanged, 1);
});

test("decodeSlice: битые срезы отклоняются", () => {
  const ok = slice({ x0: 0, z0: 0, w: 16, d: 16 });
  assert.doesNotThrow(() => decodeSlice(ok));
  assert.throws(() => decodeSlice(null));
  assert.throws(() => decodeSlice({ ...ok, w: 4 }));
  assert.throws(() => decodeSlice({ ...ok, w: 129 }));
  assert.throws(() => decodeSlice({ ...ok, x0: 1.5 }));
  assert.throws(() => decodeSlice({ ...ok, cls: b64(new Uint8Array(10)) }));
  assert.throws(() => decodeSlice({ ...ok, cls: b64(new Uint8Array(256).fill(9)) }));
  assert.throws(() => decodeSlice({ ...ok, dy: 5 }));
});

test("стресс на поддельном Paper: сцена держит 20–24 моба, кадры 10 Гц, приказы и подписи", () => {
  const r = rig({ stressMobs: 24 });
  let alive = [];
  r.run(800, (k) => {
    if (k >= 200) alive.push(r.live.alive());
  });
  const { live, paper } = r;
  assert.equal(live.stats.reanchors, 0, "стример стоит: карта не переезжает");
  assert.equal(r.terrains, 4, "срез освежается раз в 10 с в той же области");
  assert.ok(Math.abs(r.frames - 400) <= 10, `кадров ${r.frames} за 800 тиков`);
  assert.ok(Math.min(...alive) >= 20 && Math.max(...alive) <= 24, `живых ${Math.min(...alive)}..${Math.max(...alive)}`);
  assert.ok((paper.modes.engage ?? 0) > 0 && (paper.modes.move ?? 0) > 0, JSON.stringify(paper.modes));
  assert.ok(Object.keys(paper.spawnedKinds).length >= 6, JSON.stringify(paper.spawnedKinds));
  const labels = [...paper.labels.values()];
  assert.ok(labels.length >= 20);
  assert.ok(labels.every((l) => Object.values(KIND_TITLES).some((k) => l.startsWith(k)) && l.includes(" · ") && l.length <= 40), labels.slice(0, 3).join(" | "));
  // каждый кадр в пределах протокола плагина
  for (const f of paper.frames) {
    assert.ok(f.spawn.length <= LIVE.maxSpawnPerFrame && f.orders.length <= LIVE.maxOrdersPerFrame && f.despawn.length <= 64);
    assert.ok(JSON.stringify(f).length < 16 * 1024);
  }
  const st = live.state();
  assert.equal(st.alive, live.alive());
  assert.ok(st.tickMs.p99 < budget(10), `тик Директора p99 ${st.tickMs.p99} мс`);
  assert.ok(st.stats.events > 0, "удары по стримеру дошли до Директора");
  assert.ok(["scout", "pressure", "peak", "relief"].includes(st.phase));
});

test("отказ появления, пропажа и смерть: Директор забывает моба, сцена пополняется", () => {
  const r = rig({ stressMobs: 10 });
  r.run(100);
  const { live, paper } = r;
  assert.equal(live.alive(), 10);
  // моб пропал из снимков мира без смерти (ушёл за радиус моста): через lostMs забыт, сущность — в уборку
  const [gone] = paper.mobs.keys();
  const goneDid = live.byEntity.get(gone);
  paper.hidden.add(gone);
  r.run(Math.ceil(LIVE.lostMs / 50) + 4);
  assert.equal(live.proxies.has(goneDid), false);
  assert.equal(live.dir.brains.has(goneDid), false);
  assert.equal(live.stats.dropped.lost, 1);
  assert.equal(paper.mobs.has(gone), false, "плагину ушла уборка (despawn)");
  // смерть от стримера: mob_died → Директор (unregister) и адаптер
  const dead = paper.strike(100);
  const deadDid = live.byEntity.get(dead.id);
  r.run(4);
  assert.equal(live.proxies.has(deadDid), false);
  assert.equal(live.dir.brains.has(deadDid), false);
  assert.equal(live.stats.dropped.died, 1);
  r.run(40);
  assert.equal(live.alive(), 10, "сцена пополнена");
  // приказ мобу, которого плагин уже не знает: missing → забыт
  const [some] = paper.mobs.keys();
  const someDid = live.byEntity.get(some);
  paper.mobs.delete(some);
  live.sent.delete(someDid); // приказ уйдёт в следующем кадре
  r.run(3);
  assert.equal(live.proxies.has(someDid), false);
  assert.equal(live.stats.dropped.missing, 1);
});

test("точки в стене: плагин отказывает (no_spot), Директор не держит призраков", () => {
  // половина карты (x < 0) — стена в срезе, но плагин отказывает и в полосе x 0..3 (там «лава»)
  const wall = (x) => x < 0;
  const r = rig({ stressMobs: 12, wall });
  r.paper.wall = (x) => x < 4;
  r.run(300);
  const { live } = r;
  assert.ok((live.stats.spawnFailed.no_spot ?? 0) > 0, JSON.stringify(live.stats.spawnFailed));
  assert.equal(live.proxies.size, live.dir.mobs.size, "адаптер и Директор знают одних и тех же мобов");
  for (const p of live.proxies.values()) assert.ok(p.wx >= 4 || p.entityId == null);
});

test("стример ушёл: новая карта, Директор переезжает с мобами, отрядами и памятью (rebase)", () => {
  const r = rig({ stressMobs: 12 });
  r.run(200);
  const { live, paper } = r;
  const before = new Set(live.proxies.keys());
  const firstDir = live.dir;
  // что мобы знали: точка памяти в координатах мира и отряд
  const x0 = live.terrain.x0;
  const z0 = live.terrain.z0;
  const known = new Map();
  for (const [did, b] of firstDir.brains) known.set(did, { wx: b.mem.x + x0, wz: b.mem.z + z0, tick: b.mem.tick, squad: firstDir.squads.of(did)?.id ?? null });
  const heat = firstDir.map.hottest();
  // стример уходит на 30 блоков — мобы идут следом
  let moved = null;
  for (let k = 0; k < 60; k++) {
    paper.streamer.x += 0.5;
    r.run(1);
    if (!moved && live.stats.reanchors === 1) {
      moved = { dx: x0 - live.terrain.x0, dz: z0 - live.terrain.z0 };
      // в тот же тик: память мозгов — та же точка мира, отряды те же, жар карты сдвинут
      for (const [did, k0] of known) {
        const b = live.dir.brains.get(did);
        if (!b || b.mem.tick !== k0.tick) continue;
        assert.ok(Math.abs(b.mem.x + live.terrain.x0 - k0.wx) < 1e-6 && Math.abs(b.mem.z + live.terrain.z0 - k0.wz) < 1e-6, "точка памяти — та же точка мира");
      }
      if (heat) {
        const h2 = live.dir.map.hottest();
        assert.ok(h2 && Math.abs(h2.x - (heat.x + moved.dx)) <= 4 && Math.abs(h2.z - (heat.z + moved.dz)) <= 4, "жар карты переехал");
      }
    }
  }
  assert.equal(live.dir, firstDir, "тот же Директор: ничего не забыто");
  assert.equal(live.stats.reanchors, 1);
  assert.ok(moved && moved.dx !== 0, "срез сдвинулся");
  const squadsKept = [...known].filter(([did, k0]) => k0.squad != null && live.dir.squads.of(did)?.id === k0.squad).length;
  assert.ok(squadsKept >= 1, "отряды сохранились");
  const c = live.terrain.center();
  assert.ok(Math.abs(c.x - paper.streamer.x) < 25);
  const kept = [...before].filter((d) => live.proxies.has(d));
  assert.ok(kept.length >= 8, `перешли ${kept.length} из ${before.size}`);
  for (const d of kept) assert.ok(live.dir.brains.has(d));
  assert.equal(live.proxies.size, live.dir.mobs.size);
  r.run(200);
  assert.ok(live.alive() >= 10);
});

test("Места, где стример прятался: при переезде среза — та же точка мира; в следующую сессию — в координатах мира", () => {
  const r = rig({ stressMobs: 4 });
  r.run(40);
  const { live, paper } = r;
  const wx = live.terrain.x0 + 20;
  const wz = live.terrain.z0 + 30;
  live.dir.alien.habits.rememberSpot(20, 30);
  for (let k = 0; k < 80 && live.stats.reanchors === 0; k++) {
    paper.streamer.x += 0.5;
    r.run(1);
  }
  assert.equal(live.stats.reanchors, 1, "срез переехал");
  const sp = live.dir.alien.habits.spots[0];
  assert.ok(Math.abs(sp.x + live.terrain.x0 - wx) < 1e-6 && Math.abs(sp.z + live.terrain.z0 - wz) < 1e-6, "та же точка мира");
  assert.deepEqual(live.alienState(live.dir).habits.spots, [{ x: wx, z: wz }], "в состоянии для оверлея — координаты мира");
  live.reset();
  assert.deepEqual(live.habits.spots, [{ x: wx, z: wz }], "между сессиями — координаты мира");
  // следующая сессия начинается на другом срезе: место — снова в координатах её карты
  const next = new LiveDirector({ seed: "next", now: () => 0, stressMobs: 4, habits: live.habits });
  next.setTerrain(slice({ x0: wx - 50, z0: wz - 40 }));
  assert.deepEqual(next.dir.alien.habits.spots, [{ x: 50, z: 40 }]);
});

test("Система A: личности мобов, карточки с id сущности мира, подписи можно выключить", () => {
  let ms = 0;
  const engine = new CharacterEngine({ seed: "live-personas", now: () => ms, idleSec: 2 });
  const r = rig({ stressMobs: 8, engine, labels: false });
  const cards = [];
  r.run(400, (k) => {
    ms = r.ms();
    if (k % 5 === 0) cards.push(...r.live.updatePersonas(0.25));
  });
  assert.ok(cards.length > 0, "карточки есть");
  const ids = new Set(r.paper.mobs.keys());
  for (const c of cards) {
    assert.equal(typeof c.entityId, "number");
    assert.ok(typeof c.name === "string" && c.name.length > 0);
    assert.ok(typeof c.type === "string");
  }
  assert.ok(cards.some((c) => ids.has(c.entityId)));
  assert.equal(r.paper.labels.size, 0, "подписи выключены");
  assert.ok(r.paper.frames.every((f) => f.labels === false));
  // убитые мобы уходят и из Системы A
  const dead = r.paper.strike(100);
  const did = r.live.byEntity.get(dead.id);
  const key = r.live.proxies.get(did).personaKey;
  r.run(4);
  assert.equal(engine.has(key), false);
});

test("Система A: реплика появления раньше подтверждения моба ждёт id сущности и не теряется", () => {
  let ms = 0;
  const engine = new CharacterEngine({ seed: "live-hold", now: () => ms });
  const live = new LiveDirector({ seed: "live-hold", stressMobs: 4, engine, now: () => ms });
  const paper = new FakePaper();
  let inFlight = null; // кадр с появлениями ушёл, подтверждения ещё нет
  for (let k = 0; k < 40 && !inFlight; k++) {
    ms += 50;
    paper.step();
    live.observe({ entities: paper.entities(), streamerId: 1, tick: paper.tick });
    const r = live.step();
    if (r.terrain) live.setTerrain(slice({ x0: r.terrain.x0, z0: r.terrain.z0, w: r.terrain.w, d: r.terrain.d }));
    if (r.frame?.spawn.length) inFlight = r.frame;
    else if (r.frame) live.applyAck(paper.frame(r.frame));
  }
  assert.ok(inFlight, "кадр с появлениями");
  ms += 250;
  assert.deepEqual(live.updatePersonas(0.25), [], "мобы не подтверждены — наружу ничего");
  const held = [...live.personaHold.values()];
  assert.equal(held.length, inFlight.spawn.length, "карточка каждого нового моба ждёт подтверждения");
  assert.ok(held.some((h) => h.u.line), "реплика появления среди них");
  live.applyAck(paper.frame(inFlight));
  ms += 250;
  const out = live.updatePersonas(0.25);
  const ids = new Set(paper.mobs.keys());
  assert.ok(out.some((c) => c.line && ids.has(c.entityId)), "реплика ушла с id сущности мира");
  assert.ok(out.length >= held.length && live.personaHold.size === 0);
  // сброс сцены снимает и ожидающие карточки
  live.reset();
  assert.equal(live.personaHold.size, 0);
});

test("кадр не дошёл: появления сняты, приказы уйдут снова; reset чистит сцену", () => {
  const r = rig({ stressMobs: 6 });
  r.run(2); // срез есть, Директор создан; появления начнутся со следующего тика
  const { live } = r;
  // следующий кадр с появлениями «теряется»
  let lost = null;
  for (let k = 0; k < 20 && !lost; k++) {
    r.paper.step();
    live.observe({ entities: r.paper.entities(), streamerId: 1, tick: r.paper.tick });
    const s = live.step();
    if (s.frame && s.frame.spawn.length) lost = s.frame;
    else if (s.frame) live.applyAck(r.paper.frame(s.frame));
  }
  assert.ok(lost);
  const dids = lost.spawn.map((s) => s.did);
  live.frameFailed(lost, "timeout");
  for (const d of dids) assert.equal(live.proxies.has(d), false);
  assert.ok((live.stats.spawnFailed.timeout ?? 0) >= dids.length);
  r.run(100);
  assert.equal(live.alive(), 6);
  live.reset();
  assert.equal(live.proxies.size, 0);
  assert.equal(live.dir, null);
  assert.equal(live.state().alive, 0);
});

test("Ближний бой живьём — только предупреждение и рывок: windup ≥ 10 тиков до lunge, взгляд на точку памяти", () => {
  const r = rig({ stressMobs: 0, seed: "live-strike" });
  const { live, paper } = r;
  const windupAt = new Map();
  const gaps = [];
  let meleeEngage = 0;
  let windupLook = 0;
  let windups = 0;
  r.run(3000, () => {
    const f = paper.frames.at(-1);
    if (!f || f.seen) return;
    f.seen = true;
    for (const o of f.orders) {
      const m = paper.mobs.get(o.id);
      if (!m) continue;
      const ranged = ["skeleton", "pillager", "witch", "creeper"].includes(m.kind);
      if (o.mode === "engage" && !ranged) meleeEngage++;
      if (o.mode === "windup") {
        windups++;
        if (o.look && Number.isFinite(o.look.x) && Number.isFinite(o.look.y)) windupLook++;
        if (!windupAt.has(o.id)) windupAt.set(o.id, live.tickNo);
      } else if (o.mode === "lunge") {
        if (windupAt.has(o.id)) gaps.push(live.tickNo - windupAt.get(o.id));
        windupAt.delete(o.id);
      } else windupAt.delete(o.id);
    }
  });
  assert.equal(meleeEngage, 0, "ближний бой не отдаётся ванильному ИИ");
  assert.ok(windups > 0 && gaps.length > 0, `предупреждений ${windups}, рывков ${gaps.length}`);
  assert.equal(windupLook, windups, "предупреждая, моб смотрит на точку");
  for (const g of gaps) assert.ok(g >= 10, `рывок через ${g} тиков после начала предупреждения`);
  assert.ok(paper.allowed > 0, "удары по стримеру были");
  assert.ok(live.state().stats.windups > 0 && live.state().stats.lunges > 0);
});

test("Чувства живьём: шумы и состояние стримера от плагина, своих шагов Директор тогда не выдумывает", () => {
  const r = rig({ stressMobs: 6, seed: "live-senses", senses: { sneaking: true, sprinting: false, invisible: false, light: 3, inWater: false } });
  const { live, paper } = r;
  r.run(60);
  assert.equal(live.pluginSenses, true);
  assert.equal(live.bot.sneaking, true);
  assert.equal(live.bot.light, 3);
  // шум от плагина: в координатах мира → карта Директора
  paper.events.push({ type: "noise", kind: "block_place", x: 4.5, y: 64, z: 6.5, radius: 8 });
  paper.events.push({ type: "noise", kind: "step", x: 1e9, y: 64, z: 0, radius: 8 }); // вне среза — мимо
  paper.events.push({ type: "bot_placed", x: 4, y: 64, z: 6 });
  let heard = null;
  r.run(4, () => {
    for (const n of live.dir.noiseLog) if (n.kind === "block_place") heard = n;
  });
  const t = live.terrain;
  assert.ok(heard, "шум дошёл до Директора");
  assert.ok(Math.abs(heard.x - (4.5 - t.x0)) < 1e-9 && Math.abs(heard.z - (6.5 - t.z0)) < 1e-9);
  assert.ok(!live.dir.noiseLog.some((n) => n.x > 1e6), "шум вне среза отброшен");
  // своих шагов нет: стример бежит, а шумы — только от плагина
  for (let k = 0; k < 20; k++) {
    paper.streamer.x += 0.3;
    r.run(1);
  }
  assert.ok(!live.dir.noiseLog.some((n) => n.kind === "step" && n.radius === 8 && n.x < 1e6 && n.y === undefined));
  // старый плагин (без состояния стримера): шаги — по скорости
  const old = rig({ stressMobs: 4, seed: "live-senses-old" });
  old.run(40);
  for (let k = 0; k < 20; k++) {
    old.paper.streamer.x += 0.3;
    old.run(1);
  }
  assert.equal(old.live.pluginSenses, false);
  assert.ok(old.live.dir.noiseLog.some((n) => n.kind === "step"), "оценка шагов по скорости");
});

test("Режим «Чужой» живьём: не больше 3 охотников, уход в тень — despawn, личность возвращается с охотником", () => {
  let ms = 0;
  const engine = new CharacterEngine({ seed: "live-alien", now: () => ms, idleSec: 2 });
  const r = rig({ stressMobs: 0, seed: "live-alien", engine, labels: false, profile: { aggression: 0.6, curiosity: 0.5, caution: 0.4, menaceThreshold: 0.5, cooldownSec: 8, branches: [] } });
  const { live, paper } = r;
  let maxAlive = 0;
  let returnedKeys = 0;
  const vanishedKeys = new Set();
  r.run(9000, (k) => {
    ms = r.ms();
    maxAlive = Math.max(maxAlive, live.proxies.size);
    if (k % 5 === 0) live.updatePersonas(0.25);
    for (const key of live.savedPersonas.keys()) vanishedKeys.add(key);
    for (const p of live.proxies.values()) if (vanishedKeys.has(p.personaKey) && engine.has(p.personaKey)) returnedKeys++;
  });
  const st = live.state();
  assert.equal(st.style, "alien");
  assert.ok(maxAlive <= 3, `на сцене ${maxAlive}`);
  assert.ok(st.alien.stats.hints >= 3, "подсказки района были");
  const t = live.terrain;
  const a = st.alien.area;
  assert.ok(t.x0 < 0 && t.z0 < 0, "срез не в нуле мира: координаты карты и мира различаются");
  assert.ok(a && a.x >= t.x0 && a.x <= t.x0 + t.w && a.z >= t.z0 && a.z <= t.z0 + t.d && a.r >= 16 && a.r <= 24, `район в координатах мира: ${JSON.stringify(a)}`);
  assert.ok((st.stats.dropped.vanished ?? 0) >= 1, `ушли в тень: ${JSON.stringify(st.stats.dropped)} ${JSON.stringify(st.alien.stats)}`);
  assert.ok(st.stats.despawned >= 1, "плагину ушла уборка исчезнувших");
  assert.ok(st.alien.stats.returned >= 1, "охотник вернулся");
  assert.ok(returnedKeys > 0, "вернулся с той же личностью Системы A");
  assert.ok(paper.mobs.size <= 3);
});

test("Способности → команды плагину в координатах мира; режим стресса — орда", () => {
  const r = rig({ stressMobs: 4, seed: "live-ab" });
  r.run(30);
  const { live } = r;
  assert.equal(live.state().style, "horde", "стресс — всегда орда");
  const t = live.terrain;
  const g = t.grid;
  const p = [...live.proxies.values()][0];
  const j = g.idx(10, 12);
  assert.deepEqual(live.abilityCommand(p, { type: "tower", cell: -1 }), { type: "tower" });
  assert.deepEqual(live.abilityCommand(p, { type: "break", cell: j }), { type: "break", x: t.x0 + 10.5, y: Math.floor(p.wy), z: t.z0 + 12.5 });
  assert.deepEqual(live.abilityCommand(p, { type: "place", cell: j }), { type: "place", x: t.x0 + 10.5, y: Math.floor(p.wy) - 1, z: t.z0 + 12.5 });
  assert.deepEqual(live.abilityCommand(p, { type: "teleport", cell: j }), { type: "teleport", x: t.x0 + 10.5, y: t.floorOf(j), z: t.z0 + 12.5 });
  assert.equal(live.abilityCommand(p, { type: "break", cell: -5 }), null);
  assert.throws(() => new LiveDirector({ seed: "x", style: "swarm" }));
});
