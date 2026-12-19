/**
 * Риск смерти бота для лимитера хаоса — оценка Hardcore Governor (modules/hardcore-governor/src/risk.js) по снимку
 * мира охотника: та же функция, что держит настоящего бота в хардкоре, без отдельной «оценки для песочницы».
 *
 * Снимок: игрок (здоровье, броня 15 — железный комплект мира охотника, голод, вода/лава в клетке, бот всегда на
 * опоре: падения мир охотника считает мгновенно), угрозы — живые мобы Директора и Варден (координаты мира
 * охотника, линия видимости — по столбам карты, только для стрелков и крипера ближе 16 блоков), местность —
 * классы блоков по карте (пол y < 0, столб высоты h — твёрдые блоки 0..h−1, проём окна на высоте 1, жидкость
 * на уровне пола, за краем — скала).
 * Профили угроз Governor посчитаны для сложности «тяжело» (× 1.5), мир охотника — Normal: риск завышен, то есть
 * лимитер осторожнее, чем нужно.
 * Прогноз для приманки (lureRisk): Варден переставлен в точку, куда его приведёт вибрация, — лимитер видит
 * опасность, которая наступит через 10–30 с, когда Варден дойдёт.
 */
import { assess, THREATS } from "../../hardcore-governor/src/risk.js";
import { SOLID, WATER, LAVA } from "../../ai-director/src/grid.js";
import { eyeHeight } from "../../ai-director/src/mobs.js";
import { BOT } from "../../ai-director/sim/world.js";

/** Местность для Governor: terrain.blockAt(X, Y, Z) → класс блока. */
export function hunterTerrain(grid) {
  return {
    blockAt(X, Y, Z) {
      if (!grid.inside(X, Z) || Y < 0) return "solid";
      const i = grid.idx(X, Z);
      const h = grid.h[i];
      if (h === SOLID) return "solid";
      if (Y < h) return grid.window[i] && Y === 1 ? "air" : "solid";
      if (Y === 0 && grid.liquid[i]) return grid.liquid[i] === LAVA ? "lava" : "water";
      return "air";
    },
  };
}

const LOS_KINDS = new Set(Object.keys(THREATS).filter((k) => THREATS[k].ranged != null || THREATS[k].explosive != null));

/**
 * Снимок RiskSnapshot для assess().
 * @param {import("../../ai-director/sim/world.js").World} world
 * @param {import("./warden.js").WardenBridge|null} bridge
 * @param {object} terrain hunterTerrain(world.grid)
 */
export function riskSnapshot(world, bridge, terrain) {
  const b = world.bot;
  const g = world.grid;
  const i = g.cellAt(b.x, b.z);
  const liquid = i >= 0 && b.y <= 0 ? g.liquid[i] : 0;
  const player = {
    x: b.x,
    y: b.y,
    z: b.z,
    hp: Math.max(0, b.hp),
    absorption: 0,
    armor: BOT.armor,
    toughness: 0,
    food: b.food,
    onGround: true,
    inWater: liquid === WATER,
    inLava: liquid === LAVA,
    vy: 0,
    fireTicks: 0,
    effects: {},
  };
  const threats = [];
  const ey = b.y + BOT.eye;
  for (const m of world.mobs) {
    if (!m.alive) continue;
    const t = { id: m.id, kind: m.kind, x: m.x, y: m.y, z: m.z, hp: m.hp, fuse: m.fuse ?? 0 };
    if (LOS_KINDS.has(m.kind) && Math.hypot(m.x - b.x, m.y - b.y, m.z - b.z) <= 16) t.los = g.los(m.x, m.y + eyeHeight(m.kind), m.z, b.x, ey, b.z);
    threats.push(t);
  }
  const w = bridge ? bridge.active() : null;
  if (w) threats.push({ id: "warden", kind: "warden", x: w.x, y: w.y - 1, z: w.z, hp: w.health, los: true });
  return { player, threats, terrain };
}

/** Риск 0..1 и разбивка по факторам. */
export function botRisk(world, bridge, terrain) {
  return assess(riskSnapshot(world, bridge, terrain));
}

/**
 * Прогноз риска после приманки: тот же снимок, но Варден стоит в точке приманки (туда он и придёт). Приманка
 * сейчас невозможна (нет Вардена, далеко, нет места) — null: прогноза нет, хост откажет сам.
 * @param {number} distance ближайшая к боту точка приманки (каталог: нижняя граница distance)
 * @returns {number|null}
 */
export function lureRisk(world, bridge, terrain, distance) {
  if (!bridge || !world.bot.alive) return null;
  const p = bridge.lurePoint(distance);
  if (!p.ok) return null;
  const snap = riskSnapshot(world, bridge, terrain);
  const w = snap.threats.find((t) => t.kind === "warden");
  w.x = p.x;
  w.z = p.z;
  return assess(snap).risk;
}
