/**
 * Арены симулятора «Охотник против бота» 64×64 блока: поле с деревьями, камнями и прудом; ров с водой
 * или лавой вокруг острова; хижина из булыжника 7×7 с дверью в один блок и двумя окнами-бойницами.
 * Расстановка — от сида (одна арена на сид сервера; сессии одного сида играются на той же карте).
 */
import { Rng } from "../../core/src/rng.js";
import { Grid, SOLID, WATER, LAVA } from "../src/grid.js";

export const ARENA_SIZE = 64;
export const ARENA_KINDS = Object.freeze(["field", "moat_water", "moat_lava", "hut"]);

/** Какая арена нужна стратегии бота. */
export function arenaFor(strategy) {
  if (strategy === "moat_water") return "moat_water";
  if (strategy === "moat_lava") return "moat_lava";
  if (strategy === "doorway") return "hut";
  return "field";
}

/**
 * @param {string} kind ARENA_KINDS
 * @param {string} seed
 * @returns {{grid: Grid, botStart: {x: number, z: number}, kind: string, meta: object}}
 */
export function makeArena(kind, seed) {
  const N = ARENA_SIZE;
  const g = new Grid(N, N);
  const rng = new Rng(`arena:${kind}:${seed}`);
  const c = N / 2;
  for (let i = 0; i < N; i++) {
    g.setTerrain(i, 0, SOLID);
    g.setTerrain(i, N - 1, SOLID);
    g.setTerrain(0, i, SOLID);
    g.setTerrain(N - 1, i, SOLID);
  }
  const free = (x, z, r) => Math.hypot(x + 0.5 - c, z + 0.5 - c) >= r;
  // деревья — неразрушимые стволы
  const trees = rng.int(10, 16);
  for (let k = 0; k < trees; k++) {
    const x = rng.int(3, N - 4);
    const z = rng.int(3, N - 4);
    if (free(x, z, 10)) g.setTerrain(x, z, SOLID);
  }
  // камни — пятна местности высотой 1–2
  const rocks = rng.int(4, 6);
  for (let k = 0; k < rocks; k++) {
    const x0 = rng.int(4, N - 8);
    const z0 = rng.int(4, N - 8);
    const w = rng.int(2, 3);
    const d = rng.int(2, 3);
    const h = rng.int(1, 2);
    if (!free(x0, z0, 9)) continue;
    for (let x = x0; x < x0 + w; x++) for (let z = z0; z < z0 + d; z++) if (g.h[g.idx(x, z)] === 0) g.setTerrain(x, z, h);
  }
  // пруд
  {
    const x0 = rng.int(6, N - 12);
    const z0 = rng.int(6, N - 12);
    if (free(x0, z0, 14)) for (let x = x0; x < x0 + rng.int(3, 5); x++) for (let z = z0; z < z0 + rng.int(3, 4); z++) if (g.h[g.idx(x, z)] === 0) g.setLiquid(x, z, WATER);
  }
  const meta = {};
  let botStart = { x: c + 0.5, z: c + 0.5 };
  if (kind === "moat_water" || kind === "moat_lava") {
    const liquid = kind === "moat_water" ? WATER : LAVA;
    const inner = 3.6;
    const outer = kind === "moat_water" ? 6.6 : 5.6;
    for (let x = c - 8; x <= c + 8; x++) {
      for (let z = c - 8; z <= c + 8; z++) {
        const r = Math.hypot(x + 0.5 - (c + 0.5), z + 0.5 - (c + 0.5));
        const i = g.idx(x, z);
        g.h[i] = 0;
        g.fixed[i] = 0;
        g.liquid[i] = 0;
        if (r > inner && r <= outer) g.liquid[i] = liquid;
      }
    }
    g.version++;
    meta.island = { x: c + 0.5, z: c + 0.5, r: inner, outer };
  } else if (kind === "hut") {
    // хижина 7×7: стены высотой 3 (булыжник, ломаются), дверь в центре одной стены, окна в двух других
    const x0 = c - 3;
    const z0 = c - 3;
    for (let x = x0 - 2; x <= x0 + 8; x++) {
      for (let z = z0 - 2; z <= z0 + 8; z++) {
        const i = g.idx(x, z);
        g.h[i] = 0;
        g.fixed[i] = 0;
        g.liquid[i] = 0;
      }
    }
    const side = rng.int(0, 3);
    const wallCells = [];
    for (let k = 0; k < 7; k++) {
      wallCells.push([x0 + k, z0, 0], [x0 + k, z0 + 6, 1], [x0, z0 + k, 2], [x0 + 6, z0 + k, 3]);
    }
    for (const [x, z] of wallCells) g.setStructure(x, z, 3);
    const doorAt = [
      [x0 + 3, z0],
      [x0 + 3, z0 + 6],
      [x0, z0 + 3],
      [x0 + 6, z0 + 3],
    ];
    const [dx, dz] = doorAt[side];
    g.setStructure(dx, dz, 0);
    const winSides = [0, 1, 2, 3].filter((s) => s !== side);
    for (const s of [winSides[0], winSides[2]]) {
      const [wx, wz] = doorAt[s];
      g.setStructure(wx, wz, 3, { window: true });
    }
    // защитная точка — клетка внутри за дверью
    const inward = [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
    ][side];
    meta.door = { x: dx + 0.5, z: dz + 0.5, side };
    meta.defense = { x: dx + inward[0] + 0.5, z: dz + inward[1] + 0.5 };
    meta.corner = { x: dx + inward[0] * 4 + 0.5 + (inward[1] !== 0 ? 2 : 0), z: dz + inward[1] * 4 + 0.5 + (inward[0] !== 0 ? 2 : 0) };
    meta.hut = { x0, z0, size: 7 };
    botStart = { x: meta.defense.x, z: meta.defense.z };
  }
  return { grid: g, botStart, kind, meta };
}
