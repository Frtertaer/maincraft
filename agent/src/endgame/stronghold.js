// Крепость: два броска глаза дают точный чанк, дорога, спуск к комнате портала.
// Вход: обычный мир, глаза Края, кирка, блоки. Выход: бот стоит на рамке портала.
import { count } from "./body.js";
import { F, Grid } from "./nav/blocks.js";
import { goalNear, goalXZ } from "./nav/astar.js";
import { startCell, stopMoving, tick } from "./nav/walk.js";
import { anchor, candidates, pickEye, throwEye } from "./eyes.js";
import { scan } from "./scan.js";

/** Определить чанк крепости. Бросает глаз, отходит вдоль луча и бросает ещё, пока ответ не станет один. */
export async function locate(ctx, mem) {
  const { bot, travel, log } = ctx;
  mem.rays = mem.rays || [];
  for (let n = 0; n < 6; n += 1) {
    const last = mem.rays.at(-1);
    if (last) {
      // второй бросок в стороне от первого: 40 блоков хватает, чтобы различить соседние чанки
      const p = bot.entity.position;
      const off = Math.hypot(p.x - last.x, p.z - last.z);
      if (off < 34) {
        const side = n % 2 ? 0.7 : -0.7;
        const gx = last.x + last.dx * 40 - last.dz * 40 * side;
        const gz = last.z + last.dz * 40 + last.dx * 40 * side;
        await travel.go(goalXZ(gx, gz, 6), { timeoutMs: 90000 });
      }
    }
    if (count(bot, "ender_eye") < 1) return { ok: false, reason: "no-eyes" };
    const ray = await throwEye(bot, log);
    if (!ray) {
      await tick(bot, 20);
      continue;
    }
    if (ray.near) {
      // глаз встал над самой целью: мы уже пришли
      mem.est = { x: Math.round((ray.last.x - anchor(bot)) / 16) * 16 + anchor(bot), z: Math.round((ray.last.z - anchor(bot)) / 16) * 16 + anchor(bot) };
      return { ok: true, est: mem.est };
    }
    mem.rays.push(ray);
    const c = candidates(mem.rays, anchor(bot));
    log(`[stronghold] лучей ${mem.rays.length}, подходящих чанков ${c.length}: ${c.slice(0, 3).map((q) => `${q.x},${q.z} (${q.d.toFixed(0)} м)`).join("; ")}`);
    await pickEye(bot, travel, ray);
    if (!c.length) {
      mem.rays = [ray]; // лучи смотрят на разные крепости: начать с последнего
      continue;
    }
    if (mem.rays.length >= 2 && (c.length === 1 || c[1].err > c[0].err * 9 + 0.02)) {
      mem.est = { x: c[0].x, z: c[0].z };
      return { ok: true, est: mem.est };
    }
  }
  return { ok: false, reason: "ambiguous" };
}

export function frames(bot) {
  const list = scan(bot, ["end_portal_frame"]);
  if (list.length < 3) return null;
  const x0 = Math.min(...list.map((f) => f.x));
  const x1 = Math.max(...list.map((f) => f.x));
  const z0 = Math.min(...list.map((f) => f.z));
  const z1 = Math.max(...list.map((f) => f.z));
  if (x1 - x0 > 6 || z1 - z0 > 6) {
    // два портала в поле зрения: взять ближний
    const a = list[0];
    const near = list.filter((f) => Math.abs(f.x - a.x) <= 4 && Math.abs(f.z - a.z) <= 4 && f.y === a.y);
    return near.length >= 3 ? { list: near, y: a.y, cx: (Math.min(...near.map((f) => f.x)) + Math.max(...near.map((f) => f.x))) / 2, cz: (Math.min(...near.map((f) => f.z)) + Math.max(...near.map((f) => f.z))) / 2 } : null;
  }
  return { list, y: list[0].y, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 };
}

// Цель поиска пути: встать на среднюю рамку любой стороны. Вниз считаем по цене копания.
export function goalFrame(fr) {
  const mids = fr.list.filter((f) => f.x === fr.cx || f.z === fr.cz);
  const t = mids.length ? mids : fr.list;
  return {
    done: (x, y, z) => y === fr.y + 1 && t.some((f) => f.x === x && f.z === z),
    h: (x, y, z) => {
      const d = Math.max(0, Math.hypot(x - fr.cx, z - fr.cz) - 2);
      const v = y - (fr.y + 1);
      return d * 4 + (v > 0 ? v * 11 : -v * 16);
    },
  };
}

/** Дойти до комнаты портала. */
export async function reachPortalRoom(ctx, mem) {
  const { bot, travel, log } = ctx;
  let fr = frames(bot);
  if (!fr) {
    const e = mem.est;
    log(`[stronghold] иду к крепости ${e.x},${e.z}`);
    const seen = () => {
      const p = bot.entity.position;
      if (Math.hypot(p.x - e.x, p.z - e.z) > 230) return false;
      if (Date.now() - (mem.scanT || 0) < 2000) return false;
      mem.scanT = Date.now();
      return !!frames(bot);
    };
    const r = await travel.go(goalXZ(e.x + 4, e.z + 4, 3), { timeoutMs: 45 * 60000, until: seen, stall: 240000 });
    log(`[stronghold] дорога: ${r.reason}`);
    fr = frames(bot);
    // комната дальше обзора: обойти крепость по кругу поверху
    const ringPts = [[70, 0], [0, 70], [-70, 0], [0, -70], [110, 110], [-110, 110], [-110, -110], [110, -110]];
    for (const [dx, dz] of ringPts) {
      if (fr) break;
      await travel.go(goalXZ(e.x + dx, e.z + dz, 5), { timeoutMs: 180000, until: seen });
      fr = frames(bot);
    }
    if (!fr) return { ok: false, reason: "no-room" };
  }
  log(`[stronghold] вижу рамку: центр ${fr.cx},${fr.y},${fr.cz}, глаз уже ${fr.list.filter((f) => filled(bot, f)).length} из 12`);
  // сперва встать примерно над комнатой, потом вниз
  const p = bot.entity.position;
  if (Math.hypot(p.x - fr.cx, p.z - fr.cz) > 40) await travel.go(goalXZ(fr.cx, fr.cz, 20), { timeoutMs: 300000 });
  for (let k = 0; k < 6; k += 1) {
    const r = await travel.go(goalFrame(fr), { timeoutMs: 420000, stall: 120000, plan: { maxNodes: 140000, maxMs: 6000, weight: 1.35 } });
    log(`[stronghold] спуск: ${r.reason}`);
    if (r.ok) return { ok: true, fr };
    if (r.reason === "dead") return r;
    fr = frames(bot) || fr;
  }
  return { ok: false, reason: "no-descent" };
}

export function filled(bot, f) {
  const b = bot.blockAt(new (bot.entity.position.constructor)(f.x, f.y, f.z));
  const v = b?.getProperties?.().eye;
  return v === true || v === "true";
}

export { F, Grid, startCell, stopMoving, goalNear };
