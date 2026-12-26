/**
 * Поиск игрока по точкам интереса (Система B, M16): так ищет Чужой — вокруг последней зацепки, в неидеальном
 * порядке, иногда возвращаясь назад, и с каждым кругом всё ближе.
 *
 * Зацепка — своя память (видел, слышал, почувствовал) или район от Директора: подсказка «прочесать район» с разбросом
 * 16–24 блока, никогда не точка; без них — жар карты памяти. Круг поиска: из 28 случайных клеток в радиусе выбираются
 * 5 точек интереса — укрытия (стены вокруг, тьма), «горячие» клетки, середина круга; опасные клетки (где гибли мобы)
 * и места «куда не заглядывают» (зоны без взгляда) исключены. Порядок — ближайшая следующая, но соседние точки
 * с вероятностью 0.3 меняются местами, а с вероятностью 0.2 моб возвращается к уже осмотренной точке (сомнение).
 * На точке моб стоит 0.6–1.5 с и осматривается (поворот головы ±80°): конус зрения идёт за взглядом. Круг пройден —
 * радиус × 0.7 (не меньше 4 блоков), новый круг; после 4 кругов поиск начинается заново от новой зацепки или района.
 * Точка, до которой моб не дошёл за 6 с (застрял, нет пути), пропускается — ветка на случай ошибок навигации.
 * Мелькнуло снова на том же месте — моб сразу идёт проверить, но не дважды подряд: между проверками — хотя бы одна
 * точка плана (returnToClue); мелькнуло в другом — новый план.
 * Широкий моб (паук), упёршийся в проём рядом с точкой (arriveRadius), через 1 с без продвижения считается дошедшим.
 *
 * Ветка «проверять укрытия» (открывается привычкой игрока прятаться): места, где игрок уже прятался (эпизоды
 * привычки hide_spot, habits.js) и которые лежат в круге, осматриваются первыми — каждое раз за поиск; укрытия среди
 * случайных клеток весят в 2.4 раза больше, замкнутые места (стены в 6 блоках по большинству направлений) — ещё
 * выше, и укрытия обходятся раньше остальных точек; осмотр укрытия вдвое дольше. Порядок по-прежнему неидеальный.
 */
import { RUNNING } from "./bt.js";
import { SENSE } from "./memory.js";
import { MOBS } from "./mobs.js";

/**
 * Ближе этого широкому мобу к точке может быть не подойти: reach плюс половина ширины сверх обычной (0.6). Паук (1.4)
 * в дверной проём шириной в блок не пролезает, и его центр останавливается дальше от места в хижине, чем у зомби:
 * вживую паук упирался в 1.66 блока от места пряток и не «доходил» до него никогда. Радиус паука — 2.0; упёрся в нём
 * (blockedTicks без продвижения) — дошёл, насколько пускает тело. Пока идёт, дошёл — как все, ближе reach.
 */
export function arriveRadius(kind) {
  return SEARCH.reach + Math.max(0, (MOBS[kind]?.width ?? 0.6) - 0.6) / 2;
}

export const SEARCH = Object.freeze({
  pois: 5,
  candidates: 28,
  shrink: 0.7,
  minRadius: 4,
  maxRounds: 4,
  swapChance: 0.3,
  backtrackChance: 0.2,
  dwell: [12, 30],
  reach: 1.6,
  /** Застрял: столько тиков ни на progress блоков ближе к точке — следующая. Дальняя точка, к которой моб идёт, не
   * пропускается (живой моб на Paper идёт медленнее модели), но больше poiMaxTicks на одну точку — пропуск. */
  stuckTicks: 120,
  progress: 0.5,
  /** Широкий моб упёрся (столько тиков ни на progress ближе) в радиусе arriveRadius — дошёл, а не застрял. */
  blockedTicks: 20,
  poiMaxTicks: 600,
  /** Своя зацепка сдвинулась дальше moved блоков — новый план; там же, но свежее на stale тиков — вернуться к ней. */
  moved: 3,
  stale: 40,
});

/** Радиус первого круга по уверенности зацепки: уверен — рядом (4), слышал краем уха — шире (до 14). */
export function radiusFor(k) {
  return 4 + 10 * (1 - Math.max(0, Math.min(1, k)));
}

/** Насколько клетка — укрытие: стены и столбы вокруг (8 соседей) и темнота. 0..1. */
export function hideScore(g, j) {
  const cx = j % g.w;
  const cz = (j - cx) / g.w;
  let walls = 0;
  for (let oz = -1; oz <= 1; oz++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (!ox && !oz) continue;
      if (!g.inside(cx + ox, cz + oz) || g.h[g.idx(cx + ox, cz + oz)] >= 2) walls++;
    }
  }
  return 0.65 * (walls / 8) + 0.35 * ((15 - g.light[j]) / 15);
}

const DIRS8 = Object.freeze([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]);

/**
 * Насколько клетка внутри замкнутого места (хижина, пещера, двор): доля из 8 направлений, где в пределах 6 блоков
 * стена или край карты. Клетка у наружной стены — около 3/8, в хижине — 7/8 и больше. 0..1.
 */
export function enclosure(g, j) {
  const cx = j % g.w;
  const cz = (j - cx) / g.w;
  let n = 0;
  for (const [dx, dz] of DIRS8) {
    for (let k = 1; k <= 6; k++) {
      const x = cx + dx * k;
      const z = cz + dz * k;
      if (!g.inside(x, z) || g.h[g.idx(x, z)] >= 2) {
        n++;
        break;
      }
    }
  }
  return n / 8;
}

/** Новый план вокруг (x, z) радиуса r. */
export function newPlan(c, x, z, r, source, clueTick) {
  const p = { cx: x, cz: z, r, source, clueTick, round: 0, pois: [], i: 0, dwellFrom: 0, dwellUntil: 0, scanBase: 0, poiSince: c.now, poiFrom: c.now, poiBest: Infinity, done: false, lastKind: null, backtracks: 0, spotsDone: [] };
  // по свежей своей зацепке сначала — сама точка: вдруг он ещё там
  if (source === "memory") p.pois.push({ x, z, kind: "clue" });
  planRound(c, p, p.pois.length > 0);
  return p;
}

/** Круг поиска: выбрать точки интереса и порядок обхода. */
export function planRound(c, p, append = false) {
  const d = c.d;
  const g = d.grid;
  const rng = c.b.rng;
  const hideW = c.b.branches?.has("check_hideouts") ? 2.4 : 1;
  // ветка «проверять укрытия»: места, где игрок уже прятался, если они в круге, — первыми (раз за поиск)
  const known = [];
  if (hideW > 1) {
    for (const s of d.hideSpots?.() ?? []) {
      if (Math.hypot(s.x - p.cx, s.z - p.cz) > p.r + 2) continue;
      const j = g.cellAt(s.x, s.z);
      if (!d.standable(j) || p.spotsDone.includes(j)) continue;
      const px = (j % g.w) + 0.5;
      const pz = Math.floor(j / g.w) + 0.5;
      if (d.noLook(px, pz)) continue;
      p.spotsDone.push(j);
      known.push({ j, x: px, z: pz, kind: "hideout", known: true });
    }
    if (known.length) d.noteSpots?.("planned", known.length);
  }
  const cand = [];
  for (let k = 0; k < SEARCH.candidates; k++) {
    const a = rng.range(0, 2 * Math.PI);
    const rr = p.r * Math.sqrt(rng.float());
    const x = p.cx + Math.cos(a) * rr;
    const z = p.cz + Math.sin(a) * rr;
    const j = g.cellAt(x, z);
    if (!d.standable(j)) continue;
    const px = (j % g.w) + 0.5;
    const pz = Math.floor(j / g.w) + 0.5;
    if (d.noLook(px, pz)) continue;
    if (cand.some((q) => q.j === j) || known.some((q) => q.j === j)) continue;
    const hide = hideScore(g, j);
    const heat = Math.min(1, d.map.heatAt(px, pz));
    const danger = Math.min(1, d.map.dangerAt(px, pz));
    const mid = 1 - Math.abs(rr / Math.max(1, p.r) - 0.5);
    // с веткой — ещё и замкнутость: внутрь хижины, а не к её наружной стене
    const encl = hideW > 1 ? enclosure(g, j) : 0;
    const score = hideW * hide + 1.2 * encl + 0.6 * heat + 0.3 * mid - 0.8 * danger + rng.range(0, 0.35);
    cand.push({ j, x: px, z: pz, score, kind: hide > 0.45 || encl >= 0.75 ? "hideout" : "spot" });
  }
  cand.sort((a, b) => b.score - a.score);
  const picked = cand.slice(0, Math.max(2, SEARCH.pois - known.length));
  // порядок: с веткой — известные места, потом укрытия, потом остальное; внутри — ближайшая следующая от моба...
  const groups = hideW > 1 ? [known, picked.filter((q) => q.kind === "hideout"), picked.filter((q) => q.kind !== "hideout")] : [picked];
  const order = [];
  let fx = c.m.x;
  let fz = c.m.z;
  for (const group of groups) {
    while (group.length) {
      let bi = 0;
      let bd = Infinity;
      for (let i = 0; i < group.length; i++) {
        const dd = Math.hypot(group[i].x - fx, group[i].z - fz);
        if (dd < bd) {
          bd = dd;
          bi = i;
        }
      }
      const q = group.splice(bi, 1)[0];
      order.push(q.known ? { x: q.x, z: q.z, kind: q.kind, known: true } : { x: q.x, z: q.z, kind: q.kind });
      fx = q.x;
      fz = q.z;
    }
  }
  // ...но неидеально: соседние меняются местами, иногда возврат к осмотренной
  for (let i = 0; i + 1 < order.length; i++) {
    if (rng.chance(SEARCH.swapChance)) {
      const t = order[i];
      order[i] = order[i + 1];
      order[i + 1] = t;
      i++;
    }
  }
  if (order.length >= 3 && rng.chance(SEARCH.backtrackChance)) {
    const back = rng.int(0, order.length - 2);
    order.splice(back + 2, 0, { x: order[back].x, z: order[back].z, kind: "backtrack" });
    p.backtracks++;
  }
  if (append) p.pois.push(...order);
  else {
    p.pois = order;
    p.i = 0;
  }
  nextPoi(p, c.now);
}

/** Новая текущая точка плана: отсчёт застревания — с нуля. */
function nextPoi(p, now) {
  p.poiSince = now;
  p.poiFrom = now;
  p.poiBest = Infinity;
}

/** Шаг поиска мозга (лист дерева поведения). */
export function searchStep(c) {
  const b = c.b;
  const mem = b.mem;
  const now = c.now;
  let p = b.bb.plan;
  const k = mem.confidence(now);
  if (k >= SENSE.knownMin && mem.tick > (p?.clueTick ?? -1e9)) {
    if (!p || p.source !== "memory" || p.done || Math.hypot(mem.x - p.cx, mem.z - p.cz) > SEARCH.moved) {
      p = b.bb.plan = newPlan(c, mem.x, mem.z, radiusFor(k), "memory", mem.tick);
      b.stats.searchPlans = (b.stats.searchPlans ?? 0) + 1;
    } else if (mem.tick - p.clueTick > SEARCH.stale) {
      p.clueTick = mem.tick;
      returnToClue(c, p);
    }
  } else if (!p || p.done) {
    const area = c.d.searchArea(b);
    if (area) p = b.bb.plan = newPlan(c, area.x, area.z, area.r, area.source ?? "hint", now);
    else {
      const lead = c.d.leadPoint(b);
      p = b.bb.plan = newPlan(c, lead.x, lead.z, 8, "lead", now);
    }
    b.stats.searchPlans = (b.stats.searchPlans ?? 0) + 1;
  }
  return followPlan(c, p);
}

/**
 * Мелькнуло там же, где в прошлый раз: моб бросает текущую точку и идёт проверить, а потом возвращается к плану. Только
 * что оттуда — сначала текущая точка. Без этого игрок, которого моб видит краем глаза с одного места каждый тик, не
 * пускал бы его дальше зацепки: новый план каждый раз разворачивал моба на полпути, и до места из памяти он не доходил
 * (вживую — 112 планов за 100 с).
 */
function returnToClue(c, p) {
  if (p.pois[p.i]?.kind === "clue" || p.pois[p.i + 1]?.kind === "clue") return;
  const b = c.b;
  const clue = { x: b.mem.x, z: b.mem.z, kind: "clue" };
  b.stats.searchReturns = (b.stats.searchReturns ?? 0) + 1;
  if (p.lastKind === "clue") {
    p.pois.splice(p.i + 1, 0, clue);
    return;
  }
  if (p.dwellUntil) leavePoi(p, c.now); // на этой точке он уже стоит — осмотрена
  p.pois.splice(p.i, 0, clue);
  nextPoi(p, c.now);
}

/** Точка осмотрена или пропущена — следующая. */
function leavePoi(p, now) {
  p.dwellUntil = 0;
  p.lastKind = p.pois[p.i]?.kind ?? null;
  p.i++;
  nextPoi(p, now);
}

function followPlan(c, p) {
  const b = c.b;
  const now = c.now;
  if (p.dwellUntil > now) {
    // осмотр на точке: голова по дуге ±80° вокруг направления на центр поиска
    const t = (now - p.dwellFrom) / Math.max(1, p.dwellUntil - p.dwellFrom);
    c.o.look = p.scanBase + Math.sin(t * Math.PI * 2) * 1.4;
    return RUNNING;
  }
  if (p.dwellUntil) leavePoi(p, now);
  if (p.i >= p.pois.length) {
    if (p.round + 1 >= SEARCH.maxRounds) {
      p.done = true;
      c.o.look = (c.m.facing ?? 0) + 0.08; // постоять, медленно поворачивая голову
      return RUNNING;
    }
    p.round++;
    p.r = Math.max(SEARCH.minRadius, p.r * SEARCH.shrink);
    planRound(c, p);
    if (!p.pois.length) {
      p.done = true;
      return RUNNING;
    }
  }
  const poi = p.pois[p.i];
  const d = Math.hypot(poi.x - c.m.x, poi.z - c.m.z);
  const blocked = d <= arriveRadius(c.m.kind) && now - p.poiSince > SEARCH.blockedTicks;
  if (d <= SEARCH.reach || blocked) {
    if (poi.known) c.d.noteSpots?.("visited", 1); // дошёл до места, где игрок уже прятался
    const [lo, hi] = SEARCH.dwell;
    const long = b.branches?.has("check_hideouts") && poi.kind === "hideout" ? 2 : 1;
    p.dwellFrom = now;
    p.dwellUntil = now + b.rng.int(lo, hi) * long;
    p.scanBase = Math.atan2(p.cz - c.m.z, p.cx - c.m.x);
    if (Math.hypot(p.cz - c.m.z, p.cx - c.m.x) < 1) p.scanBase = b.rng.range(-Math.PI, Math.PI);
    return RUNNING;
  }
  if (d < p.poiBest - SEARCH.progress) {
    p.poiBest = d;
    p.poiSince = now;
  }
  if (now - p.poiSince > SEARCH.stuckTicks || now - p.poiFrom > SEARCH.poiMaxTicks) {
    leavePoi(p, now);
    b.stats.searchSkips = (b.stats.searchSkips ?? 0) + 1;
    return RUNNING;
  }
  c.d.steerTo(c.m, b.profile, poi.x, poi.z, c.o, p.source === "memory" ? 0.85 : 0.7);
  return RUNNING;
}
