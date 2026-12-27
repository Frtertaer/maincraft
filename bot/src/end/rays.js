/**
 * Eyes of ender: throw, read the direction, compute the stronghold.
 *
 * An eye flies along a straight line from the player to the corner of the chunk where the first staircase stands. The
 * line can be read to about 0.01 block, and chunk corners are 16 blocks apart, so two throws 40 blocks apart leave one
 * chunk. This is what a player with a calculator does; no structure data is read.
 */
import { goal } from "../core/nav.js";
import vec3 from "vec3";
const { Vec3 } = vec3;

/** Throw one eye. Returns the ray {x, z, dx, dz, near, last} or null when no flight was seen. */
export async function throwEye(c) {
  const { bot } = c;
  const eye = c.inv.find("ender_eye");
  if (!eye) return null;
  await c.nav.settle();
  for (let i = 0; i < 20 && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) > 0.003; i++) await c.tick();
  if (!(await c.act.hold(eye))) return null;
  await bot.look(bot.entity.yaw, 0.6, true); // up: a click on a block would use the eye on it
  await c.tick(3);
  const o = bot.entity.position.clone();
  const old = new Set(Object.keys(bot.entities));
  let e = null;
  const seen = (x) => { if (!e && x.name === "eye_of_ender" && !old.has(String(x.id))) e = x; };
  bot.on("entitySpawn", seen);
  let far = null, last = null;
  try {
    bot.activateItem();
    for (let t = 0; t < 120; t++) {
      await c.tick();
      if (t === 2) bot.deactivateItem();
      if (!e) { if (t > 30) break; continue; }
      if (!bot.entities[e.id]) break;
      last = e.position.clone();
      const d = Math.hypot(last.x - o.x, last.z - o.z);
      if (!far || d > far.d) far = { x: last.x, z: last.z, d };
    }
  } finally { bot.removeListener("entitySpawn", seen); }
  if (!far) return null;
  // closer than 12 blocks the eye stops above the target itself
  return { x: o.x, z: o.z, dx: (far.x - o.x) / far.d, dz: (far.z - o.z) / far.d, near: far.d < 11, last: { x: last.x, y: last.y, z: last.z } };
}

/** Four eyes of five drop back: worth a short walk. */
export async function pickEye(c, ray) {
  const at = new Vec3(ray.last.x, ray.last.y, ray.last.z);
  const find = () => Object.values(c.bot.entities).find((e) => e.name === "item" && Math.hypot(e.position.x - at.x, e.position.z - at.z) < 10 && c.act.dropName(e) === "ender_eye");
  let drop = null;
  for (let t = 0; t < 40 && !(drop = find()); t += 4) await c.tick(4);
  const n = c.inv.count("ender_eye");
  if (drop) {
    // it falls from a height of a dozen blocks, into a tree or a pond
    for (let t = 0, y = Infinity; t < 40 && drop.isValid && drop.position.y < y - 0.01; t += 4) { y = drop.position.y; await c.tick(4); }
    for (let k = 0; k < 2 && c.bot.entities[drop.id]; k++) await c.act.collect(drop.position.clone(), { radius: 6, names: "ender_eye", timeout: 400 });
  }
  const got = c.inv.count("ender_eye") > n;
  c.journal.log("end", { what: "eye", dropped: !!drop, got, left: c.inv.count("ender_eye") });
  return got;
}

/** Since 1.19 the eye leads to the chunk corner, before that to the middle of the chunk. */
export const anchor = (registry) => (registry.version[">="]("1.19") ? 0 : 8);

/**
 * Chunks whose anchor lies on every ray, best first. The tolerance grows with the distance.
 * @returns {Array<{x, z, err, d, ring}>}
 */
export function candidates(rays, off = 0, { maxR = 5200, tol = 0.08, slope = 0.0008 } = {}) {
  const use = rays.filter((r) => !r.near);
  if (!use.length) return [];
  const r = use.at(-1);
  const out = new Map();
  for (let s = 8; s <= maxR; s += 8) {
    const wide = 1 + Math.ceil((tol + s * slope) / 16);
    const bx = Math.round((r.x + r.dx * s - off) / 16), bz = Math.round((r.z + r.dz * s - off) / 16);
    for (let i = -wide; i <= wide; i++) for (let j = -wide; j <= wide; j++) {
      const x = (bx + i) * 16 + off, z = (bz + j) * 16 + off;
      const k = `${x},${z}`;
      if (!out.has(k)) out.set(k, fit(use, x, z, tol, slope));
    }
  }
  return [...out.values()].filter(Boolean).map((q) => ({ ...q, d: Math.hypot(q.x - r.x, q.z - r.z), ring: inRing(q.x, q.z) })).sort((a, b) => a.err + (a.ring ? 0 : 4) - b.err - (b.ring ? 0 : 4));
}
function fit(rays, x, z, tol, slope) {
  let err = 0;
  for (const q of rays) {
    const vx = x - q.x, vz = z - q.z;
    const along = vx * q.dx + vz * q.dz;
    const lim = tol + along * slope;
    const side = Math.abs(vx * q.dz - vz * q.dx);
    if (along < 10 || side > lim) return null;
    err += (side / lim) ** 2;
  }
  return { x, z, err: err / rays.length };
}

/** Strongholds stand in rings around 0,0: 1280-2816 blocks, then every 3072. 120 blocks of slack for the biome shift. */
export function inRing(x, z) {
  const d = Math.hypot(x, z);
  const k = Math.max(0, Math.floor((d - 1160) / 3072));
  return d >= 1280 + 3072 * k - 120 && d <= 2816 + 3072 * k + 120;
}

/** One answer that beats the next one clearly, or null. */
export function decide(rays, off = 0) {
  const list = candidates(rays, off);
  if (rays.filter((r) => !r.near).length < 2 || !list.length) return { est: null, list };
  const [a, b] = list;
  return { est: !b || b.err > a.err * 9 + 0.02 ? { x: a.x, z: a.z } : null, list };
}
