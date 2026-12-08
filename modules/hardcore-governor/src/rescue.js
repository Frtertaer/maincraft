/**
 * Спасательные действия Hardcore Governor (Система B). Каждое правило смотрит на снимок и оценку риска и либо
 * молчит (null), либо возвращает действие:
 *   {kind, mode: "override", action}              — заменяет предложение бота целиком (бегство, клатч, столб);
 *   {kind, mode: "merge", set: {...}, drop: [...]} — добавляет компоненты к предложению (еда, тотем, ведро).
 * Порядок применения задаёт governor.js (OVERRIDES, затем MERGES).
 */
import { GOV, THREATS } from "./risk.js";
import { dropBelow, fallDamage, walkLine, clearLine, bucketAim } from "./terrain.js";
import { safeDirection, probeMove, knockMargin, attackVeto, KNOCK } from "./veto.js";

const fl = Math.floor;

/** Еда по убыванию пользы (золотое яблоко — только явно, оно для лечения). */
export const FOODS = Object.freeze(["steak", "cooked_porkchop", "golden_carrot", "cooked_mutton", "cooked_salmon", "baked_potato", "bread", "cooked_chicken", "cooked_cod", "carrot", "apple"]);

export function bestFood(inv) {
  for (const f of FOODS) if ((inv[f] ?? 0) > 0) return f;
  return null;
}

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Угрозы ближнего боя, которые могут достать бота по высоте, ближе within (по горизонтали). */
export function meleeThreats(snap, within = 6) {
  const p = snap.player;
  const out = [];
  for (const t of snap.threats ?? []) {
    const prof = THREATS[t.kind];
    if (!prof || prof.melee == null || prof.boom != null || (t.hp ?? 1) <= 0) continue;
    // по высоте бьют, только если боксы пересекаются: бот не выше reachUp и не ниже роста бота (1.8)
    const dy = p.y - t.y;
    if (!prof.climb && (dy >= (prof.reachUp ?? 1.8) || dy <= -1.8)) continue;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d <= within) out.push({ t, d });
  }
  return out;
}

/** Стрелки с видимостью в пределах дальности. */
export function archers(snap) {
  const p = snap.player;
  return (snap.threats ?? []).filter((t) => {
    const prof = THREATS[t.kind];
    return prof && prof.ranged != null && (t.hp ?? 1) > 0 && t.los !== false && dist3(t, p) <= prof.range + 1;
  });
}

/** Вектор «прочь» от набора угроз (вес 1/d²). */
export function awayFrom(p, list) {
  let ax = 0;
  let az = 0;
  for (const t of list) {
    const dx = p.x - t.x;
    const dz = p.z - t.z;
    const d = Math.max(0.3, Math.hypot(dx, dz));
    ax += dx / d / (d * d);
    az += dz / d / (d * d);
  }
  if (Math.hypot(ax, az) < 1e-9) return { x: 1, z: 0 };
  return { x: ax, z: az };
}

/** Свободно ли над головой n клеток (для столба). */
export function headroom(snap, n) {
  const p = snap.player;
  const Y = fl(p.y + 1e-6);
  for (let k = 2; k < 2 + n; k++) if (snap.terrain.blockAt(fl(p.x), Y + k, fl(p.z)) !== "air") return false;
  return true;
}

/**
 * Прогноз падения: вертикальная кинематика 1.21 (vy = (vy − 0.08)·0.98, вниз копится высота падения),
 * горизонтальный снос с затуханием 0.91. Возвращает точку приземления и урон.
 */
export function predictFall(snap, maxTicks = 100) {
  const p = snap.player;
  let x = p.x;
  let y = p.y;
  let z = p.z;
  let vx = p.vx ?? 0;
  let vy = p.vy ?? 0;
  let vz = p.vz ?? 0;
  let fd = p.fallDistance ?? 0;
  for (let k = 1; k <= maxTicks; k++) {
    const d = dropBelow(snap.terrain, x, y, z);
    if (vy <= 0 && -vy >= d.depth) {
      const fall = fd + d.depth;
      const damage = d.landing === "solid" ? fallDamage(fall) : d.landing === "water" ? 0 : Infinity;
      return { X: fl(x), Z: fl(z), floorY: d.floorY, landing: d.landing, ticks: k, fall, damage, x, z };
    }
    y += vy;
    if (vy < 0) fd -= vy;
    x += vx;
    z += vz;
    vy = (vy - 0.08) * 0.98;
    vx *= 0.91;
    vz *= 0.91;
  }
  return null;
}

// ---------------------------------------------------------------------------- правила

/** Клатч водой: падение с уроном больше бюджета на твёрдое — ведро воды в клетку приземления, как только достаёт. */
export function clutch(ctx) {
  const { snap, p, inv } = ctx;
  if (p.onGround || p.inWater || p.inLava || (p.vy ?? 0) > -0.1) return null;
  if ((inv.water_bucket ?? 0) <= 0) return null;
  const land = predictFall(snap);
  if (!land || land.landing !== "solid" || land.damage <= ctx.budget) return null;
  // вода встаёт, только если луч из глаз достаёт до грани опоры (пол клетки приземления), а не до её центра
  if (snap.terrain.blockAt(land.X, land.floorY, land.Z) !== "air" || !bucketAim(snap.terrain, p.x, p.y + GOV.eyeHeight, p.z, land.X, land.floorY, land.Z, { reach: GOV.blockReach })) {
    return { kind: "clutch_wait", mode: "override", action: { move: { x: 0, z: 0 } } };
  }
  return { kind: "water_clutch", mode: "override", action: { move: { x: 0, z: 0 }, use: { item: "water_bucket", x: land.X, y: land.floorY, z: land.Z } }, water: { x: land.X, y: land.floorY, z: land.Z } };
}

/**
 * Выход из лавы: ближайший берег, где можно встать (опора, две свободные клетки) на уровне ног или до трёх блоков
 * выше; движение к нему с прыжком (всплытие 0.04 за тик, у берега выпрыгивание). Курс держится и в воздухе над
 * лавой (на поверхности бот то всплывает, то погружается).
 */
export function escapeLava(ctx) {
  const { p, snap } = ctx;
  // и над самой лавой (всплыл на поверхность, выпрыгивает): бросить курс здесь — снова уйти в лаву
  const over = !p.inLava && !p.onGround && snap.terrain.blockAt(fl(p.x), fl(p.y + 1e-6) - 1, fl(p.z)) === "lava";
  if (!p.inLava && !over) return null;
  const t = snap.terrain;
  const X0 = fl(p.x);
  const Y0 = fl(p.y + 1e-6);
  const Z0 = fl(p.z);
  let best = null;
  for (let dx = -5; dx <= 5; dx++) {
    for (let dz = -5; dz <= 5; dz++) {
      const X = X0 + dx;
      const Z = Z0 + dz;
      for (let y = Y0; y <= Y0 + 3; y++) {
        if (t.blockAt(X, y - 1, Z) === "solid" && t.blockAt(X, y, Z) === "air" && t.blockAt(X, y + 1, Z) === "air") {
          const d = Math.hypot(X + 0.5 - p.x, Z + 0.5 - p.z) + 0.6 * (y - Y0);
          if (!best || d < best.d) best = { X, Z, y, d };
          break;
        }
      }
    }
  }
  const move = best ? { x: best.X + 0.5 - p.x, z: best.Z + 0.5 - p.z } : { x: -(p.vx ?? 0) || 1, z: -(p.vz ?? 0) };
  return { kind: "escape_lava", mode: "override", action: { move, jump: true } };
}

const overlaps = (e, h, cx, cz) => e.x + h > cx && e.x - h < cx + 1 && e.z + h > cz && e.z - h < cz + 1;

/** Клетка (x, y, z) пересекает бокс сущности e шириной w и высотой hgt (блок туда не поставить). */
const boxHits = (e, w, hgt, x, y, z) => e.x + w / 2 > x && e.x - w / 2 < x + 1 && e.y + hgt > y && e.y < y + 1 && e.z + w / 2 > z && e.z - w / 2 < z + 1;

/** Высота глаз угрозы над ногами (0.85 роста, как у мобов 1.21). */
export const eyeOf = (t) => 0.85 * (THREATS[t.kind]?.height ?? 1.8);

const N6 = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Можно ли поставить блок в клетку: она пуста (воздух или вода) и у неё есть твёрдый сосед — грань, по которой
 * кликнуть (луч выбора блока клиента идёт сквозь жидкости: приставить блок к воде или лаве нельзя).
 */
export function placeable(t, x, y, z) {
  const c = t.blockAt(x, y, z);
  if (c !== "air" && c !== "water") return false;
  for (const [dx, dy, dz] of N6) if (t.blockAt(x + dx, y + dy, z + dz) === "solid") return true;
  return false;
}

/**
 * Перекрыть линию видимости угрозы (глаза бота → глаза угрозы): первая свободная клетка на линии вне тела бота.
 * Если её не к чему приставить (бот на столбе, вокруг воздух), ставится начало кратчайшей цепочки опор: поиск
 * в ширину от этой клетки по свободным клеткам в досягаемости до клетки, у которой уже есть грань. Клетки с телом
 * бота или моба пропускаются (блок в сущность не ставится); не вышло с первой клеткой — следующая на линии.
 * @param {{x: number, z: number}|null} [from] начало линии по горизонтали (по умолчанию — бот)
 * @returns {{x, y, z}|null} куда ставить блок сейчас; null — линия уже перекрыта, нет булыжника или не дотянуться
 */
export function blockLineStep(ctx, target, from = null) {
  const { snap, p, inv } = ctx;
  if ((inv.cobblestone ?? 0) <= 0) return null;
  const t = snap.terrain;
  const w = p.width ?? 0.6;
  const ey = p.y + GOV.eyeHeight;
  // линия от точки, где бот будет стоять (центр клетки бункера), или от него самого
  const o = from ? { x: from.x, y: p.y, z: from.z } : p;
  const mobs = snap.threats ?? [];
  const occupied = (x, y, z) => boxHits(p, w, 1.8, x, y, z) || mobs.some((m) => boxHits(m, 0.6, THREATS[m.kind]?.height ?? 1.95, x, y, z));
  const inReach = (x, y, z) => Math.hypot(x + 0.5 - p.x, y + 0.5 - ey, z + 0.5 - p.z) <= GOV.blockReach - 0.05;
  const empty = (x, y, z) => {
    const k = t.blockAt(x, y, z);
    return k === "air" || k === "water";
  };
  const goals = [];
  let solid = false;
  walkLine(o.x, ey, o.z, target.x, target.y + eyeOf(target), target.z, (X, Y, Z) => {
    if (boxHits(p, w, 1.8, X, Y, Z) || boxHits(o, w, 1.8, X, Y, Z)) return false;
    if (t.blockAt(X, Y, Z) === "solid") {
      solid = true;
      return true;
    }
    if (empty(X, Y, Z) && inReach(X, Y, Z)) goals.push([X, Y, Z]);
    return goals.length >= 3;
  });
  if (solid && !goals.length) return null;
  for (const g of goals) {
    if (occupied(...g)) continue;
    // поиск в ширину до клетки с опорой
    const seen = new Set([g.join(",")]);
    let layer = [g];
    for (let depth = 0; depth <= 5 && layer.length; depth++) {
      const next = [];
      for (const c of layer) {
        if (placeable(t, ...c)) return { x: c[0], y: c[1], z: c[2] };
        for (const [dx, dy, dz] of N6) {
          const n = [c[0] + dx, c[1] + dy, c[2] + dz];
          const k = n.join(",");
          if (seen.has(k)) continue;
          seen.add(k);
          if (empty(...n) && !occupied(...n) && inReach(...n)) next.push(n);
        }
      }
      layer = next;
    }
  }
  return null;
}

/**
 * Крипер. Бот сам бьёт его и успевает добить до взрыва — не мешать. Бот выше крипера на 3+ блока — тот не
 * подойдёт ближе 3 и не раздуется. Бот на возвышении (столб) — достроить столб до высоты 3 над крипером, пока он не
 * загорелся. Горящий или ближе 3.5 — бегство с отрывом, а если бежать некуда (туннель, угол) — блок на линию
 * видимости (без неё раздувание гаснет). Видит бота ближе 6, но ещё не горит: на открытом месте ничего, в тесноте
 * — блок заранее.
 */
export function creeper(ctx, gov) {
  const { a, p, map, snap, proposal } = ctx;
  const c = a.flags.creeper;
  if (!c) return null;
  if (proposal?.attack === c.id && !attackVeto(snap, a, c.id)) return null;
  const start = THREATS.creeper.start;
  if (!c.lit) {
    const elev = p.y - c.y;
    if (elev >= start - 1e-3) return null;
    if (gov.plan) {
      // столб уже строится: поднять его так, чтобы ноги оказались на 3 выше крипера; бункер — достроить
      if (gov.plan.kind === "pillar") gov.plan.levels = Math.max(gov.plan.levels, Math.min(PILLAR.max, Math.ceil(start + c.y - gov.plan.baseY - 1e-3)));
      return null;
    }
    if (elev >= 1.5) {
      const levels = Math.ceil(start - elev - 1e-3);
      if (levels <= PILLAR.max && canPillar(ctx, levels)) {
        gov.plan = pillarPlan(p, levels);
        const r = stepPillar(gov.plan, ctx);
        if (r) return { ...r, kind: "creeper_raise" };
        gov.plan = null;
      }
    }
  }
  const urgent = c.lit || c.d <= GOV.creeperClose;
  const sprint = p.food > GOV.hungryFood;
  const away = { x: p.x - c.x, z: p.z - c.z };
  const best = safeDirection(map, snap, away, { sprint, wantFree: true, knock: ctx.knock }, gov.side);
  const canFlee = best && best.score >= 0.2 && best.probe.free >= 0.8;
  if (canFlee && urgent) return { kind: "creeper_flee", mode: "override", action: { move: best.dir, sprint } };
  if (canFlee) return null;
  if (c.los) {
    const cell = blockLineStep(ctx, { ...c, kind: "creeper" });
    if (cell) return { kind: "creeper_wall", mode: "override", action: { place: cell, move: { x: 0, z: 0 } } };
  }
  if (urgent && best) return { kind: "creeper_flee", mode: "override", action: { move: best.dir, sprint } };
  return null;
}

/**
 * Столб: два блока — ноги выше макушки зомби (1.95), ближний бой не достаёт, а бот бьёт сверху (досягаемость 3 от
 * глаз). Крипер рядом — до трёх (см. creeper). max — сколько вообще готовы строить.
 */
export const PILLAR = Object.freeze({ levels: 2, max: 4, ticksPerLevel: 25, calmGap: 2.5 });

/** Столбец (X, Z) свободен от мобов: блок нельзя поставить в сущность. */
export function columnFree(snap, X, Z) {
  return !(snap.threats ?? []).some((t) => overlaps(t, 0.3, X, Z));
}

/** План «столб» из текущей клетки: прыжок и блок под себя, пока ноги не поднимутся на levels блоков. */
export function pillarPlan(p, levels = PILLAR.levels) {
  return { kind: "pillar", X: fl(p.x), Z: fl(p.z), baseY: fl(p.y + 1e-6), levels, ticks: 0 };
}

export function canPillar(ctx, levels = PILLAR.levels) {
  const { snap, p, inv } = ctx;
  return (inv.cobblestone ?? 0) >= levels && p.onGround && !p.inWater && !p.inLava && headroom(snap, levels + 1) && columnFree(snap, fl(p.x), fl(p.z));
}

/**
 * Увидит ли стрелок бота на вершине столба (глаза на levels выше): с земли его могли закрывать стены, наверху —
 * открытая мишень, а стрела сбивает с колонны 1×1.
 */
export function pillarExposed(ctx, levels = PILLAR.levels) {
  const { snap, p } = ctx;
  const ey = fl(p.y + 1e-6) + levels + GOV.eyeHeight;
  for (const t of snap.threats ?? []) {
    const prof = THREATS[t.kind];
    if (!prof || prof.ranged == null || (t.hp ?? 1) <= 0) continue;
    if (Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z) > prof.range + 2) continue;
    if (clearLine(snap.terrain, t.x, t.y + eyeOf(t), t.z, p.x, ey, p.z)) return true;
  }
  return false;
}

/**
 * Шаг столба. Бот держится над центром столбца (и в воздухе тоже: удар сносит), прыгает и ставит блок под себя,
 * когда ноги поднялись над следующей клеткой. Сбит на землю у столба в 1 блок — запрыгивает обратно; столб выше
 * ног на 2+ — план снят. Прерывается по тайм-ауту, без булыжника, в лаве или воде.
 */
export function stepPillar(plan, ctx) {
  const { snap, p, inv } = ctx;
  const t = snap.terrain;
  plan.ticks++;
  let built = 0;
  while (built < plan.levels && t.blockAt(plan.X, plan.baseY + built, plan.Z) === "solid") built++;
  if (built >= plan.levels) {
    // достроен: бот на вершине — это позиция, которую держать (fort)
    if (ctx.gov && p.y >= plan.baseY + built - 0.6) ctx.gov.fort = { X: plan.X, Z: plan.Z, y: plan.baseY + built };
    return null;
  }
  if (plan.ticks > PILLAR.ticksPerLevel * plan.levels || (inv.cobblestone ?? 0) <= 0 || p.inLava || p.inWater) return null;
  if (built === 0 && !columnFree(snap, plan.X, plan.Z)) return null;
  const top = plan.baseY + built;
  if (p.y < top - 1.25) return null;
  // моб запрыгнул на недостроенный столб: следующий блок не поставить
  if (built > 0 && (snap.threats ?? []).some((m) => overlaps(m, 0.3, plan.X, plan.Z) && m.y >= top - 0.5 && m.y < top + 2)) return null;
  const toC = { x: plan.X + 0.5 - p.x, z: plan.Z + 0.5 - p.z };
  const action = { jump: true, move: Math.hypot(toC.x, toC.z) > 0.1 ? toC : { x: 0, z: 0 } };
  const h = (p.width ?? 0.6) / 2;
  if (p.y >= top + 1 - 1e-3 && Math.abs(toC.x) < 0.5 + h && Math.abs(toC.z) < 0.5 + h) action.place = { x: plan.X, y: top, z: plan.Z };
  return { kind: "pillar", mode: "override", action };
}

/** Осада: стрелок в пределах дальности и хотя бы один враг ближнего боя в 10 блоках — на земле не укрыться. */
export function siege(snap) {
  return archers(snap).length > 0 && meleeThreats(snap, 10).length > 0;
}

/**
 * Пора под землю: стрелок видит бота, а к нему идёт ближний бой или крипер (16 блоков). Столб тут не спасает —
 * стрела отбрасывает на ~2.7 блока, с колонны 1×1 бот слетает.
 */
export function besieged(snap) {
  if (!archers(snap).length) return false;
  const p = snap.player;
  return (snap.threats ?? []).some((t) => {
    const prof = THREATS[t.kind];
    return prof && (t.hp ?? 1) > 0 && (prof.melee != null || prof.explosive != null) && Math.hypot(t.x - p.x, t.z - p.z) <= 16;
  });
}

/**
 * Заранее на столб: к боту идут двое и больше (ближний бой, достающий по высоте, в пределах 8) или один при
 * здоровье ≤ 10, а ближайший ещё в 2.5+ блоках — столб успевает подняться до удара. На уже занятой позиции
 * (fort) — не строить новый. Против стрелков столб не строится сам по себе (их ответ — бункер).
 */
export function fortify(ctx, gov) {
  const { p, snap } = ctx;
  if (gov.plan || !p.onGround || ctx.atFort) return null;
  const melee = meleeThreats(snap, 10);
  const close = melee.filter((m) => m.d <= 8).length;
  if (!(close >= 2 || (close >= 1 && p.hp <= 10))) return null;
  let near = Infinity;
  for (const m of melee) near = Math.min(near, m.d);
  if (near < PILLAR.calmGap || !canPillar(ctx) || pillarExposed(ctx)) return null;
  gov.plan = pillarPlan(p);
  const r = stepPillar(gov.plan, ctx);
  if (!r) gov.plan = null;
  return r;
}

/**
 * Отступление от ближнего боя: на critical, на danger при толпе или здоровье ≤ 12, при здоровье ≤ 8 с врагом
 * вплотную, при трёх врагах рядом. Бег прочь туда, где есть простор (проба 16 тиков): бег быстрее зомби, а когда
 * разрыв вырастет до 2 блоков, fortify поставит столб. Бежать некуда при толпе или низком здоровье — столб на
 * месте; совсем зажат — бой (предложение бота).
 */
export function retreat(ctx, gov) {
  const { a, p, map, snap } = ctx;
  const melee = meleeThreats(snap, 6);
  if (!melee.length) return null;
  const close = melee.filter((m) => m.d <= 3.5).length;
  // один на один при хорошем здоровье — бой, а не бегство; в осаде — оторваться, чтобы успеть зарыться
  const trigger =
    a.level === "critical" || (a.level === "danger" && (close >= 2 || p.hp <= 12)) || (p.hp <= GOV.lowHp && close > 0) || close >= 3 || (melee.some((m) => m.d < PILLAR.calmGap) && siege(snap) && !ctx.atFort);
  if (!trigger) return null;
  // сначала оторваться (бег быстрее зомби): столб под ударами срывается отбрасыванием; столб — когда бежать некуда
  const sprint = p.food > GOV.hungryFood;
  const away = awayFrom(p, melee.map((m) => m.t));
  const best = safeDirection(map, snap, away, { sprint, wantFree: true, freeWant: 3, knock: ctx.knock, ticks: 16 }, gov.side);
  if (best && best.score >= 0.3 && best.probe.free >= 2) return { kind: "retreat", mode: "override", action: { move: best.dir, sprint } };
  // на виду у стрелка столб — только против толпы или на последнем здоровье (на земле там хуже)
  if ((melee.length >= 2 || p.hp <= 12) && canPillar(ctx) && (melee.length >= 3 || p.hp <= GOV.lowHp || !pillarExposed(ctx))) {
    gov.plan = pillarPlan(p);
    const r = stepPillar(gov.plan, ctx);
    if (r) return r;
    gov.plan = null;
  }
  return null;
}

const N4 = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Укрытие в земле (бункер): три блока под ногами вниз и блок над головой (классическое «вниз на 3 и закрыться»).
 * В шахте 1×1 со сплошными стенами зомби не достаёт (боксы не пересекаются по высоте), скелет не видит, крипер
 * без видимости не раздувается. Навес ставится в верхнюю клетку шахты (стены — опора): ни моб, ни бот в ней не
 * стоят, поэтому его нельзя заблокировать сверху.
 */
export const BUNKER = Object.freeze({
  depth: 3,
  maxTicks: 200,
  exitClear: 100,
  reach: 4,
  // тиков на перекрытие линии огня (установка не мгновенна — блок повторяется, пока линия не закрыта)
  coverTicks: 24,
  // оценка копки блока, когда снимок её не даёт (глубинный сланец железной киркой), и падения на блок
  digTicks: 15,
  fall: 6,
  // запас по времени; радиус, с которого зомби бьёт бота в шахте глубиной 1, и с которого проваливается в неё
  margin: 10,
  hitR: 1.45,
  holeR: 0.3,
});

/** Тиков копки клетки: из снимка (адаптер знает блок и инструмент), иначе оценка по умолчанию. */
function digTicksAt(t, x, y, z) {
  const v = t.digTicks?.(x, y, z);
  return typeof v === "number" && v > 0 ? v : BUNKER.digTicks;
}

/**
 * Сколько тиков осталось бункеру: safe — до глубины 2 (бокс бота ниже поверхности, с неё зомби не достаёт),
 * roof — до навеса. Начатая копка (site.prog: блок k, тиков подряд t) засчитывается. Без места (site null) —
 * оценка полной шахты.
 */
export function bunkerNeed(snap, site) {
  let safe = 0;
  let roof = 2;
  for (let k = 1; k <= BUNKER.depth; k++) {
    if (site && snap.terrain.blockAt(site.X, site.Y - k, site.Z) !== "solid") continue;
    let dig = site ? digTicksAt(snap.terrain, site.X, site.Y - k, site.Z) : BUNKER.digTicks;
    if (site?.prog?.k === k) dig = Math.max(1, dig - site.prog.t);
    const c = dig + BUNKER.fall;
    roof += c;
    if (k <= 2) safe += c;
  }
  return { safe, roof };
}

/**
 * Через сколько тиков ближний бой дотянется до бота в шахте (hit; крипер — подойдёт на 3 и догорит фитиль)
 * и сможет в неё провалиться (hole). Путь — по прямой со скоростью угрозы (обход препятствий только дольше).
 */
export function meleeEta(snap, X, Z) {
  const cx = X + 0.5;
  const cz = Z + 0.5;
  let hit = Infinity;
  let hole = Infinity;
  for (const t of snap.threats ?? []) {
    const prof = THREATS[t.kind];
    if (!prof || (t.hp ?? 1) <= 0 || (prof.melee == null && prof.explosive == null)) continue;
    const v = prof.speed / 20;
    const d = Math.hypot(t.x - cx, t.z - cz);
    const boom = prof.explosive != null;
    hit = Math.min(hit, Math.max(0, d - (boom ? prof.start : BUNKER.hitR)) / v + (boom ? prof.fuse : 0));
    hole = Math.min(hole, Math.max(0, d - BUNKER.holeR) / v);
  }
  return { hit, hole };
}

/**
 * Успеет ли бункер в клетке (X, Z): до глубины 2 никто не дотянется, до навеса никто не провалится. slack —
 * запас в тиках (на старте — margin и время на прикрытие от стрелка; начатый бункер снимается только без запаса).
 */
export function bunkerInTime(snap, site, X, Z, slack = BUNKER.margin) {
  const need = bunkerNeed(snap, site);
  const eta = meleeEta(snap, X, Z);
  return eta.hit >= need.safe + slack && eta.hole >= need.roof + slack;
}

/** Место под бункер у ног бота: копаемые твёрдые клетки, дно, сплошные стены шахты, свободно над головой. */
export function bunkerSite(snap, p) {
  const t = snap.terrain;
  const X = fl(p.x);
  const Y = fl(p.y + 1e-6);
  const Z = fl(p.z);
  if (t.blockAt(X, Y, Z) !== "air" || t.blockAt(X, Y + 1, Z) !== "air") return null;
  for (let k = 1; k <= BUNKER.depth + 1; k++) if (t.blockAt(X, Y - k, Z) !== "solid") return null;
  if (Number.isFinite(t.minY) && Y - BUNKER.depth - 1 < t.minY) return null;
  for (let k = 1; k <= BUNKER.depth; k++) for (const [dx, dz] of N4) if (t.blockAt(X + dx, Y - k, Z + dz) !== "solid") return null;
  return { X, Y, Z };
}

/**
 * Шаг бункера: перекрыть линию огня стрелка (стрела отбросила бы с места копки) → встать в центр клетки →
 * копать вниз (начинать стоя на земле: в воздухе копка в 5 раз медленнее; начатую не бросать — удар и
 * отбрасывание сбросили бы прогресс) → на дне поставить навес в верхнюю клетку шахты.
 * Пока бот на поверхности, план снимается, если ближний бой уже не даёт успеть (тогда — оторваться бегом).
 * Готов — gov.shelter (держать позицию до затишья).
 */
export function stepBunker(plan, ctx) {
  const { snap, p, inv } = ctx;
  const t = snap.terrain;
  plan.ticks++;
  const { X, Y, Z } = plan;
  const D = BUNKER.depth;
  const toC = { x: X + 0.5 - p.x, z: Z + 0.5 - p.z };
  if (plan.ticks > BUNKER.maxTicks || p.inLava || p.inWater || Math.hypot(toC.x, toC.z) > BUNKER.reach || p.y > Y + 1.5) return null;
  if (p.y > Y - 0.5 && !bunkerInTime(snap, plan, X, Z, 0)) return null;
  const move = Math.hypot(toC.x, toC.z) > 0.05 ? toC : { x: 0, z: 0 };
  const roof = { x: X, y: Y - 1, z: Z };
  if (p.y <= Y - D + 0.05 && p.onGround && fl(p.x) === X && fl(p.z) === Z) {
    if (t.blockAt(roof.x, roof.y, roof.z) === "solid") {
      if (ctx.gov) ctx.gov.shelter = { X, Y, Z, clear: 0 };
      return null;
    }
    if ((inv.cobblestone ?? 0) <= 0) return null;
    return hold(plan, move, roof);
  }
  // пока голова над землёй (поверхность, глубина 1), стрела выбьет бота из шахты: перекрыть линию огня от центра
  // клетки; установка не мгновенна — повторять, пока линия не закрыта
  if (p.onGround && p.y > Y - 1.5 && (plan.cover ?? 0) < BUNKER.coverTicks) {
    const list = archers(snap);
    if (list.length) {
      let near = list[0];
      for (const a of list) if (dist3(a, p) < dist3(near, p)) near = a;
      const cell = blockLineStep(ctx, near, { x: X + 0.5, z: Z + 0.5 });
      if (cell) {
        plan.cover = (plan.cover ?? 0) + 1;
        return hold(plan, move, cell);
      }
    }
  }
  for (let k = 1; k <= D; k++) {
    if (t.blockAt(X, Y - k, Z) !== "solid") continue;
    if (plan.digging !== k) {
      // первый блок — сразу (бот тем временем встаёт в центр и проваливается, когда блок исчезнет),
      // следующие — из шахты
      const ready = k === 1 || (fl(p.x) === X && fl(p.z) === Z && p.y < Y - k + 1.5);
      if (!ready || !p.onGround) return hold(plan, move);
      plan.digging = k;
    }
    // прогресс копки: тики подряд по одному блоку (пропуск тика сбрасывает его, как и в игре)
    plan.prog = plan.prog?.k === k && plan.prog.live ? { k, t: plan.prog.t + 1, live: true } : { k, t: 1, live: true };
    return { kind: "bunker", mode: "override", action: { dig: { x: X, y: Y - k, z: Z }, move } };
  }
  return hold(plan, move);
}

/** Шаг бункера без копки (подойти к центру, прикрыться): начатая копка блока сбрасывается. */
function hold(plan, move, place = null) {
  if (plan.prog) plan.prog.live = false;
  return { kind: "bunker", mode: "override", action: place ? { place, move } : { move } };
}

/** Запас на перекрытие линии огня перед копкой, если стрелок видит бота. */
const coverExtra = (snap) => (archers(snap).length ? 8 : 0);

/**
 * Осада и есть место под бункер — зарыться (нужен один блок на навес), если ближний бой не успеет дотянуться
 * до бота в шахте и провалиться в неё до навеса. Не успевает — сначала оторваться (breakaway).
 */
export function shelter(ctx, gov) {
  const { p, snap, inv } = ctx;
  if (gov.plan || ctx.inShelter || !p.onGround || p.inWater || p.inLava || ctx.atFort) return null;
  if ((inv.cobblestone ?? 0) < 1 || !besieged(snap)) return null;
  const site = bunkerSite(snap, p);
  if (!site || !bunkerInTime(snap, site, site.X, site.Z, BUNKER.margin + coverExtra(snap))) return null;
  gov.plan = { kind: "bunker", ...site, ticks: 0 };
  const r = stepBunker(gov.plan, ctx);
  if (!r) gov.plan = null;
  return r;
}

/**
 * Оторваться перед бункером: осада, а ближний бой успел бы дотянуться до бота в шахте или провалиться в неё —
 * бег прочь туда, где есть простор (спринт быстрее зомби на 0.16 блока за тик), пока запаса времени не хватит.
 * Бежать некуда — молчит (дальше столб или бой).
 */
export function breakaway(ctx, gov) {
  const { p, snap, map, inv } = ctx;
  if (gov.plan || ctx.inShelter || ctx.atFort || !p.onGround || p.inWater || p.inLava) return null;
  if ((inv.cobblestone ?? 0) < 1 || !besieged(snap)) return null;
  const X = fl(p.x);
  const Z = fl(p.z);
  const site = bunkerSite(snap, p);
  if (!Number.isFinite(bunkerNeed(snap, site).roof) || bunkerInTime(snap, site, X, Z, BUNKER.margin + coverExtra(snap))) return null;
  const chasers = (snap.threats ?? []).filter((t) => {
    const prof = THREATS[t.kind];
    return prof && (t.hp ?? 1) > 0 && (prof.melee != null || prof.explosive != null) && Math.hypot(t.x - p.x, t.z - p.z) <= 16;
  });
  if (!chasers.length) return null;
  const sprint = p.food > GOV.hungryFood;
  const best = safeDirection(map, snap, awayFrom(p, chasers), { sprint, wantFree: true, freeWant: 3, knock: ctx.knock, ticks: 16 }, gov.side);
  if (best && best.score >= 0.3 && best.probe.free >= 2) return { kind: "breakaway", mode: "override", action: { move: best.dir, sprint } };
  return null;
}

/**
 * Выход из бункера после затишья (ни одного врага в 16 блоках exitClear тиков подряд): сломать навес, затем
 * столб на глубину шахты со дна — бот снова на поверхности, шахта заполнена.
 */
export function leaveShelter(ctx, gov) {
  const sh = gov.shelter;
  if (!sh || !ctx.inShelter || gov.plan) return null;
  const { p, snap } = ctx;
  const hostile = (snap.threats ?? []).some((t) => Math.hypot(t.x - p.x, t.z - p.z) <= 16);
  sh.clear = hostile ? 0 : sh.clear + 1;
  if (sh.clear < BUNKER.exitClear) return null;
  gov.shelter = null;
  gov.plan = { kind: "unbunker", X: sh.X, Y: sh.Y, Z: sh.Z, ticks: 0 };
  return stepUnbunker(gov.plan, ctx);
}

export function stepUnbunker(plan, ctx) {
  const t = ctx.snap.terrain;
  plan.ticks++;
  if (plan.ticks > BUNKER.maxTicks) return null;
  if (t.blockAt(plan.X, plan.Y - 1, plan.Z) === "solid") return { kind: "unbunker", mode: "override", action: { dig: { x: plan.X, y: plan.Y - 1, z: plan.Z }, move: { x: 0, z: 0 } } };
  // навес снят: дальше это обычный столб со дна шахты
  Object.assign(plan, { kind: "pillar", baseY: plan.Y - BUNKER.depth, levels: BUNKER.depth, ticks: 0 });
  return stepPillar(plan, ctx);
}

/** Бот на возвышении: рядом (8 по горизонтали) есть ближний бой, но ни один не достаёт по высоте. */
export function perched(snap) {
  if (meleeThreats(snap, 8).length) return false;
  const p = snap.player;
  return (snap.threats ?? []).some((t) => THREATS[t.kind]?.melee != null && THREATS[t.kind]?.boom == null && Math.hypot(t.x - p.x, t.z - p.z) <= 8);
}

/**
 * Стрелки: когда они — главный источник риска (critical, здоровье < 14, или бот пережидает на столбе),
 * бот перекрывает линию видимости ближайшего стрелка блоком (с цепочкой опор на столбе), а без булыжника —
 * уходит прочь.
 */
export function cover(ctx, gov) {
  const { a, p, map, snap } = ctx;
  const list = archers(snap);
  if (!list.length) return null;
  const ranged = a.factors.ranged ?? 0;
  // здоровый бот может сам разобраться со стрелком (стенка на линии огня перегородила бы ему путь)
  if (ranged < 0.5 * a.expected || !(a.level === "critical" || p.hp < 14 || ctx.atFort || perched(snap))) return null;
  let near = list[0];
  for (const t of list) if (dist3(t, p) < dist3(near, p)) near = t;
  // у края сначала уйти туда, откуда стрела не сбросит, и только потом строить
  const edge = leaveEdge(ctx);
  if (edge) return { kind: "cover_edge", mode: "override", action: { move: edge.set.move, sprint: p.food > GOV.hungryFood } };
  if (p.onGround) {
    const cell = blockLineStep(ctx, near);
    if (cell) return { kind: "cover_wall", mode: "override", action: { place: cell, move: { x: 0, z: 0 } } };
  }
  // со столба и в воздухе не бегать: внизу толпа
  if (ctx.atFort || !p.onGround || perched(snap)) return null;
  const best = safeDirection(map, snap, awayFrom(p, list), { sprint: p.food > GOV.hungryFood, wantFree: true, knock: ctx.knock }, gov.side);
  if (best) return { kind: "cover_retreat", mode: "override", action: { move: best.dir, sprint: p.food > GOV.hungryFood } };
  return null;
}

/**
 * В полёте (отбрасывание, прыжок, срыв): если точка приземления без управления ближе 1 блока к смертельному
 * столбцу, всё управление в воздухе (0.02 за тик) — прочь от него.
 */
export function airSteer(ctx) {
  const { p, map, snap } = ctx;
  if (p.onGround || p.inWater || p.inLava) return null;
  const land = predictFall(snap, 40);
  if (!land) return null;
  const h = map.nearestHazard(land.x, land.z);
  if (!h || h.d >= 1.0) return null;
  let move = { x: land.x - h.cx, z: land.z - h.cz };
  if (Math.hypot(move.x, move.z) < 1e-6) move = { x: -(p.vx ?? 0), z: -(p.vz ?? 0) };
  return { kind: "air_steer", mode: "merge", set: { move }, drop: ["sprint", "jump"] };
}

/**
 * Сбит со столба (fort) в воздух: управление в воздухе — назад к центру колонны (своё движение бота только
 * уносило бы дальше). Вернуться удаётся не всегда, но приземление ближе к столбу.
 */
export function holdFort(ctx, gov) {
  const { p } = ctx;
  const f = gov.fort;
  if (!f || p.onGround || p.inWater || p.inLava) return null;
  const move = { x: f.X + 0.5 - p.x, z: f.Z + 0.5 - p.z };
  if (Math.hypot(move.x, move.z) > 3 || p.y < f.y - 1.5) return null;
  return { kind: "fort_air", mode: "merge", set: { move }, drop: ["sprint", "jump"] };
}

/** Тушение: ведро воды под ноги (потом забрать), иначе зелье огнестойкости. */
export function extinguish(ctx) {
  const { a, p, inv, snap } = ctx;
  if (!a.flags.onFire || p.inLava || p.inWater) return null;
  if ((p.fireTicks ?? 0) < 20 && p.hp > 4) return null;
  if ((inv.water_bucket ?? 0) > 0) {
    const X = fl(p.x);
    const Y = fl(p.y + 1e-6);
    const Z = fl(p.z);
    if (snap.terrain.blockAt(X, Y, Z) === "air" && snap.terrain.blockAt(X, Y - 1, Z) === "solid") {
      return { kind: "extinguish", mode: "merge", set: { use: { item: "water_bucket", x: X, y: Y, z: Z } }, drop: ["eat", "attack", "dig", "place"], water: { x: X, y: Y, z: Z } };
    }
  }
  if ((inv.potion_fire_resistance ?? 0) > 0 && !((p.effects?.fire_resistance ?? 0) > 0) && p.fireTicks >= 60) {
    return { kind: "fire_potion", mode: "merge", set: { eat: "potion_fire_resistance" }, drop: ["attack", "dig", "place", "use", "sprint"] };
  }
  return null;
}

/**
 * Еда в полёте: начинать — только на земле, а начатую не бросать (подброс от стрелы или удара в ванилле еду не
 * прерывает, а брошенная — начинается заново: при стреле раз в 20 тиков 32-тиковая еда не кончилась бы никогда).
 * Кроме случая, когда в воздухе нужно управление прочь от лавы или пустоты (еда режет его ×0.2).
 */
const eatAirborne = (ctx, food) => !ctx.falling || (ctx.p.using === food && !ctx.merged?.includes("air_steer"));

/** Лечение при низком здоровье: золотое яблоко (поглощение + регенерация), иначе обычная еда для регенерации. */
export function heal(ctx, gov) {
  const { a, p, inv, snap, map } = ctx;
  if (p.inLava || a.flags.creeper) return null;
  if (meleeThreats(snap, 3.5).length) return null;
  const low = p.hp <= GOV.lowHp || (p.hp <= 12 && a.level !== "safe");
  if (!low) return null;
  let food = null;
  if ((inv.golden_apple ?? 0) > 0 && ((p.absorption ?? 0) <= 0 || p.using === "golden_apple")) food = "golden_apple";
  else if (p.food < 20) food = bestFood(inv);
  if (!food || !eatAirborne(ctx, food)) return null;
  const soft = {};
  const near = meleeThreats(snap, 10);
  if (near.length) {
    const best = safeDirection(map, snap, awayFrom(p, near.map((m) => m.t)), { knock: ctx.knock }, gov.side);
    soft.move = best ? best.dir : { x: 0, z: 0 };
  }
  return { kind: food === "golden_apple" ? "golden_apple" : "eat_heal", mode: "merge", set: { eat: food }, soft, drop: ["attack", "dig", "place", "use", "sprint"] };
}

/**
 * Угроза отбрасывания, а линия отбрасывания ведёт к смертельному столбцу ближе KNOCK.dist: сместиться туда,
 * где запас больше (16 направлений, проба 6 тиков), предпочитая направление, куда бот и так шёл.
 */
export function leaveEdge(ctx) {
  const { p, map, snap, proposal } = ctx;
  if (!ctx.knock || !p.onGround) return null;
  const w = p.width ?? 0.6;
  const m0 = knockMargin(map, p.x, p.z, ctx.knock, w);
  if (m0 >= KNOCK.dist) return null;
  const want = proposal?.move;
  const wl = want ? Math.hypot(want.x, want.z) : 0;
  let best = null;
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * 2 * Math.PI;
    const dir = { x: Math.cos(ang), z: Math.sin(ang) };
    const pr = probeMove(map, snap, dir, { ticks: 6, sprint: !!proposal?.sprint });
    if (!pr.safe) continue;
    const m = Math.min(KNOCK.dist + 0.5, knockMargin(map, pr.x, pr.z, ctx.knock, w));
    if (m < m0 + 0.2) continue;
    const align = wl > 1e-9 ? (dir.x * want.x + dir.z * want.z) / wl : 0;
    const score = m + 0.4 * align;
    if (!best || score > best.score) best = { dir, score };
  }
  if (!best) return null;
  return { kind: "leave_edge", mode: "merge", set: { move: best.dir }, drop: ["jump"] };
}

/** Плановая еда: сытость ≤ 14 или ранен при сытости < 20 (быстрая регенерация), когда рядом нет ближнего боя. */
export function routineEat(ctx) {
  const { a, p, inv, snap } = ctx;
  if (p.inLava || a.flags.creeper) return null;
  // быстрая регенерация идёт только при сытости 20 и насыщении: раненый ест, как только безопасно
  const hungry = p.food <= GOV.eatFood || (p.hp < 18 && p.food < 20);
  if (!hungry) return null;
  if (meleeThreats(snap, GOV.eatClear).length) return null;
  let food = bestFood(inv);
  if (!food && p.food <= GOV.hungryFood && (inv.golden_apple ?? 0) > 0) food = "golden_apple";
  if (!food || !eatAirborne(ctx, food)) return null;
  return { kind: "eat", mode: "merge", set: { eat: food }, drop: ["attack", "dig", "place", "use", "sprint"] };
}

/** Забрать воду, поставленную для клатча или тушения, когда опасность миновала. */
export function reclaim(ctx, gov) {
  const { p, inv, snap } = ctx;
  if (!gov.water.length || (inv.bucket ?? 0) <= 0 || p.inLava || ctx.falling || ctx.a.flags.onFire) return null;
  const ey = p.y + GOV.eyeHeight;
  gov.water = gov.water.filter((w) => snap.terrain.blockAt(w.x, w.y, w.z) === "water" && Math.hypot(w.x + 0.5 - p.x, w.z + 0.5 - p.z) < 8);
  for (const w of gov.water) {
    if (bucketAim(snap.terrain, p.x, ey, p.z, w.x, w.y, w.z, { fill: false, reach: GOV.blockReach - 0.05 })) {
      return { kind: "reclaim_water", mode: "merge", set: { use: { item: "bucket", x: w.x, y: w.y, z: w.z } }, drop: ["eat", "place"] };
    }
  }
  return null;
}

/** Тотем бессмертия всегда во второй руке, если он есть в инвентаре. */
export function totem(ctx) {
  const { p, inv } = ctx;
  if (p.offhand === "totem_of_undying" || (inv.totem_of_undying ?? 0) <= 0) return null;
  return { kind: "totem", mode: "merge", set: { equip: { offhand: "totem_of_undying" } }, drop: [] };
}
