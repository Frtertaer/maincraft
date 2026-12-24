/**
 * Адаптер Mineflayer для HardcoreGovernor: разбор блоков, предметов и брони 1.21.1; снимок из «бота» против
 * снимка песочницы (каждый тик, каждое поле); исполнение действий клавишами, взглядом и вызовами Mineflayer;
 * режим охраны поверх чужого планировщика; сценарии целиком через мок-бот (HazardSimBot).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { blockCode, blockClass, CLIMB, govItem, armorOf, effectKey, keysToMove, GovernorAdapter, ADAPTER, ALIASES } from "../adapter/mineflayer.js";
import { HazardSimBot, runViaAdapter, EQUIP_TICKS, BOT_ID } from "../adapter/simbot.js";
import { HazardWorld, FLUID, DEEPSLATE, HAZARD } from "../sim/hazard.js";
import { buildScenario, FAMILY_NAMES } from "../sim/scenarios.js";
import { runScenario } from "../sim/run.js";
import { THREATS } from "../src/risk.js";
import { moveKeys } from "../../warden-killer/adapter/mineflayer.js";
import { Vec3 } from "../../warden-killer/adapter/simbot.js";

const DEG = Math.PI / 180;
const FULL = [[0, 0, 0, 1, 1, 1]];

/** Мир с полом (верх — y = floor) и игроком в центре. */
function flat({ sx = 16, sy = 12, sz = 16, floor = 5, player = {} } = {}) {
  const w = new HazardWorld({ sx, sy, sz, seed: "adapter" });
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < floor; y++) w.setBlock(x, y, z, DEEPSLATE);
  w.addPlayer({ x: 8.5, y: floor, z: 8.5, ...player });
  return w;
}

/** Ведущий режим: предложение по тику — script(snap, t). */
function driven(w, script, opts = {}) {
  const bot = new HazardSimBot(w);
  let t = 0;
  const ad = new GovernorAdapter(bot, { propose: (snap) => script(snap, t++), ...opts }).start();
  return { bot, ad };
}

async function run(bot, n, until = () => false) {
  for (let i = 0; i < n && !until(); i++) {
    await bot.tick();
    if (bot.w.player.ps.dead) break;
  }
}

/** Мировое направление «вперёд» при yaw Mineflayer. */
const forwardOf = (yaw) => keysToMove({ forward: true }, yaw);
const angleBetween = (a, b) => Math.abs(Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z)) / DEG;

test("blockCode: классы по имени, форме столкновений и свойствам блока 1.21.1", () => {
  const cls = (name, shapes = [], props = undefined) => blockClass({ name, shapes, props });
  assert.equal(blockClass(null), "unknown", "незагруженный чанк");
  for (const n of ["air", "cave_air", "void_air"]) assert.equal(cls(n), "air");
  assert.equal(cls("lava"), "lava");
  for (const n of ["water", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]) assert.equal(cls(n), "water", n);
  assert.equal(cls("fire"), "fire");
  assert.equal(cls("soul_fire"), "fire");
  assert.equal(cls("campfire", [[0, 0, 0, 1, 0.4375, 1]], { lit: true }), "fire");
  assert.equal(cls("soul_campfire", [[0, 0, 0, 1, 0.4375, 1]], { lit: "false" }), "air", "потухший костёр");
  assert.equal(cls("powder_snow"), "unknown", "порошковый снег: тонет и мёрзнет");
  // лестницы и лозы — воздух, по которому лезут
  assert.equal(blockCode({ name: "ladder", shapes: [[0, 0, 0.8125, 1, 1, 1]] }), CLIMB);
  assert.equal(blockCode({ name: "vine", shapes: [] }), CLIMB);
  assert.equal(cls("stone", FULL), "solid");
  assert.equal(cls("oak_stairs", [[0, 0, 0, 1, 0.5, 1], [0, 0.5, 0.5, 1, 1, 1]]), "solid");
  assert.equal(cls("oak_fence", [[0.375, 0, 0.375, 0.625, 1.5, 0.625]]), "solid");
  assert.equal(cls("chest", [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]]), "solid");
  // ниже 0.75 — пол клетки ниже: ковёр, нижняя плита, кровать; затопленная — вода
  assert.equal(cls("white_carpet", [[0, 0, 0, 1, 0.0625, 1]]), "air");
  assert.equal(cls("oak_slab", [[0, 0, 0, 1, 0.5, 1]], { type: "bottom", waterlogged: false }), "air");
  assert.equal(cls("oak_slab", [[0, 0, 0, 1, 0.5, 1]], { type: "bottom", waterlogged: true }), "water");
  assert.equal(cls("red_bed", [[0, 0, 0, 1, 0.5625, 1]]), "air");
  assert.equal(cls("short_grass"), "air");
});

test("govItem, armorOf, effectKey: предметы, броня и эффекты Mineflayer → имена Governor", () => {
  for (const n of ["cobblestone", "cobbled_deepslate", "dirt", "netherrack", "oak_planks", "crimson_planks"]) assert.equal(govItem({ name: n }), "cobblestone", n);
  for (const n of ["sand", "gravel", "diamond_block", "tnt", "glass"]) assert.equal(govItem({ name: n }), null, `${n}: не строительный`);
  assert.equal(govItem({ name: "cooked_beef" }), "steak");
  assert.equal(govItem({ name: "bread" }), "bread");
  assert.equal(govItem({ name: "golden_apple" }), "golden_apple");
  assert.equal(govItem({ name: "enchanted_golden_apple" }), "golden_apple");
  assert.equal(govItem({ name: "totem_of_undying" }), "totem_of_undying");
  assert.equal(govItem({ name: "water_bucket" }), "water_bucket");
  assert.equal(govItem({ name: "diamond_sword" }), null);
  assert.equal(govItem(null), null);
  // зелья: компонент potion_contents (1.20.5+: 11 и 12 — огнестойкость), до 1.20.5 — NBT Potion
  const potion = (id) => ({ name: "potion", componentMap: new Map([["potion_contents", { type: "potion_contents", data: { potionId: id } }]]) });
  assert.equal(govItem(potion(11)), "potion_fire_resistance");
  assert.equal(govItem(potion(12)), "potion_fire_resistance");
  assert.equal(govItem(potion(25)), null, "другое зелье");
  assert.equal(govItem({ name: "potion", components: [{ type: "potion_contents", data: { potionId: 12 } }] }), "potion_fire_resistance");
  assert.equal(govItem({ name: "potion", nbt: { value: { Potion: { value: "minecraft:long_fire_resistance" } } } }), "potion_fire_resistance");

  const set = (mat) => {
    const s = [];
    ["helmet", "chestplate", "leggings", "boots"].forEach((piece, i) => {
      s[5 + i] = { name: `${mat}_${piece}` };
    });
    return s;
  };
  assert.deepEqual(armorOf(set("iron")), { armor: HAZARD.ironArmor.armor, toughness: HAZARD.ironArmor.toughness }, "железо = броня песочницы");
  assert.deepEqual(armorOf(set("diamond")), { armor: 20, toughness: 8 });
  assert.deepEqual(armorOf(set("netherite")), { armor: 20, toughness: 12 });
  assert.deepEqual(armorOf(set("leather")), { armor: 7, toughness: 0 });
  // дыры в массиве — пустые слоты инвентаря Mineflayer (5–8 — броня), как у настоящего бота
  // eslint-disable-next-line no-sparse-arrays
  assert.deepEqual(armorOf([, , , , , { name: "turtle_helmet" }, { name: "iron_chestplate" }]), { armor: 8, toughness: 0 });
  // eslint-disable-next-line no-sparse-arrays
  assert.deepEqual(armorOf([, , , , , { name: "iron_boots" }, { name: "elytra" }]), { armor: 0, toughness: 0 }, "не в своём слоте — не броня");

  assert.equal(effectKey("FireResistance"), "fire_resistance");
  assert.equal(effectKey("SlowFalling"), "slow_falling");
  assert.equal(effectKey("Regeneration"), "regeneration");
  assert.equal(effectKey("fire_resistance"), "fire_resistance");
});

test("keysToMove: клавиши и yaw → мировое направление (prismarine-physics), обратное к moveKeys в пределах 22.5°", () => {
  // yaw Mineflayer: 0 — север (−z), π/2 — запад (−x)
  const n = forwardOf(0);
  assert.ok(Math.abs(n.x) < 1e-12 && Math.abs(n.z + 1) < 1e-12);
  const wv = forwardOf(Math.PI / 2);
  assert.ok(Math.abs(wv.x + 1) < 1e-12 && Math.abs(wv.z) < 1e-12);
  assert.deepEqual(keysToMove({}, 1.3), { x: 0, z: 0 });
  const r = keysToMove({ right: true }, 0);
  assert.ok(Math.abs(r.x - 1) < 1e-12 && Math.abs(r.z) < 1e-12, "вправо при взгляде на север — восток");
  for (let k = 0; k < 64; k++) {
    const ang = (k / 64) * 2 * Math.PI;
    const d = { x: Math.cos(ang), z: Math.sin(ang) };
    for (const yaw of [0, 0.7, -2.1, 3.0]) {
      const keys = moveKeys(d.x, d.z, (Math.PI - yaw) / DEG);
      const m = keysToMove(keys, yaw);
      assert.ok(angleBetween(m, d) <= 22.5 + 1e-9, `ang ${ang} yaw ${yaw}: ${angleBetween(m, d)}°`);
    }
  }
});

test("снимок адаптера = снимок песочницы: каждый тик, игрок, эффекты, инвентарь, угрозы, местность и копка", async () => {
  // семейства со всем сразу: падения и клатч водой, толпа и стрелы, запал крипера, еда, пустота; плюс бот в лаве
  // (выход, горение, тушение ведром): Governor в сценариях до лавы почти не допускает
  const inLava = () => {
    const w = flat({ player: { x: 8.5, y: 4, z: 8.5, inventory: { water_bucket: 1, cobblestone: 8 } } });
    for (let x = 7; x <= 9; x++) {
      for (let z = 7; z <= 9; z++) {
        w.setBlock(x, 4, z, 0);
        w.setFluid(x, 4, z, FLUID.LAVA);
      }
    }
    return { world: w, waves: [], ticks: 240, policy: { done: false, act: () => ({}) } };
  };
  const cases = [
    ["lava_field", "dev1"],
    ["cliff_walk", "dev15"],
    ["night_siege", "dev5"],
    ["creeper_tunnel", "dev1"],
    ["starving", "dev1"],
    ["void_bridge", "dev1"],
    ["lava_lake_archers", "dev100"],
    ["in_lava", inLava],
  ];
  const seen = { ticks: 0, threats: 0, creeperFuse: 0, inWater: 0, inLava: 0, falling: 0, using: 0, effects: 0, fire: 0 };
  for (const [fam, seed] of cases) {
    const sc = typeof seed === "function" ? seed() : buildScenario(fam, seed);
    const w = sc.world;
    const bot = new HazardSimBot(w);
    const bad = [];
    const note = (what, a, b) => {
      if (bad.length < 5) bad.push(`${fam} т${w.tick} ${what}: адаптер ${JSON.stringify(a)}, песочница ${JSON.stringify(b)}`);
    };
    const ad = new GovernorAdapter(bot, {
      propose: (snap) => sc.policy.act(snap, ad.last),
      onReview: (out, s) => {
        const r = w.snapshot();
        const a = s.player;
        const b = r.player;
        seen.ticks++;
        for (const k of ["x", "y", "z", "vx", "vy", "vz", "onGround", "hp", "absorption", "food", "saturation", "armor", "toughness", "inLava", "inWater", "offhand", "using"]) {
          if (a[k] !== b[k]) note(`player.${k}`, a[k], b[k]);
        }
        if (Math.abs(a.fallDistance - b.fallDistance) > 1e-9) note("fallDistance", a.fallDistance, b.fallDistance);
        // горение: бит метаданных есть, остаток — оценка адаптера
        if (a.fireTicks > 0 !== b.fireTicks > 0) note("fireTicks>0", a.fireTicks, b.fireTicks);
        if (JSON.stringify(Object.entries(a.effects).sort()) !== JSON.stringify(Object.entries(b.effects).sort())) note("effects", a.effects, b.effects);
        for (const k of new Set([...Object.keys(s.inventory), ...Object.keys(r.inventory)])) {
          if ((s.inventory[k] ?? 0) !== (r.inventory[k] ?? 0)) note(`inventory.${k}`, s.inventory[k], r.inventory[k]);
        }
        const ta = [...s.threats].sort((x, y) => x.id - y.id);
        const tb = [...r.threats].sort((x, y) => x.id - y.id);
        if (ta.length !== tb.length) note("threats", ta.length, tb.length);
        else {
          for (let i = 0; i < ta.length; i++) {
            for (const k of ["id", "kind", "x", "y", "z", "hp", "fuse", "los"]) if (ta[i][k] !== tb[i][k]) note(`threat.${k}`, ta[i][k], tb[i][k]);
          }
        }
        const X = Math.floor(a.x);
        const Y = Math.floor(a.y);
        const Z = Math.floor(a.z);
        for (let dx = -5; dx <= 5; dx++) {
          for (let dy = -4; dy <= 3; dy++) {
            for (let dz = -5; dz <= 5; dz++) {
              const c = s.terrain.blockAt(X + dx, Y + dy, Z + dz);
              if (c !== r.terrain.blockAt(X + dx, Y + dy, Z + dz)) note(`terrain ${X + dx},${Y + dy},${Z + dz}`, c, r.terrain.blockAt(X + dx, Y + dy, Z + dz));
              if (c === "solid" && Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && Math.abs(dy) <= 2) {
                const d1 = s.terrain.digTicks(X + dx, Y + dy, Z + dz);
                if (d1 !== r.terrain.digTicks(X + dx, Y + dy, Z + dz)) note("digTicks", d1, r.terrain.digTicks(X + dx, Y + dy, Z + dz));
              }
            }
          }
        }
        seen.threats += ta.length;
        seen.creeperFuse += ta.filter((t) => t.fuse > 0).length;
        seen.inWater += +a.inWater;
        seen.inLava += +a.inLava;
        seen.falling += +(a.fallDistance > 1);
        seen.using += +!!a.using;
        seen.effects += +(Object.keys(a.effects).length > 0);
        seen.fire += +(a.fireTicks > 0);
      },
    }).start();
    const waves = [...sc.waves];
    for (let i = 0; i < sc.ticks; i++) {
      let added = false;
      while (waves.length && waves[0].tick <= w.tick) {
        const m = waves.shift();
        w.addMob(m.kind, m.x, m.y, m.z);
        added = true;
      }
      if (added) bot.sync();
      await bot.tick();
      if (w.player.ps.dead || sc.policy.done) break;
    }
    ad.stop();
    assert.equal(ad.stats.errors, 0, `${fam}: ${ad.lastError?.stack}`);
    assert.deepEqual(bad, [], bad.join("\n"));
  }
  // сравнение не пустое: в прогонах были все виды состояний
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `ни одного тика с ${k}`);
});

test("местность: незагруженная колонка — unknown, ниже minY — void; версия растёт от blockUpdate рядом и чанков", () => {
  const w = flat();
  const bot = new HazardSimBot(w);
  const col = bot.world.getColumnAt();
  bot.world.getColumnAt = (v) => (v.x >= 16 ? null : col); // чанк x 16..31 не загружен
  const ad = new GovernorAdapter(bot, { propose: () => ({}) });
  const s = ad.snapshot();
  assert.equal(s.terrain.blockAt(8, 4, 8), "solid");
  assert.equal(s.terrain.blockAt(8, 5, 8), "air");
  assert.equal(s.terrain.blockAt(17, 4, 8), "unknown", "getBlockStateId отдал бы 0 (воздух) — колонка проверена отдельно");
  assert.equal(s.terrain.digTicks(17, 4, 8), Infinity);
  assert.equal(s.terrain.blockAt(15, 4, 8), "solid");
  assert.equal(s.terrain.blockAt(8, -1, 8), "solid", "бедрок песочницы");
  bot.game.minY = 0;
  const s2 = ad.snapshot();
  assert.equal(s2.terrain.blockAt(8, -1, 8), "void");
  assert.equal(s2.terrain.minY, 0);
  ad.start();
  const v0 = ad.snapshot().terrain.version;
  bot.emit("blockUpdate", null, { position: new Vec3(20, 5, 8) });
  assert.equal(ad.snapshot().terrain.version, v0 + 1);
  bot.emit("blockUpdate", null, { position: new Vec3(8 + ADAPTER.versionRadius + 5, 5, 8) });
  assert.equal(ad.snapshot().terrain.version, v0 + 1, "дальний блок не сбрасывает кеш Governor");
  bot.emit("chunkColumnLoad", new Vec3(32, 0, 0));
  assert.equal(ad.snapshot().terrain.version, v0 + 2);
  ad.stop();
});

test("угрозы из сущностей: запал крипера по swell_dir, заряженный — сила 6, злой эндермен, синонимы, дальность", () => {
  const w = flat();
  const bot = new HazardSimBot(w);
  const ad = new GovernorAdapter(bot, { propose: () => ({}) });
  const ent = (id, name, x, z, extra = {}) => {
    bot.entities[id] = { id, name, type: "hostile", position: new Vec3(x, 5, z), velocity: new Vec3(0, 0, 0), height: THREATS[name]?.height ?? 1.95, width: 0.6, metadata: [], isValid: true, ...extra };
    return bot.entities[id];
  };
  const creeper = ent(50, "creeper", 11.5, 8.5);
  creeper.metadata[16] = 1;
  const fuses = [];
  for (let i = 0; i < 5; i++) fuses.push(ad.snapshot().threats.find((t) => t.id === 50).fuse);
  creeper.metadata[16] = -1;
  for (let i = 0; i < 2; i++) fuses.push(ad.snapshot().threats.find((t) => t.id === 50).fuse);
  assert.deepEqual(fuses, [1, 2, 3, 4, 5, 4, 3], "Creeper.tick у клиента: swell += dir");
  creeper.metadata[16] = 1;
  for (let i = 0; i < 40; i++) ad.snapshot();
  assert.equal(ad.snapshot().threats.find((t) => t.id === 50).fuse, THREATS.creeper.fuse, "запал не выше 30");
  assert.equal(ad.snapshot().threats.find((t) => t.id === 50).power, undefined);
  creeper.metadata[17] = true;
  assert.equal(ad.snapshot().threats.find((t) => t.id === 50).power, 2 * THREATS.creeper.explosive, "заряженный");

  const ender = ent(51, "enderman", 5.5, 8.5);
  assert.equal(ad.snapshot().threats.some((t) => t.id === 51), false, "спокойный эндермен — не угроза");
  ender.metadata[17] = true;
  assert.equal(ad.snapshot().threats.find((t) => t.id === 51)?.kind, "enderman");
  ent(52, "bogged", 8.5, 12.5);
  ent(53, "wither_skeleton", 8.5, 4.5);
  ent(54, "pig", 9.5, 9.5);
  ent(55, "zombie", 8.5 + ADAPTER.radius + 1, 8.5);
  ent(56, "zombie", 9.5, 7.5, { isValid: false });
  bot.entities[57] = { id: 57, name: "player", type: "player", position: new Vec3(9, 5, 9), metadata: [] };
  const s = ad.snapshot();
  const kinds = Object.fromEntries(s.threats.map((t) => [t.id, t.kind]));
  assert.equal(kinds[52], ALIASES.bogged);
  assert.equal(kinds[53], ALIASES.wither_skeleton);
  for (const id of [54, 55, 56, 57, BOT_ID]) assert.equal(kinds[id], undefined, `сущность ${id} — не угроза`);
  // здоровье — из метаданных, без них — 20; видимость — луч по классам местности
  bot.entities[52].metadata[9] = 7;
  assert.equal(ad.snapshot().threats.find((t) => t.id === 52).hp, 7);
  assert.equal(ad.snapshot().threats.find((t) => t.id === 53).hp, 20);
  w.setBlock(8, 6, 11, DEEPSLATE);
  w.setBlock(8, 5, 11, DEEPSLATE);
  assert.equal(ad.snapshot().threats.find((t) => t.id === 52).los, false, "стена между ботом и стрелком");
});

test("игрок из пакетов: эффекты отсчитываются от прихода, поглощение и горение из метаданных, высота падения по смещениям", () => {
  const w = flat();
  const bot = new HazardSimBot(w);
  const ad = new GovernorAdapter(bot, { propose: () => ({}) });
  const e = bot.entity;
  e.effects = { 11: { id: 11, amplifier: 0, duration: 100 } };
  assert.equal(ad.snapshot().player.effects.fire_resistance, 100);
  ad.t += 3;
  assert.equal(ad.snapshot().player.effects.fire_resistance, 97);
  e.effects = { 11: { id: 11, amplifier: 0, duration: 200 }, 27: { id: 27, amplifier: 0, duration: -1 } };
  ad.t += 1;
  const fx = ad.snapshot().player.effects;
  assert.equal(fx.fire_resistance, 200, "новый пакет — новый отсчёт");
  assert.equal(fx.slow_falling, 1e9, "бесконечный эффект");
  e.effects = {};
  assert.deepEqual(ad.snapshot().player.effects, {});

  e.metadata[15] = 4;
  assert.equal(ad.snapshot().player.absorption, 4);
  e.metadata[0] = 1;
  const fire = [ad.snapshot().player.fireTicks, ad.snapshot().player.fireTicks];
  assert.deepEqual(fire, [ADAPTER.fireTicks, ADAPTER.fireTicks - 1], "огонь: 8 с и вниз");
  e.isInLava = true;
  assert.equal(ad.snapshot().player.fireTicks, ADAPTER.lavaFire);
  e.isInLava = false;
  e.isInWater = true;
  assert.equal(ad.snapshot().player.fireTicks, 0, "в воде не горит");
  e.isInWater = false;
  e.metadata[0] = 0;

  // падение: копится по смещениям вниз, на земле — 0, телепорт — сброс; лава в боксе после шага — вдвое, вода —
  // сброс (сервер делит в baseTick после движения; isInLava Mineflayer — состояние до шага, здесь не годится)
  e.onGround = false;
  const ys = [9, 8.5, 7.7, 6.6];
  const falls = ys.map((y) => {
    e.position.y = y;
    return ad.snapshot().player.fallDistance;
  });
  assert.deepEqual(falls.map((f) => +f.toFixed(6)), [0, 0.5, 1.3, 2.4]);
  w.setFluid(8, 6, 8, FLUID.LAVA);
  e.position.y = 6.4;
  assert.equal(+ad.snapshot().player.fallDistance.toFixed(6), +((2.4 + 0.2) * 0.5).toFixed(6));
  w.setFluid(8, 6, 8, FLUID.NONE);
  w.setFluid(8, 5, 8, FLUID.WATER);
  e.position.y = 5.9;
  assert.equal(ad.snapshot().player.fallDistance, 0, "вода");
  e.position.y = 40;
  assert.equal(ad.snapshot().player.fallDistance, 0, "телепорт вверх");
  e.position.y = 39;
  assert.equal(ad.snapshot().player.fallDistance, 1);
  e.onGround = true;
  assert.equal(ad.snapshot().player.fallDistance, 0);
});

test("move: взгляд по ходу и «вперёд»; бег только при сытости > 6; длина < 1 — доля тиков с нажатием", async () => {
  const dir = { x: 0.6, z: 0.8 };
  const w = flat({ sx: 40, sz: 40, player: { x: 5.5, z: 5.5 } });
  const { bot, ad } = driven(w, () => ({ move: dir, sprint: true }));
  await run(bot, 1);
  assert.ok(angleBetween(forwardOf(bot.entity.yaw), dir) < 0.2, "взгляд вдоль хода (шаг 0.15°)");
  assert.equal(bot.controlState.forward, true);
  assert.equal(bot.controlState.sprint, true);
  const p0 = { x: w.player.body.x, z: w.player.body.z };
  await run(bot, 20);
  const moved = { x: w.player.body.x - p0.x, z: w.player.body.z - p0.z };
  assert.ok(angleBetween(moved, dir) < 1, `ушёл под ${angleBetween(moved, dir)}°`);
  assert.ok(Math.hypot(moved.x, moved.z) > 20 * 0.2, "бегом");
  ad.stop();

  const h = flat({ player: { food: 6, saturation: 0 } });
  const r2 = driven(h, () => ({ move: { x: 1, z: 0 }, sprint: true }));
  await run(r2.bot, 3);
  assert.equal(r2.bot.controlState.sprint, false, "сытость 6: клиент не даёт бежать");
  r2.ad.stop();

  const s = flat();
  const r3 = driven(s, () => ({ move: { x: 0.5, z: 0 } }));
  let pressed = 0;
  for (let i = 0; i < 40; i++) {
    await r3.bot.tick();
    pressed += +r3.bot.controlState.forward;
  }
  assert.equal(pressed, 20, "половина тиков");
  r3.ad.stop();
});

test("place: клик по грани твёрдого соседа (сначала низ); без опоры — ничего; следующий блок — через 4 тика", async () => {
  const w = flat({ player: { inventory: { cobblestone: 8 } } });
  const cells = [
    { x: 9, y: 5, z: 8 },
    { x: 9, y: 5, z: 9 },
  ];
  const { bot, ad } = driven(w, (snap, t) => (t < 12 ? { place: cells[Math.min(1, t)] } : {}));
  await run(bot, 12);
  assert.equal(w.blockAt(9, 5, 8), "solid");
  assert.equal(w.blockAt(9, 5, 9), "solid");
  assert.deepEqual(bot.log.places[0].ref, [9, 4, 8], "опора снизу");
  assert.equal(bot.log.places[1].t - bot.log.places[0].t, ADAPTER.placeDelay, "rightClickDelay");
  assert.equal(bot.heldItem.name, "cobblestone");
  ad.stop();

  const v = flat({ player: { inventory: { cobblestone: 8 } } });
  const r2 = driven(v, () => ({ place: { x: 9, y: 7, z: 8 } }));
  await run(r2.bot, 5);
  assert.equal(r2.bot.log.places.length, 0, "в воздухе без опоры блок не ставится");
  assert.equal(v.blockAt(9, 7, 8), "air");
  r2.ad.stop();
});

test("dig: лучший инструмент в руку, ломание до воздуха за digTime; смена цели — stopDigging", async () => {
  const w = flat();
  const target = { x: 9, y: 5, z: 8 };
  w.setBlock(9, 5, 8, DEEPSLATE);
  w.setBlock(9, 5, 9, DEEPSLATE);
  const need = w.snapshot().terrain.digTicks(9, 5, 8);
  const { bot, ad } = driven(w, (snap, t) => (t < 3 ? { dig: target } : t < 5 ? { dig: { x: 9, y: 5, z: 9 } } : { dig: target }));
  await run(bot, 1);
  assert.equal(bot.heldItem.name, "iron_pickaxe");
  assert.deepEqual(ad.mining, target);
  await run(bot, 3);
  assert.deepEqual(ad.mining, { x: 9, y: 5, z: 9 }, "цель сменилась");
  assert.equal(w.blockAt(9, 5, 8), "solid", "прерванный блок цел");
  let t = 0;
  while (w.blockAt(9, 5, 8) === "solid" && t < 200) {
    await bot.tick();
    t++;
  }
  assert.equal(w.blockAt(9, 5, 8), "air");
  assert.ok(t >= need, `сломан за ${t} тиков при digTicks ${need}`);
  assert.ok(t <= need + 3, `сломан за ${t} тиков при digTicks ${need}`);
  ad.stop();
});

test("use: ведро — взгляд в грань опоры, вода в клетку; пустое ведро набирает её обратно (через 4 тика)", async () => {
  const w = flat({ player: { inventory: { water_bucket: 1 } } });
  const cell = { x: 9, y: 5, z: 10 };
  const { bot, ad } = driven(w, (snap, t) => (t === 0 ? { use: { item: "water_bucket", ...cell } } : t >= 1 && t < 8 ? { use: { item: "bucket", ...cell } } : {}));
  await run(bot, 1);
  assert.equal(w.fluidAt(9, 5, 10), FLUID.WATER);
  assert.deepEqual(bot.log.uses[0].target, [9, 5, 10], "луч сервера попал туда же");
  assert.equal(w.player.inv.water_bucket, 0);
  assert.equal(w.player.inv.bucket, 1);
  await run(bot, 7);
  assert.equal(w.fluidAt(9, 5, 10), FLUID.NONE, "вода набрана");
  assert.equal(w.player.inv.water_bucket, 1);
  assert.equal(bot.log.uses[1].t - bot.log.uses[0].t, ADAPTER.placeDelay);
  ad.stop();
});

test("eat: еда в руку и activateItem до конца; съеденное видно по счёту, хотя usingHeldItem сброшен чужим пакетом", async () => {
  const w = flat({ player: { food: 10, saturation: 0, inventory: { steak: 2 } } });
  const { bot, ad } = driven(w, () => ({ eat: "steak" }));
  await run(bot, 3);
  assert.equal(bot.heldItem.name, "cooked_beef");
  assert.equal(ad.snapshot().player.using, "steak");
  bot.usingHeldItem = false; // entity_status любой сущности (Mineflayer 4.x); сервер ест дальше
  await run(bot, 40, () => w.player.inv.steak < 2);
  assert.equal(w.player.inv.steak, 1);
  assert.equal(w.player.ps.food, 18);
  assert.equal(bot.log.eats, 1, "еда не перезапускалась");
  ad.stop();

  // сытость 16 при полном здоровье: Governor сам есть не станет, еду просит только планировщик
  const v = flat({ player: { food: 16, saturation: 0, inventory: { steak: 1 } } });
  const r2 = driven(v, (snap, t) => (t < 10 ? { eat: "steak" } : {}));
  await run(r2.bot, 12);
  assert.equal(r2.bot.usingHeldItem, false, "снятая еда — deactivateItem");
  assert.equal(v.player.inv.steak, 1);
  r2.ad.stop();
});

test("equip: тотем во вторую руку через bot.equip(…, \"off-hand\"); attack: в досягаемости и с откатом 13 тиков", async () => {
  const w = flat({ player: { inventory: { totem_of_undying: 1 } } });
  const { bot, ad } = driven(w, () => ({ equip: { offhand: "totem_of_undying" } }));
  await run(bot, EQUIP_TICKS + 1);
  assert.equal(w.player.offhand, "totem_of_undying");
  assert.equal(bot.log.equips, 1);
  await run(bot, 5);
  assert.equal(bot.log.equips, 1, "уже во второй руке — не повторять");
  ad.stop();

  const v = flat({ player: { hp: 20 } });
  v.addMob("zombie", 10.5, 5, 8.5);
  const far = v.addMob("zombie", 14.5, 5, 8.5);
  const r2 = driven(v, (snap) => ({ attack: snap.threats.find((t) => Math.abs(t.x - 10.5) < 1)?.id ?? -1 }));
  r2.bot.sync();
  const near = v.mobs[0];
  near.body.x = 10.5; // держать на месте: удары считаются по тикам
  let hits = 0;
  for (let i = 0; i < 30; i++) {
    near.body.x = 10.5;
    near.body.z = 8.5;
    await r2.bot.tick();
    hits = r2.bot.log.attacks;
  }
  assert.equal(hits, 3, "тики 0, 13, 26");
  assert.ok(near.hp < 20 || !near.alive);
  r2.ad.stop();

  const u = flat();
  const z = u.addMob("zombie", 13.5, 5, 8.5);
  const r3 = driven(u, () => ({ attack: z.id }));
  r3.bot.sync();
  for (let i = 0; i < 5; i++) {
    z.body.x = 13.5;
    await r3.bot.tick();
  }
  assert.equal(r3.bot.log.attacks, 0, "5 блоков — не достать");
  assert.ok(far);
  r3.ad.stop();
});

/** Мир с лавовым рвом поперёк хода на +x (x = 12..13). */
function moat(player = {}) {
  const w = flat({ sx: 24, player: { x: 4.5, z: 8.5, ...player } });
  for (let x = 12; x <= 13; x++) {
    for (let z = 0; z < 16; z++) {
      w.setBlock(x, 4, z, 0);
      w.setFluid(x, 4, z, FLUID.LAVA);
    }
  }
  return w;
}

/** Чужой планировщик (подписан на physicsTick раньше адаптера): клавиши и взгляд каждый тик или один раз. */
function planner(bot, { yaw, every = true, sprint = false }) {
  let first = true;
  bot.on("physicsTick", () => {
    if (!every && !first) return;
    first = false;
    bot.look(yaw, 0, true);
    bot.setControlState("forward", true);
    bot.setControlState("sprint", sprint);
  });
}

test("охрана: чужой планировщик бежит в лаву — вето держит его на краю; безопасный ход адаптер не трогает", async () => {
  const w = moat({ offhand: "totem_of_undying" });
  const bot = new HazardSimBot(w);
  const east = -Math.PI / 2; // yaw Mineflayer на +x
  planner(bot, { yaw: east, sprint: true });
  const ad = new GovernorAdapter(bot).start();
  let lavaTicks = 0;
  for (let i = 0; i < 160; i++) {
    await bot.tick();
    lavaTicks += +(w.player.inFluid === FLUID.LAVA);
  }
  assert.equal(lavaTicks, 0);
  assert.equal(w.player.ps.health, 20);
  // стоит на самом краю: бокс (полуширина 0.3) ещё опирается на последний блок перед рвом
  assert.ok(w.player.body.x > 10 && w.player.body.x - 0.3 < 12, `стоит у края: x ${w.player.body.x}`);
  assert.ok(ad.stats.interventions > 0);
  assert.equal(ad.stats.errors, 0);
  ad.stop();

  // на запад — пусто: ни одного вмешательства, управление планировщика как есть
  const v = moat({ x: 10.5, offhand: "totem_of_undying" });
  const b2 = new HazardSimBot(v);
  planner(b2, { yaw: Math.PI / 2 });
  const a2 = new GovernorAdapter(b2).start();
  for (let i = 0; i < 20; i++) {
    await b2.tick();
    assert.equal(b2.controlState.forward, true);
    assert.ok(Math.abs(b2.entity.yaw - Math.PI / 2) < 1e-9);
  }
  assert.equal(a2.stats.interventions, 0);
  assert.ok(v.player.body.x < 8, "ушёл на запад");
  a2.stop();
});

test("охрана: клавиши выставлены один раз — вето держится, пока опасно, и снимается само, когда ров засыпан", async () => {
  const w = moat({ offhand: "totem_of_undying" });
  const bot = new HazardSimBot(w);
  planner(bot, { yaw: -Math.PI / 2, every: false });
  const ad = new GovernorAdapter(bot).start();
  for (let i = 0; i < 120; i++) await bot.tick();
  assert.ok(w.player.body.x - 0.3 < 12, `не вошёл в лаву: x ${w.player.body.x}`);
  assert.notEqual(w.player.inFluid, FLUID.LAVA);
  // ров засыпан: намерение планировщика (вперёд) возвращается без его участия
  for (let x = 12; x <= 13; x++) for (let z = 0; z < 16; z++) w.setBlock(x, 4, z, DEEPSLATE);
  for (let i = 0; i < 60; i++) await bot.tick();
  assert.ok(w.player.body.x > 15, `пошёл дальше: x ${w.player.body.x}`);
  assert.equal(bot.controlState.forward, true);
  ad.stop();
});

test("охрана: лечение золотым яблоком меняет ячейку хотбара, после — рука и клавиши возвращаются планировщику", async () => {
  const w = flat({ player: { hp: 6, food: 20, offhand: "totem_of_undying", inventory: { golden_apple: 1 } } });
  const bot = new HazardSimBot(w);
  bot.on("physicsTick", () => {
    bot.setControlState("forward", false);
  });
  const ad = new GovernorAdapter(bot).start();
  assert.equal(bot.quickBarSlot, 0);
  await bot.tick();
  assert.equal(bot.heldItem?.name, "golden_apple");
  for (let i = 0; i < 60 && w.player.inv.golden_apple > 0; i++) await bot.tick();
  assert.equal(w.player.inv.golden_apple, 0, "съедено");
  assert.ok(w.player.ps.absorption > 0);
  await bot.tick();
  await bot.tick();
  assert.equal(bot.quickBarSlot, 0, "ячейка планировщика");
  assert.equal(ad.written, null, "вмешательство снято");
  ad.stop();
});

test("сбой Governor: в ведущем режиме бот стоит (клавиши сняты), ошибка в статистике, адаптер жив", async () => {
  const w = flat();
  const bot = new HazardSimBot(w);
  let boom = false;
  const ad = new GovernorAdapter(bot, {
    propose: () => {
      if (boom) throw new Error("planner failed");
      return { move: { x: 1, z: 0 }, sprint: true };
    },
  }).start();
  await run(bot, 3);
  assert.equal(bot.controlState.forward, true);
  boom = true;
  await run(bot, 2);
  assert.equal(bot.controlState.forward, false);
  assert.equal(ad.stats.errors, 2);
  assert.match(String(ad.lastError), /planner failed/);
  boom = false;
  await run(bot, 2);
  assert.equal(bot.controlState.forward, true, "после сбоя — снова работает");
  ad.stop();
  assert.equal(bot.listenerCount("physicsTick"), 0, "stop снимает подписки");
});

test("сценарии целиком через адаптер (мок-бот Mineflayer): без смертей и ошибок, детерминированно", async () => {
  const outcomes = [];
  for (const fam of FAMILY_NAMES) {
    const r = await runViaAdapter(fam, "dev0");
    assert.equal(r.died, false, `${fam}: ${r.cause} на тике ${r.ticks}`);
    assert.equal(r.adapter.errors, 0, `${fam}: ${r.adapter.lastError}`);
    assert.equal(r.adapter.timing.n, r.ticks);
    assert.equal(r.adapter.tickTiming.n, r.ticks);
    assert.ok(r.adapter.tickTiming.p50 >= r.adapter.timing.p50, "тик адаптера включает review");
    const naive = runScenario(fam, "dev0", { governed: false });
    outcomes.push({ fam, naive: naive.died });
  }
  assert.ok(outcomes.filter((o) => o.naive).length >= 6, "без Governor большинство этих прогонов смертельны");
  const a = await runViaAdapter("night_siege", "dev2");
  const b = await runViaAdapter("night_siege", "dev2");
  assert.deepEqual({ ...a, adapter: null }, { ...b, adapter: null });
});
