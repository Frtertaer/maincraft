// Глаза Края: крафт, бросок, направление и расчёт крепости.
// Глаз летит по прямой от игрока к углу чанка, где стоит первая лестница крепости, поэтому
// достаточно найти угол чанка, лежащий на всех лучах сразу.
import { count, item } from "./body.js";
import { stopMoving, tick } from "./nav/walk.js";
import { goalNear } from "./nav/astar.js";

/** Сделать до want глаз из жемчуга и стержней. */
export async function craftEyes(bot, want = 14, log = () => {}) {
  const reg = bot.registry;
  const craft = async (id, n) => {
    const r = bot.recipesFor(reg.itemsByName[id].id, null, 1, null)[0];
    if (!r) return false;
    try {
      await bot.craft(r, n, null);
      return true;
    } catch (err) {
      log(`[eyes] крафт ${id}: ${err.message}`);
      return false;
    }
  };
  for (let guard = 0; guard < 40; guard += 1) {
    const eyes = count(bot, "ender_eye");
    const pearls = count(bot, "ender_pearl");
    const powder = count(bot, "blaze_powder");
    const rods = count(bot, "blaze_rod");
    const todo = Math.min(want - eyes, pearls);
    if (todo <= 0) break;
    if (powder < todo && rods > 0) {
      if (!(await craft("blaze_powder", Math.min(rods, Math.ceil((todo - powder) / 2))))) break;
      await tick(bot, 2);
      continue;
    }
    if (powder < 1) break;
    if (!(await craft("ender_eye", Math.min(todo, powder)))) break;
    await tick(bot, 2);
  }
  return count(bot, "ender_eye");
}

/** Бросить глаз и снять луч. @returns {{x,z,dx,dz,dist,last,down}|null} */
export async function throwEye(bot, log = () => {}) {
  const eye = item(bot, "ender_eye");
  if (!eye) return null;
  stopMoving(bot);
  for (let i = 0; i < 20 && Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) > 0.003; i += 1) await tick(bot);
  await bot.equip(eye, "hand");
  // смотреть вверх и мимо блоков, чтобы не попасть глазом в рамку или сундук
  bot.look(bot.entity.yaw, 0.6, true);
  await tick(bot, 3);
  const o = bot.entity.position.clone();
  const old = new Set(Object.keys(bot.entities));
  let e = null;
  const seen = (x) => {
    if (!e && x.name === "eye_of_ender" && !old.has(String(x.id))) e = x;
  };
  bot.on("entitySpawn", seen);
  bot.activateItem();
  let far = null;
  let peak = -Infinity;
  let gone = null;
  for (let t = 0; t < 110; t += 1) {
    await tick(bot);
    if (t === 2) bot.deactivateItem();
    if (!e) {
      if (t > 30) break;
      continue;
    }
    if (!bot.entities[e.id]) {
      gone = e.position.clone();
      break;
    }
    const p = e.position;
    peak = Math.max(peak, p.y);
    const d = Math.hypot(p.x - o.x, p.z - o.z);
    if (!far || d > far.d) far = { x: p.x, z: p.z, y: p.y, d };
  }
  bot.removeListener("entitySpawn", seen);
  if (!e || !far) {
    log("[eyes] глаз не появился");
    return null;
  }
  const down = far.d < 11 && e.position.y < o.y + 6; // ближе 12 блоков глаз встаёт прямо над целью
  const ray = { x: o.x, z: o.z, dx: (far.x - o.x) / far.d, dz: (far.z - o.z) / far.d, reach: far.d, last: gone || e.position.clone(), near: far.d < 11 };
  log(`[eyes] луч из ${o.x.toFixed(1)},${o.z.toFixed(1)}: ${ray.dx.toFixed(4)},${ray.dz.toFixed(4)} длина ${far.d.toFixed(1)}${down ? " (рядом)" : ""}`);
  return ray;
}

/** Подобрать упавший глаз, если он рядом и цел. */
export async function pickEye(bot, travel, ray) {
  if (!ray?.last) return;
  await tick(bot, 12);
  const drop = Object.values(bot.entities).find((e) => e.name === "item" && e.position.distanceTo(ray.last) < 14 && e.getDroppedItem?.()?.name === "ender_eye");
  if (!drop) return;
  const p = drop.position;
  await travel.go(goalNear(Math.floor(p.x), Math.floor(p.y + 0.2), Math.floor(p.z), 1), { timeoutMs: 15000, until: () => !bot.entities[drop.id] });
}

// С 1.19 глаз ведёт в угол чанка, раньше — в его середину.
export function anchor(bot) {
  const [, minor] = String(bot.version).split(".").map(Number);
  return minor && minor < 19 ? 8 : 0;
}

/**
 * Чанки, чей угол лежит на всех лучах. Погрешность луча растёт с расстоянием.
 * @returns {Array<{cx,cz,x,z,err,d}>} лучшие первыми
 */
export function candidates(rays, off = 0, { maxR = 5200, tol = 0.12, slope = 0.0012 } = {}) {
  const usable = rays.filter((r) => !r.near);
  if (!usable.length) return [];
  const r = usable.at(-1);
  const out = new Map();
  for (let s = 8; s <= maxR; s += 8) {
    const wide = 1 + Math.ceil((tol + s * slope) / 16);
    const bx = Math.round((r.x + r.dx * s - off) / 16);
    const bz = Math.round((r.z + r.dz * s - off) / 16);
    for (let i = -wide; i <= wide; i += 1) for (let j = -wide; j <= wide; j += 1) {
      const cx = bx + i;
      const cz = bz + j;
      const k = `${cx},${cz}`;
      if (out.has(k)) continue;
      const x = cx * 16 + off;
      const z = cz * 16 + off;
      let err = 0;
      let ok = true;
      for (const q of usable) {
        const vx = x - q.x;
        const vz = z - q.z;
        const along = vx * q.dx + vz * q.dz;
        if (along < 10) {
          ok = false;
          break;
        }
        const side = Math.abs(vx * q.dz - vz * q.dx);
        const lim = tol + along * slope;
        if (side > lim) {
          ok = false;
          break;
        }
        err += (side / lim) ** 2;
      }
      out.set(k, ok ? { cx, cz, x, z, err: err / usable.length, d: Math.hypot(x - r.x, z - r.z), ring: ring(x, z) } : null);
    }
  }
  return [...out.values()].filter(Boolean).sort((a, b) => a.err + (a.ring ? 0 : 4) - b.err - (b.ring ? 0 : 4));
}

// Кольца крепостей обычного мира: первые три крепости стоят в 1280–2816 блоках от нуля, дальше кольца через 3072.
// Запас 120 блоков — игра сдвигает крепость к подходящему биому.
export function ring(x, z) {
  const d = Math.hypot(x, z);
  const k = Math.max(0, Math.floor((d - 1160) / 3072));
  const lo = 1280 + 3072 * k - 120;
  const hi = 2816 + 3072 * k + 120;
  return d >= lo && d <= hi;
}
