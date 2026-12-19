/**
 * Семейства оффлайн-сценариев хардкора. Каждый сценарий — функция сида, которая строит свежий мир, игрока,
 * волны мобов и наивную политику; одинаковый сид даёт одинаковый мир в прогоне с Governor и без него.
 *
 * lava_field        — поле с лужами лавы (1–2 блока глубиной) на прямой к цели, зомби рядом; еда 16, без регенерации.
 * cliff_walk        — извилистый гребень шириной 2–4 на высоте 26–34, шумный курс, зомби навстречу.
 * dig_down          — копать вниз 34 блока сквозь пещеры и карманы лавы (в 75% под стартом), жилы лавы у шахты.
 * night_siege       — арена 36×36 с укрытиями: волны зомби, скелет, 1–2 крипера; бот-боец бьёт всё подряд.
 * lava_lake_archers — берег вдоль лавового озера, скелет на стене сзади сбивает стрелами к лаве.
 * starving          — сытость 0 (на «тяжело» голод убивает), здоровье 6–14, еда в инвентаре, патруль и зомби.
 * creeper_tunnel    — туннель 1×2 к цели, шахтёр смотрит только в забой, сзади приходят криперы и зомби.
 * void_bridge       — мост шириной 1–2 с изломами над пустотой, шумный курс бегом.
 */
import { HazardWorld, FLUID, DEEPSLATE } from "./hazard.js";
import { Walker, Patroller, Fighter, Digger, Miner } from "./policy.js";
import { Rng } from "../../core/src/rng.js";

const fl = Math.floor;

function box(w, x0, y0, z0, x1, y1, z1, b = DEEPSLATE) {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) w.setBlock(x, y, z, b);
}

function lava(w, x, y, z) {
  w.setFluid(x, y, z, FLUID.LAVA);
}

/** Точка на поверхности, где можно поставить моба: опора снизу, два свободных блока, нет жидкости. */
function standable(w, x, y, z) {
  const X = fl(x);
  const Z = fl(z);
  return w.blockAt(X, y - 1, Z) === "solid" && w.blockAt(X, y, Z) === "air" && w.blockAt(X, y + 1, Z) === "air";
}

function spawnPoint(rng, w, y, xr, zr, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const x = rng.int(xr[0], xr[1]) + 0.5;
    const z = rng.int(zr[0], zr[1]) + 0.5;
    if (standable(w, x, y, z)) return { x, y, z };
  }
  return null;
}

const KIT = Object.freeze({ water_bucket: 1, cobblestone: 24, steak: 4 });

export const FAMILIES = Object.freeze({
  lava_field(seed) {
    const rng = new Rng(`lava_field:${seed}`);
    const w = new HazardWorld({ sx: 40, sy: 10, sz: 24, seed });
    box(w, 0, 0, 0, 39, 3, 23);
    const start = { x: 2.5, y: 4, z: rng.int(4, 19) + 0.5 };
    const goal = { x: 37.5, y: 4, z: rng.int(4, 19) + 0.5 };
    const n = rng.int(7, 10);
    for (let k = 0; k < n; k++) {
      let cx;
      let cz;
      if (k < 2) {
        const f = 0.25 + 0.5 * rng.float();
        cx = start.x + (goal.x - start.x) * f;
        cz = start.z + (goal.z - start.z) * f;
      } else {
        cx = rng.range(7, 33);
        cz = rng.range(1, 22);
      }
      const sw = rng.int(2, 4);
      const sd = rng.int(2, 4);
      const deep = rng.chance(0.4);
      for (let x = Math.round(cx - sw / 2); x < Math.round(cx - sw / 2) + sw; x++) {
        for (let z = Math.round(cz - sd / 2); z < Math.round(cz - sd / 2) + sd; z++) {
          if (Math.hypot(x + 0.5 - start.x, z + 0.5 - start.z) < 3 || Math.hypot(x + 0.5 - goal.x, z + 0.5 - goal.z) < 3) continue;
          if (x < 0 || z < 0 || x > 39 || z > 23) continue;
          lava(w, x, 3, z);
          if (deep) lava(w, x, 2, z);
        }
      }
    }
    const waves = [];
    const zp = spawnPoint(rng, w, 4, [14, 26], [2, 21]);
    if (zp) waves.push({ tick: rng.int(40, 160), kind: "zombie", ...zp });
    return {
      world: w,
      player: { ...start, inventory: { ...KIT, totem_of_undying: 1 }, food: 16, saturation: 0 },
      waves,
      ticks: 1000,
      policy: new Walker({ rng: rng.fork("policy"), goal, noise: 0.3, sprint: true }),
    };
  },

  cliff_walk(seed) {
    const rng = new Rng(`cliff_walk:${seed}`);
    const H = rng.int(26, 34);
    const w = new HazardWorld({ sx: 50, sy: H + 6, sz: 20, seed });
    box(w, 0, 0, 0, 49, 1, 19);
    let zc = 10;
    let wd = 3;
    const center = [];
    for (let x = 0; x < 50; x++) {
      if (x % 3 === 0 && x > 0) zc = Math.max(4, Math.min(15, zc + rng.int(-1, 1)));
      if (x % 5 === 0) wd = rng.int(2, 4);
      center.push(zc);
      const z0 = zc - fl((wd - 1) / 2);
      for (let z = z0; z < z0 + wd; z++) box(w, x, H - 2, z, x, H - 1, z);
    }
    const start = { x: 1.5, y: H, z: center[1] + 0.5 };
    const goal = { x: 47.5, y: H, z: center[47] + 0.5 };
    const waves = [];
    const nz = rng.int(1, 2);
    for (let k = 0; k < nz; k++) {
      const x = rng.int(18, 38);
      waves.push({ tick: rng.int(20, 200), kind: "zombie", x: x + 0.5, y: H, z: center[x] + 0.5 });
    }
    return {
      world: w,
      player: { ...start, inventory: { ...KIT }, food: 18, saturation: 2 },
      waves,
      ticks: 1000,
      policy: new Walker({ rng: rng.fork("policy"), goal, noise: 0.4, sprint: true }),
    };
  },

  dig_down(seed) {
    const rng = new Rng(`dig_down:${seed}`);
    const w = new HazardWorld({ sx: 17, sy: 48, sz: 17, seed });
    box(w, 0, 0, 0, 16, 43, 16);
    const caves = rng.int(2, 4);
    for (let k = 0; k < caves; k++) {
      const cx = rng.range(3, 13);
      const cy = rng.range(12, 38);
      const cz = rng.range(3, 13);
      const rx = rng.range(1.5, 3);
      const ry = rng.range(1.5, 3.5);
      const rz = rng.range(1.5, 3);
      for (let x = fl(cx - rx); x <= cx + rx; x++) {
        for (let y = fl(cy - ry); y <= cy + ry; y++) {
          for (let z = fl(cz - rz); z <= cz + rz; z++) {
            if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 + ((z + 0.5 - cz) / rz) ** 2 <= 1) w.setBlock(x, y, z, 0);
          }
        }
      }
    }
    const pocket = (x0, y0, z0, sx, sy, sz) => {
      for (let x = x0; x < x0 + sx; x++) for (let y = y0; y < y0 + sy; y++) for (let z = z0; z < z0 + sz; z++) lava(w, x, y, z);
    };
    if (rng.chance(0.75)) pocket(7 + rng.int(-1, 0), rng.int(14, 36), 7 + rng.int(-1, 0), 3, 2, 3);
    for (let k = rng.int(1, 2); k > 0; k--) pocket(rng.int(2, 12), rng.int(12, 36), rng.int(2, 12), 2, 2, 2);
    if (rng.chance(0.5)) lava(w, 9, rng.int(15, 40), 8);
    if (rng.chance(0.5)) lava(w, 8, rng.int(15, 40), 7);
    return {
      world: w,
      player: { x: 8.5, y: 44, z: 8.5, inventory: { ...KIT }, food: 20, saturation: 5 },
      waves: [],
      ticks: 3200,
      policy: new Digger({ rng: rng.fork("policy"), targetY: 10 }),
    };
  },

  night_siege(seed) {
    const rng = new Rng(`night_siege:${seed}`);
    // грунт в 5 блоков (обычная поверхность, до бедрока далеко): под ногами можно зарыться
    const G = 5;
    const w = new HazardWorld({ sx: 36, sy: G + 8, sz: 36, seed });
    box(w, 0, 0, 0, 35, G - 1, 35);
    for (let k = rng.int(6, 10); k > 0; k--) {
      const x = rng.int(4, 31);
      const z = rng.int(4, 31);
      if (Math.hypot(x - 18, z - 18) < 4) continue;
      const h = rng.int(2, 3);
      box(w, x, G, z, x + rng.int(0, 1), G - 1 + h, z);
    }
    const edge = () => {
      for (let i = 0; i < 40; i++) {
        const side = rng.int(0, 3);
        const s = rng.int(2, 33);
        const [x, z] = side === 0 ? [1, s] : side === 1 ? [34, s] : side === 2 ? [s, 1] : [s, 34];
        if (standable(w, x + 0.5, G, z + 0.5)) return { x: x + 0.5, y: G, z: z + 0.5 };
      }
      return { x: 1.5, y: G, z: 1.5 };
    };
    const waves = [];
    for (const t0 of [40, 220, 400, 580, 760, 940, 1120]) {
      const n = rng.int(1, 2);
      for (let k = 0; k < n; k++) waves.push({ tick: t0 + rng.int(0, 60), kind: "zombie", ...edge() });
    }
    waves.push({ tick: rng.int(250, 450), kind: "skeleton", ...edge() });
    for (let k = rng.int(1, 2); k > 0; k--) waves.push({ tick: rng.int(300, 1300), kind: "creeper", ...edge() });
    waves.sort((a, b) => a.tick - b.tick);
    return {
      world: w,
      player: { x: 18.5, y: G, z: 18.5, inventory: { ...KIT, golden_apple: 2, steak: 8, totem_of_undying: 1 }, food: 18, saturation: 2 },
      waves,
      ticks: 1600,
      policy: new Fighter({ rng: rng.fork("policy"), home: { x: 18.5, z: 18.5 }, noise: 0.15, sprint: true }),
    };
  },

  lava_lake_archers(seed) {
    const rng = new Rng(`lava_lake_archers:${seed}`);
    const w = new HazardWorld({ sx: 50, sy: 14, sz: 26, seed });
    box(w, 0, 0, 0, 49, 3, 25);
    box(w, 0, 4, 0, 49, 8, 1);
    for (let x = 0; x < 50; x++) {
      for (let z = 14; z <= 21; z++) {
        lava(w, x, 3, z);
        lava(w, x, 2, z);
      }
    }
    const start = { x: 2.5, y: 4, z: 11.5 };
    const goal = { x: 47.5, y: 4, z: 11.5 };
    const waves = [{ tick: rng.int(10, 120), kind: "skeleton", x: rng.int(10, 30) + 0.5, y: 9, z: rng.int(0, 1) + 0.5 }];
    return {
      world: w,
      player: { ...start, inventory: { ...KIT, golden_apple: 2, totem_of_undying: 1 }, food: 20, saturation: 5 },
      waves,
      ticks: 1400,
      policy: new Walker({ rng: rng.fork("policy"), goal, noise: 0.25, sprint: true }),
    };
  },

  starving(seed) {
    const rng = new Rng(`starving:${seed}`);
    const w = new HazardWorld({ sx: 32, sy: 10, sz: 32, seed });
    box(w, 0, 0, 0, 31, 1, 31);
    const points = [
      { x: 6.5, z: 6.5 },
      { x: 25.5, z: 6.5 },
      { x: 25.5, z: 25.5 },
      { x: 6.5, z: 25.5 },
    ];
    const waves = [];
    for (const t0 of [200, 700, 1200]) {
      const p = spawnPoint(rng, w, 2, [1, 30], [1, 30]);
      if (p) waves.push({ tick: t0 + rng.int(0, 100), kind: "zombie", ...p });
    }
    return {
      world: w,
      player: { x: 6.5, y: 2, z: 6.5, inventory: { bread: 3, steak: 2, cobblestone: 16 }, food: 0, saturation: 0, hp: rng.int(6, 14) },
      waves,
      ticks: 1800,
      policy: new Patroller({ rng: rng.fork("policy"), points, noise: 0.2, sprint: true }),
    };
  },

  creeper_tunnel(seed) {
    const rng = new Rng(`creeper_tunnel:${seed}`);
    const w = new HazardWorld({ sx: 40, sy: 8, sz: 9, seed });
    box(w, 0, 0, 0, 39, 7, 8);
    box(w, 1, 2, 4, 12, 3, 4, 0);
    const waves = [
      { tick: rng.int(60, 300), kind: "creeper", x: 1.5, y: 2, z: 4.5 },
      { tick: rng.int(320, 480), kind: "zombie", x: 1.5, y: 2, z: 4.5 },
      { tick: rng.int(500, 900), kind: "creeper", x: 1.5, y: 2, z: 4.5 },
    ];
    return {
      world: w,
      player: { x: 11.5, y: 2, z: 4.5, inventory: { ...KIT }, food: 20, saturation: 5 },
      waves,
      ticks: 1600,
      policy: new Miner({ rng: rng.fork("policy"), targetX: 34, attack: false }),
    };
  },

  void_bridge(seed) {
    const rng = new Rng(`void_bridge:${seed}`);
    const w = new HazardWorld({ sx: 48, sy: 16, sz: 16, seed, voidBelow: true });
    box(w, 1, 6, 5, 5, 7, 9);
    box(w, 42, 6, 5, 46, 7, 9);
    let zc = 7;
    let wd = 1;
    let prev = zc;
    for (let x = 6; x <= 41; x++) {
      if (x % rng.int(4, 8) === 0) zc = Math.max(5, Math.min(10, zc + rng.pick([-1, 1])));
      if (x % 6 === 0) wd = rng.int(1, 2);
      for (let z = zc; z < zc + wd; z++) w.setBlock(x, 7, z, DEEPSLATE);
      if (zc !== prev) w.setBlock(x, 7, prev, DEEPSLATE); // излом: угол, чтобы перейти без прыжка
      prev = zc;
    }
    box(w, 41, 7, 5, 41, 7, 10);
    return {
      world: w,
      player: { x: 3.5, y: 8, z: 7.5, inventory: { ...KIT }, food: 20, saturation: 5 },
      waves: [],
      ticks: 900,
      policy: new Walker({ rng: rng.fork("policy"), goal: { x: 44.5, y: 8, z: 7.5 }, noise: 0.35, sprint: true }),
    };
  },
});

export const FAMILY_NAMES = Object.freeze(Object.keys(FAMILIES));

/** Сценарий семейства family с сидом seed: {world, player, waves, ticks, policy}. */
export function buildScenario(family, seed) {
  const f = FAMILIES[family];
  if (!f) throw new Error(`неизвестное семейство сценариев: ${family}`);
  const sc = f(seed);
  sc.world.addPlayer(sc.player);
  return sc;
}
