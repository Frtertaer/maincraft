/** Dry land: where it is, and whether a hole dug there stays dry. Reads the surface only. */
import { F } from "../core/cells.js";

/** Top of the column: {y: first free cell above the ground, wet, bed: cell above the sea bed}. Null: not loaded. */
export function column(C, x, z, from = 140) {
  for (let y = from; y > -60; y--) {
    const f = C.at(x, y, z);
    if (f & F.VOID) return null;
    if (f & F.WATER) { let b = y; while (b > -60 && C.at(x, b, z) & F.WATER) b--; return { y: y + 1, wet: true, bed: b + 1 }; }
    if (f & F.STAND && !/leaves|_log$|_wood$|_stem$|mushroom|bamboo/.test(C.name(x, y, z))) return { y: y + 1, wet: /ice$/.test(C.name(x, y, z)), bed: y + 1 };
  }
  return null;
}
/** No water in the columns around and none in the rock down to `deep` below the ground. */
export function dry(C, x, z, r = 2, deep = 5) {
  const g = column(C, x, z);
  if (!g || g.wet) return null;
  for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) { const q = column(C, x + a, z + b); if (!q || q.wet) return null; }
  for (let y = g.y; y > g.y - deep; y--) for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) if (C.at(x + a, y, z + b) & (F.WATER | F.LAVA)) return null;
  return { x, y: g.y, z };
}
/** Nearest dry place to a point, or null when only the sea is in view. */
export function dryNear(c, at, max = 88, step = 4) {
  const C = c.cells.refresh();
  for (let r = 0; r <= max; r += step) {
    const n = r ? Math.max(8, Math.round((r * 6.28) / step)) : 1;
    let best = null;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.2832;
      const p = dry(C, Math.round(at.x + Math.cos(a) * r), Math.round(at.z + Math.sin(a) * r));
      if (p && (!best || Math.abs(p.y - 66) < Math.abs(best.y - 66))) best = p;
    }
    if (best) return best;
  }
  return null;
}
