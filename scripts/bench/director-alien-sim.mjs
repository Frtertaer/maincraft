#!/usr/bin/env node
/**
 * Бенчмарк режима «Чужой» (M16, раунд 1 критика) в симуляторе «Охотник против бота» (modules/ai-director/sim).
 * Бенчмарк M3.6 (director-hunter.mjs) считается в орде; здесь — то, что видит стример в шоу по умолчанию.
 *
 * 1. Обучение против контроля. 8 стратегий бота × N сидов (по умолчанию 30) × 10 сессий по 3 минуты, style
 *    "alien". Матрица анти-сыра, привычки, профиль и немезиды переходят из сессии в сессию; в контроле матрица не
 *    учится (контрмеры — из априорного распределения). Метрики по стратегиям с приёмом:
 *    - награда испытаний контрмер по сессиям и знаковый тест «обучение против контроля» по сидам (сессии 4–10);
 *    - урон по боту: столб и кайт не должны быть неуязвимы (доля сессий 3–10, где охотники ранили бота).
 * 2. Предсказуемость (группа обучения):
 *    - энтропия действий охотников за сессию — доля от log2(числа действий Utility AI);
 *    - совпадение маршрутов соседних сессий одного сида: Жаккар множеств клеток 4×4 блока, где раз в секунду
 *      стояли охотники (арена одна и та же, сид мира у каждой сессии свой);
 *    - откуда приходит первый охотник, подтвердивший игрока: сосредоточенность направлений по сессиям одного сида —
 *      длина среднего единичного вектора R (0 — со всех сторон, 1 — всегда с одной).
 * 3. Кривая напряжения: одна сессия 10 минут на сид и стратегию — длительность фаз, число пиков и передышек,
 *    самый долгий отрезок без передышки, доля времени в фазах.
 * 4. Эффект веток: A/B на одних и тех же сидах, профиль закреплён (правила его не двигают); в плече «с веткой»
 *    она открыта привычкой с первого тика, в плече «без» закрыта, а сценарий не даёт привычке дойти до порога:
 *    - check_hideouts — бот с первого тика сидит в углу хижины дальше всего от двери и крадётся на месте; время до
 *      первого подтверждения охотником. Память мест пряток: same — этот угол (прятался здесь раньше), fresh — пусто,
 *      decoy — два места в 14–18 блоках от хижины (прятался раньше там, сейчас — нет); в плече «без ветки» те же
 *      места, но ветка закрыта;
 *    - wait_exit — переправа: пруд радиуса 7 посреди поля, бот на берегу; увидел охотника ближе 14 блоков — плывёт
 *      на противоположный берег (не больше 2 раз за сессию: без ветки привычка water_escape до порога 3 не доходит).
 *      Для каждого выхода — расстояние от точки выхода до ближайшего охотника в момент выхода, подошёл ли охотник на
 *      2.5 блока за 3 с, урон за 10 с; тики охотников в воде.
 * 5. Воспроизводимость: часть сценариев повторяется в другом пуле в обратном порядке — хеши равны.
 *
 * Пороги (код выхода 1 при нарушении) заданы по сидам разработки (--prefix adev, 8 сидов) до прогона на
 * основных (alien<k>); см. THRESHOLDS.
 *
 *   node scripts/bench/director-alien-sim.mjs [--seeds 30] [--prefix alien] [--sessions 10] [--workers N]
 *       [--ab 60] [--json docs/bench/m16/director-alien-sim.json]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { availableParallelism, cpus } from "node:os";
import { createHash } from "node:crypto";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { STRATEGIES } from "../../modules/ai-director/sim/bot.js";
import { BRAIN_ACTIONS } from "../../modules/ai-director/src/brain.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SELF = fileURLToPath(import.meta.url);

const CHEESE = STRATEGIES.filter((s) => s !== "fight");
const THRESHOLDS = Object.freeze({
  // обучение: награда поздних сессий у обучения выше, чем у контроля (знаковый тест по сидам, все стратегии с приёмом)
  rewardP: 0.001,
  // против столба отдельно (главная жалоба критика)
  pillarRewardP: 0.01,
  // столб и кайт: доля сессий 3–10 с уроном по боту (группа обучения). Столб стоит на месте — охотники должны
  // доставать его в большинстве сессий; кайт бежит, а стрелки бьют без упреждения, как ванильные, — «не неуязвим»
  hurtShare: Object.freeze({ pillar: 0.5, kite: 0.25 }),
  // предсказуемость: энтропия действий не ниже, совпадение маршрутов и сосредоточенность первого контакта не выше
  minEntropy: 0.45,
  maxRouteJaccard: 0.6,
  maxContactR: 0.6,
  // напряжение за 10 минут (медиана по сессиям): пиков и передышек не меньше, самый долгий отрезок без передышки
  minPeaks: 2,
  minReliefs: 2,
  maxNoReliefS: 240,
  // ветки: с веткой лучше в парах (знаковый тест), p: укрытия — на старом месте и на новом, выход — первый выход
  branchP: 0.05,
});
const EARLY = 3; // сессии 1–3 — «рано» (ветка открывается в первые 1–2 сессии)
const LATE_FROM = 4; // с 4-й — «поздно»
const SESSION_S = 180;
const TENSION_TICKS = 12000; // 10 минут
const CELL = 4; // клетка маршрута, блоков

/**
 * Точный двусторонний знаковый тест: w «за», l «против» (ничьи отброшены). Копия из director-hunter.mjs: тот файл
 * в потоке-воркере запускает свой обработчик заданий, импортировать его сюда нельзя.
 */
function signTest(w, l) {
  const n = w + l;
  if (!n) return 1;
  const k = Math.min(w, l);
  const terms = [];
  let logC = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    terms.push(logC - n * Math.LN2);
  }
  const m = Math.max(...terms);
  return Math.min(1, 2 * Math.exp(m) * terms.reduce((a, t) => a + Math.exp(t - m), 0));
}

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(d));
/** p-значение: три значащие цифры (у малых p округление до знаков после запятой дало бы 0). */
const sig = (p) => (p == null || !Number.isFinite(p) ? null : +p.toPrecision(3));
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length & 1 ? s[k] : (s[k - 1] + s[k]) / 2;
};

// ------------------------------------------------------------------ воркер

async function workerMain() {
  const { HunterSession, SESSION_TICKS } = await import("../../modules/ai-director/sim/hunter.js");
  const { visibleMobs } = await import("../../modules/ai-director/sim/bot.js");
  const { DEFAULT_PROFILE } = await import("../../modules/ai-director/src/profile.js");
  const { WATER } = await import("../../modules/ai-director/src/grid.js");
  const { makeArena, arenaFor } = await import("../../modules/ai-director/sim/arenas.js");

  /** Охотник, первым подтвердивший игрока в этом тике (или null). */
  const confirmer = (s) => {
    const now = s.dir.tickNo;
    for (const b of s.dir.brainList) {
      if (!b.hunter || !b.mem.confirmed(now)) continue;
      const m = s.world.byId.get(b.id);
      if (m) return m;
    }
    return null;
  };

  /** Серия сессий одного сида в «Чужом» с трассой маршрутов и первого контакта. */
  function scenario({ strategy, seed, learn, sessions }) {
    let matrix = null;
    let nemesis = null;
    let habits = null;
    let profile = null;
    let personas = {};
    const out = [];
    for (let k = 1; k <= sessions; k++) {
      const s = new HunterSession({ strategy, seed, session: k, matrix, nemesis, personas, learn, style: "alien", habits, profile });
      const cells = new Set();
      let contact = null;
      for (let t = 1; t <= SESSION_TICKS; t++) {
        const alive = s.step();
        if (t % 20 === 0) for (const m of s.world.mobs) cells.add(Math.floor(m.x / CELL) * 64 + Math.floor(m.z / CELL));
        if (!contact) {
          const m = confirmer(s);
          if (m) {
            const b = s.world.bot;
            contact = { t, bearing: round(Math.atan2(m.z - b.z, m.x - b.x), 4) };
          }
        }
        if (!alive) break;
      }
      const r = s.finish({});
      matrix = r.matrix;
      nemesis = r.nemesis;
      habits = r.habits;
      profile = r.profile;
      personas = r.personas;
      out.push({
        taken: r.taken,
        dealt: r.dealt,
        died: r.died,
        kills: r.kills,
        spawned: r.mobs.spawned,
        maxAlive: r.mobs.maxAlive,
        abilities: r.mobs.abilityUses,
        trials: r.director.trials.map((t) => [t.tactic, t.counter, t.reward, t.outcome, t.damage]),
        cheese: r.director.cheese,
        actions: r.director.actions,
        cells: [...cells].sort((a, b) => a - b),
        contact,
        phases: r.director.phases,
        branches: r.alien.branches,
        opened: r.alien.stats.branchesOpened.map((b) => b.branch),
        counterTrials: r.alien.stats.counterTrials,
        nemesisReturned: r.alien.stats.nemesisReturned,
        honesty: r.honesty,
      });
    }
    return { strategy, seed, learn, hash: sha(JSON.stringify(out)), sessions: out };
  }

  /** Одна сессия 10 минут: фазы угрозы. */
  function tension({ strategy, seed }) {
    const s = new HunterSession({ strategy, seed: `${seed}:long`, style: "alien", ticks: TENSION_TICKS });
    let t = 0;
    while (t < TENSION_TICKS && s.step()) t++;
    const r = s.finish({});
    return { strategy, seed, seconds: t / 20, died: r.died, history: r.director.phaseHistory, taken: r.taken };
  }

  /** Профиль закреплён: правила его больше не двигают, ветки — только от привычек. */
  function fixProfile(s) {
    s.dir.setProfile({ ...DEFAULT_PROFILE, branches: [] }, "bench");
  }

  /** Ложная память пряток: стоячие клетки в 14–18 блоках от хижины — напротив двери и сбоку. */
  function decoys(arena) {
    const g = arena.grid;
    const { hut, door } = arena.meta;
    const c = { x: hut.x0 + 3.5, z: hut.z0 + 3.5 };
    const away = Math.atan2(c.z - door.z, c.x - door.x);
    const out = [];
    for (const a of [away, away + Math.PI / 2]) {
      for (let r = 14; r <= 18; r++) {
        const j = g.cellAt(c.x + Math.cos(a) * r, c.z + Math.sin(a) * r);
        if (j >= 0 && g.h[j] === 0 && !g.liquid[j]) {
          out.push({ x: (j % g.w) + 0.5, z: Math.floor(j / g.w) + 0.5 });
          break;
        }
      }
    }
    return out;
  }

  /** Прятки в хижине: время до первого подтверждения (не нашли за сессию — SESSION_TICKS + 1). */
  function hide({ seed, branch, memory }) {
    const arena = makeArena("hut", seed);
    const { hut, door } = arena.meta;
    const corners = [[1, 1], [5, 1], [1, 5], [5, 5]].map(([ox, oz]) => ({ x: hut.x0 + ox + 0.5, z: hut.z0 + oz + 0.5 }));
    corners.sort((a, b) => Math.hypot(b.x - door.x, b.z - door.z) - Math.hypot(a.x - door.x, a.z - door.z));
    const spot = corners[0];
    const spots = memory === "same" ? [spot] : memory === "decoy" ? decoys(arena) : [];
    const habits = branch ? { counts: { hide_spot: 2 }, unlocked: ["check_hideouts"], spots } : { counts: {}, unlocked: [], spots };
    const s = new HunterSession({ strategy: "fight", arena: "hut", seed, style: "alien", habits, policy: () => ({ act: () => ({ sneak: true }) }) });
    s.world.bot.x = spot.x;
    s.world.bot.z = spot.z;
    fixProfile(s);
    let found = -1;
    let branchAt = -1;
    for (let t = 1; t <= SESSION_TICKS && s.step(); t++) {
      if (branchAt < 0 && s.dir.alien.branches().has("check_hideouts")) branchAt = t;
      if (confirmer(s)) {
        found = t;
        break;
      }
    }
    return { seed, branch, memory, found: found >= 0 ? found : SESSION_TICKS + 1, notFound: found < 0, branchAt };
  }

  /** Переправа через пруд: охотник у точки выхода в момент выхода, подошёл ли за 3 с, урон за 10 с. */
  function water({ seed, branch }) {
    const C = 32;
    const R = 7;
    const habits = branch ? { counts: { water_escape: 2 }, unlocked: ["wait_exit"] } : { counts: {}, unlocked: [] };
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
            // через пруд по прямой через центр — на противоположный берег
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
    fixProfile(s);
    let swim = 0;
    let branchAt = -1;
    const nearest = (x, z) => Math.min(Infinity, ...s.world.mobs.map((m) => Math.hypot(m.x - x, m.z - z)));
    for (let t = 1; t <= SESSION_TICKS && s.step(); t++) {
      if (branchAt < 0 && s.dir.alien.branches().has("wait_exit")) branchAt = t;
      for (const m of s.world.mobs) {
        const c = g.cellAt(m.x, m.z);
        if (c >= 0 && g.liquid[c] === WATER) swim++;
      }
      for (const e of exits) {
        if (e.done) continue;
        if (e.gap == null) {
          e.gap = nearest(e.x, e.z);
          e.t0 = t;
          e.hp0 = s.world.bot.stats.damageTaken;
        }
        if (e.reach == null && nearest(s.world.bot.x, s.world.bot.z) <= 2.5) e.reach = t - e.t0;
        if (t - e.t0 >= 200) {
          e.done = true;
          e.dmg = s.world.bot.stats.damageTaken - e.hp0;
        }
      }
    }
    return {
      seed,
      branch,
      branchAt,
      swim,
      exits: exits.filter((e) => e.gap != null).map((e) => ({ gap: round(e.gap, 2), reach: e.reach ?? null, dmg: round(e.dmg ?? s.world.bot.stats.damageTaken - e.hp0, 2) })),
    };
  }

  const jobs = { scenario, tension, hide, water };
  parentPort.on("message", (job) => {
    let r;
    try {
      r = jobs[job.type](job);
    } catch (e) {
      r = { crash: String(e?.stack ?? e) };
    }
    parentPort.postMessage({ id: job.id, r });
  });
}

// ------------------------------------------------------------------ пул

class Pool {
  constructor(size) {
    this.idle = [];
    this.queue = [];
    this.pending = new Map();
    this.workers = [];
    this.nextId = 0;
    for (let i = 0; i < Math.max(1, size); i++) {
      const w = new Worker(SELF);
      w.on("message", ({ id, r }) => {
        const t = this.pending.get(id);
        this.pending.delete(id);
        this.idle.push(w);
        this.done++;
        if (this.onProgress) this.onProgress(this.done, this.total);
        t.res(r);
        this.pump();
      });
      w.on("error", (e) => {
        for (const [id, t] of this.pending) {
          if (t.w !== w) continue;
          this.pending.delete(id);
          t.res({ crash: `worker: ${String(e?.stack ?? e)}` });
        }
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  run(jobs, onProgress = null) {
    this.onProgress = onProgress;
    this.done = 0;
    this.total = jobs.length;
    return Promise.all(jobs.map((job) => new Promise((res) => {
      this.queue.push({ job, res });
      this.pump();
    })));
  }

  pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const t = this.queue.shift();
      const id = this.nextId++;
      this.pending.set(id, { ...t, w });
      w.postMessage({ ...t.job, id });
    }
  }

  close() {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

// ------------------------------------------------------------------ метрики

/** Энтропия действий за сессию: доля от log2(числа действий). */
function entropy(actions) {
  const xs = BRAIN_ACTIONS.map((a) => actions[a] ?? 0);
  const n = sum(xs);
  if (!n) return null;
  let h = 0;
  for (const x of xs) if (x > 0) h -= (x / n) * Math.log2(x / n);
  return h / Math.log2(BRAIN_ACTIONS.length);
}

function jaccard(a, b) {
  if (!a.length && !b.length) return null;
  const A = new Set(a);
  let inter = 0;
  for (const x of b) if (A.has(x)) inter++;
  return inter / (A.size + b.length - inter);
}

/** Длина среднего единичного вектора направлений (0 — во все стороны, 1 — в одну). */
function resultant(angles) {
  if (angles.length < 2) return null;
  const c = sum(angles.map(Math.cos)) / angles.length;
  const s = sum(angles.map(Math.sin)) / angles.length;
  return Math.hypot(c, s);
}

const sessionReward = (s) => (s.trials.length ? mean(s.trials.map((t) => t[2])) : null);

function learning(results, sessions) {
  const by = {};
  for (const r of results) (by[`${r.strategy}|${r.seed}`] ??= {})[r.learn ? "learn" : "control"] = r;
  const perStrategy = {};
  let w = 0;
  let l = 0;
  for (const strategy of STRATEGIES) {
    const pairs = Object.values(by).filter((p) => p.learn?.strategy === strategy && p.control);
    const arm = (key) => {
      const reward = [];
      const trials = [];
      const taken = [];
      const hurt = [];
      for (let k = 0; k < sessions; k++) {
        const ss = pairs.map((p) => p[key].sessions[k]).filter(Boolean);
        const rs = ss.flatMap((s) => s.trials.map((t) => t[2]));
        reward.push(round(mean(rs)));
        trials.push(rs.length);
        taken.push(round(mean(ss.map((s) => s.taken)), 2));
        hurt.push(round(mean(ss.map((s) => (s.taken > 0 ? 1 : 0))), 3));
      }
      const lateHurt = mean(pairs.flatMap((p) => p[key].sessions.slice(2).map((s) => (s.taken > 0 ? 1 : 0))));
      const early = mean(pairs.flatMap((p) => p[key].sessions.slice(0, EARLY).flatMap((s) => s.trials.map((t) => t[2]))));
      const late = mean(pairs.flatMap((p) => p[key].sessions.slice(LATE_FROM - 1).flatMap((s) => s.trials.map((t) => t[2]))));
      const counters = {};
      for (const p of pairs) for (const s of p[key].sessions.slice(LATE_FROM - 1)) for (const t of s.trials) counters[t[1]] = (counters[t[1]] ?? 0) + 1;
      return { reward, trials, taken, hurtShare: hurt, lateHurtShare: round(lateHurt), earlyReward: round(early), lateReward: round(late), lateCounters: counters };
    };
    if (!pairs.length) continue;
    let sw = 0;
    let sl = 0;
    let ties = 0;
    for (const p of pairs) {
      const lr = mean(p.learn.sessions.slice(LATE_FROM - 1).flatMap((s) => s.trials.map((t) => t[2])));
      const cr = mean(p.control.sessions.slice(LATE_FROM - 1).flatMap((s) => s.trials.map((t) => t[2])));
      if (lr == null || cr == null || lr === cr) ties++;
      else if (lr > cr) sw++;
      else sl++;
    }
    if (strategy !== "fight") {
      w += sw;
      l += sl;
    }
    perStrategy[strategy] = { seeds: pairs.length, learn: arm("learn"), control: arm("control"), lateReward: { better: sw, worse: sl, ties, p: sig(signTest(sw, sl)) } };
  }
  return { perStrategy, pooled: { better: w, worse: l, p: sig(signTest(w, l)) } };
}

function predictability(results) {
  const ent = {};
  const routes = {};
  const contact = {};
  const all = { ent: [], route: [], R: [] };
  for (const r of results) {
    if (!r.learn) continue;
    const e = r.sessions.map((s) => entropy(s.actions)).filter((x) => x != null);
    (ent[r.strategy] ??= []).push(...e);
    all.ent.push(...e);
    const j = [];
    for (let k = 1; k < r.sessions.length; k++) {
      const v = jaccard(r.sessions[k - 1].cells, r.sessions[k].cells);
      if (v != null) j.push(v);
    }
    (routes[r.strategy] ??= []).push(...j);
    all.route.push(...j);
    const R = resultant(r.sessions.filter((s) => s.contact).map((s) => s.contact.bearing));
    if (R != null) {
      (contact[r.strategy] ??= []).push(R);
      all.R.push(R);
    }
  }
  const per = {};
  for (const s of Object.keys(ent)) per[s] = { entropy: round(mean(ent[s])), routeJaccard: round(mean(routes[s] ?? [])), contactR: round(mean(contact[s] ?? [])) };
  return { entropy: round(mean(all.ent)), routeJaccard: round(mean(all.route)), routeJaccardP90: round(quant(all.route, 0.9)), contactR: round(mean(all.R)), perStrategy: per };
}

function quant(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

function tensionSummary(runs) {
  const per = {};
  const rows = [];
  for (const r of runs) {
    const h = r.history ?? [];
    const end = r.seconds;
    const dur = { scout: 0, pressure: 0, peak: 0, relief: 0 };
    let prevT = 0;
    let prevP = "scout";
    let peaks = 0;
    let reliefs = 0;
    let lastRelief = 0;
    let noRelief = 0;
    for (const [t, p] of h) {
      dur[prevP] += t - prevT;
      if (p === "peak") peaks++;
      if (p === "relief") {
        reliefs++;
        noRelief = Math.max(noRelief, t - lastRelief);
      }
      if (prevP === "relief") lastRelief = t;
      prevT = t;
      prevP = p;
    }
    dur[prevP] += end - prevT;
    if (prevP !== "relief") noRelief = Math.max(noRelief, end - lastRelief);
    const row = { strategy: r.strategy, seed: r.seed, seconds: end, died: r.died, peaks, reliefs, noReliefS: round(noRelief, 1), share: Object.fromEntries(Object.entries(dur).map(([k, v]) => [k, round(v / Math.max(1, end))])) };
    rows.push(row);
    (per[r.strategy] ??= []).push(row);
  }
  const summarize = (rs) => ({
    runs: rs.length,
    full: rs.filter((x) => x.seconds >= TENSION_TICKS / 20).length,
    peaks: median(rs.map((x) => x.peaks)),
    reliefs: median(rs.map((x) => x.reliefs)),
    noReliefS: median(rs.map((x) => x.noReliefS)),
    noReliefP90: quant(rs.map((x) => x.noReliefS), 0.9),
    share: Object.fromEntries(["scout", "pressure", "peak", "relief"].map((k) => [k, round(mean(rs.map((x) => x.share[k])))])),
  });
  return { all: summarize(rows), perStrategy: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, summarize(v)])) };
}

function hideSummary(runs) {
  const out = {};
  for (const memory of ["same", "fresh", "decoy"]) {
    const by = {};
    for (const r of runs) if (r.memory === memory) (by[r.seed] ??= {})[r.branch ? "on" : "off"] = r;
    let w = 0;
    let l = 0;
    let ties = 0;
    let excluded = 0;
    const on = [];
    const off = [];
    for (const p of Object.values(by)) {
      if (!p.on || !p.off) continue;
      // контроль сам открыл ветку — пара не про ветку (сценарий этого не допускает, но проверяем)
      if (p.off.branchAt >= 0) {
        excluded++;
        continue;
      }
      on.push(p.on);
      off.push(p.off);
      if (p.on.found < p.off.found) w++;
      else if (p.on.found > p.off.found) l++;
      else ties++;
    }
    const arm = (xs) => ({ n: xs.length, medianS: round(median(xs.map((r) => r.found)) / 20, 1), meanS: round(mean(xs.map((r) => r.found)) / 20, 1), notFound: xs.filter((r) => r.notFound).length });
    out[memory] = { pairs: w + l + ties, fasterWithBranch: w, slowerWithBranch: l, ties, excluded, p: sig(signTest(w, l)), withBranch: arm(on), without: arm(off) };
  }
  return out;
}

function waterSummary(runs) {
  const by = {};
  for (const r of runs) (by[r.seed] ??= {})[r.branch ? "on" : "off"] = r;
  let w = 0;
  let l = 0;
  let ties = 0;
  let excluded = 0;
  let noExit = 0;
  const ev = { on: [], off: [] };
  const swim = { on: 0, off: 0 };
  for (const p of Object.values(by)) {
    if (!p.on || !p.off) continue;
    if (p.off.branchAt >= 0) {
      excluded++;
      continue;
    }
    ev.on.push(...p.on.exits);
    ev.off.push(...p.off.exits);
    swim.on += p.on.swim;
    swim.off += p.off.swim;
    const a = p.on.exits[0];
    const b = p.off.exits[0];
    if (!a || !b) {
      noExit++;
      continue;
    }
    if (a.gap < b.gap) w++;
    else if (a.gap > b.gap) l++;
    else ties++;
  }
  const arm = (xs, sw) => ({
    exits: xs.length,
    gapMedian: round(median(xs.map((e) => e.gap)), 1),
    within3s: round(mean(xs.map((e) => (e.reach != null && e.reach <= 60 ? 1 : 0)))),
    damage10s: round(mean(xs.map((e) => e.dmg)), 2),
    hunterSwimTicks: sw,
  });
  return { pairs: w + l + ties, closerWithBranch: w, fartherWithBranch: l, ties, noExit, excluded, p: sig(signTest(w, l)), withBranch: arm(ev.on, swim.on), without: arm(ev.off, swim.off) };
}

// ------------------------------------------------------------------ main

function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => {
    const i = a.indexOf(k);
    return i >= 0 ? a[i + 1] : d;
  };
  const prefix = get("--prefix", "alien");
  const seeds = +get("--seeds", prefix === "adev" ? 8 : 30);
  return {
    prefix,
    seeds,
    sessions: +get("--sessions", 10),
    workers: +get("--workers", Math.max(1, Math.min(availableParallelism() - 1, 6))),
    ab: +get("--ab", seeds * 2),
    json: resolve(ROOT, get("--json", prefix === "alien" ? "docs/bench/m16/director-alien-sim.json" : `logs/director-alien-sim-${prefix}.json`)),
  };
}

async function main() {
  const o = args();
  const t0 = Date.now();
  const pool = new Pool(o.workers);
  const seeds = Array.from({ length: o.seeds }, (_, i) => `${o.prefix}${i + 1}`);
  const progress = (label) => (d, n) => {
    if (d === n || d % Math.max(1, Math.floor(n / 10)) === 0) process.stdout.write(`\r${label}: ${d}/${n}   `);
    if (d === n) process.stdout.write("\n");
  };
  // 1–2. обучение против контроля, предсказуемость
  const scenJobs = [];
  for (const strategy of STRATEGIES) for (const seed of seeds) for (const learn of [true, false]) scenJobs.push({ type: "scenario", strategy, seed, learn, sessions: o.sessions });
  const s1 = Date.now();
  const results = await pool.run(scenJobs, progress("сценарии"));
  const scenS = (Date.now() - s1) / 1000;
  const crashes = results.filter((r) => r.crash).map((r) => r.crash);
  const ok = results.filter((r) => !r.crash);
  // 3. напряжение за 10 минут
  const s2 = Date.now();
  const tensionRuns = (await pool.run(STRATEGIES.flatMap((strategy) => seeds.map((seed) => ({ type: "tension", strategy, seed }))), progress("10 минут"))).filter((r) => !r.crash);
  const tensionS = (Date.now() - s2) / 1000;
  // 4. эффект веток
  const s3 = Date.now();
  const abSeeds = Array.from({ length: o.ab }, (_, i) => `${o.prefix}-ab${i + 1}`);
  const hideJobs = abSeeds.flatMap((seed) => ["same", "fresh", "decoy"].flatMap((memory) => [true, false].map((branch) => ({ type: "hide", seed, branch, memory }))));
  const hideAll = await pool.run(hideJobs, progress("прятки"));
  const waterAll = await pool.run(abSeeds.flatMap((seed) => [true, false].map((branch) => ({ type: "water", seed, branch }))), progress("переправа"));
  for (const r of [...hideAll, ...waterAll]) if (r.crash) crashes.push(r.crash);
  const hideRuns = hideAll.filter((r) => !r.crash);
  const waterRuns = waterAll.filter((r) => !r.crash);
  const abS = (Date.now() - s3) / 1000;
  // 5. воспроизводимость: каждый восьмой сценарий ещё раз, в обратном порядке
  const reJobs = scenJobs.filter((_, i) => i % 8 === 0).reverse();
  const re = await pool.run(reJobs);
  const hashOf = new Map(ok.map((r) => [`${r.strategy}|${r.seed}|${r.learn}`, r.hash]));
  const reproEqual = re.filter((r) => !r.crash && hashOf.get(`${r.strategy}|${r.seed}|${r.learn}`) === r.hash).length;
  await pool.close();

  const learn = learning(ok, o.sessions);
  const pred = predictability(ok);
  const tens = tensionSummary(tensionRuns);
  const hide = hideSummary(hideRuns);
  const water = waterSummary(waterRuns);
  // честность: удар без предупреждения мир не пропускает (unarmedRefused — попытки, которых быть не должно);
  // worldRefusals — отказы мира удару из досягаемости по горизонтали без линии видимости или не по высоте (бот на
  // столбе): это отказы, урона они не дали, мозг так и должен упираться в столб, пока нет контрмеры
  const honesty = { unarmedRefused: 0, worldRefusals: 0, telegraphs: 0, armedHits: 0, maxAlive: 0 };
  for (const r of ok) {
    for (const s of r.sessions) {
      honesty.unarmedRefused += s.honesty.unarmedRefused;
      honesty.worldRefusals += s.honesty.throughWallRefused;
      honesty.telegraphs += s.honesty.telegraphs ?? 0;
      honesty.armedHits += s.honesty.armedHits ?? 0;
      honesty.maxAlive = Math.max(honesty.maxAlive, s.maxAlive);
    }
  }

  const problems = [];
  if (crashes.length) problems.push(`падений ${crashes.length}`);
  if (!(learn.pooled.p < THRESHOLDS.rewardP && learn.pooled.better > learn.pooled.worse)) problems.push(`обучение: награда ${learn.pooled.better}/${learn.pooled.worse}, p ${learn.pooled.p}`);
  const pl = learn.perStrategy.pillar;
  if (!(pl && pl.lateReward.p < THRESHOLDS.pillarRewardP && pl.lateReward.better > pl.lateReward.worse)) problems.push(`столб: награда ${pl?.lateReward.better}/${pl?.lateReward.worse}, p ${pl?.lateReward.p}`);
  for (const [s, min] of Object.entries(THRESHOLDS.hurtShare)) {
    const v = learn.perStrategy[s]?.learn.lateHurtShare ?? 0;
    if (!(v >= min)) problems.push(`${s}: доля сессий с уроном ${v} < ${min}`);
  }
  if (!(pred.entropy >= THRESHOLDS.minEntropy)) problems.push(`энтропия действий ${pred.entropy}`);
  if (!(pred.routeJaccard <= THRESHOLDS.maxRouteJaccard)) problems.push(`совпадение маршрутов ${pred.routeJaccard}`);
  if (!(pred.contactR <= THRESHOLDS.maxContactR)) problems.push(`первый контакт с одной стороны: R ${pred.contactR}`);
  if (!(tens.all.peaks >= THRESHOLDS.minPeaks)) problems.push(`пиков за 10 минут ${tens.all.peaks}`);
  if (!(tens.all.reliefs >= THRESHOLDS.minReliefs)) problems.push(`передышек за 10 минут ${tens.all.reliefs}`);
  if (!(tens.all.noReliefS <= THRESHOLDS.maxNoReliefS)) problems.push(`без передышки ${tens.all.noReliefS} с`);
  for (const m of ["same", "fresh"]) {
    const h = hide[m];
    if (!(h.p < THRESHOLDS.branchP && h.fasterWithBranch > h.slowerWithBranch)) problems.push(`check_hideouts (${m}): быстрее ${h.fasterWithBranch}/${h.slowerWithBranch}, p ${h.p}`);
  }
  if (!(water.p < THRESHOLDS.branchP && water.closerWithBranch > water.fartherWithBranch)) problems.push(`wait_exit: ближе к выходу ${water.closerWithBranch}/${water.fartherWithBranch}, p ${water.p}`);
  if (!(water.withBranch.within3s > water.without.within3s)) problems.push(`wait_exit: подошёл за 3 с ${water.withBranch.within3s} против ${water.without.within3s}`);
  if (honesty.unarmedRefused) problems.push(`удары без предупреждения: ${honesty.unarmedRefused}`);
  if (honesty.maxAlive > 3) problems.push(`охотников на сцене ${honesty.maxAlive}`);
  if (reproEqual !== reJobs.length) problems.push(`повтор ${reproEqual}/${reJobs.length}`);

  const report = {
    generatedAt: new Date().toISOString(),
    pass: problems.length === 0,
    problems,
    thresholds: THRESHOLDS,
    node: process.version,
    cpu: cpus()[0]?.model ?? null,
    workers: o.workers,
    seeds: { prefix: o.prefix, count: o.seeds, ab: o.ab },
    sessions: o.sessions,
    sessionSeconds: SESSION_S,
    seconds: { scenarios: round(scenS, 1), tension: round(tensionS, 1), branches: round(abS, 1), total: round((Date.now() - t0) / 1000, 1) },
    hash: sha(JSON.stringify(ok.map((r) => r.hash))),
    reproducibility: { rerun: reJobs.length, equal: reproEqual },
    crashes,
    honesty,
    learning: learn,
    predictability: pred,
    tension: tens,
    branches: { check_hideouts: hide, wait_exit: water },
  };
  mkdirSync(dirname(o.json), { recursive: true });
  writeFileSync(o.json, JSON.stringify(report, null, 1) + "\n");

  console.log(`Сценарии: ${ok.length} (${scenS.toFixed(0)} с), падений ${crashes.length}; охотников на сцене не больше ${honesty.maxAlive}; ударов без предупреждения ${honesty.unarmedRefused}; предупреждений ${honesty.telegraphs}, ударов после них ${honesty.armedHits}; отказов мира (нет линии видимости или высоты) ${honesty.worldRefusals}`);
  console.log(`Обучение против контроля (сессии ${LATE_FROM}–${o.sessions}): лучше ${learn.pooled.better}, хуже ${learn.pooled.worse}, p ${learn.pooled.p.toExponential(2)}`);
  for (const [s, v] of Object.entries(learn.perStrategy)) {
    console.log(`  ${s.padEnd(10)} награда обучение ${v.learn.earlyReward} → ${v.learn.lateReward}, контроль ${v.control.earlyReward} → ${v.control.lateReward}; пары ${v.lateReward.better}/${v.lateReward.worse}, p ${v.lateReward.p}; урон поздно ${mean(v.learn.taken.slice(LATE_FROM - 1))?.toFixed(1)} / ${mean(v.control.taken.slice(LATE_FROM - 1))?.toFixed(1)}; сессий с уроном ${v.learn.lateHurtShare}`);
  }
  console.log(`Предсказуемость: энтропия действий ${pred.entropy}, совпадение маршрутов ${pred.routeJaccard} (p90 ${pred.routeJaccardP90}), первый контакт R ${pred.contactR}`);
  console.log(`Напряжение за 10 минут: пиков ${tens.all.peaks}, передышек ${tens.all.reliefs}, без передышки ${tens.all.noReliefS} с (p90 ${tens.all.noReliefP90}), доли ${JSON.stringify(tens.all.share)}`);
  for (const [m, h] of Object.entries(hide)) {
    console.log(`check_hideouts (${m}): найден быстрее с веткой ${h.fasterWithBranch}, медленнее ${h.slowerWithBranch}, ничьих ${h.ties}, p ${h.p}; медиана ${h.withBranch.medianS} с против ${h.without.medianS} с, не нашли ${h.withBranch.notFound} / ${h.without.notFound}`);
  }
  console.log(`wait_exit: первый выход — охотник ближе с веткой ${water.closerWithBranch}, дальше ${water.fartherWithBranch}, ничьих ${water.ties}, p ${water.p}; медиана до выхода ${water.withBranch.gapMedian} против ${water.without.gapMedian} блоков; подошёл за 3 с ${water.withBranch.within3s} против ${water.without.within3s}; урон за 10 с ${water.withBranch.damage10s} / ${water.without.damage10s}; тиков охотников в воде ${water.withBranch.hunterSwimTicks} / ${water.without.hunterSwimTicks}`);
  console.log(`Воспроизводимость: ${reproEqual}/${reJobs.length}, хеш ${report.hash}`);
  console.log(report.pass ? "PASS" : `FAIL: ${problems.join("; ")}`);
  console.log(`Отчёт: ${relative(ROOT, o.json)}`);
  process.exitCode = report.pass ? 0 : 1;
}

if (!isMainThread) await workerMain();
else if (process.argv[1] && resolve(process.argv[1]) === SELF) await main();
