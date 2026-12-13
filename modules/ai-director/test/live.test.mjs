// Живой Директор (live/): срез рельефа → карта, кадры плагину, подтверждения, события, переезд карты, Система A.
// «Плагин» здесь — кинематический мир с той же семантикой кадра, что DirectorHost.java: engage — идти к стримеру
// и бить, move — идти к точке, hold — стоять; события mob_hurt/mob_died/bot_hurt уходят в ack следующего кадра.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveDirector, LIVE, KIND_TITLES } from "../live/live-director.js";
import { LiveTerrain, decodeSlice, CELL } from "../live/terrain.js";
import { SOLID, WATER } from "../src/grid.js";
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
  constructor({ wall = null, immortal = true } = {}) {
    this.tick = 0;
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
      m.mode = o.mode;
      if (o.mode === "move") m.goal = { x: o.x, y: o.y, z: o.z };
      if (o.label) this.labels.set(o.id, o.label);
      this.modes[o.mode] = (this.modes[o.mode] ?? 0) + 1;
    }
    const events = this.events;
    this.events = [];
    return { spawned, failed, missing, alive: this.mobs.size, events, dirty: false };
  }

  step() {
    this.tick++;
    const s = this.streamer;
    for (const m of this.mobs.values()) {
      let tx = null;
      let tz = null;
      if (m.mode === "engage") {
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
      if (m.mode === "engage" && Math.hypot(s.x - m.x, s.z - m.z) < 1.6 && m.cd === 0) {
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
function rig({ stressMobs = 24, seed = "live-test", wall = null, engine = null, labels = true } = {}) {
  let ms = 0;
  const live = new LiveDirector({ seed, stressMobs, engine, labels, now: () => ms });
  const paper = new FakePaper({ wall });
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
  // та же область — заливка с ростом версии; другая — исключение
  const v = g.version;
  t.update(decodeSlice(slice({ x0: 0, z0: 0, w: 40, d: 40 })));
  assert.ok(g.version > v);
  assert.equal(g.h[g.idx(5, 5)], 0);
  assert.throws(() => t.update(decodeSlice(slice({ x0: 8, z0: 0, w: 40, d: 40 }))));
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

test("стример ушёл: новая карта, Директор переезжает с мобами и отрядами", () => {
  const r = rig({ stressMobs: 12 });
  r.run(200);
  const { live, paper } = r;
  const before = new Set(live.proxies.keys());
  const firstDir = live.dir;
  // стример уходит на 30 блоков — мобы идут следом
  for (let k = 0; k < 60; k++) {
    paper.streamer.x += 0.5;
    r.run(1);
  }
  assert.notEqual(live.dir, firstDir);
  assert.equal(live.stats.reanchors, 1);
  const c = live.terrain.center();
  assert.ok(Math.abs(c.x - paper.streamer.x) < 25);
  const kept = [...before].filter((d) => live.proxies.has(d));
  assert.ok(kept.length >= 8, `перешли ${kept.length} из ${before.size}`);
  for (const d of kept) assert.ok(live.dir.brains.has(d));
  assert.equal(live.proxies.size, live.dir.mobs.size);
  r.run(200);
  assert.ok(live.alive() >= 10);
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
