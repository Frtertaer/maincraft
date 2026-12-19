/**
 * Hardcore Governor: оценка риска, вето и спасения — на снимках, собранных руками, и сквозные проверки в песочнице
 * (бункер при осаде, столб против толпы, выход из бункера после затишья).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HardcoreGovernor,
  assess,
  afterArmor,
  scaleHard,
  explosionDamage,
  fallBudget,
  fallDamage,
  meleeThreats,
  attackVeto,
  digVeto,
  placeable,
  blockLineStep,
  pillarExposed,
  bunkerSite,
  bunkerNeed,
  meleeEta,
  bunkerInTime,
  besieged,
  BUNKER,
  BOUNCE,
} from "../src/index.js";
import { HazardWorld, DEEPSLATE, FLUID } from "../sim/hazard.js";
import { runScenario } from "../sim/run.js";

// Пороги времени: жёсткие — только в замере (npm run test:perf, по одному файлу, MAINCRAFT_PERF=1); в общем
// параллельном прогоне npm test — запас ×10, чтобы ловить поломку, а не соседей по ядрам (внешний критик, раунд 0).
const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);

/** Местность: твёрдое ниже top, отдельные клетки — из cells ("x,y,z" → вид). */
function terrain(top = 5, cells = {}, extra = {}) {
  return {
    blockAt: (x, y, z) => cells[`${x},${y},${z}`] ?? (y < top ? "solid" : "air"),
    minY: -Infinity,
    version: 1,
    ...extra,
  };
}

function snap({ player = {}, threats = [], inventory = {}, t = terrain() } = {}) {
  return {
    tick: 0,
    difficulty: "hard",
    player: { x: 8.5, y: 5, z: 8.5, vx: 0, vy: 0, vz: 0, onGround: true, fallDistance: 0, hp: 20, absorption: 0, food: 20, saturation: 5, armor: 15, toughness: 0, fireTicks: 0, inLava: false, inWater: false, effects: {}, offhand: null, using: null, width: 0.6, ...player },
    inventory: { cobblestone: 16, water_bucket: 1, steak: 4, ...inventory },
    threats,
    terrain: t,
  };
}

let nextId = 1;
const mob = (kind, x, y, z, extra = {}) => ({ id: nextId++, kind, x, y, z, hp: 20, fuse: 0, los: true, ...extra });

/** Мир песочницы с полом толщиной floor. */
function world({ sx = 32, sy = 14, sz = 32, floor = 5, seed = "g", player = {} } = {}) {
  const w = new HazardWorld({ sx, sy, sz, seed });
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < floor; y++) w.setBlock(x, y, z, DEEPSLATE);
  w.addPlayer({ x: sx / 2 + 0.5, y: floor, z: sz / 2 + 0.5, inventory: { cobblestone: 16, steak: 4 }, food: 20, ...player });
  return w;
}

/** Тики песочницы под Governor; предложение бота — стоять (или proposal(снимок)). */
function drive(w, gov, n, proposal = () => ({ move: { x: 0, z: 0 } }), each = null) {
  let r = null;
  for (let i = 0; i < n && !w.player.ps.dead; i++) {
    const s = w.snapshot();
    r = gov.review(proposal(s), s);
    w.step(r.action);
    if (each && each(r, i) === true) break;
  }
  return r;
}

// ------------------------------------------------------------------------------------------------ риск

test("урон по броне и сложности: зомби 3 → «тяжело» 4.5 → железо 15 → 2.205; взрыв силы 3", () => {
  assert.equal(scaleHard(3), 4.5);
  assert.ok(Math.abs(afterArmor(scaleHard(3), 15) - 2.205) < 1e-9);
  assert.equal(explosionDamage(0, 3, 1), 43);
  assert.equal(explosionDamage(6, 3, 1), 0);
  assert.equal(explosionDamage(2, 3, 0), 0);
  assert.equal(fallDamage(3), 0);
  assert.equal(fallDamage(3.5), 1);
  assert.equal(fallBudget(20), 3);
  assert.equal(fallBudget(9), 1);
});

test("ближний бой по высоте: зомби не достаёт на 1.8+ выше и ниже, паук лезет", () => {
  const z = (dy) => meleeThreats(snap({ threats: [mob("zombie", 9.5, 5 - dy, 8.5)] }), 6).length;
  assert.equal(z(1), 1);
  assert.equal(z(2), 0, "бот на столбе в 2 блока");
  assert.equal(z(-2), 0, "зомби на 2 выше");
  assert.equal(meleeThreats(snap({ threats: [mob("spider", 9.5, 3, 8.5)] }), 6).length, 1);
  assert.equal(meleeThreats(snap({ threats: [mob("skeleton", 9.5, 5, 8.5)] }), 6).length, 0);
});

test("оценка риска: пусто — safe; горящий крипер вплотную — critical; толпа растит риск", () => {
  assert.equal(assess(snap()).level, "safe");
  const lit = assess(snap({ threats: [mob("creeper", 9.3, 5, 8.5, { fuse: 24 })] }));
  assert.equal(lit.level, "critical");
  assert.ok(lit.flags.creeper);
  const one = assess(snap({ threats: [mob("zombie", 10, 5, 8.5)] })).risk;
  const three = assess(snap({ threats: [mob("zombie", 10, 5, 8.5), mob("zombie", 7, 5, 8.5), mob("zombie", 8.5, 5, 10)] })).risk;
  assert.ok(three > one, `${three} > ${one}`);
});

// ------------------------------------------------------------------------------------------------ вето

test("вето удара: горящий крипер не добить, Варден, подскок моба под ботом на возвышении", () => {
  const c = mob("creeper", 9.5, 5, 8.5, { fuse: 20, hp: 20 });
  const s = snap({ threats: [c] });
  assert.equal(attackVeto(s, assess(s), c.id), "attack_creeper");
  const fresh = mob("creeper", 9.5, 5, 8.5, { fuse: 0 });
  assert.equal(attackVeto(snap({ threats: [fresh] }), null, fresh.id), null);
  const wd = mob("warden", 10, 5, 8.5);
  assert.equal(attackVeto(snap({ threats: [wd] }), null, wd.id), "attack_warden");
  // бот на столбе в 2 блока: зомби вплотную внизу от удара подскочит (vy 0.4) и ударит в ответ
  const below = mob("zombie", 9.5, 5, 8.5);
  const high = { y: 7 };
  assert.equal(attackVeto(snap({ player: high, threats: [below] }), null, below.id), "attack_bounce");
  const far = mob("zombie", 8.5 + BOUNCE.reach + 0.3, 5, 8.5);
  assert.equal(attackVeto(snap({ player: high, threats: [far] }), null, far.id), null);
  const level = mob("zombie", 9.5, 5, 8.5);
  assert.equal(attackVeto(snap({ threats: [level] }), null, level.id), null);
});

test("вето копки: лава под ногами и рядом, пустота, высокий провал", () => {
  const budget = fallBudget(20);
  // блок под ногами (8,4,8): под ним пустота и лава на дне — бот провалится в неё
  const lavaBelow = snap({ t: terrain(5, { "8,3,8": "air", "8,2,8": "lava" }) });
  assert.equal(digVeto(lavaBelow, { x: 8, y: 4, z: 8 }, budget), "dig_into_lava");
  // лава вплотную к ломаемому блоку (снизу или сбоку) затечёт
  assert.equal(digVeto(snap({ t: terrain(5, { "8,3,8": "lava" }) }), { x: 8, y: 4, z: 8 }, budget), "dig_lava_adjacent");
  const lavaSide = snap({ t: terrain(5, { "9,4,8": "lava" }) });
  assert.equal(digVeto(lavaSide, { x: 8, y: 4, z: 8 }, budget), "dig_lava_adjacent");
  const voidT = { blockAt: (x, y, z) => (y === 4 ? "solid" : y < 4 ? "void" : "air"), minY: 0, version: 1 };
  assert.equal(digVeto(snap({ t: voidT }), { x: 8, y: 4, z: 8 }, budget), "dig_into_void");
  const cells = {};
  for (let y = -6; y <= 3; y++) cells[`8,${y},8`] = "air";
  assert.equal(digVeto(snap({ t: terrain(5, cells) }), { x: 8, y: 4, z: 8 }, budget), "dig_into_drop");
  assert.equal(digVeto(snap(), { x: 9, y: 5, z: 8 }, budget), null, "стенка сбоку — можно");
});

test("бот рвётся в лаву бегом 200 тиков — Governor не пускает: ни тика в лаве, без урона", () => {
  const w = world();
  for (let x = 20; x < 32; x++) for (let z = 0; z < 32; z++) {
    w.setBlock(x, 4, z, 0);
    w.setFluid(x, 4, z, FLUID.LAVA);
  }
  const gov = new HardcoreGovernor();
  const vetoes = new Set();
  drive(w, gov, 200, () => ({ move: { x: 1, z: 0 }, sprint: true }), (r) => {
    for (const v of r.vetoes) vetoes.add(v);
  });
  assert.equal(w.player.stats.inLavaTicks, 0);
  assert.equal(w.player.ps.health, 20);
  assert.ok([...vetoes].some((v) => v.includes("lava")), [...vetoes].join(","));
  assert.ok(w.player.body.x > 18, "дошёл до берега");
});

// ------------------------------------------------------------------------------------------------ спасения

test("блок на линию огня: сначала опора, затем клетка на уровне глаз, потом линия закрыта", () => {
  const cells = {};
  const t = terrain(5, cells);
  const archer = mob("skeleton", 16.5, 5, 8.5);
  const ctx = () => ({ snap: snap({ threats: [archer], t }), p: snap().player, inv: { cobblestone: 8 } });
  const first = blockLineStep(ctx(), archer);
  assert.deepEqual(first, { x: 9, y: 5, z: 8 });
  cells["9,5,8"] = "solid";
  const second = blockLineStep(ctx(), archer);
  assert.deepEqual(second, { x: 9, y: 6, z: 8 });
  cells["9,6,8"] = "solid";
  assert.equal(blockLineStep(ctx(), archer), null);
  assert.equal(blockLineStep({ ...ctx(), inv: { cobblestone: 0 } }, mob("skeleton", 16.5, 5, 12.5)), null);
});

test("установка: пустая клетка с твёрдой гранью-опорой (к жидкости не приставить, в жидкость — можно)", () => {
  const t = terrain(5);
  assert.equal(placeable(t, 9, 5, 8), true);
  assert.equal(placeable(t, 9, 7, 8), false);
  assert.equal(placeable(t, 9, 4, 8), false);
  // над водой без твёрдого соседа: луч выбора блока проходит сквозь жидкость
  assert.equal(placeable(terrain(5, { "9,6,8": "water" }), 9, 7, 8), false);
  assert.equal(placeable(terrain(5, { "9,6,8": "lava" }), 9, 7, 8), false);
  // в клетку с водой у твёрдого пола
  assert.equal(placeable(terrain(5, { "9,5,8": "water" }), 9, 5, 8), true);
});

test("столб на виду у стрелка: открытая вершина — да, за высокой стеной — нет", () => {
  const sk = mob("skeleton", 8.5, 5, 18.5, { los: false });
  const p = snap().player;
  assert.equal(pillarExposed({ snap: snap({ threats: [sk] }), p }), true);
  const wall = {};
  for (let x = 0; x < 16; x++) for (let y = 5; y < 12; y++) wall[`${x},${y},12`] = "solid";
  assert.equal(pillarExposed({ snap: snap({ threats: [sk], t: terrain(5, wall) }), p }), false);
  assert.equal(pillarExposed({ snap: snap({ threats: [mob("zombie", 8.5, 5, 12.5)] }), p }), false);
});

test("место под бункер: три клетки вниз и дно, сплошные стены шахты, свободно над головой", () => {
  assert.deepEqual(bunkerSite(snap(), snap().player), { X: 8, Y: 5, Z: 8 });
  assert.equal(bunkerSite(snap({ t: terrain(5, { "8,2,8": "air" }) }), snap().player), null, "пустота в шахте (пещера)");
  assert.equal(bunkerSite(snap({ t: terrain(5, { "8,1,8": "air" }) }), snap().player), null, "нет дна под шахтой");
  assert.equal(bunkerSite(snap({ t: terrain(5, { "9,3,8": "air" }) }), snap().player), null, "дыра в стене шахты");
  assert.equal(bunkerSite(snap({ t: terrain(5, { "8,6,8": "solid" }) }), snap().player), null, "голова упирается");
  assert.equal(bunkerSite(snap({ t: terrain(5, {}, { minY: 2 }) }), snap().player), null, "низ мира");
});

test("время бункера: копка + падение по блокам, начатая копка засчитывается, тики копки — из снимка", () => {
  const site = { X: 8, Y: 5, Z: 8 };
  const per = BUNKER.digTicks + BUNKER.fall;
  assert.deepEqual(bunkerNeed(snap(), site), { safe: 2 * per, roof: 3 * per + 2 });
  assert.deepEqual(bunkerNeed(snap(), { ...site, prog: { k: 1, t: 10 } }), { safe: 2 * per - 10, roof: 3 * per + 2 - 10 });
  assert.deepEqual(bunkerNeed(snap({ t: terrain(5, { "8,4,8": "air" }) }), site), { safe: per, roof: 2 * per + 2 });
  const stone = terrain(5, {}, { digTicks: () => 8 });
  assert.deepEqual(bunkerNeed(snap({ t: stone }), site), { safe: 2 * 14, roof: 3 * 14 + 2 });
  const bedrock = terrain(5, {}, { digTicks: () => Infinity });
  assert.equal(bunkerNeed(snap({ t: bedrock }), site).roof, Infinity);
});

test("успеет ли бункер: зомби дотянется (до глубины 2) и провалится (до навеса) — по его скорости", () => {
  const v = 2.33 / 20;
  const far = snap({ threats: [mob("zombie", 8.5, 5, 20.5)] });
  const eta = meleeEta(far, 8, 8);
  assert.ok(Math.abs(eta.hit - (12 - BUNKER.hitR) / v) < 1e-9);
  assert.ok(Math.abs(eta.hole - (12 - BUNKER.holeR) / v) < 1e-9);
  assert.equal(bunkerInTime(far, { X: 8, Y: 5, Z: 8 }, 8, 8), true);
  const near = snap({ threats: [mob("zombie", 8.5, 5, 13.5)] });
  assert.equal(bunkerInTime(near, { X: 8, Y: 5, Z: 8 }, 8, 8), false);
  // крипер: подойти на 3 и догореть фитилю
  const c = meleeEta(snap({ threats: [mob("creeper", 8.5, 5, 20.5)] }), 8, 8);
  assert.ok(Math.abs(c.hit - ((12 - 3) / (2.75 / 20) + 30)) < 1e-9);
  assert.equal(meleeEta(snap({ threats: [mob("skeleton", 8.5, 5, 10.5)] }), 8, 8).hit, Infinity);
});

test("осада: стрелок видит бота, а ближний бой в 16 блоках; без видимости — нет", () => {
  assert.equal(besieged(snap({ threats: [mob("skeleton", 8.5, 5, 18.5), mob("zombie", 20.5, 5, 8.5)] })), true);
  assert.equal(besieged(snap({ threats: [mob("skeleton", 8.5, 5, 18.5, { los: false }), mob("zombie", 20.5, 5, 8.5)] })), false);
  assert.equal(besieged(snap({ threats: [mob("skeleton", 8.5, 5, 18.5), mob("zombie", 30.5, 5, 8.5)] })), false);
});

test("осада, зомби далеко: бункер — прикрыться от стрелка, вниз на 3, навес; зомби не достаёт; выход после затишья", () => {
  const w = world();
  w.addMob("skeleton", 16.5, 5, 6.5);
  w.addMob("zombie", 16.5, 5, 31.5);
  const gov = new HardcoreGovernor();
  const seen = new Set();
  drive(w, gov, 200, undefined, (r) => {
    if (r.rescue) seen.add(r.rescue);
    return !!gov.shelter;
  });
  assert.ok(gov.shelter, `бункер не закрыт: ${[...seen]}`);
  assert.ok(seen.has("bunker"));
  assert.equal(w.player.body.y, 2);
  assert.equal(w.blockAt(16, 4, 16), "solid", "навес в верхней клетке шахты");
  drive(w, gov, 300);
  assert.equal(w.player.ps.dead, false);
  assert.equal(w.player.stats.damage.mob_attack ?? 0, 0, "зомби над шахтой не достаёт");
  assert.ok(gov.shelter, "держит позицию, пока враги рядом");
  // затишье: врагов нет — exitClear тиков, навес снят, столб со дна до поверхности
  for (const m of w.mobs) m.alive = false;
  drive(w, gov, BUNKER.exitClear + 120, undefined, () => w.player.body.y >= 5 && w.player.body.onGround);
  assert.equal(gov.shelter, null);
  assert.ok(w.player.body.y >= 5 - 1e-9, `бот не вышел: y = ${w.player.body.y}`);
  for (let y = 2; y <= 4; y++) assert.equal(w.blockAt(16, y, 16), "solid", `шахта заполнена на y = ${y}`);
});

test("осада, зомби рядом: бункер не успевает — сначала оторваться бегом прочь", () => {
  const gov = new HardcoreGovernor();
  const z = mob("zombie", 12.5, 5, 8.5);
  const s = snap({ threats: [mob("skeleton", 8.5, 5, 18.5), z] });
  const r = gov.review({ move: { x: 0, z: 0 } }, s);
  assert.equal(r.rescue, "breakaway");
  assert.ok(r.action.move.x < 0, `бег не прочь от зомби: ${JSON.stringify(r.action.move)}`);
  assert.equal(r.action.sprint, true);
  assert.equal(gov.plan, null);
});

test("толпа без стрелков: столб в 2 блока заранее, внизу зомби не достают", () => {
  const w = world();
  w.addMob("zombie", 22.5, 5, 16.5);
  w.addMob("zombie", 16.5, 5, 22.5);
  const gov = new HardcoreGovernor();
  drive(w, gov, 60, undefined, () => !!gov.fort && w.player.body.onGround);
  assert.ok(gov.fort, "столб не достроен");
  assert.equal(w.player.body.y, 7);
  drive(w, gov, 300);
  assert.equal(w.player.stats.damage.mob_attack ?? 0, 0);
  assert.ok(w.player.body.y >= 7 - 1e-9, "бот слез со столба");
});

test("бот в бункере: движение, копка и установка снимаются до затишья", () => {
  const gov = new HardcoreGovernor();
  gov.shelter = { X: 8, Y: 5, Z: 8, clear: 0 };
  const t = terrain(5, { "8,3,8": "air", "8,2,8": "air" });
  const s = snap({ player: { y: 2 }, threats: [mob("zombie", 8.5, 5, 8.5)], t });
  const r = gov.review({ move: { x: 1, z: 0 }, dig: { x: 8, y: 4, z: 8 }, place: { x: 9, y: 3, z: 8 } }, s);
  assert.ok(r.vetoes.includes("shelter_hold"));
  assert.deepEqual(r.action.move, { x: 0, z: 0 });
  assert.equal(r.action.dig, undefined);
  assert.equal(r.action.place, undefined);
  assert.ok(gov.shelter);
});

test("над самой лавой (всплыл, выпрыгивает) курс к берегу держится", () => {
  const gov = new HardcoreGovernor();
  const lavaT = { blockAt: (x, y, z) => (y === 3 && x >= 7 ? "lava" : y < 4 ? "solid" : "air"), minY: -Infinity, version: 1 };
  const s = snap({ player: { x: 8.5, y: 4.03, onGround: false, vy: -0.05, fireTicks: 200 }, t: lavaT });
  const r = gov.review({ move: { x: 1, z: 0 } }, s);
  assert.equal(r.rescue, "escape_lava");
  assert.ok(r.action.move.x < 0, JSON.stringify(r.action.move));
  assert.equal(r.action.jump, true);
});

test("сбит со столба в воздух: управление — назад к центру колонны", () => {
  const gov = new HardcoreGovernor();
  gov.fort = { X: 8, Z: 8, y: 7 };
  const t = terrain(5, { "8,5,8": "solid", "8,6,8": "solid" });
  const s = snap({ player: { x: 9.3, y: 7.6, onGround: false, vx: 0.2, vy: 0.1 }, t });
  const r = gov.review({ move: { x: 1, z: 0 }, sprint: true }, s);
  assert.ok(r.merged.includes("fort_air"), r.merged.join(","));
  assert.ok(r.action.move.x < 0);
  assert.equal(r.action.sprint, undefined);
});

// ------------------------------------------------------------------------------------------------ свойства

test("детерминизм: один сценарий дважды — одинаковые действия и итог", () => {
  const a = runScenario("night_siege", "dev3", { trace: true });
  const b = runScenario("night_siege", "dev3", { trace: true });
  assert.deepEqual(a.log, b.log);
  assert.equal(a.died, b.died);
  assert.equal(a.hp, b.hp);
  assert.deepEqual(a.gov, b.gov);
});

test("время review: медиана < 1 мс, p99 < 4 мс на снимке с 10 угрозами (с прогревом)", () => {
  const threats = [mob("skeleton", 8.5, 5, 18.5), mob("creeper", 14.5, 5, 3.5)];
  for (let k = 0; k < 8; k++) threats.push(mob("zombie", 8.5 + 6 * Math.cos(k), 5, 8.5 + 6 * Math.sin(k)));
  const gov = new HardcoreGovernor();
  const times = [];
  for (let i = 0; i < 600; i++) {
    const t = terrain(5, {}, { version: i % 7 });
    const s = snap({ threats, t, player: { x: 8.5 + 0.01 * (i % 13) } });
    const t0 = performance.now();
    gov.review({ move: { x: 1, z: 0 }, attack: threats[2].id }, s);
    if (i >= 100) times.push(performance.now() - t0);
  }
  times.sort((x, y) => x - y);
  const q = (f) => times[Math.floor(f * (times.length - 1))];
  assert.ok(q(0.5) < budget(1), `медиана ${q(0.5)}`);
  assert.ok(q(0.99) < budget(4), `p99 ${q(0.99)}`);
});
