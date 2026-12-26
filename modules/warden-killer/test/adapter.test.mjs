import { test } from "node:test";
import assert from "node:assert/strict";
import { blockType, simItem, enchantLevel, moveKeys, yawAlong, readLoadout, countInventory, WardenAdapter, META } from "../adapter/mineflayer.js";
import { SimBot, runAdapterEpisode, WARDEN_ENTITY_ID } from "../adapter/simbot.js";
import { Episode } from "../src/sim.js";
import { WardenController } from "../src/controller.js";
import { AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER } from "../src/voxel.js";
import { loadWeights } from "../src/weights.js";
import { engineOf } from "../src/engines.js";

const DEG = Math.PI / 180;
const FULL = [[0, 0, 0, 1, 1, 1]];
const params = loadWeights()?.params ?? {};

/** Направление движения по клавишам — формула applyHeading из prismarine-physics (yaw Mineflayer). */
function physicsDir(k, mfYaw) {
  const strafe = ((k.right ? 1 : 0) - (k.left ? 1 : 0)) * 0.98;
  const forward = ((k.forward ? 1 : 0) - (k.back ? 1 : 0)) * 0.98;
  const yaw = Math.PI - mfYaw;
  return [-(strafe * Math.cos(yaw) + forward * Math.sin(yaw)), forward * Math.cos(yaw) - strafe * Math.sin(yaw)];
}

const angle = (a, b) => Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) / DEG;

/** Адаптер на SimBot со сценарием вместо контроллера: script(obs, t) → действие. */
function scripted(script, opts) {
  const bot = new SimBot(opts);
  const ad = new WardenAdapter(bot);
  ad.start();
  let t = 0;
  ad.ctl = { tick: (obs) => script(obs, t++) };
  return { bot, ad, ep: bot.ep };
}

async function run(bot, n, until = () => false) {
  for (let i = 0; i < n && !until(); i++) if (!(await bot.tick())) break;
}

/** Локальные координаты адаптера для клетки симулятора. */
const toLocal = (ad, bot, [x, y, z]) => ({ x: x + bot.off[0] - ad.origin[0], y: y + bot.off[1] - ad.origin[1], z: z + bot.off[2] - ad.origin[2] });

/** Свободная клетка с опорой рядом с ботом (в координатах симулятора): для установки блока. */
function placeCell(ep) {
  const [bx, by, bz] = [Math.floor(ep.body.x), Math.floor(ep.body.y), Math.floor(ep.body.z)];
  for (const [dx, dz] of [
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
  ]) {
    const c = [bx + dx, by, bz + dz];
    if (ep.world.get(...c) === AIR && ep.world.solid(c[0], by - 1, c[2]) && ep.world.get(c[0], by + 1, c[2]) === AIR) return c;
  }
  return null;
}

test("blockType: имена, форма столкновений, неразрушимые, незагруженное", () => {
  assert.equal(blockType(null), BEDROCK);
  for (const n of ["air", "cave_air", "void_air"]) assert.equal(blockType({ name: n, shapes: [] }), AIR);
  assert.equal(blockType({ name: "sculk_shrieker", shapes: [[0, 0, 0, 1, 0.5, 1]], hardness: 3 }), SHRIEKER);
  assert.equal(blockType({ name: "red_wool", shapes: FULL, hardness: 0.8 }), WOOL);
  for (const n of ["bedrock", "reinforced_deepslate", "barrier"]) assert.equal(blockType({ name: n, shapes: FULL, hardness: 1 }), BEDROCK);
  assert.equal(blockType({ name: "end_portal_frame", shapes: FULL, hardness: -1 }), BEDROCK);
  assert.equal(blockType({ name: "obsidian", shapes: FULL, hardness: 50 }), BEDROCK);
  assert.equal(blockType({ name: "sculk", shapes: FULL, hardness: 0.2 }), SCULK);
  assert.equal(blockType({ name: "cobbled_deepslate", shapes: FULL, hardness: 3.5 }), COBBLED);
  assert.equal(blockType({ name: "deepslate", shapes: FULL, hardness: 3 }), DEEPSLATE);
  for (const n of ["deepslate_tiles", "polished_deepslate", "cracked_deepslate_bricks"]) assert.equal(blockType({ name: n, shapes: FULL, hardness: 3.5 }), BRICKS);
  assert.equal(blockType({ name: "tuff", shapes: FULL, hardness: 1.5 }), DEEPSLATE);
  assert.equal(blockType({ name: "soul_sand", shapes: [[0, 0, 0, 1, 0.875, 1]], hardness: 0.5 }), DEEPSLATE);
  assert.equal(blockType({ name: "moss_carpet", shapes: [[0, 0, 0, 1, 0.0625, 1]], hardness: 0.1 }), AIR);
  assert.equal(blockType({ name: "sculk_vein", shapes: [], hardness: 0.2 }), AIR);
});

test("simItem и enchantLevel: предметы и компоненты 1.21.1", () => {
  const potion = (id) => ({ name: "potion", components: id === undefined ? [] : [{ type: "potion_contents", data: { potionId: id, customEffects: [] } }] });
  assert.equal(simItem({ name: "blue_wool" }), "wool");
  assert.equal(simItem({ name: "cooked_beef" }), "steak");
  assert.equal(simItem({ name: "arrow" }), "arrow");
  assert.equal(simItem({ name: "bow" }), null);
  assert.equal(simItem({ name: "netherite_pickaxe" }), null);
  assert.equal(simItem(potion(25)), "potion_healing_2");
  assert.equal(simItem(potion(33)), "potion_regeneration_2");
  assert.equal(simItem(potion(40)), "potion_slow_falling");
  assert.equal(simItem(potion(41)), "potion_slow_falling");
  assert.equal(simItem(potion(24)), null, "лечение I — не то зелье");
  assert.equal(simItem(potion(undefined)), null);
  const c = { type: "potion_contents", data: { potionId: 25 } };
  assert.equal(simItem({ name: "potion", componentMap: new Map([["potion_contents", c]]) }), "potion_healing_2");
  assert.equal(simItem(null), null);

  const reg = { enchantments: { 25: { name: "power" }, 16: { name: "infinity" } } };
  const bow = { name: "bow", components: [{ type: "enchantments", data: { enchantments: [{ id: 25, level: 5 }], showTooltip: true } }] };
  assert.equal(enchantLevel(bow, "power", reg), 5);
  assert.equal(enchantLevel(bow, "infinity", reg), 0);
  assert.equal(enchantLevel(bow, "power", null), 0, "без реестра имя неизвестно");
  assert.equal(enchantLevel({ name: "iron_pickaxe", enchants: [{ name: "minecraft:efficiency", lvl: 3 }] }, "efficiency"), 3);
  const throwing = {
    name: "bow",
    get enchants() {
      throw new Error("Don't know how to get the enchants");
    },
  };
  assert.equal(enchantLevel(throwing, "power", reg), 0);
  assert.equal(enchantLevel(null, "power", reg), 0);
});

test("moveKeys/yawAlong: клавиши дают направление в пределах 22.5° (формула prismarine-physics)", () => {
  let worst = 0;
  for (let i = 0; i < 2000; i++) {
    const a = (i * 0.731) % (2 * Math.PI);
    const yawDeg = ((i * 37.7) % 720) - 360;
    const mv = [Math.cos(a), Math.sin(a)];
    const k = moveKeys(mv[0], mv[1], yawDeg);
    assert.ok(k.forward || k.back || k.left || k.right);
    assert.ok(!(k.forward && k.back) && !(k.left && k.right));
    worst = Math.max(worst, angle(physicsDir(k, Math.PI - yawDeg * DEG), mv));
    // по ходу: только «вперёд», направление точное
    const y = yawAlong(mv[0], mv[1]);
    const f = moveKeys(mv[0], mv[1], y);
    assert.deepEqual(f, { forward: true, back: false, left: false, right: false });
    assert.ok(angle(physicsDir(f, Math.PI - y * DEG), mv) < 1e-6);
  }
  assert.ok(worst <= 22.5 + 1e-9, `худшее отклонение ${worst}°`);
  assert.deepEqual(moveKeys(0, 0, 10), { forward: false, back: false, left: false, right: false });
  // yaw 0 смотрит в +z: +x — влево
  assert.deepEqual(moveKeys(1, 0, 0), { forward: false, back: false, left: true, right: false });
});

test("readLoadout: экипировка из предметов Mineflayer совпадает с набором эпизода (T0, T1, T2)", () => {
  for (const tier of ["T0", "T1", "T2"]) {
    const bot = new SimBot({ seed: `dev${tier}`, tier });
    const lo = readLoadout(bot);
    const ep = bot.ep.loadout;
    for (const k of ["tier", "armorName", "armor", "protection", "featherFalling", "bow", "pickaxe", "totems"]) assert.deepEqual(lo[k], ep[k], `${tier}: ${k}`);
    assert.deepEqual(lo.items, Object.fromEntries(Object.entries(ep.items).filter(([, n]) => n > 0)), tier);
  }
});

test("Снимок по умолчанию вмещает арену: кандидатов позиций столько же, сколько у контроллера в симуляторе", () => {
  for (const seed of ["dy457", "dy749"]) {
    const bot = new SimBot({ seed });
    const ep = bot.ep;
    const ad = new WardenAdapter(bot).start();
    const direct = new WardenController(ep.observe(), {});
    const finish = (sa) => {
      for (let i = 0; i < 1e6 && !sa.done; i++) sa.step(1e9);
      return sa.candidates.length;
    };
    assert.equal(finish(ad.ctl.sa), finish(direct.sa), seed);
  }
});

test("Снимок мира и наблюдение адаптера совпадают с симулятором (сдвиг координат, классы блоков, поза, инвентарь)", () => {
  const bot = new SimBot({ seed: "dev5", tier: "T2" });
  const ep = bot.ep;
  const ad = new WardenAdapter(bot).start();
  const w = ad.world;
  const [ox, oy, oz] = ad.origin;
  const [fx, fy, fz] = bot.off;
  let inSim = 0;
  for (let y = 0; y < w.sy; y++) {
    for (let z = 0; z < w.sz; z++) {
      for (let x = 0; x < w.sx; x++) {
        const sx = x + ox - fx;
        const sy = y + oy - fy;
        const sz = z + oz - fz;
        const want = ep.world.inBounds(sx, sy, sz) ? ep.world.get(sx, sy, sz) : BEDROCK;
        if (ep.world.inBounds(sx, sy, sz)) inSim++;
        if (w.get(x, y, z) !== want) assert.fail(`клетка ${x},${y},${z}: ${w.get(x, y, z)} ≠ ${want}`);
      }
    }
  }
  assert.ok(inSim > 100000, `в снимке клеток симулятора ${inSim}`);
  assert.ok(ad.types.size <= 12, `кеш классов по stateId: ${ad.types.size}`);
  assert.deepEqual(
    ad.shrieker.map((v, i) => v + ad.origin[i]),
    ep.arena.shrieker.map((v, i) => v + bot.off[i]),
  );
  const obs = ad.observe();
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  near(obs.me.x + ox, ep.body.x + fx);
  near(obs.me.y + oy, ep.body.y + fy);
  near(obs.me.z + oz, ep.body.z + fz);
  near(obs.warden.x + ox, ep.warden.x + fx);
  near(obs.warden.y + oy, ep.warden.y + fy);
  near(obs.warden.z + oz, ep.warden.z + fz);
  assert.equal(obs.warden.pose, ep.warden.pose);
  assert.equal(obs.warden.health, ep.warden.health);
  assert.equal(obs.warden.alive, true);
  assert.equal(obs.difficulty, ep.difficulty);
  const inv = Object.fromEntries(Object.entries(ep.inv).filter(([, n]) => n > 0));
  if (ep.state.totems > 0) inv.totem_of_undying = ep.state.totems;
  assert.deepEqual(countInventory(bot), inv);
  assert.equal(obs.me.totems, ep.state.totems);
});

test("Варден жив, пока сущность есть, валидна и здоровье > 0; события 61/62 — время щупалец и заряда", () => {
  const bot = new SimBot({ seed: "dev6" });
  const ad = new WardenAdapter(bot).start();
  const W = bot.warden;
  assert.equal(ad.observe().warden.alive, true);
  delete W.isValid; // мок без поля isValid
  assert.equal(ad.observe().warden.alive, true);
  W.isValid = false;
  assert.equal(ad.observe().warden.alive, false);
  W.isValid = true;
  W.metadata[META.health] = 0;
  assert.equal(ad.observe().warden.alive, false);
  W.metadata[META.health] = 500;
  delete bot.entities[WARDEN_ENTITY_ID];
  assert.equal(ad.observe().warden.alive, false);
  bot.entities[WARDEN_ENTITY_ID] = W;
  W.metadata[META.pose] = 12;
  assert.equal(ad.observe().warden.pose, "sniffing");
  W.metadata[META.pose] = "ROARING";
  assert.equal(ad.observe().warden.pose, "roaring");
  W.metadata[META.pose] = 7; // DYING — у симулятора нет
  assert.equal(ad.observe().warden.pose, "standing");
  ad.t = 40;
  bot._client.emit("entity_status", { entityId: 5, entityStatus: 61 });
  assert.equal(ad.heardTick, -1, "чужая сущность");
  bot._client.emit("entity_status", { entityId: WARDEN_ENTITY_ID, entityStatus: 61 });
  bot._client.emit("entity_status", { entityId: WARDEN_ENTITY_ID, entityStatus: 62 });
  assert.equal(ad.heardTick, 40);
  assert.equal(ad.chargeTick, 40);
  ad.stop();
  bot._client.emit("entity_status", { entityId: WARDEN_ENTITY_ID, entityStatus: 61 });
  assert.equal(bot._client.listenerCount("entity_status"), 0);
});

test("Ходьба через клавиши повторяет прямой ввод симулятора; длина ввода < 1 — долей тиков с нажатием", async () => {
  for (const [mag, n, tol] of [
    [1, 30, 0.05],
    [0.3, 60, 0.12],
  ]) {
    const seed = "dev7";
    const direct = new Episode({ seed });
    const a0 = [direct.warden.x - direct.body.x, direct.warden.z - direct.body.z];
    const d = Math.hypot(...a0);
    const mv = [(a0[0] / d) * mag, (a0[1] / d) * mag];
    const x0 = [direct.body.x, direct.body.z];
    for (let i = 0; i < n; i++) direct.step({ move: mv });
    const { bot, ep } = scripted(() => ({ move: mv }), { seed });
    await run(bot, n);
    const dd = Math.hypot(direct.body.x - x0[0], direct.body.z - x0[1]);
    const da = Math.hypot(ep.body.x - x0[0], ep.body.z - x0[1]);
    assert.ok(dd > 0.5 * mag, `прямой ввод сдвинул на ${dd}`);
    if (mag === 1) assert.ok(Math.hypot(ep.body.x - direct.body.x, ep.body.z - direct.body.z) < tol, `${mag}: ${ep.body.x},${ep.body.z} vs ${direct.body.x},${direct.body.z}`);
    else assert.ok(Math.abs(da - dd) / dd < tol, `${mag}: путь ${da} vs ${dd}`);
  }
});

test("Лук: натяжка и выпуск через activate/deactivate, взгляд с шагом 0.15°; стрела в симуляторе", async () => {
  const Y = 123.4;
  const P = -5;
  const { bot, ep, ad } = scripted((obs, t) => (t < 25 ? { use: "bow", yaw: Y, pitch: P } : t === 25 ? { use: "bow", release: true, yaw: Y, pitch: P } : {}), { seed: "dev8", tier: "T0" });
  const arrows = ep.inv.arrow;
  await run(bot, 27);
  assert.equal(ep.stats.arrowsShot, 1);
  assert.equal(ep.inv.arrow, arrows - 1);
  assert.equal(bot.calls.activate[0].item, "bow");
  assert.equal(ad.using, null);
  const dy = ((((ep.yaw - Y) % 360) + 540) % 360) - 180;
  assert.ok(Math.abs(dy) <= 0.075 + 1e-9, `yaw ${ep.yaw} vs ${Y}`);
  assert.ok(Math.abs(ep.pitch - P) <= 0.075 + 1e-9, `pitch ${ep.pitch}`);
});

test("Снежок и блок в одном тике: каждый пакет со своим предметом в руке; блок виден адаптеру через blockUpdate", async () => {
  const probe = new Episode({ seed: "dev9" });
  const cell = placeCell(probe);
  assert.ok(cell, "нет клетки для установки рядом с ботом");
  let local = null;
  const { bot, ep, ad } = scripted(
    (obs, t) => {
      if (t !== 0) return {};
      return { throwSnowball: true, yaw: 0, pitch: -30, place: { ...local, item: "cobbled_deepslate" } };
    },
    { seed: "dev9" },
  );
  local = toLocal(ad, bot, cell);
  const snow = ep.inv.snowball;
  await run(bot, 2);
  assert.equal(ep.stats.snowballs, 1);
  assert.equal(ep.inv.snowball, snow - 1);
  assert.equal(ep.world.get(...cell), COBBLED);
  assert.equal(ad.world.get(local.x, local.y, local.z), COBBLED);
  assert.deepEqual(
    bot.calls.activate.map((c) => c.item),
    ["snowball"],
  );
  assert.deepEqual(
    bot.calls.place.map((c) => c.item),
    ["cobbled_deepslate"],
  );
  assert.equal(bot.calls.extraPlaces, 0);
});

test("Копание: кирка в руке, ломание до воздуха, добыча; цель снята — mining сброшен", async () => {
  const probe = new Episode({ seed: "dev10" });
  const [bx, by, bz] = [Math.floor(probe.body.x), Math.floor(probe.body.y), Math.floor(probe.body.z)];
  let cell = null;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    if (probe.world.get(bx + dx, by - 1, bz + dz) === DEEPSLATE && probe.world.get(bx + dx, by, bz + dz) === AIR) {
      cell = [bx + dx, by - 1, bz + dz];
      break;
    }
  }
  assert.ok(cell, "нет глубинного сланца рядом");
  let local = null;
  const { bot, ep, ad } = scripted(() => (ad.world.get(local.x, local.y, local.z) === AIR ? {} : { dig: local }), { seed: "dev10" });
  local = toLocal(ad, bot, cell);
  const cobbled = ep.inv.cobbled_deepslate;
  await run(bot, 200, () => ep.world.get(...cell) === AIR);
  assert.equal(ep.world.get(...cell), AIR);
  await run(bot, 2);
  assert.equal(ad.world.get(local.x, local.y, local.z), AIR);
  assert.equal(ad.mining, null);
  assert.equal(ep.inv.cobbled_deepslate, cobbled + 1);
  assert.equal(bot.heldItem.name, `${ep.loadout.pickaxe.tier}_pickaxe`);
  assert.equal(bot.calls.dig, 1);
});

test("Еда не из хотбара: equip, затем съесть до конца; зелье лечения из хотбара", async () => {
  {
    const { bot, ep, ad } = scripted((obs) => (obs.me.inv.golden_apple < 3 ? {} : { use: "eat:golden_apple" }), {
      seed: "dev11",
      tier: "T1",
      setup: (e) => {
        e.inv.golden_apple = 3;
        e.state.food = 6;
      },
    });
    await run(bot, 60);
    assert.equal(ep.inv.golden_apple, 2);
    assert.ok(ep.state.food > 6);
    assert.ok(bot.calls.equip >= 1, "золотое яблоко не в хотбаре — нужен equip");
    assert.equal(ad.using, null);
  }
  {
    const { bot, ep, ad } = scripted((obs) => (obs.me.inv.potion_healing_2 < 2 ? {} : { use: "drink:potion_healing_2" }), {
      seed: "dev12",
      tier: "T2",
      setup: (e) => {
        e.inv.potion_healing_2 = 2;
        e.state.health = 6;
      },
    });
    await run(bot, 45);
    assert.equal(ep.inv.potion_healing_2, 1);
    assert.equal(ep.stats.eaten.potion_healing_2, 1);
    assert.ok(ep.state.health >= 14, `здоровье ${ep.state.health}: мгновенное лечение II даёт +8 (плюс естественная регенерация)`);
    assert.equal(bot.calls.equip, 0);
    assert.equal(ad.using, null);
  }
});

test("Бой целиком через адаптер (SimBot): победы, без ошибок; пинг 100 мс; детерминизм; движки решают одинаково", async () => {
  const play = (engine, seed, lag) => runAdapterEpisode({ seed, params, lag, adapter: { Controller: engineOf(engine).Controller } });
  for (const [seed, lag] of [
    ["dev0", 0],
    ["dev1", 0],
    ["dev2", 0],
    ["dev3", 2],
    ["dev4", 2],
    ["dy457", 0], // тоннель в скалу у края арены 107×106: снимок 96×48×96 его обрезал → тайм-аут
  ]) {
    const r = await play("js", seed, lag);
    assert.equal(r.outcome, "win", `${seed} lag ${lag}: ${r.outcome} (${r.adapter.lastError})`);
    assert.equal(r.adapter.errors, 0, r.adapter.lastError);
    assert.equal(r.calls.extraPlaces, 0);
    assert.ok(r.adapter.ticks === r.ticks, `тиков адаптера ${r.adapter.ticks} ≠ ${r.ticks}`);
    // время тика у каждого прогона своё
    const same = ({ adapter: { ticks, errors, digFails }, ...rest }) => ({ ...rest, adapter: { ticks, errors, digFails } });
    assert.deepEqual(same(await play("wasm", seed, lag)), same(r), `${seed}: WASM`);
  }
  const a = await play("js", "dev0", 0);
  const b = await play("js", "dev0", 0);
  for (const k of ["outcome", "ticks", "arrowsShot", "arrowsHit", "snowballs", "blocksPlaced", "blocksBroken", "hp"]) assert.deepEqual(a[k], b[k], k);
  assert.deepEqual(a.calls, b.calls);
});
