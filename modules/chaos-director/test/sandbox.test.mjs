import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../core/src/rng.js";
import { Grid, SOLID, WATER, LAVA } from "../../ai-director/src/grid.js";
import { SHIELD_DISABLE } from "../../ai-director/src/mobs.js";
import { World } from "../../ai-director/sim/world.js";
import { HunterSession } from "../../ai-director/sim/hunter.js";
import { Warden } from "../../warden-killer/src/warden.js";
import { AIR, DEEPSLATE, COBBLED, BEDROCK } from "../../warden-killer/src/voxel.js";
import { PROTECTED_ITEMS } from "../src/catalog.js";
import { GridMirror, WardenBridge, WARDEN_BRIDGE } from "../sim/warden.js";
import { StreamerPolicy, STREAMER } from "../sim/policy.js";
import { hunterTerrain, riskSnapshot, botRisk, lureRisk } from "../sim/risk.js";
import { ChaosHost, HOST, inView } from "../sim/host.js";
import { runChaosStream, ChaosStream, variantConfig, VARIANTS } from "../sim/stream.js";

/** Поле 64×64 без препятствий, бот в (16.5, 32.5) смотрит на +x. */
function field(seed = "sb") {
  return new World({ grid: new Grid(64, 64), seed, botStart: { x: 16.5, z: 32.5 } });
}

/** Варден уже стоит (без выхода из-под земли) в (x, z) мира охотника. */
function standing(bridge, x, z) {
  bridge.warden = new Warden(bridge.mirror.voxel, { x, y: 1, z, rng: new Rng("w"), id: 1, triggered: false });
  return bridge.warden;
}

/** Тик мира охотника без действий бота и тик Вардена. */
function tickBridge(world, bridge, n = 1) {
  for (let k = 0; k < n; k++) {
    world.tick++;
    bridge.step();
  }
}

/** Сцена песочницы: сессия охотника, политика стримера, мост Вардена, хост. */
function scene(seed = "host", { deepDark = false } = {}) {
  let policy = null;
  const session = new HunterSession({ strategy: "mixed", seed, policy: (w, m) => (policy = new StreamerPolicy(w, m)) });
  const bridge = new WardenBridge(session.world, { seed, deepDark });
  policy.bridge = bridge;
  const host = new ChaosHost({ seed });
  host.attach({ session, bridge, policy });
  return { session, bridge, policy, host, world: session.world };
}

const nemesisArgs = (o = {}) => ({ kind: "zombie", trait: "vengefulness", name: "Вася", donor: "Вася", hpMul: 1.5, grudge: 0.6, hates: ["Бот"], ...o });

test("Зеркало карты: местность — сланец, постройка — булыжник с проёмом окна, скала — бедрок; синхронизация по версии", () => {
  const g = new Grid(8, 8);
  g.setTerrain(0, 0, SOLID);
  g.setTerrain(2, 2, 2);
  g.setStructure(3, 3, 3, { window: true });
  const m = new GridMirror(g, 6);
  assert.equal(m.voxel.get(5, 0, 5), DEEPSLATE, "пол");
  assert.equal(m.voxel.get(5, 1, 5), AIR);
  assert.equal(m.voxel.get(0, 5, 0), BEDROCK);
  assert.equal(m.voxel.get(2, 1, 2), DEEPSLATE);
  assert.equal(m.voxel.get(2, 2, 2), DEEPSLATE);
  assert.equal(m.voxel.get(2, 3, 2), AIR);
  assert.equal(m.voxel.get(3, 1, 3), COBBLED);
  assert.equal(m.voxel.get(3, 2, 3), AIR, "окно — проём на высоте [1, 2)");
  assert.equal(m.voxel.get(3, 3, 3), COBBLED);
  assert.equal(m.sync(), 0, "карта не менялась");
  // бот ставит блок, моб ломает верхний блок постройки
  assert.ok(g.placeBlock(g.idx(4, 4)));
  assert.equal(m.sync(), 1);
  assert.equal(m.voxel.get(4, 1, 4), COBBLED);
  assert.ok(g.placeBlock(g.idx(2, 2)));
  assert.equal(m.sync(), 1);
  assert.equal(m.voxel.get(2, 3, 2), COBBLED, "поставленное на камень — булыжник");
  assert.ok(g.breakBlock(g.idx(4, 4)));
  m.sync();
  assert.equal(m.voxel.get(4, 1, 4), AIR);
});

test("Вибрации: крадущийся бот не слышен шагами, но слышен блоком; дальше 16 блоков — не слышно; без Вардена — ничего", () => {
  const world = field();
  const none = new WardenBridge(world, { seed: "n", deepDark: false });
  tickBridge(world, none, 40);
  assert.equal(none.active(), null, "не глубокая тьма — Варден не выходит");
  assert.equal(none.offer("step", 16.5, 0, 32.5), false);
  assert.deepEqual(none.lure(8), { ok: false, reason: "no_warden" });

  const bridge = new WardenBridge(world, { seed: "v", deepDark: false });
  const w = standing(bridge, 26.5, 32.5);
  const L = w.listener;
  assert.equal(bridge.offer("step", 16.5, 0, 32.5, { sneaking: true }), false);
  assert.equal(L.filtered.sneaking, 1);
  assert.equal(bridge.offer("block_place", 16.5, 0, 32.5, { sneaking: true }), true, "блок слышен и у крадущегося");
  const far = new WardenBridge(world, { seed: "f", deepDark: false });
  const wf = standing(far, 40.5, 32.5);
  assert.equal(far.offer("step", 16.5, 0, 32.5), false);
  assert.equal(wf.listener.filtered.range, 1);
  // шумы мира → вибрации: шаг бота слышен, у крадущегося — нет
  const w2 = field("noise");
  const b2 = new WardenBridge(w2, { seed: "n2", deepDark: false });
  const wd = standing(b2, 26.5, 32.5);
  w2.step(new Map(), { move: { x: 0, z: 1 }, sneak: true });
  b2.collect();
  assert.equal(wd.listener.candidate, null);
  w2.step(new Map(), { move: { x: 0, z: 1 } });
  b2.collect();
  assert.equal(wd.listener.candidate?.event.type, "step");
  assert.equal(wd.listener.candidate.event.source, "player");
});

test("Приманка: точка на прямой к Вардену не ближе distance к боту; дальний Варден — точка отходит к нему; злость не растёт", () => {
  const world = field();
  const bridge = new WardenBridge(world, { seed: "l", deepDark: false });
  const w = standing(bridge, 36.5, 32.5); // 20 блоков
  const r = bridge.lure(8);
  assert.equal(r.ok, true);
  assert.equal(r.fromBot, 8);
  assert.equal(r.z, 32.5);
  assert.ok(r.toWarden < 16);
  assert.equal(bridge.stats.lureHeard, 1);
  tickBridge(world, bridge, 1);
  assert.deepEqual(bridge.lure(8), { ok: false, reason: "warden_busy" }, "вибрация ещё летит");
  tickBridge(world, bridge, 20);
  assert.equal(w.listener.heard, 1);
  assert.equal(w.anger, 0, "вибрация без источника не злит");
  assert.deepEqual(w.get("DISTURBANCE_LOCATION"), [Math.floor(r.x), 1, Math.floor(r.z)]);

  const w2 = field("l2");
  const b2 = new WardenBridge(w2, { seed: "l2", deepDark: false });
  standing(b2, 44.5, 32.5); // 28 блоков: на 6 блоках от бота Варден не услышит
  const r2 = b2.lure(6);
  assert.equal(r2.ok, true);
  assert.ok(r2.fromBot > 6 && r2.fromBot <= WARDEN_BRIDGE.lureMaxFromBot, `от бота ${r2.fromBot}`);
  assert.ok(r2.toWarden <= 16);

  const w3 = field("l3");
  const b3 = new WardenBridge(w3, { seed: "l3", deepDark: false });
  standing(b3, 56.5, 32.5); // 40 блоков
  const r3 = b3.lure(8);
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, "warden_far");

  // выходящий из-под земли Варден занят
  const w4 = field("l4");
  const b4 = new WardenBridge(w4, { seed: "l4", deepDark: true });
  tickBridge(w4, b4, 1);
  assert.ok(b4.active()?.isDiggingOrEmerging());
  assert.equal(b4.lure(8).reason, "warden_busy");
  assert.equal(b4.wardens, 1, "Варден выходит из-под земли");
  const p = b4.position();
  const d = Math.hypot(p.x - 16.5, p.z - 32.5);
  assert.ok(d >= WARDEN_BRIDGE.spawnRing[0] - 1 && d <= WARDEN_BRIDGE.spawnRing[1] + 1, `кольцо появления ${d}`);
});

test("Прогноз риска приманки: Варден в точке, куда придёт; приманка невозможна — прогноза нет", () => {
  const world = field("proj");
  const terrain = hunterTerrain(world.grid);
  const bridge = new WardenBridge(world, { seed: "p", deepDark: false });
  assert.equal(lureRisk(world, bridge, terrain, 6), null, "нет Вардена");
  standing(bridge, 41.5, 32.5); // 25 блоков: точка приманки в 10.5–11 блоках от бота
  const p = bridge.lurePoint(6);
  assert.equal(p.ok, true);
  assert.ok(p.fromBot >= 10 && p.fromBot <= 11.5, `от бота ${p.fromBot}`);
  assert.ok(botRisk(world, bridge, terrain).risk < 0.1, "сейчас Варден далеко");
  assert.ok(lureRisk(world, bridge, terrain, 6) >= 0.8, "прогноз: Варден в 11 блоках");
  assert.equal(bridge.warden.listener.candidate, null, "прогноз не шумит");
  assert.equal(bridge.stats.lures, 0);
  const far = new WardenBridge(world, { seed: "p2", deepDark: false });
  standing(far, 50.5, 32.5); // 34 блока: не услышит ни одну точку ближе 16 к боту
  assert.equal(far.lurePoint(6).reason, "warden_far");
  assert.equal(lureRisk(world, far, terrain, 6), null);
  const edge = new WardenBridge(world, { seed: "p3", deepDark: false });
  standing(edge, 46.5, 32.5); // 30 блоков: точка в 16 — вне звукового удара (15)
  assert.ok(edge.lurePoint(6).fromBot > 15);
  assert.ok(lureRisk(world, edge, terrain, 6) < 0.5);
});

test("Удары Вардена: ближний 30 убивает бота в броне 15; поднятый щит держит, но выбивается; звуковой мимо брони с отбрасыванием", () => {
  const world = field("melee");
  const bridge = new WardenBridge(world, { seed: "m", deepDark: false });
  const w = standing(bridge, 18.5, 32.5);
  bridge.wardenMelee(w);
  assert.equal(world.bot.alive, false);
  assert.equal(bridge.stats.kills, 1);

  const ws = field("shield");
  const bs = new WardenBridge(ws, { seed: "s", deepDark: false });
  const w2 = standing(bs, 18.5, 32.5);
  const b = ws.bot;
  b.blocking = true;
  b.blockT = 20;
  b.facing = 0; // к Вардену (+x)
  bs.wardenMelee(w2);
  assert.equal(b.hp, 20);
  assert.equal(bs.stats.blocked, 1);
  assert.equal(b.shieldDisabledUntil, ws.tick + SHIELD_DISABLE.ticks);
  assert.equal(b.blocking, false);
  assert.ok(ws.events.some((e) => e.type === "shield_disabled"));
  // отвернулся — щит не закрывает
  const wb = field("back");
  const bb = new WardenBridge(wb, { seed: "b", deepDark: false });
  const w3 = standing(bb, 18.5, 32.5);
  Object.assign(wb.bot, { blocking: true, blockT: 20, facing: Math.PI });
  bb.wardenMelee(w3);
  assert.equal(wb.bot.alive, false);

  const wm = field("boom");
  const bm = new WardenBridge(wm, { seed: "bm", deepDark: false });
  const w4 = standing(bm, 26.5, 32.5);
  const x0 = wm.bot.x;
  bm.wardenSonicBoom(w4);
  assert.equal(wm.bot.hp, 10, "10 урона мимо брони");
  assert.ok(wm.bot.x < x0 - 5, `отброшен от Вардена: ${x0} → ${wm.bot.x}`);
});

test("Политика стримера: бегство от охотящегося Вардена, тишина при злости ≥ 40, уход в коробке нюха, обычная игра вдали", () => {
  const mk = (wx) => {
    let policy = null;
    const s = new HunterSession({ strategy: "mixed", seed: "pol", policy: (w, m) => (policy = new StreamerPolicy(w, m)) });
    const bridge = new WardenBridge(s.world, { seed: "pol", deepDark: false });
    policy.bridge = bridge;
    const b = s.world.bot;
    const w = standing(bridge, b.x + wx, b.z);
    return { s, bridge, policy, w, b };
  };
  const evade = mk(10);
  let a = evade.policy.act();
  assert.equal(evade.policy.mode, "evade");
  assert.ok(a.sprint && !a.sneak && a.attack == null);
  assert.ok(a.move.x < 0, "прочь от Вардена");

  const silent = mk(10);
  silent.w.clientAnger = 50;
  a = silent.policy.act();
  assert.equal(silent.policy.mode, "silent");
  assert.ok(a.sneak && !a.sprint && a.attack == null && !a.eat && !a.place && !a.pillar);
  assert.ok(a.move.x < 0);

  const flee = mk(12);
  flee.w.setMem("ATTACK_TARGET", Infinity, "player");
  flee.w.clientAnger = 90;
  a = flee.policy.act();
  assert.equal(flee.policy.mode, "flee");
  assert.ok(a.sprint && !a.sneak);

  const far = mk(30); // за коробкой нюха 24.75 и дальше слуха
  assert.ok(far.bridge.hearDistance() > STREAMER.silentRange);
  far.policy.act();
  assert.equal(far.policy.mode, "normal");
  assert.deepEqual(
    { silent: silent.policy.stats.silent, evade: evade.policy.stats.evade, flee: flee.policy.stats.flee },
    { silent: 1, evade: 1, flee: 1 },
  );
});

test("Проклятия в политике: гнилую плоть бот ест только в нужде; перемешанный хотбар стоит 3 тика на класс предмета", () => {
  const world = field("curse");
  const p = new StreamerPolicy(world, {}, {});
  let action = { attack: null, eat: true };
  p.inner = { act: () => ({ ...action }) };
  world.bot.foodKind = "rotten_flesh";
  world.bot.food = 18;
  assert.equal(p.act().eat, false);
  assert.equal(p.stats.rottenSkipped, 1);
  world.bot.food = 5;
  assert.equal(p.act().eat, true);
  assert.equal(p.stats.rottenEaten, 1);
  world.bot.foodKind = "steak";
  world.bot.food = 18;
  assert.equal(p.act().eat, true, "стейк — как обычно");

  action = { attack: 7 };
  world.tick = 1;
  p.shuffle(1, 300);
  const got = [];
  for (let t = 1; t <= 5; t++) {
    world.tick = t;
    got.push(p.act().attack);
  }
  assert.deepEqual(got, [null, null, null, 7, 7], "3 тика на поиск меча");
  world.tick = 101; // перемешивание каждые 5 с
  assert.equal(p.act().attack, null);
  world.tick = 301;
  p.ready.clear();
  assert.equal(p.act().attack, 7, "проклятие кончилось");
  assert.equal(p.stats.fumbles, 2);
  assert.equal(p.stats.fumbleTicks, STREAMER.fumbleTicks + 1);
});

test("Риск для лимитера: классы блоков карты, Варден в угрозах, стрелок на виду опаснее, чем за стеной", () => {
  const g = new Grid(16, 16);
  g.setTerrain(1, 1, SOLID);
  g.setStructure(2, 2, 3, { window: true });
  g.setLiquid(3, 3, WATER);
  g.setLiquid(4, 4, LAVA);
  const t = hunterTerrain(g);
  assert.equal(t.blockAt(-1, 5, 5), "solid");
  assert.equal(t.blockAt(5, -1, 5), "solid");
  assert.equal(t.blockAt(1, 7, 1), "solid");
  assert.equal(t.blockAt(2, 0, 2), "solid");
  assert.equal(t.blockAt(2, 1, 2), "air", "окно");
  assert.equal(t.blockAt(2, 2, 2), "solid");
  assert.equal(t.blockAt(2, 3, 2), "air");
  assert.equal(t.blockAt(3, 0, 3), "water");
  assert.equal(t.blockAt(4, 0, 4), "lava");
  assert.equal(t.blockAt(5, 0, 5), "air");

  const world = field("risk");
  const terrain = hunterTerrain(world.grid);
  assert.equal(botRisk(world, null, terrain).risk, 0);
  const bridge = new WardenBridge(world, { seed: "r", deepDark: false });
  const w = standing(bridge, 26.5, 32.5);
  const snap = riskSnapshot(world, bridge, terrain);
  const th = snap.threats.find((x) => x.kind === "warden");
  assert.deepEqual([th.x, th.y, th.z], [w.x, 0, w.z]);
  assert.ok(botRisk(world, bridge, terrain).risk >= 0.8, "Варден в 10 блоках — критично");
  const farBridge = new WardenBridge(world, { seed: "r2", deepDark: false });
  standing(farBridge, 46.5, 32.5);
  assert.ok(botRisk(world, farBridge, terrain).risk < 0.1, "Варден в 30 блоках не бьёт");

  const open = field("open");
  open.spawn("skeleton", 26.5, 32.5);
  const walled = field("walled");
  for (let z = 28; z <= 37; z++) walled.grid.setTerrain(21, z, SOLID);
  walled.spawn("skeleton", 26.5, 32.5);
  const so = riskSnapshot(open, null, hunterTerrain(open.grid)).threats[0];
  const sw = riskSnapshot(walled, null, hunterTerrain(walled.grid)).threats[0];
  assert.equal(so.los, true);
  assert.equal(sw.los, false);
  assert.ok(botRisk(open, null, hunterTerrain(open.grid)).risk > botRisk(walled, null, hunterTerrain(walled.grid)).risk);
});

test("Хост: немезида вне взгляда в кольце 14–24 с чертой, именем и обидой; предел мобов и нет места — честный отказ", () => {
  const { session, world, host } = scene("nem");
  const r = host.execute({ id: "o1", effect: "nemesis", args: nemesisArgs() }, 1);
  assert.deepEqual(r, { ok: true, target: "Вася" });
  assert.equal(host.chaosAlive(), 1);
  const [id] = host.chaosMobs.keys();
  assert.ok(host.isChaosMob(id));
  const m = world.byId.get(id);
  assert.equal(m.maxHp, 30, "здоровье × 1.5");
  const d = Math.hypot(m.x - world.bot.x, m.z - world.bot.z);
  assert.ok(d >= HOST.nemesisRing[0] - 1 && d <= HOST.nemesisRing[1] + 1, `расстояние ${d}`);
  assert.equal(inView(world, m.x, 1.6, m.z), false);
  assert.equal(host.stats.nemesisInSight, 0);
  const key = session.personaKey(id);
  assert.equal(session.engine.card(key).name, "Вася");
  const ent = session.engine.entities.get(key);
  assert.equal(ent.persona.traits.vengefulness, HOST.nemesisTrait);
  assert.ok(ent.memory.level("player", session.engine.t, ent.persona.traits.vengefulness) > 0.55);

  session.dir.maxAlive = session.dir.mobs.size;
  assert.deepEqual(host.execute({ id: "o2", effect: "nemesis", args: nemesisArgs() }, 2), { ok: false, reason: "capacity" });
  session.dir.maxAlive = 30;
  // бот в каменном мешке: свободного пола вокруг нет
  const g = world.grid;
  const bc = g.cellAt(world.bot.x, world.bot.z);
  for (let i = 0; i < g.n; i++) if (i !== bc && g.h[i] === 0) g.h[i] = SOLID;
  g.version++;
  assert.deepEqual(host.execute({ id: "o3", effect: "nemesis", args: nemesisArgs() }, 3), { ok: false, reason: "no_spot" });
  assert.deepEqual(host.execute({ id: "o4", effect: "nemesis", args: nemesisArgs({ kind: "dragon" }) }, 4), { ok: false, reason: "unknown_kind" });
  assert.equal(host.stats.reasons["nemesis:capacity"], 1);
  assert.equal(host.stats.reasons["nemesis:no_spot"], 1);
});

test("inView: угол обзора камеры ±60° и прямая видимость", () => {
  const world = field("view");
  world.bot.facing = 0;
  assert.equal(inView(world, 30.5, 1.6, 32.5), true, "прямо по взгляду");
  assert.equal(inView(world, 2.5, 1.6, 32.5), false, "за спиной");
  assert.equal(inView(world, 16.5, 1.6, 46.5), false, "сбоку (90°)");
  world.grid.setTerrain(22, 32, SOLID);
  assert.equal(inView(world, 30.5, 1.6, 32.5), false, "за деревом");
  assert.ok(HOST.viewHalf > (51 * Math.PI) / 180);
});

test("Хост: всплеск, проклятия со сроком, мутация босса, насмешка, приманка без Вардена, ошибки не роняют стрим", () => {
  const { session, world, policy, host } = scene("eff");
  const m0 = session.dir.menace.menace;
  assert.deepEqual(host.execute({ id: "s1", effect: "menace_surge", args: { amount: 0.3 } }, 1), { ok: true, target: "pressure" });
  assert.ok(Math.abs(session.dir.menace.menace - Math.min(1, m0 + 0.3)) < 1e-9);

  assert.deepEqual(host.execute({ id: "c0", effect: "inventory_curse", args: { variant: "rotten_food", duration: 20, protect: ["totem_of_undying"] } }, 1), { ok: false, reason: "protect" });
  assert.deepEqual(host.execute({ id: "c1", effect: "inventory_curse", args: { variant: "rotten_food", duration: 20, protect: [...PROTECTED_ITEMS] } }, 1), { ok: true, target: "rotten_food" });
  assert.equal(world.bot.foodKind, "rotten_flesh");
  world.tick += 399;
  host.tick();
  assert.equal(world.bot.foodKind, "rotten_flesh");
  world.tick += 1;
  host.tick();
  assert.equal(world.bot.foodKind, "steak", "срок проклятия вышел");
  assert.deepEqual(host.execute({ id: "c2", effect: "inventory_curse", args: { variant: "shuffle_hotbar", duration: 30, protect: [...PROTECTED_ITEMS] } }, 1), { ok: true, target: "shuffle_hotbar" });
  assert.equal(policy.shuffleUntil, world.tick + 600);
  assert.equal(host.execute({ id: "c3", effect: "inventory_curse", args: { variant: "lava_boots", duration: 5, protect: [...PROTECTED_ITEMS] } }, 1).reason, "unknown_variant");

  assert.deepEqual(host.execute({ id: "b1", effect: "boss_mutation", args: { archetype: "berserker", duration: 30 } }, 1), { ok: false, reason: "no_boss" });
  assert.deepEqual(host.execute({ id: "t1", effect: "taunt", args: { text: "привет", donor: "Петя" } }, 1), { ok: false, reason: "no_mob" });
  assert.deepEqual(host.execute({ id: "w1", effect: "warden_lure", args: { distance: 8 } }, 1), { ok: false, reason: "no_warden" });

  assert.equal(host.execute({ id: "n1", effect: "nemesis", args: nemesisArgs({ name: "Гроза" }) }, 2).ok, true);
  const r = host.execute({ id: "b2", effect: "boss_mutation", args: { archetype: "berserker", duration: 30 } }, 3);
  assert.deepEqual(r, { ok: true, target: "Гроза" }, "босс — немезида зрителей");
  const [id] = host.chaosMobs.keys();
  assert.equal(session.engine.entities.get(session.personaKey(id)).mutation.archetype, "berserker");
  // насмешка: моб с личностью ближе 16 блоков
  const b = world.bot;
  const m = session.dir.forceSpawn("zombie", { at: { x: b.x + 5, z: b.z } });
  assert.ok(m);
  const t = host.execute({ id: "t2", effect: "taunt", args: { text: "слабак", donor: "Петя" } }, 4);
  assert.equal(t.ok, true);
  assert.deepEqual(host.lines.at(-1), { t: 4, name: t.target, kind: "zombie", text: "слабак", donor: "Петя" });

  assert.deepEqual(host.execute({ id: "u1", effect: "rain_of_tnt", args: {} }, 5), { ok: false, reason: "unknown" });
  const e = host.execute({ id: "e1", effect: "menace_surge", args: null }, 5);
  assert.equal(e.ok, false);
  assert.equal(e.reason, "error");
  assert.equal(host.stats.errors, 1);
  const fresh = new ChaosHost({ seed: "x" });
  assert.deepEqual(fresh.execute({ id: "z", effect: "taunt", args: {} }, 0), { ok: false, reason: "no_scene" });
});

test("Варианты режиссёра: наивный без кулдаунов и лимитера, остальные — каталог и лимитер как есть", () => {
  assert.deepEqual(VARIANTS, ["none", "limiter", "riskless", "naive"]);
  const n = variantConfig("naive");
  assert.ok(Object.values(n.catalog).every((e) => e.cooldown === 0));
  assert.equal(n.limiter.maxChaosAlive, Infinity);
  assert.ok(n.limiter.riskGate.every((g) => g === Infinity));
  assert.deepEqual(variantConfig("limiter").limiter, {});
  assert.throws(() => runChaosStream({ seed: "x", variant: "chaos" }), /неизвестный вариант/);
});

test("Стрим песочницы: ни одного потерянного доната, правила лимитера не нарушены, детерминизм по сиду", () => {
  const o = { seed: "t-stream", minutes: 4, drainMinutes: 3, keepEvents: true };
  const a = runChaosStream({ ...o, variant: "limiter" });
  assert.ok(a.stream.paid > 5, `донатов ${a.stream.paid}`);
  assert.equal(a.audit.lost, 0);
  assert.equal(a.audit.received, a.stream.paid, "режиссёр учёл каждый донат потока, повторы доставки — один раз");
  assert.equal(a.audit.value, a.stream.value);
  assert.equal(a.audit.inFlight, 0);
  assert.equal(a.queueLeft, 0);
  assert.equal(a.poolsLeft, 0);
  assert.deepEqual(a.violations, []);
  assert.equal(a.host.errors, 0);
  assert.ok(a.events.length > 0);
  assert.ok(a.minDangerGap === null || a.minDangerGap >= 10 - 1e-9, `пауза между опасными ${a.minDangerGap}`);
  assert.ok(a.ticks === Math.round(7 * 60 * 20));
  assert.equal(a.deaths, a.scenes.filter((s) => s.died).length);
  const b = runChaosStream({ ...o, variant: "limiter" });
  assert.deepEqual(b, a, "тот же сид — тот же стрим");
  const none = runChaosStream({ ...o, variant: "none" });
  assert.equal(none.audit, undefined);
  assert.equal(none.dangerFires.length, 0);
  assert.deepEqual(none.scenes.map((s) => s.deep), a.scenes.slice(0, none.scenes.length).map((s) => s.deep), "сцены те же");
});

test("ChaosStream по тику: тот же итог, что у runChaosStream; что случилось на тике — открыто для показа", () => {
  const o = { seed: "t-step", variant: "limiter", minutes: 4, drainMinutes: 3, keepEvents: true };
  const whole = runChaosStream(o);
  const cs = new ChaosStream(o);
  let ticks = 0;
  let scenes = 0;
  let deaths = 0;
  const events = [];
  const fired = [];
  const dirTypes = new Set();
  while (cs.step()) {
    ticks++;
    if (cs.sceneStarted) {
      scenes++;
      assert.equal(cs.cur?.k ?? 1, 1, "сцена начинается на своём первом тике");
    }
    if (cs.tick % 5 !== 0) assert.equal(cs.chaosEvents.length, 0, "события режиссёра — только на его обновлениях");
    events.push(...cs.chaosEvents);
    fired.push(...cs.fired);
    for (const e of cs.dirEvents) dirTypes.add(e.type);
    if (cs.sceneEnded) {
      assert.equal(cs.world, null, "между сценами мира нет");
      if (cs.sceneEnded.died) deaths++;
    } else {
      assert.ok(cs.risk >= 0 && cs.risk <= 1);
      assert.ok(cs.world && cs.session && cs.bridge);
    }
  }
  assert.equal(cs.step(), false, "после конца стрима тиков нет");
  assert.equal(ticks, whole.ticks);
  assert.deepEqual(cs.result(), whole, "по тику — тот же стрим");
  assert.equal(cs.result(), cs.result(), "итог считается один раз");
  assert.equal(scenes, whole.scenes.length);
  assert.equal(deaths, whole.deaths);
  assert.deepEqual(events, whole.events, "события режиссёра по тикам = все события стрима");
  // действия хоста за тики = ответы хоста в счётчиках режиссёра (насмешка «только на оверлее» хоста не вызывает)
  const d = whole.director;
  assert.equal(fired.length, d.executed + d.failed - d.overlayOnly);
  assert.equal(fired.filter((f) => !f.result.ok).length, d.failed);
  assert.ok(fired.some((f) => f.result.ok) && fired.every((f) => typeof f.result.ok === "boolean"));
  assert.ok(dirTypes.has("spawn") && dirTypes.has("phase"), `события ИИ-Директора: ${[...dirTypes]}`);
  // недоигранный стрим: итог закрывает текущую сцену без смерти
  const part = new ChaosStream({ ...o, keepEvents: false });
  for (let i = 0; i < 1000; i++) part.step();
  const r = part.result();
  assert.equal(r.ticks, 1000);
  assert.equal(r.scenes.length, 1);
  assert.equal(r.scenes[0].died, false);
});
