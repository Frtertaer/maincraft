// Ветки поведения от привычек игрока (раунд 1 критика): «проверять укрытия» и «ждать у выхода» должны менять поиск и
// погоню так, чтобы это было видно. Здесь — механика по частям: память мест, где игрок прятался (только после
// эпизода — иначе Директор выдал бы мобам точку игрока), порядок точек поиска, замкнутость клеток, выход из воды,
// погоня за пловцом. Эффект в цифрах — бенчмарк scripts/bench/director-alien-sim.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AIDirector } from "../src/director.js";
import { MOBS } from "../src/mobs.js";
import { MobBrain } from "../src/brain.js";
import { newPlan, planRound, enclosure, hideScore, searchStep, arriveRadius, SEARCH } from "../src/search.js";
import { HabitTracker, HABIT } from "../src/habits.js";
import { DEFAULT_PROFILE } from "../src/profile.js";
import { SensoryMemory, MemoryMap } from "../src/memory.js";
import { Grid, WATER } from "../src/grid.js";
import { HunterSession } from "../sim/hunter.js";
import { visibleMobs } from "../sim/bot.js";
import { Rng } from "../../core/src/rng.js";

/** Хижина 7×7 со стенами высотой 3 и дверью в восточной стене (как арена hut симулятора). */
function hutGrid() {
  const g = new Grid(64, 64);
  const x0 = 29;
  const z0 = 29;
  for (let k = 0; k < 7; k++) for (const [x, z] of [[x0 + k, z0], [x0 + k, z0 + 6], [x0, z0 + k], [x0 + 6, z0 + k]]) g.setStructure(x, z, 3);
  g.setStructure(x0 + 6, z0 + 3, 0);
  return g;
}

/** Мини-Директор для поиска: карта, память жара, зоны без взгляда, места пряток. */
function searchRig({ g = new Grid(64, 64), area = { x: 32, z: 32, r: 12, source: "hint" }, seed = "branch", branches = null, spots = [], pace = 0.5 } = {}) {
  const d = {
    grid: g,
    map: new MemoryMap(g.w, g.d),
    standable: (j) => j >= 0 && g.h[j] === 0 && !g.liquid[j],
    noLook: () => false,
    hideSpots: () => spots,
    noted: { planned: 0, visited: 0 },
    noteSpots(kind, n) {
      this.noted[kind] += n;
    },
    searchArea: () => area,
    leadPoint: () => ({ x: area.x, z: area.z }),
    steerTo: (m, _p, x, z, o, speed) => {
      const L = Math.hypot(x - m.x, z - m.z);
      if (L > 1e-9) o.dir = { x: (x - m.x) / L, z: (z - m.z) / L };
      o.speedMul = speed;
    },
  };
  const b = { mem: new SensoryMemory(), bb: {}, rng: new Rng(seed), branches, stats: {} };
  const m = { x: 10.5, z: 10.5, facing: 0 };
  const c = { d, b, m, now: 0, o: { dir: null, speedMul: 0, look: null } };
  c.step = () => {
    c.now++;
    c.o.dir = null;
    c.o.look = null;
    searchStep(c);
    if (c.o.dir) {
      m.x += c.o.dir.x * pace * c.o.speedMul;
      m.z += c.o.dir.z * pace * c.o.speedMul;
    }
  };
  return c;
}

test("Места пряток: запоминаются, когда эпизод кончился (нашли или ушёл), переходят в сохранение, не больше 6", () => {
  const h = new HabitTracker();
  let t = 0;
  // прячется в (10, 10): эпизод засчитан, но пока игрок там, места в памяти нет
  for (let k = 0; k <= HABIT.hideSec; k++) h.observe(++t, { player: { x: 10, z: 10 }, sinceConfirmed: 5, searching: true });
  assert.equal(h.counts.hide_spot, 1);
  assert.deepEqual(h.spots, [], "игрок ещё в укрытии — мобам о нём не известно");
  assert.deepEqual(h.toJSON().spots, [{ x: 10, z: 10 }], "сессия кончилась бы сейчас — место ушло бы в следующую");
  h.observe(++t, { player: { x: 10, z: 10 }, sinceConfirmed: 0 }); // нашли
  assert.deepEqual(h.spots, [{ x: 10, z: 10 }]);
  // второе укрытие закрывается уходом: игрок отошёл дальше 3 блоков, пока его искали
  for (let k = 0; k <= HABIT.hideSec; k++) h.observe(++t, { player: { x: 40, z: 10 }, sinceConfirmed: 5, searching: true });
  assert.equal(h.spots.length, 1);
  h.observe(++t, { player: { x: 50, z: 10 }, sinceConfirmed: 6, searching: true });
  assert.deepEqual(h.spots.at(-1), { x: 40, z: 10 });
  // эпизод без засчёта (меньше 10 с) места не оставляет
  for (let k = 0; k < 4; k++) h.observe(++t, { player: { x: 50, z: 10 }, sinceConfirmed: 7, searching: true });
  h.observe(t + 1, { player: { x: 50, z: 10 }, sinceConfirmed: 0 });
  assert.equal(h.spots.length, 2);
  // то же место освежается, старые забываются
  h.rememberSpot(11, 11);
  assert.equal(h.spots.length, 2);
  assert.deepEqual(h.spots.at(-1), { x: 11, z: 11 });
  for (let k = 0; k < 8; k++) h.rememberSpot(100 + k * 10, 5);
  assert.equal(h.spots.length, HABIT.spotsMax);
  assert.deepEqual(h.spots.at(-1), { x: 170, z: 5 });
  // сохранение: места переходят, мусор отбрасывается
  const j = h.toJSON();
  const back = HabitTracker.fromJSON({ ...j, spots: [...j.spots, { x: "a", z: 1 }, { x: NaN, z: 2 }, null] });
  assert.deepEqual(back.spots, j.spots.slice(-HABIT.spotsMax));
  assert.deepEqual(HabitTracker.fromJSON({ counts: {} }).spots, []);
});

test("Поиск с веткой «проверять укрытия»: известные места в круге — первыми и по разу; без ветки они не используются", () => {
  const spots = [{ x: 40.5, z: 30.5 }, { x: 60.5, z: 60.5 }];
  const at = (q, x, z) => Math.hypot(q.x - x, q.z - z) < 0.1;
  let firstOn = 0;
  let firstOff = 0;
  let farOn = 0;
  let repeat = 0;
  const N = 40;
  for (let k = 0; k < N; k++) {
    for (const on of [true, false]) {
      const c = searchRig({ seed: `spots-${k}`, branches: on ? new Set(["check_hideouts"]) : null, spots });
      const p = newPlan(c, 32, 32, 12, "hint", 0);
      const hit = p.pois.slice(0, 2).some((q) => at(q, 40.5, 30.5));
      if (!on) {
        firstOff += hit ? 1 : 0;
        continue;
      }
      firstOn += hit ? 1 : 0;
      if (p.pois.some((q) => at(q, 60.5, 60.5))) farOn++;
      // следующий круг того же поиска: место уже осмотрено — первым его больше не ставят
      p.round++;
      planRound(c, p);
      if (p.pois.slice(0, 2).some((q) => at(q, 40.5, 30.5))) repeat++;
    }
  }
  assert.equal(firstOn, N, "с веткой место из памяти — среди первых двух точек всегда (порядок неидеальный: соседние меняются местами)");
  assert.ok(firstOff <= N * 0.1, `без ветки — только случайно: ${firstOff}`);
  assert.equal(farOn, 0, "место вне круга (r + 2) не осматривается");
  assert.ok(repeat <= N * 0.1, `известное место — раз за поиск: повторно первым ${repeat}`);
  // счёт для отчётов и живой проверки: место в плане; моб дошёл до него
  const on = searchRig({ seed: "spots-walk", branches: new Set(["check_hideouts"]), spots });
  const off = searchRig({ seed: "spots-walk", branches: null, spots });
  for (let t = 0; t < 400; t++) {
    on.step();
    off.step();
  }
  assert.ok(on.d.noted.planned >= 1 && on.d.noted.visited >= 1, `с веткой: ${JSON.stringify(on.d.noted)}`);
  assert.deepEqual(off.d.noted, { planned: 0, visited: 0 }, "без ветки места из памяти не планируются");
});

test("Поиск: игрок мелькает на одном месте — моб сразу идёт проверить, но не дважды подряд; в другом — новый план", () => {
  // Невидимый игрок у хижины: зрение без подтверждения освежает зацепку в одной точке каждый тик. Шаг 0.12 блока
  // за тик — как у живого зомби в поиске: до места из памяти от зацепки ~7.5 блока, дольше SEARCH.stale
  const spots = [{ x: 40.5, z: 30.5 }];
  const glimpse = (c, tick, x = 34) => Object.assign(c.b.mem, { level: 0.2, tick, tau: 40, x, z: 34, source: "sight" });
  for (let k = 0; k < 20; k++) {
    const c = searchRig({ seed: `glimpse-${k}`, branches: new Set(["check_hideouts"]), spots, pace: 0.12 });
    const path = []; // точки, к которым моб шёл, подряд без повторов
    for (let t = 0; t < 1200; t++) {
      glimpse(c, c.now + 1);
      c.step();
      const poi = c.b.bb.plan.pois[c.b.bb.plan.i];
      if (poi && poi !== path.at(-1)) path.push(poi);
    }
    assert.equal(c.d.noted.visited, 1, `сид ${k}: место из памяти осмотрено, раз за поиск`);
    assert.equal(c.b.stats.searchPlans, 1, `сид ${k}: план один`);
    const clues = path.filter((q) => q.kind === "clue").length;
    assert.ok(clues >= 4 && path.length - clues >= 4, `сид ${k}: ходит и к зацепке (${clues}), и к другим точкам (${path.length - clues})`);
    assert.ok(path.every((q, i) => i === 0 || q.kind !== "clue" || path[i - 1].kind !== "clue"), `сид ${k}: к зацепке — через другую точку`);
  }
  // проблеск один раз, когда моб уже уходит дальше: сразу к зацепке, а не к точке, до которой ещё идти
  for (let k = 0; k < 20; k++) {
    const c = searchRig({ seed: `glimpse-once-${k}`, branches: null, spots: [], pace: 0.12 });
    glimpse(c, 1);
    c.step();
    const plan = c.b.bb.plan;
    const at = () => plan.pois[plan.i];
    while (plan.i < 2 || plan.dwellUntil) c.step(); // зацепка и ещё одна точка осмотрены, моб идёт к третьей
    const next = at();
    glimpse(c, c.now + 1);
    c.step();
    assert.equal(c.b.bb.plan, plan, `сид ${k}: план тот же`);
    assert.equal(at().kind, "clue", `сид ${k}: к зацепке — сразу`);
    assert.ok(c.o.dir || plan.dwellUntil, `сид ${k}: уже идёт туда или уже там`);
    while (at()?.kind === "clue") c.step();
    assert.equal(at(), next, `сид ${k}: потом — к точке, от которой его отвлекли`);
  }
  const c = searchRig({ seed: "glimpse-moved", branches: new Set(["check_hideouts"]), spots, pace: 0.12 });
  glimpse(c, 1);
  c.step();
  const plan = c.b.bb.plan;
  glimpse(c, 2, 34 + SEARCH.moved + 1);
  c.step();
  assert.notEqual(c.b.bb.plan, plan, "мелькнул дальше SEARCH.moved — план новый");
});

test("Поиск: точку пропускает застрявший (нет продвижения stuckTicks), а не медленный; на одну точку — не дольше poiMaxTicks", () => {
  // одна точка плана в (x, 10.5), моб идёт к ней со своей скоростью v блоков за тик
  const run = (v, x, ticks = 800) => {
    const c = searchRig({ seed: "skip" });
    const p = newPlan(c, x, 10.5, 4, "hint", 0);
    p.pois = [{ x, z: 10.5, kind: "spot" }];
    p.i = 0;
    c.b.bb.plan = p;
    for (let t = 1; t <= ticks; t++) {
      c.now = t;
      c.o.dir = null;
      searchStep(c);
      if (c.o.dir) {
        c.m.x += c.o.dir.x * v;
        c.m.z += c.o.dir.z * v;
      }
      if (p.dwellUntil > 0 && p.i === 0) return { reached: t, skipped: null };
      if (p.i > 0 || c.b.bb.plan !== p) return { reached: null, skipped: t };
    }
    return { reached: null, skipped: null };
  };
  // живой зомби в поиске на Paper — около 1.1 блока/с (0.055 за тик): 18 блоков — дольше stuckTicks, но он идёт
  const slow = run(0.055, 28.5);
  assert.ok(slow.reached > SEARCH.stuckTicks && slow.skipped == null, `медленный дошёл: ${JSON.stringify(slow)}`);
  const stuck = run(0, 28.5);
  assert.ok(stuck.skipped > SEARCH.stuckTicks && stuck.skipped <= SEARCH.stuckTicks + 2, `застрявший пропустил: ${JSON.stringify(stuck)}`);
  const far = run(0.02, 40.5); // 30 блоков по 0.02 — 1500 тиков
  assert.equal(far.skipped, SEARCH.poiMaxTicks + 1, `слишком далеко: ${JSON.stringify(far)}`);
});

test("Поиск: широкий моб, упёршийся ближе reach + половины лишней ширины, дошёл; узкий — только ближе reach", () => {
  // паук (1.4) упирается в дверной проём шириной в блок: его центр останавливается дальше от места в хижине.
  // Моб стоит на месте (упёрся): узкий в 1.9 блока застрял и пропускает точку, широкий через blockedTicks дошёл
  assert.equal(arriveRadius("zombie"), SEARCH.reach);
  assert.ok(Math.abs(arriveRadius("spider") - (SEARCH.reach + (MOBS.spider.width - 0.6) / 2)) < 1e-12);
  assert.equal(arriveRadius(undefined), SEARCH.reach);
  // моб стоит на месте в gap блоках от места пряток: дошёл (осмотр, место отмечено) или пропустил как застрявший
  const run = (kind, gap) => {
    const c = searchRig({ seed: "wide" });
    c.m.kind = kind;
    c.m.x = 20.5 - gap;
    c.m.z = 10.5;
    const p = newPlan(c, 20.5, 10.5, 4, "hint", 0);
    p.pois = [{ x: 20.5, z: 10.5, kind: "hideout", known: true }];
    p.i = 0;
    c.b.bb.plan = p;
    for (let t = 1; t <= SEARCH.stuckTicks + 5; t++) {
      c.now = t;
      c.o.dir = null;
      searchStep(c);
      if (p.dwellUntil > 0) return { arrived: t, visited: c.d.noted.visited };
      if (p.i > 0 || c.b.bb.plan !== p) return { skipped: t, visited: c.d.noted.visited };
    }
    return { visited: c.d.noted.visited };
  };
  const spider = run("spider", 1.9);
  assert.ok(spider.arrived > SEARCH.blockedTicks && spider.arrived <= SEARCH.blockedTicks + 2 && spider.visited === 1, `паук упёрся в 1.9 блока — дошёл: ${JSON.stringify(spider)}`);
  const zombie = run("zombie", 1.9);
  assert.ok(zombie.skipped > SEARCH.stuckTicks && zombie.visited === 0, `зомби в 1.9 блока — не дошёл: ${JSON.stringify(zombie)}`);
  assert.deepEqual(run("zombie", 1.5), { arrived: 1, visited: 1 }, "зомби в 1.5 блока — дошёл");
  assert.deepEqual(run("spider", 1.5), { arrived: 1, visited: 1 }, "паук ближе reach — дошёл сразу");
  assert.equal(run("spider", 2.1).visited, 0, "паук дальше своего радиуса — не дошёл");
  // идущий паук не «дошёл» раньше времени: в открытом поле он доходит, как все, ближе reach
  const c = searchRig({ seed: "wide-walk" });
  c.m.kind = "spider";
  const p = newPlan(c, 20.5, 10.5, 4, "hint", 0);
  p.pois = [{ x: 20.5, z: 10.5, kind: "spot" }];
  p.i = 0;
  c.b.bb.plan = p;
  let at = null;
  for (let t = 0; t < 200 && at == null; t++) {
    c.step();
    if (p.dwellUntil > 0) at = Math.hypot(20.5 - c.m.x, 10.5 - c.m.z);
  }
  assert.ok(at != null && at <= SEARCH.reach, `идущий паук остановился в ${at} блока от точки`);
});

test("Замкнутость: внутри хижины выше, чем у её наружной стены; с веткой поиск чаще заходит внутрь", () => {
  const g = hutGrid();
  assert.ok(enclosure(g, g.idx(31, 31)) >= 0.75, "в хижине");
  assert.ok(enclosure(g, g.idx(27, 32)) <= 0.5, "снаружи у стены");
  assert.equal(enclosure(g, g.idx(12, 48)), 0, "в чистом поле");
  // у наружной стены укромность по соседям такая же, как внутри у стены: отличает их только замкнутость
  assert.ok(Math.abs(hideScore(g, g.idx(28, 32)) - hideScore(g, g.idx(30, 32))) < 1e-9);
  const inside = (q) => q.x > 30 && q.x < 35 && q.z > 30 && q.z < 35;
  const share = (branches) => {
    let n = 0;
    let all = 0;
    for (let k = 0; k < 60; k++) {
      const c = searchRig({ g, seed: `encl-${k}`, area: { x: 30, z: 32, r: 14, source: "hint" }, branches });
      const p = newPlan(c, 30, 32, 14, "hint", 0);
      for (const q of p.pois.slice(0, 3)) {
        all++;
        if (inside(q)) n++;
      }
    }
    return n / all;
  };
  const on = share(new Set(["check_hideouts"]));
  const off = share(null);
  assert.ok(on > off * 2 && on > 0.3, `первые три точки внутри хижины: с веткой ${on.toFixed(2)}, без ${off.toFixed(2)}`);
});

test("Выход из воды: по ходу пловца — первый берег на луче; стоит — ближний берег; зоны без взгляда исключены", () => {
  const g = new Grid(64, 64);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) if (Math.hypot(x + 0.5 - 32, z + 0.5 - 32) <= 7) g.setLiquid(x, z, WATER);
  const d = new AIDirector({ seed: "exit", grid: g, spawn: () => null, style: "alien" });
  const south = d.waterExit(32.5, 27.5, 0, 0.12);
  assert.ok(south && south.z > 38 && Math.abs(south.x - 32.5) <= 1, `плывёт на юг: ${JSON.stringify(south)}`);
  assert.equal(g.liquid[g.cellAt(south.x, south.z)], 0);
  const east = d.waterExit(28.5, 32.5, 0.1, 0);
  assert.ok(east.x > 38 && Math.abs(east.z - 32.5) <= 1, `на восток: ${JSON.stringify(east)}`);
  const near = d.waterExit(32.5, 26.5, 0, 0);
  assert.ok(near.z < 26.5, `стоит у северного края — северный берег: ${JSON.stringify(near)}`);
  // южный берег — зона без взгляда: выход ищется в другом месте
  const d2 = new AIDirector({ seed: "exit", grid: g, spawn: () => null, style: "alien", noLook: [{ x: 32.5, z: 40, r: 3 }] });
  const alt = d2.waterExit(32.5, 27.5, 0, 0.12);
  assert.ok(alt && Math.hypot(alt.x - 32.5, alt.z - 40) > 3, `не в зоне без взгляда: ${JSON.stringify(alt)}`);
  // далеко от воды берега нет
  assert.equal(new AIDirector({ seed: "dry", grid: new Grid(64, 64), spawn: () => null }).waterExit(10, 10, 0, 0), null);
});

/**
 * Переправа: пруд r 7 посреди поля, бот на северном берегу; увидел охотника ближе 14 блоков — плывёт через пруд на
 * противоположный берег (не больше 2 раз, чтобы без ветки привычка не открыла её сама). Профиль закреплён.
 */
function pondCrossing(seed, branch) {
  const C = 32;
  const R = 7;
  let st = { mode: "shore", since: 0 };
  let escapes = 0;
  const exits = [];
  const policy = (world) => ({
    act() {
      const b = world.bot;
      const g = world.grid;
      const a = {};
      const threat = visibleMobs(world).find((v) => v.d < 14);
      const cell = g.cellAt(b.x, b.z);
      const wet = cell >= 0 && g.liquid[cell] === WATER;
      if (st.mode === "shore") {
        if (threat && escapes < 2 && world.tick - st.since > 60) {
          const ang = Math.atan2(b.z - C, b.x - C) + Math.PI;
          st = { mode: "swim", since: world.tick, exit: { x: C + Math.cos(ang) * (R + 1.2), z: C + Math.sin(ang) * (R + 1.2) } };
          escapes++;
        }
      } else {
        const dx = st.exit.x - b.x;
        const dz = st.exit.z - b.z;
        const L = Math.hypot(dx, dz);
        if (L > 0.3) a.move = { x: dx / L, z: dz / L };
        if (!wet && Math.hypot(b.x - C, b.z - C) > R && L < 1.5) {
          st = { mode: "shore", since: world.tick };
          exits.push({ x: b.x, z: b.z, gap: null });
        }
        if (world.tick - st.since > 600) st = { mode: "shore", since: world.tick };
      }
      return a;
    },
  });
  const habits = branch ? { counts: { water_escape: 2 }, unlocked: ["wait_exit"] } : { counts: {}, unlocked: [] };
  const s = new HunterSession({ strategy: "fight", seed, style: "alien", habits, policy });
  const g = s.arena.grid;
  for (let x = 1; x < g.w - 1; x++) {
    for (let z = 1; z < g.d - 1; z++) {
      const r = Math.hypot(x + 0.5 - C, z + 0.5 - C);
      if (r > R + 3) continue;
      const i = g.idx(x, z);
      g.h[i] = 0;
      g.fixed[i] = 0;
      g.liquid[i] = r <= R ? WATER : 0;
    }
  }
  g.version++;
  s.world.bot.x = C + 0.5;
  s.world.bot.z = C - R - 1.5;
  s.dir.setProfile({ ...DEFAULT_PROFILE, branches: [] }, "test");
  let swim = 0;
  for (let t = 1; t <= 3600 && s.step(); t++) {
    for (const m of s.world.mobs) {
      const c = g.cellAt(m.x, m.z);
      if (c >= 0 && g.liquid[c] === WATER) swim++;
    }
    for (const e of exits) if (e.gap == null) e.gap = Math.min(Infinity, ...s.world.mobs.map((m) => Math.hypot(m.x - e.x, m.z - e.z)));
  }
  return { swim, gaps: exits.map((e) => e.gap), opened: s.dir.alien.branches().has("wait_exit"), waits: s.dir.alien.stats.exitWaits };
}

test("Ветка «ждать у выхода»: охотник не плывёт за пловцом, а ждёт там, где тот выйдет; утопленник плывёт всегда", () => {
  const on = [];
  const off = [];
  let swimOn = 0;
  let swimOff = 0;
  for (let k = 1; k <= 4; k++) {
    const a = pondCrossing(`pond-${k}`, true);
    const b = pondCrossing(`pond-${k}`, false);
    assert.equal(b.opened, false, "без ветки она не открылась сама (два побега < порога)");
    assert.ok(a.waits >= 1 && b.waits === 0, `заходов ожидания у выхода: ${a.waits} с веткой, ${b.waits} без`);
    on.push(...a.gaps);
    off.push(...b.gaps);
    swimOn += a.swim;
    swimOff += b.swim;
  }
  const med = (xs) => [...xs].sort((p, q) => p - q)[xs.length >> 1];
  assert.ok(on.length >= 4 && off.length >= 4, `выходов ${on.length} / ${off.length}`);
  assert.ok(med(on) <= 4 && med(on) < med(off) / 2, `охотник у выхода: медиана ${med(on).toFixed(1)} против ${med(off).toFixed(1)} блоков`);
  assert.ok(swimOn < swimOff, `тиков охотников в воде: ${swimOn} против ${swimOff}`);
  // кто ждёт у выхода: ходок ближнего боя вне испытания; утопленник, стрелок и участник контрмеры — нет
  const g = new Grid(32, 32);
  for (let x = 10; x < 20; x++) for (let z = 10; z < 20; z++) g.setLiquid(x, z, WATER);
  const d = new AIDirector({ seed: "who", grid: g, spawn: () => null, style: "alien" });
  const waits = (kind, { branches = new Set(["wait_exit"]), counter = null, at = 15 } = {}) => {
    const b = new MobBrain({ id: 1, kind }, { seed: "who" });
    b.branches = branches;
    b.counter = counter;
    b.mem.sight(5, at, 0, at, 0, 0, 0);
    return b.waitsExit(d, MOBS[kind], 6);
  };
  assert.equal(waits("zombie"), true);
  assert.equal(waits("drowned"), false, "утопленник плывёт за целью");
  assert.equal(waits("skeleton"), false, "стрелок стреляет");
  assert.equal(waits("zombie", { counter: "swim" }), false, "в испытании контрмеры — дерево контрмеры");
  assert.equal(waits("zombie", { branches: new Set() }), false, "без ветки — обычная погоня");
  assert.equal(waits("zombie", { at: 5 }), false, "цель на суше — обычный бой");
});
