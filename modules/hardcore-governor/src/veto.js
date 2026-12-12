/**
 * Жёсткое вето на самоубийственные действия (Система B).
 *
 * Движение проверяется пробой: горизонтальная кинематика игрока 1.21 на GOV.probeTicks тиков вперёд
 * (ускорение 0.098 шагом / 0.1274 бегом на земле, 0.0196/0.0255 в воздухе, затухание 0.546 на земле, 0.91 в воздухе,
 * с текущей скоростью), каждая точка — по локальной карте столбцов: касание лавы или огня, срыв в лаву, пустоту
 * или с высоты, где урон больше бюджета, — вето. Рядом с угрозами, которые отбрасывают (удар, стрела, взрыв), вето
 * также на точки, откуда отбрасывание (≈2.8 блока прочь от источника) унесёт в смертельный столбец. Взамен ищется
 * ближайшее к желаемому безопасное направление
 * (повороты по 15°), иначе — стоп с подкрадыванием (Player.maybeBackOffFromEdge не даст сойти с края).
 */
import { GOV, THREATS } from "./risk.js";
import { fallDamage } from "./terrain.js";

const fl = Math.floor;
const DEG = Math.PI / 180;

/** Порядок поворотов при поиске направления: сначала ближе к желаемому, сторона — по памяти. */
export function turnOrder(side = 1) {
  const out = [0];
  for (let a = 15; a <= 165; a += 15) out.push(a * side, -a * side);
  out.push(180);
  return out;
}

/**
 * Отбрасывание: удар или стрела уносит тело примерно на 2.8 блока прочь от источника (vy 0.4, 11 тиков полёта
 * с затуханием 0.91) и ещё ≈0.2 скольжения; запас 3.6 учитывает и полуширину тела, и скольжение.
 */
export const KNOCK = Object.freeze({ dist: 3.6, spread: 0.35, step: 0.25 });

/**
 * Запас до смертельного столбца по линии отбрасывания: от каждого источника три луча (±20°) из точки (x, z),
 * шаг 0.25 до KNOCK.dist; стена останавливает полёт. Infinity — безопасно.
 */
export function knockMargin(map, x, z, sources, w = 0.6) {
  // по центру тела; бокс коснётся столбца раньше центра не более чем на полудиагональ — её и вычитаем
  const pad = (w / 2) * Math.SQRT2;
  let best = Infinity;
  for (const s of sources) {
    const dx = x - s.x;
    const dz = z - s.z;
    if (Math.hypot(dx, dz) < 1e-6) continue;
    const base = Math.atan2(dz, dx);
    for (const off of [-KNOCK.spread, 0, KNOCK.spread]) {
      const ux = Math.cos(base + off);
      const uz = Math.sin(base + off);
      for (let d = KNOCK.step; d <= KNOCK.dist + pad + 1e-9 && d - pad < best; d += KNOCK.step) {
        const c = map.at(x + ux * d, z + uz * d);
        if (!c) break;
        if (c.kind === "wall") break;
        if (c.lethal) {
          best = Math.max(0, d - pad);
          break;
        }
      }
    }
  }
  return best;
}

/**
 * Проба движения в направлении dir.
 * knock — список источников отбрасывания (или null): тогда вето и на точки, где запас по линии отбрасывания
 * меньше KNOCK.dist и меньше, чем на старте.
 * @returns {{safe: boolean, reason?: string, free: number, blocked?: boolean, fall?: boolean, x: number, z: number, tick?: number}}
 *   free — сколько блоков тело пройдёт до упора/конца пробы
 */
export function probeMove(map, snap, dir, { sprint = false, sneak = false, jump = false, ticks = GOV.probeTicks, knock = null } = {}) {
  const p = snap.player;
  let x = p.x;
  let z = p.z;
  let vx = p.vx ?? 0;
  let vz = p.vz ?? 0;
  const ground = p.onGround !== false;
  const mag = 0.98 * (sneak ? 0.3 : 1);
  const run = sprint && !sneak;
  const accel = ground ? (run ? 0.13 : 0.1) * mag : (run ? 0.026 : 0.02) * mag;
  const drag = ground ? 0.546 : 0.91;
  const len = Math.hypot(dir.x, dir.z);
  const ux = len > 1e-9 ? dir.x / len : 0;
  const uz = len > 1e-9 ? dir.z / len : 0;
  const total = ticks + (jump ? 4 : 0);
  const w = p.width ?? 0.6;
  let free = 0;
  const startMargin = knock ? knockMargin(map, x, z, knock, w) : Infinity;
  for (let k = 1; k <= total; k++) {
    vx += ux * accel;
    vz += uz * accel;
    const sp = Math.hypot(vx, vz);
    const n = Math.max(1, Math.ceil(sp / 0.25));
    for (let s = 0; s < n; s++) {
      const nx = x + vx / n;
      const nz = z + vz / n;
      const r = map.bodyAt(nx, nz, w);
      if (r === "blocked" || r === "step") return { safe: true, blocked: true, free, x, z, tick: k };
      if (r !== "ok" && r !== "fall") return { safe: false, reason: r.unsafe, free, x: nx, z: nz, tick: k };
      free += sp / n;
      x = nx;
      z = nz;
      if (r === "fall") return { safe: true, fall: true, free, x, z, tick: k };
    }
    if (knock && (k === total || k === Math.ceil(total / 2))) {
      const m = knockMargin(map, x, z, knock, w);
      if (m < KNOCK.dist && m < startMargin - 0.05) return { safe: false, reason: "edge", free, x, z, tick: k };
    }
    vx *= drag;
    vz *= drag;
  }
  return { safe: true, free, x, z };
}

/**
 * Безопасное направление, ближайшее к desired. score = cos(отклонения) (+ штраф за короткий свободный ход, если
 * wantFree). Возвращает {dir, deg, score, probe} или null, если безопасного нет.
 */
export function safeDirection(map, snap, desired, opts = {}, side = 1) {
  const base = Math.atan2(desired.z, desired.x);
  let best = null;
  for (const deg of turnOrder(side)) {
    const a = base + deg * DEG;
    const dir = { x: Math.cos(a), z: Math.sin(a) };
    const pr = probeMove(map, snap, dir, opts);
    if (!pr.safe) continue;
    let score = Math.cos(deg * DEG);
    if (opts.wantFree) score -= pr.blocked ? Math.max(0, 1 - pr.free / (opts.freeWant ?? 1.5)) : 0;
    if (!best || score > best.score + 1e-9) best = { dir, deg, score, probe: pr };
    if (deg === 0 && !opts.wantFree) break;
  }
  return best;
}

/** Угрозы, способные отбросить бота: ближний бой рядом (с досягаемостью по высоте), стрелок с видимостью, крипер. */
export function knockSources(snap) {
  const p = snap.player;
  const out = [];
  for (const t of snap.threats ?? []) {
    const prof = THREATS[t.kind];
    if (!prof || (t.hp ?? 1) <= 0) continue;
    const d = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
    const dy = p.y - t.y;
    if (prof.melee != null && prof.boom == null) {
      if (d <= 5 && (prof.climb || (dy < (prof.reachUp ?? 1.8) && dy > -2.5))) out.push(t);
    } else if (prof.ranged != null) {
      // запас 4 блока сверх дальности: бот успевает отойти от края до первого выстрела
      if (t.los !== false && d <= prof.range + 4) out.push(t);
    } else if (prof.explosive != null) {
      if (d <= 7) out.push(t);
    } else if (prof.boom != null && d <= 16) out.push(t);
  }
  return out;
}

/** Ноги бота стоят над этой клеткой (бокс шириной w пересекает столбец X, Z). */
export function underFeet(snap, x, y, z) {
  const p = snap.player;
  const h = (p.width ?? 0.6) / 2;
  return y === fl(p.y - 0.01) && x >= fl(p.x - h) && x <= fl(p.x + h - 1e-9) && z >= fl(p.z - h) && z <= fl(p.z + h - 1e-9);
}

/**
 * Вето на ломание блока: лава в соседней клетке затечёт в проём; под ногами — нельзя открывать провал
 * в лаву, пустоту, неизвестность или с уроном больше бюджета.
 * @returns {string|null} причина вето
 */
export function digVeto(snap, target, budget) {
  const t = snap.terrain;
  const { x, y, z } = target;
  const fireRes = (snap.player.effects?.fire_resistance ?? 0) > 0;
  if (!fireRes) {
    for (const [dx, dy, dz] of [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
    ]) {
      if (t.blockAt(x + dx, y + dy, z + dz) === "lava") return "dig_lava_adjacent";
    }
  }
  if (underFeet(snap, x, y, z)) {
    // куда провалимся, когда блок под ногами исчезнет: ноги с y + 1 до верха первой непустой клетки ниже
    let yy = y - 1;
    let landing = "unknown";
    for (; yy >= y - 48; yy--) {
      const c = t.blockAt(x, yy, z);
      if (c !== "air" && c !== "fire") {
        landing = c;
        break;
      }
    }
    if (landing === "lava") return "dig_into_lava";
    if (landing === "void" || landing === "unknown") return "dig_into_void";
    if (landing === "solid" && fallDamage(y - yy + (snap.player.fallDistance ?? 0)) > budget) return "dig_into_drop";
    // лава рядом с местом приземления (в клетках тела)
    if (!fireRes) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        if (t.blockAt(x + dx, yy + 1, z + dz) === "lava" || t.blockAt(x + dx, yy + 2, z + dz) === "lava") return "dig_lava_below";
      }
    }
  }
  return null;
}

/** Подскок моба от удара (vy 0.4 → вершина ~1.25 блока) и запас по горизонтали досягаемости его удара. */
export const BOUNCE = Object.freeze({ hop: 1.25, reach: 1.85 });

/**
 * Вето на удар: горящий крипер, которого не успеть добить до взрыва (меч 6, перезарядка 13 тиков; удар не гасит
 * запал), Варден (бой с ним — не задача удара) и моб ближнего боя прямо под ботом на возвышении: от удара он
 * подскакивает (vy 0.4), его бокс достаёт до ног бота — и он бьёт в ответ, сбивая со столба. Зажатому боту бой
 * с толпой разрешён: другого выхода нет.
 */
export function attackVeto(snap, assessment, id) {
  const t = (snap.threats ?? []).find((m) => m.id === id);
  if (!t) return null;
  if (t.kind === "creeper" && (t.fuse ?? 0) > 0) {
    const left = THREATS.creeper.fuse - t.fuse;
    const hits = Math.ceil((t.hp ?? 20) / GOV.swordDamage);
    if ((hits - 1) * GOV.attackTicks + 2 >= left) return "attack_creeper";
  }
  if (t.kind === "warden") return "attack_warden";
  const prof = THREATS[t.kind];
  const p = snap.player;
  if (prof?.melee != null && !prof.climb && p.y - t.y >= 1.5) {
    const top = t.y + BOUNCE.hop + (prof.height ?? 1.95);
    if (top > p.y && Math.hypot(t.x - p.x, t.z - p.z) <= BOUNCE.reach) return "attack_bounce";
  }
  return null;
}
