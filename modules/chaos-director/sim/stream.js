/**
 * Песочница хаоса: стрим целиком. Поток зрителей (StreamSimulator → ViewerBus) → ChaosDirector (4 раза в секунду)
 * → ChaosHost → мир охотника (ИИ-Директор, личности Системы A без LLM, Варден M2) → ack. Риск бота для лимитера —
 * Hardcore Governor по снимку мира (максимум за 5 тиков между обновлениями режиссёра).
 *
 * Стрим — серия сцен по 3 минуты (3600 тиков) на одной арене сида; смерть бота заканчивает сцену, следующая
 * начинается с полным здоровьем и запасами (новая жизнь). Матрица анти-сыра, память немезид и их характеры
 * переходят из сцены в сцену, как в runScenario. Доля сцен «глубокая тьма» (Варден) — deepDarkShare, по сиду.
 * Донаты идут minutes минут, потом режиссёр закрывает копилки (flush) и стрим длится ещё drainMinutes: заказы
 * в очереди доигрываются. Все варианты одного сида идут одно и то же время на тех же сценах.
 *
 * ChaosStream идёт по тику (step), чтобы песочницу можно было крутить в реальном времени (Web Worker оверлея,
 * 20 Гц); runChaosStream — тот же стрим целиком за один вызов (бенчмарк). После каждого тика открыто, что в нём
 * произошло: события режиссёра (chaosEvents), события ИИ-Директора (dirEvents), действия хоста (fired),
 * риск бота (risk), начало сцены (sceneStarted) — только для показа, на ход стрима это не влияет.
 *
 * Варианты режиссёра:
 * - none — без хаоса (контроль: только ИИ-Директор и Варден);
 * - limiter — лимитер M4.1a, риск от Governor и прогноз риска приманки (Варден в точке, куда придёт);
 * - riskless — тот же лимитер, но риск всегда 0 (ворота риска и удержание не работают);
 * - naive — без лимитера: кулдауны 0, без паузы, жетонов, ворот риска, удержания и предела немезид
 *   (предупреждение перед срабатыванием остаётся — это часть воздействия, а не лимитера).
 */
import { Rng } from "../../core/src/rng.js";
import { percentile } from "../../core/src/stats.js";
import { HunterSession, SESSION_TICKS } from "../../ai-director/sim/hunter.js";
import { ChaosDirector } from "../src/director.js";
import { CATALOG } from "../src/catalog.js";
import { LIMITER } from "../src/limiter.js";
import { ViewerBus } from "../src/bus.js";
import { StreamSimulator } from "../src/sim.js";
import { WardenBridge } from "./warden.js";
import { StreamerPolicy } from "./policy.js";
import { ChaosHost } from "./host.js";
import { hunterTerrain, botRisk, lureRisk } from "./risk.js";

export const VARIANTS = Object.freeze(["none", "limiter", "riskless", "naive"]);

/** Каталог и параметры лимитера для варианта. */
export function variantConfig(variant) {
  if (variant === "naive") {
    const catalog = Object.fromEntries(Object.entries(CATALOG).map(([k, e]) => [k, { ...e, cooldown: 0 }]));
    const limiter = { gapSec: 0, bucketCap: 1e9, refillPerSec: 1e9, cooldownGamma: 0, riskGate: [Infinity, Infinity, Infinity, Infinity], calmSec: 0, holdRisk: Infinity, maxChaosAlive: Infinity };
    return { catalog, limiter };
  }
  return { catalog: CATALOG, limiter: {} };
}

/** Смерть «от хаоса»: добивающий удар немезиды зрителей или смерть в течение afterSec после опасного воздействия. */
export const ATTRIBUTION = Object.freeze({ afterSec: 30 });

const NONE = Object.freeze([]);

/**
 * Стрим хаоса по тикам 50 мс. step() продвигает песочницу на тик и выставляет события этого тика:
 * chaosEvents (режиссёр хаоса), dirEvents (ИИ-Директор), fired (вызовы хоста с результатом), risk (риск
 * Hardcore Governor), sceneStarted и sceneEnded. Поля живут до следующего step(): их читает оверлей (SandboxFeed).
 * runChaosStream — тот же расчёт за один вызов, итоги совпадают.
 */
export class ChaosStream {
  /**
   * @param {object} o
   * @param {string} o.seed
   * @param {string} [o.variant] VARIANTS
   * @param {number} [o.minutes] сколько минут идут донаты
   * @param {number} [o.drainMinutes] сколько стрим длится после
   * @param {string} [o.strategy] стратегия бота
   * @param {number} [o.deepDarkShare] доля сцен с Варденом
   * @param {object} [o.stream] параметры StreamSimulator
   * @param {boolean} [o.timing] замер времени: тик сцены целиком и обновление режиссёра с хостом
   * @param {boolean} [o.keepEvents] сохранить события режиссёра (для проверок)
   */
  constructor({ seed, variant = "limiter", minutes = 30, drainMinutes = 12, strategy = "mixed", deepDarkShare = 0.5, stream = {}, timing = false, keepEvents = false }) {
    if (!VARIANTS.includes(variant)) throw new Error(`ChaosStream: неизвестный вариант ${variant}`);
    this.seed = seed;
    this.variant = variant;
    this.strategy = strategy;
    this.deepDarkShare = deepDarkShare;
    this.scenesRng = new Rng(`chaos-scenes:${seed}`);
    this.sim = new StreamSimulator({ seed, ...stream });
    this.bus = new ViewerBus();
    this.cfg = variantConfig(variant);
    this.cd = variant === "none" ? null : new ChaosDirector({ seed, botName: "Бот", catalog: this.cfg.catalog, limiter: this.cfg.limiter });
    this.lim = { ...LIMITER, ...this.cfg.limiter };
    this.host = new ChaosHost({ seed });
    this.totalTicks = Math.round((minutes + drainMinutes) * 60 * 20);
    this.streamTicks = Math.round(minutes * 60 * 20);
    this.tick = 0;
    this.scene = 0;
    this.matrix = null;
    this.nemesis = null;
    this.personas = {};
    this.flushed = false;
    this.out = {
      seed,
      variant,
      minutes,
      drainMinutes,
      scenes: [],
      deaths: 0,
      deathsBy: { director: 0, chaos_mob: 0, warden: 0, other: 0 },
      deathsAfterDanger: 0,
      damageTaken: 0,
      menaceSum: 0,
      menaceN: 0,
      peakShare: 0,
      riskSum: 0,
      riskN: 0,
      riskHigh: 0,
      dangerFires: [], // {t, effect, danger, risk}
      violations: [],
      wardenKills: 0,
    };
    this.lastDanger = -Infinity;
    this.events = keepEvents ? [] : null;
    this.timing = timing;
    this.tickMs = timing ? [] : null;
    this.chaosMs = timing ? [] : null;
    this.peakTicks = 0;
    this.logSeen = 0;
    this.gateHist = []; // [t, risk] обновлений режиссёра — для проверки ворот риска
    /** Текущая сцена: {s, bridge, policy, world, terrain, deep, k, riskMax, killer} или null между сценами. */
    this.cur = null;
    this.final = null;
    // что произошло на последнем тике (для показа)
    this.risk = 0;
    this.chaosEvents = NONE;
    this.dirEvents = NONE;
    this.fired = NONE;
    this.sceneStarted = false;
    this.sceneEnded = null; // {scene, died, by} — сцена закончилась на этом тике
  }

  get done() {
    return this.tick >= this.totalTicks;
  }

  /** Сессия охотника текущей сцены (мир, ИИ-Директор, Система A) или null. */
  get session() {
    return this.cur?.s ?? null;
  }

  get world() {
    return this.cur?.world ?? null;
  }

  get bridge() {
    return this.cur?.bridge ?? null;
  }

  startScene() {
    this.scene++;
    const deep = this.scenesRng.chance(this.deepDarkShare);
    let policy = null;
    const strategy = this.strategy;
    const s = new HunterSession({ strategy, seed: this.seed, session: this.scene, matrix: this.matrix, nemesis: this.nemesis, personas: this.personas, policy: (w, m) => (policy = new StreamerPolicy(w, m, { strategy })) });
    const bridge = new WardenBridge(s.world, { seed: `${this.seed}:${this.scene}`, deepDark: deep });
    policy.bridge = bridge;
    this.host.attach({ session: s, bridge, policy });
    this.cur = { s, bridge, policy, world: s.world, terrain: hunterTerrain(s.world.grid), deep, k: 0, riskMax: 0, killer: null };
  }

  /**
   * Один тик (50 мс). Новая сцена начинается сама; смерть бота или конец 3 минут закрывают сцену.
   * @returns {boolean} false — стрим закончился (тик не сделан)
   */
  step() {
    this.sceneStarted = false;
    this.sceneEnded = null;
    this.chaosEvents = NONE;
    this.fired = NONE;
    if (this.tick >= this.totalTicks) return false;
    if (!this.cur) {
      this.startScene();
      this.sceneStarted = true;
    }
    const c = this.cur;
    const out = this.out;
    const timing = this.timing;
    c.k++;
    const tick = ++this.tick;
    const t0 = timing ? performance.now() : 0;
    const s = c.s;
    const bridge = c.bridge;
    const world = c.world;
    const alive = s.step();
    this.dirEvents = s.lastEvents ?? NONE;
    if (alive) {
      bridge.collect();
      bridge.step();
    }
    this.host.tick();
    for (const e of world.events) if (e.type === "bot_died") c.killer = e;
    const bot = world.bot;
    if (bot.alive) {
      const r = botRisk(world, bridge, c.terrain).risk;
      this.risk = r;
      if (r > c.riskMax) c.riskMax = r;
      out.riskSum += r;
      out.riskN++;
      if (r >= 0.5) out.riskHigh++;
    } else this.risk = 1;
    if (s.dir.menace.phase === "peak") this.peakTicks++;
    if (tick % 5 === 0) {
      const c0 = timing ? performance.now() : 0;
      this.update(c, tick / 20);
      c.riskMax = 0;
      if (timing) this.chaosMs.push(performance.now() - c0);
    }
    if (timing) this.tickMs.push(performance.now() - t0);
    if (!world.bot.alive) {
      if (s.deathTick < 0) s.deathTick = c.k;
      this.endScene(true);
    } else if (c.k >= SESSION_TICKS || this.tick >= this.totalTicks) this.endScene(false);
    return true;
  }

  /** Обновление режиссёра (раз в 5 тиков): донаты из потока, лимитер, хост, проверка правил лимитера. */
  update(c, tSec) {
    const out = this.out;
    const cd = this.cd;
    const bot = c.world.bot;
    out.menaceSum += c.s.dir.menace.menace;
    out.menaceN++;
    if (this.tick <= this.streamTicks) {
      if (cd) this.sim.voting = cd.vote ? cd.vote.options.length : 0;
      for (const e of this.sim.advance(250)) this.bus.push(e);
    } else if (cd && !this.flushed) {
      cd.flush(tSec);
      this.flushed = true;
    }
    const incoming = this.bus.drain();
    if (!cd) return;
    const variant = this.variant;
    const cfg = this.cfg;
    const lim = this.lim;
    const host = this.host;
    for (const e of incoming) cd.ingest(e, tSec);
    const risk = variant === "riskless" ? 0 : bot.alive ? c.riskMax : 1;
    this.gateHist.push([tSec, risk]);
    const lure = variant === "limiter" ? lureRisk(c.world, c.bridge, c.terrain, cfg.catalog.warden_lure.distance[0]) : null;
    const projected = lure == null ? null : { warden_lure: lure };
    const fired = [];
    for (const a of cd.update(tSec, { risk, chaosAlive: host.chaosAlive(), projected })) {
      const r = host.execute(a, tSec);
      cd.ack(a.id, r.ok ? { ok: true, target: r.target } : { ok: false, reason: r.reason });
      fired.push({ action: a, result: r });
      const danger = cfg.catalog[a.effect].danger;
      if (r.ok && danger >= 2) {
        this.lastDanger = tSec;
        out.dangerFires.push({ t: tSec, effect: a.effect, danger, risk: +risk.toFixed(3) });
      }
    }
    this.fired = fired;
    // проверка правил лимитера по журналу режиссёра (только вариант limiter)
    for (; this.logSeen < cd.log.length; this.logSeen++) {
      const L = cd.log[this.logSeen];
      if (variant !== "limiter") continue;
      if (L.kind === "fire" && L.danger >= 2 && Math.max(risk, projected?.[L.effect] ?? 0) >= lim.holdRisk) out.violations.push({ rule: "hold", ...L, risk, projected: projected?.[L.effect] ?? null });
      if (L.kind === "start" && L.danger >= 1 && (projected?.[L.effect] ?? 0) >= lim.riskGate[L.danger]) out.violations.push({ rule: "projected", ...L, projected: projected[L.effect] });
      if (L.kind === "start" && L.danger >= 1) {
        // риск ниже ворот класса все последние calmSec секунд
        const gateHist = this.gateHist;
        for (let j = gateHist.length - 1; j >= 0 && gateHist[j][0] > L.t - lim.calmSec; j--) {
          if (gateHist[j][1] >= lim.riskGate[L.danger]) {
            out.violations.push({ rule: "gate", ...L, risk: gateHist[j][1] });
            break;
          }
        }
      }
    }
    const ev = cd.drainEvents();
    this.chaosEvents = ev;
    if (this.events) this.events.push(...ev);
  }

  endScene(sceneDeath) {
    const c = this.cur;
    this.cur = null;
    const out = this.out;
    const s = c.s;
    const bridge = c.bridge;
    const r = s.finish();
    this.matrix = r.matrix;
    this.nemesis = r.nemesis;
    this.personas = r.personas;
    out.damageTaken += r.taken;
    const tSec = this.tick / 20;
    let by = null;
    if (sceneDeath) {
      out.deaths++;
      if (bridge.stats.kills > 0) by = "warden";
      else if (c.killer && this.host.isChaosMob(c.killer.by)) by = "chaos_mob";
      else if (c.killer && c.killer.by != null) by = "director";
      else by = "other";
      out.deathsBy[by]++;
      if (tSec - this.lastDanger <= ATTRIBUTION.afterSec) out.deathsAfterDanger++;
      if (by === "warden") out.wardenKills++;
    }
    out.scenes.push({
      scene: this.scene,
      deep: c.deep,
      ticks: r.ticks,
      died: sceneDeath,
      by,
      taken: r.taken,
      kills: r.kills,
      spawned: r.mobs.spawned,
      warden: { emerged: bridge.stats.emerged, heard: bridge.stats.heard, lures: bridge.stats.lures, lureHeard: bridge.stats.lureHeard, melee: bridge.stats.melee, booms: bridge.stats.booms },
      policy: { ...c.policy.stats },
    });
    this.sceneEnded = { scene: this.scene, died: sceneDeath, by };
  }

  /** Итог стрима (как у runChaosStream). Считается один раз; незаконченная сцена закрывается без смерти. */
  result() {
    if (this.final) return this.final;
    if (this.cur) this.endScene(false);
    const out = this.out;
    const tick = this.tick;
    const host = this.host;
    const cd = this.cd;
    out.peakShare = +(this.peakTicks / Math.max(1, tick)).toFixed(4);
    out.ticks = tick;
    out.hours = tick / 20 / 3600;
    out.menace = +(out.menaceSum / Math.max(1, out.menaceN)).toFixed(4);
    out.risk = +(out.riskSum / Math.max(1, out.riskN)).toFixed(4);
    out.riskHighShare = +(out.riskHigh / Math.max(1, out.riskN)).toFixed(4);
    out.damagePerMin = +(out.damageTaken / (tick / 1200)).toFixed(3);
    out.host = host.stats;
    out.taunts = host.lines.length;
    out.stream = { ...this.sim.stats, value: +this.sim.stats.value.toFixed(2) };
    if (cd) {
      const lat = cd.latencies;
      out.audit = cd.audit();
      out.director = { ...cd.stats, value: +cd.stats.value.toFixed(2) };
      out.latency = lat.length ? { n: lat.length, p50: +percentile(lat, 50).toFixed(2), p95: +percentile(lat, 95).toFixed(2), max: +Math.max(...lat).toFixed(2) } : { n: 0 };
      out.latencies = lat.map((v) => +v.toFixed(2));
      out.queueLeft = cd.queue.length;
      out.poolsLeft = Object.keys(cd.pools).length;
      out.fires = cd.log.filter((L) => L.kind === "done").reduce((acc, L) => ((acc[L.effect] = (acc[L.effect] ?? 0) + 1), acc), {});
      // минимальный интервал между началами опасных (класс ≥ 2)
      const starts = cd.log.filter((L) => L.kind === "start" && L.danger >= 2).map((L) => L.t);
      let minGap = Infinity;
      for (let i = 1; i < starts.length; i++) minGap = Math.min(minGap, starts[i] - starts[i - 1]);
      out.minDangerGap = starts.length > 1 ? +minGap.toFixed(2) : null;
    }
    delete out.menaceSum;
    delete out.menaceN;
    delete out.riskSum;
    delete out.riskN;
    delete out.riskHigh;
    if (this.events) out.events = this.events;
    if (this.timing) out.timing = { tickMs: this.tickMs, chaosMs: this.chaosMs };
    this.final = out;
    return out;
  }
}

/**
 * Стрим целиком за один вызов (параметры — как у ChaosStream).
 * @returns {object} итог: смерти и их причины, риск, угроза, воздействия, бухгалтерия режиссёра, нарушения лимитера
 */
export function runChaosStream(opts) {
  const cs = new ChaosStream(opts);
  while (cs.step());
  return cs.result();
}
