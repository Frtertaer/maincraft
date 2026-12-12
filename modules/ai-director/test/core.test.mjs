import { test } from "node:test";
import assert from "node:assert/strict";
import { CURVES, consideration, utilityAction, scoreAction, UtilityReasoner } from "../src/utility.js";
import { SUCCESS, FAILURE, RUNNING, seq, sel, cond, act, not, sw } from "../src/bt.js";
import { SensoryMemory, sense, MemoryMap, SENSE } from "../src/memory.js";
import { Squad, SquadManager, SQUAD } from "../src/squad.js";
import { MenaceGauge, MENACE, PHASE_BUDGET } from "../src/menace.js";
import { NemesisMemory, NEMESIS } from "../src/nemesis.js";
import { Grid } from "../src/grid.js";

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test("Кривые отклика ограничены [0, 1]; компенсация числа соображений", () => {
  for (const c of [CURVES.linear(2, -0.5), CURVES.power(3), CURVES.logistic(8, 0.3), CURVES.inverse(), CURVES.bell(0.4, 0.2), CURVES.step(0.6, 0.2), CURVES.identity()]) {
    for (let x = -0.5; x <= 1.5; x += 0.05) {
      const v = c(x);
      assert.ok(v >= 0 && v <= 1, `${v}`);
    }
  }
  assert.equal(CURVES.step(0.6, 0.2)(0.5), 0.2);
  assert.equal(CURVES.inverse()(0.25), 0.75);
  // два соображения по 0.5: без компенсации 0.25, с компенсацией (0.5 + 0.5·0.5·0.5)² = 0.390625
  const a = utilityAction("a", [consideration("x", (c) => c.x), consideration("y", (c) => c.y)]);
  assert.ok(near(scoreAction(a, { x: 0.5, y: 0.5 }), 0.390625));
  // нормировка входа: [10, 20] → [0, 1]
  const b = utilityAction("b", [consideration("d", (c) => c.d, CURVES.identity(), [10, 20])], 2);
  assert.ok(near(scoreAction(b, { d: 15 }), 1.0));
  assert.equal(scoreAction(b, { d: 5 }), 0, "ноль в одном соображении обнуляет действие");
  assert.equal(scoreAction(utilityAction("c", [], 0.7), {}), 0.7);
});

test("Utility AI: вес личности меняет выбор, инерция удерживает текущее действие", () => {
  const acts = [utilityAction("attack", [consideration("x", (c) => c.x)]), utilityAction("retreat", [consideration("x", (c) => 1 - c.x)])];
  const r = new UtilityReasoner(acts, { inertia: 0.1 });
  assert.equal(r.choose({ x: 0.6 }, { attack: 1, retreat: 1 }, null), "attack");
  assert.equal(r.choose({ x: 0.6 }, { attack: 0.5, retreat: 1.6 }, null), "retreat", "трусость перевешивает");
  // 0.52 против 0.48: без инерции — attack; с инерцией текущее retreat держится (0.48·1.1 > 0.52)
  assert.equal(r.choose({ x: 0.52 }, null, null), "attack");
  assert.equal(r.choose({ x: 0.52 }, null, "retreat"), "retreat");
  assert.ok(near(r.lastScores().retreat, 0.48 * 1.1));
});

test("Дерево поведения: последовательность, выбор, инвертор, переключатель, RUNNING", () => {
  const trace = [];
  const ok = (n) => act(n, (c) => (c.log.push(n), SUCCESS));
  const fail = (n) => act(n, (c) => (c.log.push(n), FAILURE));
  const run = (n) => act(n, (c) => (c.log.push(n), RUNNING));
  const ctx = { log: trace, mode: "b", trace: [] };
  assert.equal(seq("s", ok("a"), fail("b"), ok("c")).tick(ctx), FAILURE);
  assert.deepEqual(trace, ["a", "b"]);
  trace.length = 0;
  assert.equal(sel("s", fail("a"), run("b"), ok("c")).tick(ctx), RUNNING);
  assert.deepEqual(trace, ["a", "b"]);
  assert.equal(not("n", cond("t", () => true)).tick(ctx), FAILURE);
  assert.equal(not("n", run("r")).tick(ctx), RUNNING);
  trace.length = 0;
  assert.equal(sw("w", (c) => c.mode, { a: fail("A"), b: ok("B") }).tick(ctx), SUCCESS);
  assert.deepEqual(trace, ["B"]);
  assert.equal(sw("w", () => "zzz", { a: ok("A") }).tick(ctx), FAILURE);
  assert.equal(sw("w", () => "zzz", { a: ok("A") }, ok("F")).tick(ctx), SUCCESS);
  assert.ok(ctx.trace.includes("B"), "действия пишут след");
});

test("Сенсорная память: зрение по линии видимости и дальности вида, слух, затухание уверенности", () => {
  const g = new Grid(64, 64);
  const mem = new SensoryMemory();
  const bot = { x: 30.5, y: 0, z: 30.5, vx: 0.1, vz: 0, facing: 0, alive: true };
  const zombie = { x: 10.5, y: 0, z: 30.5, kind: "zombie" };
  assert.equal(sense(mem, zombie, bot, g, 100, 1, []), "sight", "зомби видит на 20 блоках (follow_range 35)");
  assert.equal(mem.x, 30.5);
  const skeleton = { x: 10.5, y: 0, z: 30.5, kind: "skeleton" };
  const m2 = new SensoryMemory();
  assert.equal(sense(m2, skeleton, bot, g, 100, 1, []), null, "скелет — 16 блоков");
  assert.equal(sense(m2, skeleton, bot, g, 100, 1.3, []), "sight", "чуткая личность (×1.3) видит дальше");
  for (let z = 0; z < 64; z++) g.setTerrain(20, z, 3);
  const m3 = new SensoryMemory();
  assert.equal(sense(m3, zombie, bot, g, 100, 1, []), null, "за стеной не видно");
  assert.equal(sense(m3, zombie, bot, g, 101, 1, [{ x: 30.5, z: 30.5, radius: 24 }]), "hearing");
  assert.equal(m3.source, "hearing");
  assert.ok(near(m3.confidence(101 + SENSE.hearTau), Math.exp(-1)));
  assert.equal(m3.known(101 + 200), false);
  // донесение берётся, только если свежее
  const fresh = new SensoryMemory();
  fresh.sight(150, 1, 0, 2, 0, 0, 0);
  assert.equal(m3.adopt(fresh, 150), true);
  assert.equal(m3.adopt(fresh, 150), false);
  assert.equal(m3.source, "shared");
});

test("Карта памяти: жар и опасность в клетках 4×4, затухание, самая горячая клетка", () => {
  const map = new MemoryMap(64, 64);
  assert.equal(map.hottest(), null);
  map.noteSighting(10, 10, 1);
  map.noteSighting(50, 50, 0.5);
  map.noteDanger(10, 10, 2);
  assert.deepEqual(map.hottest(), { x: 10, z: 10, heat: 1 });
  map.decay(14);
  assert.ok(near(map.heatAt(9, 9), Math.pow(0.95, 14), 1e-6));
  assert.ok(near(map.dangerAt(11, 11), 2 * Math.pow(0.99, 14), 1e-5));
});

test("Отряд: донесение доходит через 10 тиков, окружение раздаёт места по кругу, синхронный удар после сбора", () => {
  const sm = new SquadManager();
  const sq = sm.create(0, "surround");
  const mobs = new Map();
  [[20, 10], [10, 20], [0, 10], [10, 0]].forEach(([x, z], k) => {
    mobs.set(k + 1, { x, z });
    sm.join(k + 1, sq);
  });
  const mem = new SensoryMemory();
  mem.sight(5, 10, 0, 10, 0, 0, 0);
  sq.report(mem, 5);
  sm.update(14, mobs);
  assert.equal(sq.intel.known(14), false, "ещё не дошло");
  sm.update(15, mobs);
  assert.equal(sq.intel.x, 10);
  assert.equal(sq.slots.size, 4);
  for (const s of sq.slots.values()) assert.ok(near(Math.hypot(s.x - 10, s.z - 10), SQUAD.strikeRadius, 1e-9));
  const angles = [...sq.slots.values()].map((s) => Math.atan2(s.z - 10, s.x - 10)).sort((a, b) => a - b);
  for (let k = 1; k < 4; k++) assert.ok(near(angles[k] - angles[k - 1], Math.PI / 2, 1e-9), "места через 90°");
  // синхронный удар: сбор на кольце 6, при готовности 70% — «go» на 80 тиков
  const sync = sm.create(15, "sync");
  for (const id of [1, 2, 3, 4]) sm.join(id, sync);
  sync.broadcast(mem);
  sm.update(16, mobs);
  assert.equal(sync.staging(), true);
  for (const [id, s] of sync.slots) mobs.set(id, { x: s.x, z: s.z });
  sm.update(17, mobs);
  assert.equal(sync.sync.state, "go");
  assert.equal(sync.sync.until, 17 + SQUAD.goTicks);
  assert.equal(sm.squads.has(sq.id), false, "опустевший отряд удалён");
});

test("Шкала угрозы: разведка → давление → пик → передышка → разведка; паника при низком здоровье", () => {
  const g = new MenaceGauge();
  assert.equal(g.phase, "scout");
  assert.equal(g.update(1, { found: true }), "pressure");
  let t = 0;
  while (g.phase === "pressure" && t < 100) {
    g.update(1, { damage: 2, near: 2 });
    t++;
  }
  assert.equal(g.phase, "peak");
  assert.ok(g.menace >= MENACE.peakMin);
  while (g.phase === "peak" && t < 200) {
    g.update(1, { damage: 3 });
    t++;
  }
  assert.equal(g.phase, "relief");
  assert.deepEqual(g.budget(), PHASE_BUDGET.relief);
  for (let k = 0; k < MENACE.reliefMax; k++) g.update(1, { hpFrac: 1 });
  assert.equal(g.phase, "scout");
  const p = new MenaceGauge();
  p.update(1, { found: true });
  assert.equal(p.update(1, { hpFrac: 0.2 }), "relief", "здоровье ≤ 25% — сразу передышка");
  assert.deepEqual(g.history.map((h) => h[1]), ["pressure", "peak", "relief", "scout"]);
});

test("Немезиды: повышение за урон, возвращение с усилением, поражения, перенос между сессиями через JSON", () => {
  const n = new NemesisMemory();
  n.track(1, { kind: "zombie", personaKey: "s1:1" });
  n.track(2, { kind: "skeleton", personaKey: "s1:2" });
  n.onDamage(1, 3);
  assert.deepEqual(n.maybePromote(1000), [], "3 урона мало");
  n.onDamage(1, 1.5);
  const [p] = n.maybePromote(1000);
  assert.equal(p.mobId, 1);
  assert.equal(p.record.reason, "damage");
  assert.equal(n.nemesisOf(1), "N1");
  n.onDamage(2, 5);
  assert.deepEqual(n.maybePromote(1000 + NEMESIS.minGapTicks - 1), [], "не чаще раза в 30 с");
  assert.equal(n.maybePromote(1000 + NEMESIS.minGapTicks).length, 1);
  // конец сессии: живая немезида с уроном растёт в уровне
  n.endSession();
  assert.equal(n.record("N1").level, 2);
  const saved = JSON.parse(JSON.stringify(n.toJSON()));
  const m = NemesisMemory.fromJSON(saved);
  assert.equal(m.record("N2").level, 2);
  assert.deepEqual(m.returnable().map((r) => r.id), ["N2", "N1"], "при равном уровне первой — с большим уроном");
  assert.deepEqual(NemesisMemory.boost(2), { hpMul: 1.5, armorBonus: 4, costMul: 2 });
  // возвращение и три поражения подряд — уходит из памяти
  for (let k = 0; k < 3; k++) {
    m.track(100 + k, { kind: "zombie", personaKey: "x", nemesisId: "N1" });
    const r = m.onMobDied(100 + k);
    assert.equal(r[k < 2 ? "defeated" : "retired"], "N1");
  }
  assert.equal(m.record("N1"), null);
  assert.equal(m.record("N2").personaKey, "s1:2", "ключ личности сохраняется — тот же характер в Системе A");
  assert.throws(() => NemesisMemory.fromJSON({ version: 9 }));
});

test("Немезида за убийство игрока повышается сразу, без паузы", () => {
  const n = new NemesisMemory();
  n.track(7, { kind: "creeper", personaKey: "k7" });
  n.lastPromotion = 500;
  const r = n.onKill(7, 510);
  assert.equal(r.reason, "kill");
  assert.equal(r.kills, 1);
});
