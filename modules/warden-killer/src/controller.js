/**
 * Тактический контроллер боя с Варденом — Система B: детерминированная математика без LLM, бюджет < 2 мс на тик.
 *
 * Фазы:
 *   analyze — анализ арены порциями (SiteAnalysis — генератор, бюджет в единицах работы, без часов);
 *   verify  — кандидаты по оценке; для столбов — проверка выстрела по клеткам, где остановится Варден;
 *   goto    — путь к выбранной позиции: бег, пока Варден появляется или далеко; ближе stealthRadius —
 *             подкрадывание (шаги и приземления не слышны);
 *   build   — столб из шерсти (установка шерсти и приземление на неё не слышны) или тоннель 1×2 в скале;
 *   engage  — стрельба из безопасной позиции (вне Sonic Boom: по горизонтали ≥ 15 + mH или по высоте ≥ 20 + mV
 *             от всех клеток, куда может встать Варден), выход к устью тоннеля для первого выстрела,
 *             подманивание снежками, лечение и еда.
 * Надстройки: отвлечение снежком (Варден идёт к месту падения, а не к позиции бота) и поддержание таймера
 * закапывания (снежок в радиусе 30 даёт +10 гнева и обновляет DIG_COOLDOWN).
 */
import { PLAYER, WARDEN, SONIC_BOOM } from "./mechanics.js";
import { SiteAnalysis } from "./planner.js";
import { PathFollower, steer } from "./motion.js";
import { arrowShot, planThrow, wardenBox } from "./shooting.js";

/** Пространство параметров: [min, max, по умолчанию]. Веса и пороги учатся (learn.js). */
export const PARAM_SPACE = Object.freeze({
  marginH: [0, 3, 1],
  marginV: [0, 3, 1],
  stealthRadius: [16, 26, 19],
  wTravel: [0, 3, 1],
  wPrep: [0, 3, 1],
  wNoise: [0, 800, 300],
  noiseRadius: [14, 30, 20],
  wNear: [0, 400, 60],
  wPillar: [-400, 400, 0],
  wTunnel: [-400, 400, 0],
  wSpot: [-400, 400, 0],
  deadline: [600, 1150, 1000],
  distractRadius: [8, 26, 18],
  distractGap: [100, 300, 140],
  healAt: [4, 16, 10],
  eatFoodBelow: [10, 19, 16],
  lureDelay: [0, 200, 40],
  lureMaxDist: [8, 40, 26],
  callGap: [30, 200, 60],
  tripMargin: [50, 500, 200],
  aimLead: [0, 1.5, 1],
  drawTicks: [20, 24, 20],
  minRobust: [0, 4, 3],
});

export const DEFAULT_PARAMS = Object.freeze(Object.fromEntries(Object.entries(PARAM_SPACE).map(([k, v]) => [k, v[2]])));

/** Бюджет анализа арены на тик, единиц работы SiteAnalysis (≈ мкс на прогретом V8). */
export const ANALYSIS_BUDGET = 400;

const BLOCK_ITEMS = ["wool", "cobbled_deepslate", "deepslate_bricks"];
/** Точки падения снежка-отвлечения: [расстояние за Варденом, поворот от направления «от места работ», рад]. */
const DISTRACT_TARGETS = [
  [8, 0],
  [8, 0.5],
  [8, -0.5],
  [5, 0],
  [11, 0],
  [5, 0.6],
  [5, -0.6],
];
const HEAL_ORDER = ["potion_healing_2", "golden_apple", "enchanted_golden_apple", "potion_regeneration_2"];
const FOOD_ORDER = ["golden_carrot", "steak", "bread"];
const EAR = WARDEN.eyeHeight;
const LISTEN = WARDEN.listenerRadius;
/** Дальность обновления таймера закапывания: бот ближе 30 блоков к Вардену, когда тот слышит снаряд (с запасом). */
const REFRESH_RANGE = WARDEN.projectileAngerDistance - 4;
/** Скорость бега бота, блоков за тик (5.6 бл/с). */
const SPRINT_PER_TICK = 0.28;
/** Предел длительности вылазки, тиков. */
const TRIP_MAX = 700;
/** Проверка столбов перед выбором: проверок выстрела за тик, столбов всего, допуск «почти ближайших» клеток. */
const VERIFY_CHECKS_PER_TICK = 3;
const VERIFY_MAX = 24;
const REST_TIE = 0.3;
const REST_MAX = 6;
/** Обход края столба без выстрела: начало (тиков без выстрела), время на точку, порядок сдвигов на 45°. */
const EDGE_SEARCH_START = 40;
const EDGE_DWELL = 25;
const EDGE_ORDER = [0, 1, -1, 2, -2, 3, -3, 4];
/** После стольких тиков без выстрела требование устойчивости к разбросу ослабляется до 1 и до 0 из 4. */
const ROBUST_RELAX_1 = 150;
const ROBUST_RELAX_2 = 400;

function dist3(ax, ay, az, bx, by, bz) {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

export class WardenController {
  /**
   * @param {object} obs0 первое наблюдение (Episode.observe)
   * @param {object} [params] параметры (по умолчанию DEFAULT_PARAMS)
   */
  constructor(obs0, params = {}) {
    this.p = { ...DEFAULT_PARAMS, ...params };
    this.world = obs0.world;
    this.loadout = obs0.loadout;
    this.phase = "analyze";
    this.sa = new SiteAnalysis(this.world, {
      warden: [obs0.warden.x, obs0.warden.y, obs0.warden.z],
      bot: [obs0.me.x, obs0.me.y, obs0.me.z],
      loadout: obs0.loadout,
      inv: obs0.me.inv,
      params: { marginH: this.p.marginH, marginV: this.p.marginV },
    });
    this.plan = null;
    this.follower = null;
    this.pillar = null;
    this.tunnel = null;
    this.safe = null;
    this.lastAnger = 0;
    this.angerUpTick = 0;
    this.lastThrowTick = -1000;
    this.noShot = 0;
    this.mode = null;
    this.followerKind = null;
    this.lureWait = 0;
    this.lureGen = null;
    this.lurePath = null;
    this.trip = null;
    this.heardAt = -1;
    this.distractCursor = 0;
    this.offset = [0, 0];
    this.buildTicks = 0;
    this.events = { chosenAt: -1, readyAt: -1, firstShotAt: -1, distractions: 0, calls: 0, refreshes: 0, replans: 0, shots: 0, excursions: 0, trips: 0, rejected: 0 };
  }

  planSummary() {
    const c = this.plan;
    return {
      type: c ? c.type : "none",
      site: c ? [c.x, c.y, c.z] : null,
      size: c ? (c.type === "pillar" ? c.N : c.type === "tunnel" ? c.L : 0) : 0,
      candidates: this.sa.candidates.length,
      ...this.events,
    };
  }

  // ---------- общее ----------
  tick(obs) {
    const w = obs.warden;
    if (w.anger > this.lastAnger || w.anger >= WARDEN.angerAngry) this.angerUpTick = obs.tick;
    this.lastAnger = w.anger;
    const a = {};
    if (!w.alive) return a;
    if (this.trip) {
      this.tickTrip(obs, a);
      return a;
    }
    if (this.shouldTrip(obs)) {
      this.startTrip(obs);
      if (this.trip) {
        this.tickTrip(obs, a);
        return a;
      }
    }
    switch (this.phase) {
      case "analyze":
        this.tickAnalyze(obs, a);
        break;
      case "verify":
        this.tickVerify(obs, a);
        break;
      case "goto":
        this.tickGoto(obs, a);
        break;
      case "build":
        this.buildTicks++;
        if (this.plan.type === "pillar") this.tickPillar(obs, a);
        else this.tickTunnel(obs, a);
        break;
      default:
        this.tickEngage(obs, a);
        break;
    }
    return a;
  }

  wardenBusy(w) {
    return w.pose === "emerging" || w.pose === "digging";
  }

  /** Слышит ли Варден событие в точке (x, y, z): радиус 16 от глаз. */
  hears(w, x, y, z, margin = 0) {
    return dist3(w.x, w.y + EAR, w.z, x, y, z) < LISTEN + margin;
  }

  needStealth(obs) {
    const w = obs.warden;
    if (this.wardenBusy(w)) return false;
    return this.hears(w, obs.me.x, obs.me.y, obs.me.z, this.p.stealthRadius - LISTEN);
  }

  /** Центр работ: где будет шум и куда отвлекать нельзя. */
  siteCenter() {
    const c = this.plan;
    if (c.type === "tunnel") return [c.x + 0.5 + (c.dir[0] * c.L) / 2, c.y, c.z + 0.5 + (c.dir[1] * c.L) / 2];
    return [c.x + 0.5, c.y, c.z + 0.5];
  }

  // ---------- выбор позиции ----------
  tickAnalyze(obs, a) {
    this.sa.step(ANALYSIS_BUDGET);
    a.sneak = this.needStealth(obs);
    if (this.sa.done) this.startVerify(obs);
  }

  // ---------- проверка столбов: будет ли Варден виден с вершины ----------
  /** Кандидаты по возрастанию оценки; дальше по одному проверяются столбы (тоннели проверены створом). */
  startVerify(obs) {
    this.ranked = this.sa.candidates
      .map((c, i) => [this.score(c, obs), i, c])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .map((x) => x[2]);
    this.vi = 0;
    this.vstate = null;
    this.verified = 0;
    this.phase = "verify";
    this.tickVerifyChecks(obs);
  }

  tickVerify(obs, a) {
    a.sneak = this.needStealth(obs);
    this.tickVerifyChecks(obs);
  }

  /**
   * Варден в бою идёт к узлу, ближайшему к клетке бота (частичный путь; та же метрика, что в A*): для столба —
   * к ближайшим к вершине клеткам R (кроме колонны самого столба). Столб принимается, если по каждой такой
   * клетке есть устойчивый выстрел с края вершины (до трёх точек края). Иначе — следующий кандидат.
   */
  tickVerifyChecks(obs) {
    let checks = 0;
    while (checks < VERIFY_CHECKS_PER_TICK) {
      if (this.vi >= this.ranked.length || this.verified >= VERIFY_MAX) {
        this.commit(this.ranked[0] ?? null, obs);
        return;
      }
      const c = this.ranked[this.vi];
      if (c.type !== "pillar") {
        this.commit(c, obs);
        return;
      }
      if (!this.vstate) {
        this.vstate = { nodes: this.restNodes(c), k: 0, pos: 0 };
        this.verified++;
        checks++;
        continue;
      }
      const V = this.vstate;
      if (V.k >= V.nodes.length) {
        this.commit(c, obs);
        return;
      }
      checks++;
      if (this.shootableFrom(c, V.nodes[V.k], V.pos)) {
        V.k++;
        V.pos = 0;
      } else if (++V.pos >= 3) {
        this.events.rejected++;
        this.vi++;
        this.vstate = null;
      }
    }
  }

  /** Клетки R, где остановится Варден у столба c: ближайшие к вершине (с допуском REST_TIE), до REST_MAX. */
  restNodes(c) {
    const sa = this.sa;
    const tx = c.x + 0.5;
    const ty = c.y + c.N;
    const tz = c.z + 0.5;
    const c3 = [0, 0, 0];
    const near = [];
    let best = Infinity;
    for (let k = 0; k < sa.rNodes.length; k++) {
      const i = sa.rNodes[k];
      sa.wNav.coords(i, c3);
      if (c3[0] === c.x && c3[2] === c.z && c3[1] >= c.y && c3[1] < c.y + c.N) continue; // колонна столба
      const d = Math.sqrt((c3[0] + 0.5 - tx) ** 2 + (c3[1] - ty) ** 2 + (c3[2] + 0.5 - tz) ** 2);
      if (d <= best + REST_TIE) {
        near.push([d, i]);
        if (d < best) best = d;
      }
    }
    return near
      .filter(([d]) => d <= best + REST_TIE)
      .sort((a, b) => a[0] - b[0] || a[1] - b[1])
      .slice(0, REST_MAX)
      .map(([, i]) => i);
  }

  /** Есть ли с вершины столба c устойчивый выстрел по Вардену в клетке node: точка края k (к нему, ±45°). */
  shootableFrom(c, node, k) {
    const n = this.sa.wNav.coords(node, [0, 0, 0]);
    const cx = c.x + 0.5;
    const cz = c.z + 0.5;
    const ang = Math.atan2(n[2] + 0.5 - cz, n[0] + 0.5 - cx) + [0, Math.PI / 4, -Math.PI / 4][k];
    const ox = cx + Math.max(-0.72, Math.min(0.72, Math.cos(ang) * 1.02));
    const oz = cz + Math.max(-0.72, Math.min(0.72, Math.sin(ang) * 1.02));
    const oy = c.y + c.N + PLAYER.crouchEyeHeight - 0.1;
    const w = { x: n[0] + 0.5, y: n[1], z: n[2] + 0.5, vx: 0, vz: 0 };
    return !!arrowShot(this.world, ox, oy, oz, w, { lead: 0, minRobust: this.p.minRobust });
  }

  /** Зафиксировать выбор (null — кандидатов нет: бой с места). */
  commit(best, obs) {
    this.events.chosenAt = obs.tick;
    this.ranked = null;
    this.vstate = null;
    if (!best) {
      this.phase = "engage";
      return;
    }
    this.plan = best;
    this.follower = new PathFollower(this.sa.bNav, this.sa.pathTo(best.stand));
    this.phase = "goto";
  }

  score(c, obs) {
    const p = this.p;
    const w = obs.warden;
    const travel = c.dist * 4;
    const ready = obs.tick + travel + c.prepTicks;
    let s = p.wTravel * travel + p.wPrep * c.prepTicks;
    const sx = c.type === "tunnel" ? c.x + 0.5 + (c.dir[0] * c.L) / 2 : c.x + 0.5;
    const sz = c.type === "tunnel" ? c.z + 0.5 + (c.dir[1] * c.L) / 2 : c.z + 0.5;
    const dW = Math.hypot(sx - w.x, sz - w.z);
    if (c.noisy > 0) s += p.wNoise * Math.min(1, c.noisy / 8) * Math.min(1, Math.max(0, (p.noiseRadius + 8 - dW) / 16));
    if (c.type !== "pillar") s += p.wNear * Math.min(1, Math.max(0, (20 - dW) / 20));
    if (c.type === "pillar") {
      s += p.wPillar;
      if (Math.hypot(c.x + 0.5 - w.x, c.z + 0.5 - w.z) < 2.2) s += 2000; // колонну занимает Варден
    } else if (c.type === "tunnel") {
      s += p.wTunnel;
      if (!c.inLine) s += 3000; // Варден не встанет в створ тоннеля — стрелять будет не по кому
    } else s += p.wSpot + 3000;
    if (ready > p.deadline) s += 300 + 2 * (ready - p.deadline);
    return s;
  }

  replan(obs) {
    const nav = this.sa.bNav;
    const start = nav.nodeAt(obs.me.x, obs.me.y, obs.me.z);
    const r = nav.path(start, this.plan.stand, { maxNodes: 4000 });
    this.events.replans++;
    this.follower = new PathFollower(nav, r.path.length ? r.path : [this.plan.stand]);
  }

  // ---------- путь ----------
  tickGoto(obs, a) {
    const stealth = this.needStealth(obs);
    const r = this.follower.step(obs.me, { stealth, sprint: !stealth });
    if (r.stuck) this.replan(obs);
    a.move = r.move;
    a.jump = r.jump;
    a.sneak = r.sneak || (!obs.me.onGround && stealth);
    a.sprint = r.sprint;
    if (r.done) this.startBuild(obs);
    this.overlayPrep(obs, a);
  }

  startBuild(obs) {
    const c = this.plan;
    if (c.type === "pillar") {
      this.pillar = { x: c.x, y0: c.y, z: c.z, N: c.N, k: 0 };
      this.safe = [c.x + 0.5, c.y + c.N, c.z + 0.5];
      this.phase = "build";
    } else if (c.type === "tunnel") {
      const [dx, dz] = c.dir;
      const blocks = [];
      for (let k = 1; k <= c.L; k++) {
        blocks.push([c.x + dx * k, c.y + 1, c.z + dz * k]);
        blocks.push([c.x + dx * k, c.y, c.z + dz * k]);
      }
      this.tunnel = { x: c.x, y: c.y, z: c.z, dx, dz, L: c.L, blocks, next: 0 };
      this.safe = [c.x + dx * c.L + 0.5, c.y, c.z + dz * c.L + 0.5];
      this.phase = "build";
    } else {
      this.safe = [c.x + 0.5, c.y, c.z + 0.5];
      this.startEngage(obs);
    }
  }

  startEngage(obs) {
    this.phase = "engage";
    this.events.readyAt = obs.tick;
  }

  // ---------- постройка ----------
  blockItem(inv) {
    for (const it of BLOCK_ITEMS) if ((inv[it] ?? 0) > 0) return it;
    return null;
  }

  tickPillar(obs, a) {
    const me = obs.me;
    const P = this.pillar;
    while (P.k < P.N && this.world.solid(P.x, P.y0 + P.k, P.z)) P.k++;
    a.sneak = true;
    a.pitch = 90;
    if (P.k >= P.N) {
      if (me.onGround && me.y >= P.y0 + P.N - 1e-6) this.startEngage(obs);
      return;
    }
    a.move = steer(me, P.x + 0.5, P.z + 0.5, 0.3);
    a.jump = true;
    const item = this.blockItem(me.inv);
    if (item && !me.onGround && me.y >= P.y0 + P.k + 1) a.place = { x: P.x, y: P.y0 + P.k, z: P.z, item };
    this.overlayPrep(obs, a);
  }

  tickTunnel(obs, a) {
    const me = obs.me;
    const T = this.tunnel;
    while (T.next < T.blocks.length && !this.world.solid(...T.blocks[T.next])) T.next++;
    a.sneak = true;
    if (T.next >= T.blocks.length) {
      const mv = steer(me, this.safe[0], this.safe[2], 0.4);
      if (!mv && me.onGround) this.startEngage(obs);
      a.move = mv;
      return;
    }
    const [bx, by, bz] = T.blocks[T.next];
    const k = (T.next >> 1) + 1;
    a.move = steer(me, T.x + T.dx * (k - 1) + 0.5, T.z + T.dz * (k - 1) + 0.5, 0.4);
    a.dig = { x: bx, y: by, z: bz };
    this.overlayPrep(obs, a);
  }

  // ---------- надстройки подготовки ----------
  /** Отвлечение снежком и поддержание таймера закапывания, пока позиция не готова. */
  overlayPrep(obs, a) {
    const w = obs.warden;
    const me = obs.me;
    const t = obs.tick;
    if (this.wardenBusy(w) || w.anger >= WARDEN.angerAngry || w.pose === "roaring") return;
    if (t - this.lastThrowTick < this.p.distractGap) return;
    const [sx, , sz] = this.siteCenter();
    const dWS = Math.hypot(w.x - sx, w.z - sz);
    const refresh = t - this.angerUpTick > this.p.deadline && Math.hypot(w.x - me.x, w.z - me.z) < WARDEN.projectileAngerDistance - 1.5;
    if (dWS > this.p.distractRadius && !refresh) return;
    if (this.throwBeyond(obs, a) && refresh) this.events.refreshes++;
    else if (a.throwSnowball) this.events.distractions++;
  }

  /**
   * Снежок за Вардена, от места работ: падение слышно Вардену (радиус 16 от глаз), в него не попадаем.
   * Слышимый снаряд владельца ближе 30 блоков: +10 гнева (обновляет таймер закапывания), а точка падения
   * становится местом беспокойства — Варден уходит от места работ. Один вариант броска за тик (бюджет), по кругу.
   * true — бросок выполнен в этом тике.
   */
  throwBeyond(obs, a) {
    const w = obs.warden;
    const me = obs.me;
    if (!((me.inv.snowball ?? 0) > 0) || me.using || me.throwDelay > 0) return false;
    const [sx, , sz] = this.siteCenter();
    const dWS = Math.hypot(w.x - sx, w.z - sz);
    let ux = w.x - sx;
    let uz = w.z - sz;
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul;
    uz /= ul;
    const [k, rot] = DISTRACT_TARGETS[this.distractCursor++ % DISTRACT_TARGETS.length];
    const c = Math.cos(rot);
    const sn = Math.sin(rot);
    const tx = w.x + (ux * c - uz * sn) * k;
    const tz = w.z + (ux * sn + uz * c) * k;
    const plan = planThrow(this.world, me.x, me.eyeY - 0.1, me.z, tx, w.y, tz, wardenBox(w));
    if (!plan || plan.err > 3.5) return false;
    const [lx, ly, lz] = plan.land;
    if (!this.hears(w, lx, ly, lz, -1)) return false;
    if (Math.hypot(lx - sx, lz - sz) < dWS + 2) return false;
    a.yaw = plan.yaw;
    a.pitch = plan.pitch;
    a.throwSnowball = true;
    a.sneak = true;
    a.move = null;
    a.dig = null;
    a.place = null;
    a.use = null;
    this.lastThrowTick = obs.tick;
    // когда Варден услышит падение: полёт + путь сигнала (VibrationSystem: floor(расстояния) тиков)
    this.heardAt = obs.tick + plan.ticks + Math.floor(dist3(w.x, w.y + EAR, w.z, lx, ly, lz)) + 2;
    return true;
  }

  // ---------- вылазка: обновить таймер закапывания издалека ----------
  /**
   * Варден закапывается через 1200 тиков без прироста гнева (WardenAi.setDigCooldown). Пока позиция готовится
   * (путь или тоннель), бот следит за оценкой этого срока (последний видимый прирост гнева + 1200) и, если
   * Варден дальше дальности обновления, заранее выходит к нему: бросок снежка из-за 30 блоков гнева не даёт.
   */
  shouldTrip(obs) {
    if (!this.plan || (this.phase !== "goto" && this.phase !== "build")) return false;
    if (this.phase === "build" && this.plan.type === "pillar" && this.pillar && this.pillar.k > 0) return false; // со столба не уйти
    const w = obs.warden;
    if (this.wardenBusy(w) || w.anger >= WARDEN.angerAngry || w.pose === "roaring") return false;
    const me = obs.me;
    if (!((me.inv.snowball ?? 0) > 0) || !me.onGround) return false;
    const d = Math.hypot(w.x - me.x, w.z - me.z);
    if (d < REFRESH_RANGE) return false;
    const remaining = this.angerUpTick + WARDEN.digCooldown - obs.tick;
    const tripTicks = ((d - REFRESH_RANGE + 4) / SPRINT_PER_TICK) * 1.5 + 40;
    return remaining < tripTicks + this.p.tripMargin;
  }

  startTrip(obs) {
    const nav = this.sa.bNav;
    const me = obs.me;
    const w = obs.warden;
    const start = nav.nodeAt(me.x, me.y, me.z);
    if (start < 0) return;
    this.trip = {
      stage: "plan",
      t0: obs.tick,
      gen: nav.pathGen(start, this.standCellNear(w.x, w.y, w.z), { target: [w.x, w.y, w.z], maxNodes: 4000 }, 250),
      path: null,
      follower: null,
      tries: 0,
    };
    this.events.trips++;
  }

  /** Назад по пройденной части пути вылазки; если путь ещё не найден — вылазка отменяется. */
  tripBack() {
    const T = this.trip;
    if (!T.path) {
      this.trip = null;
      return;
    }
    const back = T.path.slice(0, Math.min(T.path.length, T.follower.i + 1)).reverse();
    T.follower = new PathFollower(this.sa.bNav, back);
    T.stage = "back";
  }

  tickTrip(obs, a) {
    const T = this.trip;
    const me = obs.me;
    const w = obs.warden;
    const hostile = w.anger >= WARDEN.angerAngry || w.pose === "roaring";
    if (T.stage !== "back" && (hostile || obs.tick - T.t0 > TRIP_MAX)) {
      this.tripBack();
      if (!this.trip) return;
    }
    const stealth = this.needStealth(obs);
    if (T.stage === "plan") {
      a.sneak = stealth;
      const r = T.gen.next();
      if (!r.done) return;
      T.gen = null;
      if (r.value.path.length < 2) {
        this.trip = null;
        return;
      }
      T.path = r.value.path;
      T.follower = new PathFollower(this.sa.bNav, T.path);
      T.stage = "go";
    }
    if (T.stage === "go") {
      const d = Math.hypot(w.x - me.x, w.z - me.z);
      if (d < REFRESH_RANGE + 1 && obs.tick - this.lastThrowTick >= 20 && this.throwBeyond(obs, a)) {
        // гнев за снаряд считается, только если владелец ближе 30 блоков в момент, когда Варден услышал падение
        this.events.refreshes++;
        T.stage = "wait";
        return;
      }
      const r = T.follower.step(me, { stealth, sprint: !stealth });
      a.move = r.move;
      a.jump = r.jump;
      a.sneak = r.sneak || (!me.onGround && stealth);
      a.sprint = r.sprint;
      if (r.done || r.stuck) {
        a.move = null;
        if (++T.tries > 40) this.tripBack();
      }
      return;
    }
    if (T.stage === "wait") {
      a.sneak = true;
      if (obs.tick >= this.heardAt || Math.hypot(w.x - me.x, w.z - me.z) > REFRESH_RANGE + 2) this.tripBack();
      return;
    }
    // back: к месту, откуда вышли; затем прежняя фаза продолжается с того же места
    const r = T.follower.step(me, { stealth, sprint: !stealth });
    a.move = r.move;
    a.jump = r.jump;
    a.sneak = r.sneak || (!me.onGround && stealth);
    a.sprint = r.sprint;
    if (r.done || r.stuck) this.trip = null;
  }

  // ---------- бой ----------
  /** Лечение и еда. Возвращает true, если тик занят едой/питьём. */
  tryHeal(obs, a, safe) {
    const me = obs.me;
    if (me.using && me.using.kind !== "bow") {
      a.use = me.using.key;
      return true;
    }
    const hp = me.health + me.absorption;
    if (hp <= this.p.healAt) {
      for (const it of HEAL_ORDER) {
        if ((me.inv[it] ?? 0) > 0) {
          a.use = (it.startsWith("potion") ? "drink:" : "eat:") + it;
          return true;
        }
      }
    }
    if (safe && me.food <= this.p.eatFoodBelow) {
      for (const it of FOOD_ORDER) {
        if ((me.inv[it] ?? 0) > 0) {
          a.use = `eat:${it}`;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Стрельба, если есть чистый выстрел: натяжка, выпуск при полной. Чем дольше нет выстрела, тем меньше
   * требуется устойчивости к разбросу (промах стоит стрелы, а звук её падения тоже держит гнев Вардена).
   */
  shoot(obs, a) {
    const me = obs.me;
    const minRobust = this.noShot > ROBUST_RELAX_2 ? 0 : this.noShot > ROBUST_RELAX_1 ? Math.min(1, this.p.minRobust) : this.p.minRobust;
    const sol = arrowShot(this.world, me.x, me.eyeY - 0.1, me.z, obs.warden, { lead: this.p.aimLead, minRobust });
    if (!sol) return false;
    a.use = "bow";
    a.yaw = sol.yaw;
    a.pitch = sol.pitch;
    if (me.using && me.using.kind === "bow" && me.using.ticks >= this.p.drawTicks) {
      a.release = true;
      this.events.shots++;
      if (this.events.firstShotAt < 0) this.events.firstShotAt = obs.tick;
    }
    return true;
  }

  /** Подманивание: снежок в Вардена (попадание → +100 гнева → рёв → идёт к боту) или рядом с ним. */
  call(obs, a) {
    const w = obs.warden;
    const me = obs.me;
    if (!((me.inv.snowball ?? 0) > 0) || me.throwDelay > 0) return false;
    if (obs.tick - this.lastThrowTick < this.p.callGap) return false;
    const box = wardenBox(w);
    const ox = me.x;
    const oy = me.eyeY - 0.1;
    const oz = me.z;
    let plan = planThrow(this.world, ox, oy, oz, w.x, w.y + 1.4, w.z, box, { allowHit: true });
    if (!plan || (!plan.hit && (plan.err > 5 || !this.hears(w, ...plan.land, -1)))) {
      // упасть ближе к боту, но в пределах слышимости
      const d = Math.hypot(me.x - w.x, me.z - w.z) || 1;
      const k = Math.min(10, d - 2);
      const tx = w.x + ((me.x - w.x) / d) * k;
      const tz = w.z + ((me.z - w.z) / d) * k;
      plan = planThrow(this.world, ox, oy, oz, tx, w.y, tz, box, { allowHit: true });
      if (!plan || (!plan.hit && (plan.err > 4 || !this.hears(w, ...plan.land, -1)))) return false;
    }
    a.use = null;
    a.yaw = plan.yaw;
    a.pitch = plan.pitch;
    a.throwSnowball = true;
    this.lastThrowTick = obs.tick;
    this.events.calls++;
    return true;
  }

  tickEngage(obs, a) {
    const me = obs.me;
    const w = obs.warden;
    a.sneak = true;
    if (!this.plan) {
      this.shoot(obs, a);
      return;
    }
    if (this.plan.type === "pillar") this.engagePillar(obs, a);
    else this.engageTunnel(obs, a);
    void me;
    void w;
  }

  engagePillar(obs, a) {
    const me = obs.me;
    const w = obs.warden;
    const P = this.pillar;
    const cx = P.x + 0.5;
    const cz = P.z + 0.5;
    const onTop = me.y >= P.y0 + P.N - 0.5;
    if (this.tryHeal(obs, a, onTop)) return;
    if (this.wardenBusy(w)) return;
    if (this.shoot(obs, a)) {
      this.noShot = 0;
      return;
    }
    this.noShot++;
    // встать на край со стороны Вардена: стрела уходит вниз мимо столба. Если выстрела долго нет (Варден
    // за выступом), обойти 8 точек края, начиная с ближайших к направлению на Вардена
    const ux = w.x - cx;
    const uz = w.z - cz;
    const ul = Math.hypot(ux, uz);
    if (this.noShot > EDGE_SEARCH_START && ul > 0.25) {
      const base = Math.round(Math.atan2(uz, ux) / (Math.PI / 4));
      const k = Math.floor((this.noShot - EDGE_SEARCH_START) / EDGE_DWELL) % EDGE_ORDER.length;
      const ang = ((base + EDGE_ORDER[k]) * Math.PI) / 4;
      this.offset[0] = Math.max(-0.72, Math.min(0.72, Math.cos(ang) * 1.02));
      this.offset[1] = Math.max(-0.72, Math.min(0.72, Math.sin(ang) * 1.02));
    } else if (ul > 0.25) {
      this.offset[0] = Math.max(-0.72, Math.min(0.72, (ux / ul) * 0.75));
      this.offset[1] = Math.max(-0.72, Math.min(0.72, (uz / ul) * 0.75));
    }
    const mv = steer(me, cx + this.offset[0], cz + this.offset[1], 0.2);
    if (mv && Math.hypot(cx + this.offset[0] - me.x, cz + this.offset[1] - me.z) > 0.12) a.move = mv;
    else a.use = "bow";
    if (this.noShot > this.p.lureDelay && w.anger < WARDEN.angerAngry && w.pose !== "roaring" && this.call(obs, a)) a.move = null;
  }

  /** Клетка-цель для пути бота к точке (x, y, z): опора под ней на 0–4 блока ниже. -1, если нет. */
  standCellNear(x, y, z) {
    const nav = this.sa.bNav;
    const gx = Math.floor(x);
    const gz = Math.floor(z);
    for (let dy = 0; dy >= -4; dy--) {
      const gy = Math.floor(y + 1e-6) + dy;
      if (nav.standable(gx, gy, gz)) return this.world.idx(gx, gy, gz);
    }
    return -1;
  }

  /** Обрезка пути до maxLen блоков (по горизонтали плюс подъёмы). */
  truncatePath(path, maxLen) {
    const nav = this.sa.bNav;
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    let len = 0;
    let k = 1;
    for (; k < path.length; k++) {
      nav.coords(path[k - 1], a);
      nav.coords(path[k], b);
      len += Math.hypot(b[0] - a[0], b[2] - a[2]) + Math.abs(b[1] - a[1]);
      if (len > maxLen) break;
    }
    return path.slice(0, k);
  }

  /** Отход: назад по пройденной части пути подманивания, иначе прямо к безопасной клетке. */
  startRetreat() {
    this.mode = "retreat";
    this.lureGen = null;
    if (this.lurePath && this.follower && this.followerKind === "lure") {
      const back = this.lurePath.slice(0, Math.min(this.lurePath.length, this.follower.i + 1)).reverse();
      this.follower = new PathFollower(this.sa.bNav, back);
      this.followerKind = "retreat";
    } else {
      this.follower = null;
      this.followerKind = null;
    }
  }

  /**
   * Бой из тоннеля (или готовой ниши): режимы hold (в безопасной клетке с натянутым луком), lure (выход к устью
   * и дальше к Вардену, пока не появится чистый выстрел; в конце — снежок), retreat (назад, если Варден в ярости
   * или заряжает Sonic Boom, а бот не в безопасной клетке). Путь подманивания ищется A* по тикам (pathGen).
   */
  engageTunnel(obs, a) {
    const me = obs.me;
    const w = obs.warden;
    const t = obs.tick;
    const [sx, , sz] = this.safe;
    const cell = [Math.floor(me.x), Math.floor(me.y + 1e-6), Math.floor(me.z)];
    const exposed = !this.sa.safeAt(cell[0], cell[1], cell[2]);
    const charging = w.chargeTick >= 0 && t - w.chargeTick <= SONIC_BOOM.damageTick;
    const hostile = w.anger >= WARDEN.angerAngry || w.pose === "roaring";
    const dW = Math.hypot(me.x - w.x, me.z - w.z);
    if (!this.mode) this.mode = "hold";
    if (this.mode !== "retreat" && exposed && (charging || hostile || dW < 7)) this.startRetreat();
    if (this.mode === "retreat") {
      a.sneak = false;
      let done = false;
      if (this.follower) {
        const r = this.follower.step(me, { stealth: false, sprint: true });
        a.move = r.move;
        a.jump = r.jump;
        a.sprint = r.sprint;
        done = r.done || r.stuck;
      } else {
        a.move = steer(me, sx, sz, 0.4);
        a.sprint = !!a.move;
        done = !a.move;
      }
      if (done || !exposed) {
        this.mode = "hold";
        this.follower = null;
        this.followerKind = null;
        this.lurePath = null;
        this.noShot = 0;
      }
      if (!exposed && this.shoot(obs, a)) a.move = null;
      return;
    }
    if (this.tryHeal(obs, a, !exposed)) return;
    if (this.wardenBusy(w)) {
      a.move = steer(me, sx, sz, 0.4);
      return;
    }
    if ((!exposed || dW >= 7) && this.shoot(obs, a)) {
      this.noShot = 0;
      return;
    }
    this.noShot++;
    const urgent = t - this.angerUpTick > this.p.deadline;
    if (this.mode === "hold") {
      const mv = steer(me, sx, sz, 0.3);
      a.move = mv;
      if (!mv) a.use = "bow";
      if (hostile || !(this.noShot > this.p.lureDelay || urgent)) {
        this.lureGen = null;
        return;
      }
      if (!this.lureGen) {
        const nav = this.sa.bNav;
        const start = nav.nodeAt(me.x, me.y, me.z);
        if (start < 0) return;
        this.lureGen = nav.pathGen(start, this.standCellNear(w.x, w.y, w.z), { target: [w.x, w.y, w.z], maxNodes: 2500 }, 250);
        this.lureLen = this.p.lureMaxDist + (urgent ? 20 : 0);
      }
      const r = this.lureGen.next();
      if (!r.done) return;
      this.lureGen = null;
      const path = this.truncatePath(r.value.path, this.lureLen);
      if (path.length > 1) {
        this.lurePath = path;
        this.follower = new PathFollower(this.sa.bNav, path);
        this.followerKind = "lure";
        this.lureWait = 0;
        this.mode = "lure";
        this.events.excursions++;
      }
      return;
    }
    // lure
    if (hostile) {
      this.startRetreat();
      return;
    }
    const stealth = this.needStealth(obs);
    const r = this.follower.step(me, { stealth, sprint: !stealth });
    a.move = r.move;
    a.jump = r.jump;
    a.sneak = r.sneak || (!me.onGround && stealth);
    a.sprint = r.sprint;
    if (r.done || r.stuck) {
      a.move = null;
      this.lureWait++;
      if (!this.call(obs, a)) a.use = "bow";
      if (this.lureWait > 160) this.startRetreat();
    }
  }
}

/** Фабрика для runEpisode: makeController(obs0) → контроллер с параметрами params. */
export function controllerFactory(params = {}) {
  return (obs0) => new WardenController(obs0, params);
}
