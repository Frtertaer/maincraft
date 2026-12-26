/**
 * Микро-мозг моба (Система B): сенсорная память → Utility AI (выбор действия раз в 5 тиков, со сдвигом
 * по мобам) → дерево поведения действия (каждый тик) → приказ миру.
 *
 * Действия совпадают с BRAIN_ACTIONS Системы A: investigate, chase, attack, flank, ambush, retreat, call,
 * hold, counter, harass. Личность (PersonaState) задаёт множители действий, порог отступления по здоровью,
 * цепкость (как долго помнить цель), аппетит к риску, обиду и дальность чувств — числа, без текста и LLM.
 *
 * Мозг знает об игроке только то, что в его памяти: последнюю точку, высоту, скорость, взгляд. Мир
 * проверяет досягаемость и перезарядки сам, поэтому приказ «бей» без досягаемости ничего не делает.
 *
 * Честный удар (M16): ближний бой только по подтверждённой цели (своё зрение или осязание, уверенность ≥ 0.55)
 * и только после предупреждения — моб останавливается, смотрит на цель и рычит 0.5–1 с (10–20 тиков: агрессивнее —
 * короче), потом рывок: в окне рывка один удар. Мир проверяет предупреждение сам (без него удар не проходит).
 * Охотник (режим «Чужой») считает рывки за заход: после предела уходит в тень.
 */
import { Rng } from "../../core/src/rng.js";
import { clamp01 } from "../../core/src/math.js";
import { MOBS, meleeReach } from "./mobs.js";
import { SensoryMemory } from "./memory.js";
import { UtilityReasoner, utilityAction, consideration, CURVES } from "./utility.js";
import { SUCCESS, RUNNING, seq, sel, cond, act, sw } from "./bt.js";
import { searchStep } from "./search.js";
import { WATER } from "./grid.js";

export const STRIKE = Object.freeze({
  windupMin: 10,
  windupMax: 20,
  /** Окно рывка: столько тиков после предупреждения удар разрешён (мир — telegraphWindow). */
  lunge: 14,
  /** «Бей и беги» (ветка против огня): отход после рывка, тиков. */
  recover: 50,
  /** Заход кончается, если цели не было подтверждения дольше, тиков. */
  passGap: 300,
});

/** Действия мозга (имена общие с character-engine/src/modulate.js). */
export const BRAIN_ACTIONS = Object.freeze(["investigate", "chase", "attack", "flank", "ambush", "retreat", "call", "hold", "counter", "harass"]);

/** Состояние без личности (как NEUTRAL_STATE Системы A при средних чертах и спокойствии 0.5). */
export const NEUTRAL_PERSONA = Object.freeze({
  weights: Object.freeze(Object.fromEntries(BRAIN_ACTIONS.map((a) => [a, 1]))),
  retreatHp: 0.325,
  focus: 0.425,
  risk: 0.45,
  grudge: 0,
  senseBoost: 1,
  intent: 0,
});

export const BRAIN = Object.freeze({
  /** Выбор действия: случайно среди почти равных лучшему (оценка ≥ 92% максимума). */
  choiceMargin: 0.08,
});

/** Профиль поля расстояний по виду моба. */
export function profileOf(kind) {
  const m = MOBS[kind];
  if (m.climber) return "climber";
  if (m.swimmer) return "swimmer";
  if (m.teleporter) return "ender";
  return "walker";
}

// ---------------------------------------------------------------------------- Utility AI

/** Соображение из готового признака c.f[name]. */
const feat = (name) => (c) => c.f[name];
const ACTIONS = [
  utilityAction("investigate", [consideration("неизвестна", (c) => 1 - c.f.k), consideration("есть след", feat("lead"))], 0.6),
  utilityAction(
    "chase",
    [
      consideration("известна", feat("k"), CURVES.power(0.5)),
      consideration("путь", (c) => (c.f.meleeOk ? 1 : c.f.ranged ? 0.35 : 0.08)),
      consideration("далеко", (c) => c.f.dist / 16, CURVES.logistic(6, 0.2)),
      consideration("не передышка", (c) => (c.f.relief ? 0.08 : 1)),
    ],
    0.85,
  ),
  utilityAction(
    "attack",
    [
      consideration("известна", feat("k"), CURVES.power(0.5)),
      consideration("в досягаемости", (c) => (c.f.inReach || c.f.rangedOk || c.f.blastOk ? 1 : 0)),
      consideration("не передышка", (c) => (c.f.relief ? 0.15 : 1)),
    ],
    1.05,
  ),
  utilityAction(
    "flank",
    [
      consideration("известна", feat("k")),
      consideration("союзники", (c) => Math.min(1, c.f.allies / 2)),
      consideration("цель стоит", feat("stationary")),
      consideration("средняя дистанция", (c) => c.f.dist / 20, CURVES.bell(0.35, 0.2)),
      consideration("ближний бой", (c) => (c.f.meleeOk ? 1 : 0)),
      consideration("не передышка", (c) => (c.f.relief ? 0.1 : 1)),
    ],
    0.8,
  ),
  utilityAction(
    "ambush",
    [
      consideration("известна", feat("k")),
      consideration("цель идёт", (c) => 1 - c.f.stationary),
      consideration("далеко", (c) => c.f.dist / 20, CURVES.logistic(8, 0.35)),
      consideration("ближний бой", (c) => (c.f.meleeOk ? 1 : 0)),
      consideration("не передышка", (c) => (c.f.relief ? 0.1 : 1)),
    ],
    0.6,
  ),
  utilityAction("retreat", [consideration("ранен", feat("wounded"), CURVES.power(0.5)), consideration("под ударом", (c) => (c.f.hurtRecent ? 1 : 0.45))], 1.0),
  utilityAction("call", [consideration("видит сейчас", (c) => (c.f.freshSight ? 1 : 0)), consideration("союзники не знают", feat("unaware")), consideration("зов готов", (c) => (c.f.callReady ? 1 : 0))], 0.9),
  utilityAction("hold", [consideration("причина ждать", feat("holdReason"))], 1.0),
  utilityAction(
    "counter",
    [consideration("роль контрмеры", (c) => (c.b.counter ? 1 : 0)), consideration("цель известна", (c) => (c.f.k > 0.05 || c.f.squadKnows ? 1 : 0.3)), consideration("не передышка", (c) => (c.f.relief ? 0.1 : 1))],
    1.12,
  ),
  utilityAction(
    "harass",
    [
      consideration("известна", feat("k")),
      consideration("дистанция дразнить", feat("harassFit")),
      consideration("не передышка", (c) => (c.f.relief ? 0.1 : 1)),
    ],
    0.75,
  ),
];

const ACTION_INDEX = Object.fromEntries(BRAIN_ACTIONS.map((a, i) => [a, i]));

// ---------------------------------------------------------------------------- навыки (листья BT)

/** Сблизиться с целью по полю расстояний своего профиля. */
function approach(c, speed = 1) {
  c.d.steerTo(c.m, c.b.profile, c.b.mem.x, c.b.mem.z, c.o, speed);
  return RUNNING;
}

/** Смотреть на точку памяти (поворот головы; мир поворачивает моба, конус зрения идёт за взглядом). */
function lookAtMem(c) {
  const mem = c.b.mem;
  c.o.look = Math.atan2(mem.z - c.m.z, mem.x - c.m.x);
}

/**
 * Ударить: предупреждение (стоять, смотреть, рычать windup тиков) → рывок (окно STRIKE.lunge тиков, один удар) →
 * снова предупреждение. Без подтверждения цели — только подойти и присмотреться. Досягаемость и предупреждение
 * проверит мир.
 */
function strike(c) {
  const b = c.b;
  const mem = b.mem;
  const st = b.atk;
  const now = c.now;
  const d = Math.hypot(mem.x - c.m.x, mem.z - c.m.z);
  if (!mem.confirmed(now)) {
    if (st.phase === "windup") st.phase = "idle";
    lookAtMem(c);
    if (d > 0.9) c.d.steerTo(c.m, b.profile, mem.x, mem.z, c.o, 0.6);
    return RUNNING;
  }
  if (st.phase === "recover") {
    if (now < st.until) {
      c.d.steerAway(c.m, b.profile, mem.x, mem.z, c.o, 1);
      return RUNNING;
    }
    st.phase = "idle";
  }
  if (st.phase === "lunge" && (now > st.until || c.m.attackCd > (MOBS[c.m.kind].meleeInterval ?? 20) - 3)) {
    // окно вышло или удар уже прошёл: заход продолжается новым предупреждением
    st.phase = b.branches?.has("hit_and_run") ? "recover" : "idle";
    st.until = now + STRIKE.recover;
    if (st.phase === "recover") return strike(c);
  }
  if (st.phase === "lunge") {
    if (d > 0.9) c.d.steerTo(c.m, b.profile, mem.x, mem.z, c.o, 1);
    lookAtMem(c);
    c.o.attack = true;
    c.o.lunge = true;
    return RUNNING;
  }
  if (st.phase === "idle") {
    if (now - st.lastRunAt > STRIKE.passGap) st.runs = 0;
    if (b.maxRuns > 0 && st.runs >= b.maxRuns) {
      b.exhausted = true; // лимит наездов за заход: дальше решает Директор (уход в тень)
      c.d.steerAway(c.m, b.profile, mem.x, mem.z, c.o, 1);
      return RUNNING;
    }
    st.phase = "windup";
    st.since = now;
    st.until = now + b.windupTicks(c.p);
    st.runs++;
    st.lastRunAt = now;
    b.stats.windups++;
  }
  // предупреждение: стоять, смотреть на цель, рычать
  lookAtMem(c);
  c.o.telegraph = true;
  if (now >= st.until) {
    st.phase = "lunge";
    st.until = now + STRIKE.lunge;
    b.stats.lunges++;
  }
  return RUNNING;
}

/** Дальний бой: держать дистанцию [keepAway, range − 2], стрейф, стрелять при видимости. */
function rangedEngage(c) {
  const spec = MOBS[c.m.kind];
  const r = spec.ranged ?? spec.potion;
  const keep = spec.ranged ? spec.ranged.keepAway : 4;
  const want = r.range - 2;
  const mem = c.b.mem;
  const d = c.f.dist;
  if (!mem.seen || d > want) c.d.steerTo(c.m, c.b.profile, mem.x, mem.z, c.o, 1);
  else if (d < keep) c.d.steerAway(c.m, c.b.profile, mem.x, mem.z, c.o, 1);
  else c.d.strafe(c.m, mem.x, mem.z, c.o, (c.b.id + (c.now >> 5)) & 1 ? 1 : -1, 0.5);
  c.o.shoot = true;
  return RUNNING;
}

/** Крипер: подойти вплотную; фитиль запустит мир (SwellGoal). Против щита — заход сбоку. */
function creeperEngage(c) {
  const mem = c.b.mem;
  if (c.b.counter === "creeper_breach") return breachExplode(c);
  if (c.f.shieldy && c.f.dist < 6 && c.f.inFront) {
    const fx = Math.cos(mem.facing);
    const fz = Math.sin(mem.facing);
    const side = (c.b.id & 1) === 0 ? 1 : -1;
    c.d.steerTo(c.m, c.b.profile, mem.x - fz * 2.5 * side - fx * 1.5, mem.z + fx * 2.5 * side - fz * 1.5, c.o, 1);
    return RUNNING;
  }
  return approach(c, 1);
}

const engage = sel(
  "бой",
  seq("крипер", cond("крипер?", (c) => !!MOBS[c.m.kind].explosive), act("подойти и взорваться", creeperEngage)),
  seq("дальний", cond("стрелок?", (c) => c.f.ranged), act("держать дистанцию и стрелять", rangedEngage)),
  seq("вплотную", cond("в досягаемости?", (c) => c.f.inReach), act("бить", strike)),
  seq("под столбом", cond("не достать?", (c) => c.f.meleeBlocked && !MOBS[c.m.kind].climber), act("ждать у подножия", underPillar)),
  act("сблизиться", (c) => approach(c, 1)),
);

/** Цель недосягаема для ближнего боя (столб): не стоять под стрелами — держаться в 5–7 блоках. */
function underPillar(c) {
  const d = c.f.dist;
  const mem = c.b.mem;
  if (d < 5) c.d.steerAway(c.m, c.b.profile, mem.x, mem.z, c.o, 0.8);
  else if (d > 7) c.d.steerTo(c.m, c.b.profile, mem.x, mem.z, c.o, 0.8);
  else c.d.strafe(c.m, mem.x, mem.z, c.o, (c.b.id & 1) === 0 ? 1 : -1, 0.6);
  return RUNNING;
}

/**
 * Поиск по точкам интереса вокруг последней зацепки (search.js): своя память, иначе подсказка Директора (район,
 * не точка) или жар карты. Порядок неидеальный, с возвратами; радиус сужается с каждым кругом; на точке моб
 * стоит и осматривается.
 */
function search(c) {
  return searchStep(c);
}

/** Место во фланге: слот отряда или собственная точка сбоку (±75° от линии подхода, радиус 2.5). */
function flankSlot(c) {
  const sq = c.d.squads.of(c.b.id);
  const slot = sq?.slots.get(c.b.id);
  if (slot && sq.plan !== "assault") return slot;
  const mem = c.b.mem;
  const a = Math.atan2(c.m.z - mem.z, c.m.x - mem.x) + ((c.b.id & 1) === 0 ? 1.3 : -1.3);
  return { x: mem.x + Math.cos(a) * 2.5, z: mem.z + Math.sin(a) * 2.5 };
}

function gotoFlank(c) {
  const s = flankSlot(c);
  c.d.steerTo(c.m, c.b.profile, s.x, s.z, c.o, 1);
  return RUNNING;
}

/** Засада: точка впереди по ходу цели (через 2 с), сбоку на 3 блока; ждать, пока цель не подойдёт на 4. */
function ambushPoint(c) {
  const bb = c.b.bb;
  const mem = c.b.mem;
  if (!bb.ambush || c.now > bb.ambush.until) {
    const px = mem.x + mem.vx * 40;
    const pz = mem.z + mem.vz * 40;
    const v = Math.hypot(mem.vx, mem.vz) || 1;
    const side = (c.b.id & 1) === 0 ? 1 : -1;
    bb.ambush = { x: px - (mem.vz / v) * 3 * side, z: pz + (mem.vx / v) * 3 * side, until: c.now + 160 };
  }
  return bb.ambush;
}

const ambushTree = sel(
  "засада",
  seq("цель рядом", cond("ближе 4?", (c) => c.f.dist < 4), engage),
  seq("на месте", cond("в точке засады?", (c) => Math.hypot(ambushPoint(c).x - c.m.x, ambushPoint(c).z - c.m.z) < 1.5), act("ждать", () => RUNNING)),
  act("в точку засады", (c) => {
    const p = ambushPoint(c);
    c.d.steerTo(c.m, c.b.profile, p.x, p.z, c.o, 1);
    return RUNNING;
  }),
);

/** Укрытие: точка без линии видимости от цели на дистанции [rMin, rMax] (ищется раз в 40 тиков). */
function holdCover(c, rMin = 9, rMax = 14) {
  const bb = c.b.bb;
  const mem = c.b.mem;
  if (!bb.cover || c.now > bb.cover.until || Math.hypot(bb.cover.tx - mem.x, bb.cover.tz - mem.z) > 3) {
    const p = c.d.findCover(c.m, mem.x, mem.y, mem.z, rMin, rMax);
    bb.cover = { x: p.x, z: p.z, tx: mem.x, tz: mem.z, until: c.now + 40 };
  }
  const p = bb.cover;
  if (Math.hypot(p.x - c.m.x, p.z - c.m.z) > 0.8) c.d.steerTo(c.m, c.b.profile, p.x, p.z, c.o, 1);
  return RUNNING;
}

/** Отход: вверх по полю расстояний от цели; дальше 14 блоков — в укрытие. */
function fallBack(c) {
  const mem = c.b.mem;
  if (c.f.dist > 14) return holdCover(c, 14, 20);
  c.d.steerAway(c.m, c.b.profile, mem.x, mem.z, c.o, 1);
  if (c.f.ranged && c.f.rangedOk) c.o.shoot = true;
  return RUNNING;
}

/** Финт ближнего боя: подойти на 3.5 и отойти на 6 (период 40 тиков), бить, если цель подставилась. */
function feint(c) {
  const mem = c.b.mem;
  const phase = ((c.now + c.b.offset * 7) % 40) < 20;
  if (c.f.inReach) return strike(c);
  if (c.f.meleeBlocked && !MOBS[c.m.kind].climber) return underPillar(c);
  if (phase && c.f.dist > 3.5) c.d.steerTo(c.m, c.b.profile, mem.x, mem.z, c.o, 1);
  else if (!phase && c.f.dist < 6) c.d.steerAway(c.m, c.b.profile, mem.x, mem.z, c.o, 1);
  return RUNNING;
}

// ---------------------------------------------------------------------------- контрмеры

/** Огневая позиция: кольцо [rMin, rMax] вокруг цели с линией видимости, угол участника отряда. */
function rangedFocus(c) {
  const bb = c.b.bb;
  const mem = c.b.mem;
  const spec = MOBS[c.m.kind];
  if (!spec.ranged && !spec.potion) return engageTick(c);
  const r = spec.ranged ?? spec.potion;
  const rMin = Math.min(8, r.range - 3);
  const rMax = Math.max(rMin + 2, r.range - 2);
  if (!bb.spot || c.now > bb.spot.until || Math.hypot(bb.spot.tx - mem.x, bb.spot.tz - mem.z) > 3) {
    const p = c.d.findFiringSpot(c.m, mem.x, mem.y, mem.z, rMin, rMax, c.b.id);
    bb.spot = p ? { x: p.x, z: p.z, tx: mem.x, tz: mem.z, until: c.now + 60 } : null;
  }
  if (bb.spot && Math.hypot(bb.spot.x - c.m.x, bb.spot.z - c.m.z) > 1) c.d.steerTo(c.m, c.b.profile, bb.spot.x, bb.spot.z, c.o, 1);
  else if (!bb.spot) return rangedEngage(c);
  c.o.shoot = true;
  return RUNNING;
}

/** Цель выше досягаемости? Ставить блоки под себя у её столба, потом бить. */
function tower(c) {
  const mem = c.b.mem;
  if (c.f.inReach) return strike(c);
  const g = c.d.grid;
  const tc = g.cellAt(mem.x, mem.z);
  const near = Math.max(Math.abs(c.m.x - (Math.floor(mem.x) + 0.5)), Math.abs(c.m.z - (Math.floor(mem.z) + 0.5))) <= 1.3;
  if (mem.y - c.m.y >= 1.5 && near && g.cellAt(c.m.x, c.m.z) !== tc) {
    c.o.ability = c.b.abilityBuf("tower", -1);
    return RUNNING; // бьёт, когда дотянется: strike() с предупреждением, а не удар между блоками
  }
  return approach(c, 1);
}

/** Ломать: верх столба цели (если в досягаемости, иначе сначала блок под себя) или стену постройки. */
function breach(c) {
  const mem = c.b.mem;
  if (c.f.inReach) return strike(c);
  const g = c.d.grid;
  const tc = g.cellAt(mem.x, mem.z);
  if (tc < 0) return approach(c, 1);
  if (mem.y >= 1.5 && g.breakable(tc) > 0) {
    const near = Math.max(Math.abs(c.m.x - (Math.floor(mem.x) + 0.5)), Math.abs(c.m.z - (Math.floor(mem.z) + 0.5))) <= 1.4;
    if (!near) return approach(c, 1);
    const level = g.h[tc] - 1;
    if (level > c.m.y + 2) c.o.ability = c.b.abilityBuf("tower", -1);
    else c.o.ability = c.b.abilityBuf("break", tc);
    return RUNNING; // ломает, не бьёт: удар — только через strike() с предупреждением
  }
  if (!c.f.pathless && !c.f.enclosed) return engageTick(c);
  const w = c.d.wallToBreach(c.b, c.m, tc);
  if (w < 0) return approach(c, 1);
  const wx = (w % g.w) + 0.5;
  const wz = Math.floor(w / g.w) + 0.5;
  if (Math.max(Math.abs(wx - c.m.x), Math.abs(wz - c.m.z)) <= 1.4) {
    c.o.ability = c.b.abilityBuf("break", w);
    return RUNNING;
  }
  c.d.steerTo(c.m, c.b.profile, wx, wz, c.o, 1);
  return RUNNING;
}

/** Мост: первая жидкая клетка на прямой к цели — засыпать, если рядом; иначе идти к ней. */
function bridge(c) {
  const mem = c.b.mem;
  if (c.f.inReach) return strike(c);
  const g = c.d.grid;
  const dx = mem.x - c.m.x;
  const dz = mem.z - c.m.z;
  const d = Math.hypot(dx, dz);
  let liquid = -1;
  for (let s = 0.5; s < d; s += 0.5) {
    const j = g.cellAt(c.m.x + (dx / d) * s, c.m.z + (dz / d) * s);
    if (j >= 0 && g.liquid[j]) {
      liquid = j;
      break;
    }
  }
  if (liquid < 0) return engageTick(c);
  const lx = (liquid % g.w) + 0.5;
  const lz = Math.floor(liquid / g.w) + 0.5;
  if (Math.max(Math.abs(lx - c.m.x), Math.abs(lz - c.m.z)) <= 1.5 && g.cellAt(c.m.x, c.m.z) !== liquid) {
    c.o.ability = c.b.abilityBuf("place", liquid);
    return RUNNING;
  }
  c.d.steerDirect(c.m, lx, lz, c.o, 1);
  return RUNNING;
}

/** Телепорт к цели (эндермен): свободная сухая клетка рядом с целью, потом бой. */
function teleport(c) {
  const mem = c.b.mem;
  if (c.f.inReach) return strike(c);
  if (c.m.teleportCd === 0 && (c.f.dist > 3 || c.f.pathless)) {
    const cell = c.d.cellNear(mem.x, mem.z, c.m.x, c.m.z);
    if (cell >= 0) {
      c.o.ability = c.b.abilityBuf("teleport", cell);
      return RUNNING;
    }
  }
  return engageTick(c);
}

/** Подрыв: к стене постройки (рядом с целью) или к подножию столба — и поджечь. */
function breachExplode(c) {
  const mem = c.b.mem;
  const g = c.d.grid;
  const tc = g.cellAt(mem.x, mem.z);
  let gx = mem.x;
  let gz = mem.z;
  let trigger = 2.2;
  if (c.f.enclosed && tc >= 0) {
    const w = c.d.wallToBreach(c.b, c.m, tc);
    if (w >= 0) {
      gx = (w % g.w) + 0.5;
      gz = Math.floor(w / g.w) + 0.5;
      trigger = 1.4;
    }
  } else if (mem.y >= 1.5) trigger = 1.6;
  const d = Math.hypot(gx - c.m.x, gz - c.m.z);
  if (d <= trigger || c.m.fuse > 0) {
    c.o.explode = true;
    return RUNNING;
  }
  c.d.steerTo(c.m, c.b.profile, gx, gz, c.o, 1);
  return RUNNING;
}

/** Зигзаг: подход с боковым отклонением ±50° со сменой каждые 8 тиков (сбивает упреждение стрелка). */
function zigzag(c) {
  if (c.f.inReach || c.f.dist < 2.5) return strike(c);
  if (!c.d.steerTo(c.m, c.b.profile, c.b.mem.x, c.b.mem.z, c.o, 1) || !c.o.dir) return RUNNING;
  const s = ((c.now + c.b.offset * 3) >> 3) & 1 ? 0.87 : -0.87;
  const cs = Math.cos(s);
  const sn = Math.sin(s);
  const x = c.o.dir.x * cs - c.o.dir.z * sn;
  const z = c.o.dir.x * sn + c.o.dir.z * cs;
  c.o.dir.x = x;
  c.o.dir.z = z;
  return RUNNING;
}

/** Окружение: место отряда на радиусе удара, удар из него. */
function surround(c) {
  if (c.f.inReach) return strike(c);
  const s = flankSlot(c);
  c.d.steerTo(c.m, c.b.profile, s.x, s.z, c.o, 1);
  return RUNNING;
}

/** Синхронный удар: сбор на кольце, по сигналу отряда — все вместе. */
function syncStrike(c) {
  const sq = c.d.squads.of(c.b.id);
  if (!sq || sq.plan !== "sync" || sq.sync.state === "go") return engageTick(c);
  const s = sq.slots.get(c.b.id);
  if (s && Math.hypot(s.x - c.m.x, s.z - c.m.z) > 1) c.d.steerTo(c.m, c.b.profile, s.x, s.z, c.o, 1);
  return RUNNING;
}

function engageTick(c) {
  return engage.tick(c);
}

const COUNTER_TREES = {
  ranged_focus: act("огневая позиция", rangedFocus),
  spider_climb: engage,
  creeper_breach: act("подрыв", (c) => (MOBS[c.m.kind].explosive ? breachExplode(c) : engageTick(c))),
  tower: act("башня", tower),
  breach_blocks: act("пролом", breach),
  potion: act("зелья", (c) => (MOBS[c.m.kind].potion ? rangedFocus(c) : engageTick(c))),
  siege: act("осада", (c) => holdCover(c, 10, 16)),
  teleport: act("телепорт", (c) => (MOBS[c.m.kind].teleporter ? teleport(c) : engageTick(c))),
  swim: engage,
  bridge: act("мост", bridge),
  fast_units: engage,
  zigzag: act("зигзаг", zigzag),
  surround: act("окружение", surround),
  axe_disable: engage,
  sync_strike: act("синхронный удар", syncStrike),
};

/** Уход в тень (задача Директора): к скрытой точке подальше от игрока, не оглядываясь; на месте — ждать. */
const BACKSTAGE = act("в тень", (c) => {
  const t = c.b.task;
  const d = Math.hypot(t.x - c.m.x, t.z - c.m.z);
  if (d > 1.2) c.d.steerTo(c.m, c.b.profile, t.x, t.z, c.o, 1);
  else if (!t.arrived) {
    t.arrived = true;
    t.arrivedAt = c.now;
  }
  return RUNNING;
});

/**
 * Ветка «ждать у выхода» (привычка игрока уходить в воду): моб видит цель в воде — не плывёт за ней (ходок в воде
 * вчетверо медленнее), а идёт по берегу туда, где она выплывет (по своей памяти: точка и скорость цели), и ждёт,
 * глядя на неё. Цель вышла на сушу — обычный бой с предупреждением.
 */
const EXIT_WAIT = act("ждать у выхода", (c) => {
  const bb = c.b.bb;
  const mem = c.b.mem;
  let e = bb.exit;
  if (!e || c.now >= e.until || Math.hypot(e.tx - mem.x, e.tz - mem.z) > 2) {
    const p = c.d.waterExit(mem.x, mem.z, mem.vx, mem.vz, c.m.x, c.m.z);
    e = bb.exit = { x: p?.x, z: p?.z, none: !p, tx: mem.x, tz: mem.z, until: c.now + 20 };
  }
  if (e.none) return engageTick(c);
  // заход ожидания — если прошлый тик ожидания был больше секунды назад
  c.d.noteExitWait?.(!(c.now - (bb.exitLast ?? -1e9) <= 20));
  bb.exitLast = c.now;
  if (Math.hypot(e.x - c.m.x, e.z - c.m.z) > 1.2) c.d.steerTo(c.m, c.b.profile, e.x, e.z, c.o, 1);
  lookAtMem(c);
  return RUNNING;
});

/** Засада (задача Директора): дойти до точки и ждать, глядя туда, откуда ждём игрока. */
const TASK_AMBUSH = act("засада Директора", (c) => {
  const t = c.b.task;
  const d = Math.hypot(t.x - c.m.x, t.z - c.m.z);
  if (d > 1.2) {
    c.d.steerTo(c.m, c.b.profile, t.x, t.z, c.o, 0.9);
    return RUNNING;
  }
  t.arrived = true;
  if (t.lookX != null) c.o.look = Math.atan2(t.lookZ - c.m.z, t.lookX - c.m.x);
  return RUNNING;
});

const TREES = {
  investigate: sel(
    "поиск",
    seq(
      "есть зацепка",
      cond("знает и далеко?", (c) => c.f.k > 0.3 && c.f.dist > 2),
      act("осторожно сблизиться", (c) => {
        lookAtMem(c);
        return approach(c, 0.8);
      }),
    ),
    act("искать", search),
  ),
  chase: engage,
  attack: engage,
  flank: sel("фланг", seq("вплотную", cond("в досягаемости?", (c) => c.f.inReach), act("бить", strike)), act("во фланг", gotoFlank)),
  ambush: ambushTree,
  retreat: act("отход", fallBack),
  call: seq("зов", act("позвать стаю", (c) => (c.d.call(c.b, c.now), SUCCESS)), engage),
  hold: sel("ждать", seq("стрелять с места", cond("стрелок видит?", (c) => c.f.rangedOk && !c.f.relief), act("стрелять", (c) => ((c.o.shoot = true), RUNNING))), act("в укрытие", (c) => holdCover(c))),
  counter: sw("контрмера", (c) => c.b.counter, COUNTER_TREES, engage),
  harass: sel("дразнить", seq("стрелок", cond("стрелок?", (c) => c.f.ranged), act("кайт и выстрел", rangedEngage)), act("финт", feint)),
};

// ---------------------------------------------------------------------------- мозг

export class MobBrain {
  /**
   * @param {object} mob моб мира
   * @param {object} o
   * @param {number} o.offset сдвиг такта решения (0..4)
   * @param {number} o.now тик появления
   */
  constructor(mob, { offset = 0, now = 0, seed = "" } = {}) {
    this.id = mob.id;
    this.kind = mob.kind;
    this.profile = profileOf(mob.kind);
    this.offset = offset;
    this.born = now;
    this.rng = new Rng(`brain:${seed}:${mob.id}`);
    this.mem = new SensoryMemory();
    // такты: чувства и решение — вразбивку по id (нагрузка ровная), частота — от дальности и тревоги
    this.lastSense = now;
    this.nextSense = now + (mob.id % 3);
    this.nextThink = now + offset;
    /** Охотник режима «Чужой»: задачи Директора, лимит наездов, открытые ветки. */
    this.hunter = false;
    this.task = null;
    this.maxRuns = 0;
    this.exhausted = false;
    this.branches = null;
    this.atk = { phase: "idle", since: -1e9, until: 0, runs: 0, lastRunAt: -1e9 };
    this.stats = { windups: 0, lunges: 0, senses: 0, thinks: 0 };
    this.action = "investigate";
    this.counter = null;
    this.tactic = null;
    this.bb = {};
    this.hurtTick = -1e9;
    this.callReadyAt = now;
    this.lastHeard = -1e9;
    this.wasBlocked = false;
    this.counts = new Uint32Array(BRAIN_ACTIONS.length);
    this.order = { dir: null, speedMul: 0, attack: false, shoot: false, explode: false, ability: null, look: null, telegraph: false, lunge: false };
    this.dirBuf = { x: 0, z: 0 };
    this.ability = { type: "", cell: -1 };
    this.f = {
      k: 0,
      dist: 99,
      lead: 0,
      meleeOk: false,
      meleeBlocked: false,
      pathless: false,
      enclosed: false,
      inReach: false,
      ranged: false,
      rangedOk: false,
      blastOk: false,
      allies: 0,
      unaware: 0,
      relief: false,
      stationary: 1,
      wounded: 0,
      hurtRecent: false,
      freshSight: false,
      callReady: true,
      holdReason: 0,
      squadKnows: false,
      harassFit: 0,
      shieldy: false,
      inFront: false,
    };
    this.ctx = { b: this, m: mob, d: null, now: 0, f: this.f, o: this.order, p: NEUTRAL_PERSONA, trace: null };
    this.reasoner = new UtilityReasoner(ACTIONS, { inertia: 0.1 });
  }

  abilityBuf(type, cell) {
    this.ability.type = type;
    this.ability.cell = cell;
    return this.ability;
  }

  /** Длина предупреждения перед ударом: 10–20 тиков, агрессивнее (риск личности, агрессия профиля) — короче. */
  windupTicks(persona) {
    const aggr = Math.min(1, Math.max(0, 0.5 * (persona?.risk ?? 0.45) + 0.5 * (this.aggression ?? 0.5)));
    return Math.round(STRIKE.windupMax - (STRIKE.windupMax - STRIKE.windupMin) * aggr);
  }

  /** Признаки для соображений Utility AI (раз в такт решения). */
  features(d, mob, now, persona) {
    const f = this.f;
    const mem = this.mem;
    const spec = MOBS[mob.kind];
    const k0 = mem.confidence(now);
    f.k = Math.pow(k0, 1.5 - persona.focus);
    const dx = mem.x - mob.x;
    const dz = mem.z - mob.z;
    f.dist = mem.tick > -1e8 ? Math.hypot(dx, dz) : 99;
    f.lead = d.hasLead() || mem.tick > -1e8 ? 1 : 0.5;
    f.ranged = !!(spec.ranged || spec.potion);
    const blocked = !!spec.melee && !spec.climber && mem.y - mob.y >= spec.height - 0.1;
    f.meleeBlocked = blocked;
    f.pathless = d.pathless(this, mob, mem);
    f.enclosed = d.enclosedTarget();
    f.meleeOk = !!spec.melee && !blocked && (!f.pathless || spec.climber || spec.teleporter) || !!spec.explosive;
    const reach = spec.melee ? meleeReach(mob.kind) : 0;
    f.inReach = !!spec.melee && !blocked && mem.confirmed(now) && Math.abs(dx) < reach + 0.2 && Math.abs(dz) < reach + 0.2;
    const r = spec.ranged ?? spec.potion;
    f.rangedOk = f.ranged && mem.seen && f.dist <= r.range;
    f.blastOk = !!spec.explosive && f.dist < 3;
    const sq = d.squads.of(this.id);
    f.allies = sq ? sq.members.size - 1 : 0;
    f.squadKnows = !!sq && sq.intel.known(now);
    f.unaware = sq && sq.members.size > 1 ? d.unawareShare(sq, now, this.id) : 0;
    f.relief = d.phase() === "relief";
    f.stationary = 1 - clamp01(Math.hypot(mem.vx, mem.vz) / 0.15);
    f.wounded = clamp01((persona.retreatHp - mob.hp / mob.maxHp) / persona.retreatHp);
    f.hurtRecent = now - this.hurtTick < 40;
    f.freshSight = now - mem.lastSeenTick <= 20;
    f.callReady = now >= this.callReadyAt;
    f.shieldy = d.activeTactic() === "shield";
    if (mem.tick > -1e8) {
      const fx = Math.cos(mem.facing);
      const fz = Math.sin(mem.facing);
      f.inFront = fx * (mob.x - mem.x) + fz * (mob.z - mem.z) > 0;
    }
    let hold = 0.05;
    if (f.relief) hold = 0.9;
    if (blocked && !this.counter && !spec.climber) hold = Math.max(hold, 0.6 * (1 - 0.5 * persona.risk));
    if (sq?.staging() && this.counter === "sync_strike") hold = Math.max(hold, 0.2);
    f.holdReason = hold;
    if (f.ranged) {
      const keep = spec.ranged ? spec.ranged.keepAway : 4;
      f.harassFit = f.dist >= keep - 2 && f.dist <= r.range + 4 ? 1 : 0.4;
    } else f.harassFit = blocked ? 0.5 : 0.15 + 0.2 * persona.risk;
    return f;
  }

  /** Выбор действия Utility AI (раз в 5 тиков). */
  think(d, mob, now, persona) {
    this.features(d, mob, now, persona);
    const ctx = this.ctx;
    ctx.d = d;
    ctx.now = now;
    ctx.m = mob;
    ctx.p = persona;
    const w = persona.weights;
    let weights = w;
    const walled = this.branches?.has("flank_walls") && (this.f.enclosed || this.f.pathless || this.f.meleeBlocked);
    if (persona.grudge > 0 || walled) {
      weights = this.gw ??= {};
      for (const a of BRAIN_ACTIONS) weights[a] = w[a];
      weights.attack *= 1 + 0.3 * persona.grudge;
      weights.chase *= 1 + 0.3 * persona.grudge;
      // ветка «обходить стены с фланга»: игрок отгородился блоками — заход сбоку
      if (walled) weights.flank *= 1.6;
    }
    const next = this.reasoner.choose(ctx, weights, this.action, this.rng, BRAIN.choiceMargin);
    this.stats.thinks++;
    if (next !== this.action) {
      this.action = next;
      this.bb.search = null;
    }
    this.counts[ACTION_INDEX[next]]++;
    return next;
  }

  /**
   * Ждать у выхода из воды вместо погони вплавь: ветка wait_exit открыта, моб — ходок ближнего боя вне испытания
   * контрмеры, цель подтверждена и (по памяти) в воде.
   */
  waitsExit(d, spec, now) {
    if (!this.branches?.has("wait_exit") || !spec.melee || spec.swimmer || this.counter || !this.mem.confirmed(now)) return false;
    const j = d.grid.cellAt(this.mem.x, this.mem.z);
    return j >= 0 && d.grid.liquid[j] === WATER;
  }

  /** Тик действия: дерево поведения заполняет приказ. */
  act(d, mob, now) {
    const o = this.order;
    o.dir = null;
    o.speedMul = 0;
    o.attack = false;
    o.shoot = false;
    o.explode = false;
    o.ability = null;
    o.look = null;
    o.telegraph = false;
    o.lunge = false;
    const ctx = this.ctx;
    ctx.d = d;
    ctx.now = now;
    ctx.m = mob;
    // признаки дистанции и досягаемости обновляются каждый тик: бой не ждёт такта решения
    const mem = this.mem;
    const spec = MOBS[mob.kind];
    const dx = mem.x - mob.x;
    const dz = mem.z - mob.z;
    this.f.dist = mem.tick > -1e8 ? Math.hypot(dx, dz) : 99;
    const blocked = !!spec.melee && !spec.climber && mem.y - mob.y >= spec.height - 0.1;
    this.f.meleeBlocked = blocked;
    const reach = spec.melee ? meleeReach(mob.kind) : 0;
    // в предупреждении или рывке дистанция удара шире: цель могла отступить на шаг
    const slack = this.atk.phase === "windup" || this.atk.phase === "lunge" ? 1.2 : 0.2;
    this.f.inReach = !!spec.melee && !blocked && mem.confirmed(now) && Math.abs(dx) < reach + slack && Math.abs(dz) < reach + slack;
    if (this.f.ranged) this.f.rangedOk = mem.seen && this.f.dist <= (spec.ranged ?? spec.potion).range;
    const task = this.task;
    if (task && task.type === "backstage") BACKSTAGE.tick(ctx);
    else if (task && task.type === "ambush" && !mem.confirmed(now)) TASK_AMBUSH.tick(ctx);
    else if (this.waitsExit(d, spec, now)) EXIT_WAIT.tick(ctx);
    else TREES[this.action].tick(ctx);
    if (this.atk.phase !== "idle" && !o.telegraph && !o.lunge && this.atk.phase !== "recover") this.atk.phase = "idle"; // бой прерван
    if (this.f.relief) {
      o.attack = false;
      o.shoot = false;
      o.lunge = false;
      if (!mob.ignited) o.explode = false;
    }
    return o;
  }
}
