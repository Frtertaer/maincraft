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
 * @param {boolean} [o.keepEvents] сохранить события режиссёра (для оверлея и проверок)
 */
export function runChaosStream({ seed, variant = "limiter", minutes = 30, drainMinutes = 12, strategy = "mixed", deepDarkShare = 0.5, stream = {}, timing = false, keepEvents = false }) {
  if (!VARIANTS.includes(variant)) throw new Error(`runChaosStream: неизвестный вариант ${variant}`);
  const scenes = new Rng(`chaos-scenes:${seed}`);
  const sim = new StreamSimulator({ seed, ...stream });
  const bus = new ViewerBus();
  const cfg = variantConfig(variant);
  const cd = variant === "none" ? null : new ChaosDirector({ seed, botName: "Бот", catalog: cfg.catalog, limiter: cfg.limiter });
  const lim = { ...LIMITER, ...cfg.limiter };
  const host = new ChaosHost({ seed });
  const totalTicks = Math.round((minutes + drainMinutes) * 60 * 20);
  const streamTicks = Math.round(minutes * 60 * 20);
  let tick = 0;
  let scene = 0;
  let matrix = null;
  let nemesis = null;
  let personas = {};
  let flushed = false;
  const out = {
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
  const lastDanger = { t: -Infinity };
  const events = keepEvents ? [] : null;
  const tickMs = timing ? [] : null;
  const chaosMs = timing ? [] : null;
  let peakTicks = 0;
  let logSeen = 0;
  const gateHist = []; // [t, risk] обновлений режиссёра — для проверки ворот риска
  while (tick < totalTicks) {
    scene++;
    const deep = scenes.chance(deepDarkShare);
    let policy = null;
    const s = new HunterSession({ strategy, seed, session: scene, matrix, nemesis, personas, policy: (w, m) => (policy = new StreamerPolicy(w, m, { strategy })) });
    const bridge = new WardenBridge(s.world, { seed: `${seed}:${scene}`, deepDark: deep });
    policy.bridge = bridge;
    host.attach({ session: s, bridge, policy });
    const terrain = hunterTerrain(s.world.grid);
    const world = s.world;
    let riskMax = 0;
    let killer = null;
    let sceneDeath = false;
    for (let k = 1; k <= SESSION_TICKS && tick < totalTicks; k++) {
      tick++;
      const t0 = timing ? performance.now() : 0;
      const alive = s.step();
      if (alive) {
        bridge.collect();
        bridge.step();
      }
      host.tick();
      for (const e of world.events) if (e.type === "bot_died") killer = e;
      const bot = world.bot;
      if (bot.alive) {
        const r = botRisk(world, bridge, terrain).risk;
        if (r > riskMax) riskMax = r;
        out.riskSum += r;
        out.riskN++;
        if (r >= 0.5) out.riskHigh++;
      }
      if (s.dir.menace.phase === "peak") peakTicks++;
      if (tick % 5 === 0) {
        const c0 = timing ? performance.now() : 0;
        const tSec = tick / 20;
        out.menaceSum += s.dir.menace.menace;
        out.menaceN++;
        if (tick <= streamTicks) {
          if (cd) sim.voting = cd.vote ? cd.vote.options.length : 0;
          for (const e of sim.advance(250)) bus.push(e);
        } else if (cd && !flushed) {
          cd.flush(tSec);
          flushed = true;
        }
        const incoming = bus.drain();
        if (cd) {
          for (const e of incoming) cd.ingest(e, tSec);
          const risk = variant === "riskless" ? 0 : bot.alive ? riskMax : 1;
          gateHist.push([tSec, risk]);
          const lure = variant === "limiter" ? lureRisk(world, bridge, terrain, cfg.catalog.warden_lure.distance[0]) : null;
          const projected = lure == null ? null : { warden_lure: lure };
          for (const a of cd.update(tSec, { risk, chaosAlive: host.chaosAlive(), projected })) {
            const r = host.execute(a, tSec);
            cd.ack(a.id, r.ok ? { ok: true, target: r.target } : { ok: false, reason: r.reason });
            const danger = cfg.catalog[a.effect].danger;
            if (r.ok && danger >= 2) {
              lastDanger.t = tSec;
              out.dangerFires.push({ t: tSec, effect: a.effect, danger, risk: +risk.toFixed(3) });
            }
          }
          // проверка правил лимитера по журналу режиссёра (только вариант limiter)
          for (; logSeen < cd.log.length; logSeen++) {
            const L = cd.log[logSeen];
            if (variant !== "limiter") continue;
            if (L.kind === "fire" && L.danger >= 2 && Math.max(risk, projected?.[L.effect] ?? 0) >= lim.holdRisk) out.violations.push({ rule: "hold", ...L, risk, projected: projected?.[L.effect] ?? null });
            if (L.kind === "start" && L.danger >= 1 && (projected?.[L.effect] ?? 0) >= lim.riskGate[L.danger]) out.violations.push({ rule: "projected", ...L, projected: projected[L.effect] });
            if (L.kind === "start" && L.danger >= 1) {
              // риск ниже ворот класса все последние calmSec секунд
              for (let j = gateHist.length - 1; j >= 0 && gateHist[j][0] > L.t - lim.calmSec; j--) {
                if (gateHist[j][1] >= lim.riskGate[L.danger]) {
                  out.violations.push({ rule: "gate", ...L, risk: gateHist[j][1] });
                  break;
                }
              }
            }
          }
          const ev = cd.drainEvents();
          if (events) events.push(...ev);
        }
        riskMax = 0;
        if (timing) chaosMs.push(performance.now() - c0);
      }
      if (timing) tickMs.push(performance.now() - t0);
      if (!world.bot.alive) {
        if (s.deathTick < 0) s.deathTick = k;
        sceneDeath = true;
        break;
      }
    }
    const r = s.finish();
    matrix = r.matrix;
    nemesis = r.nemesis;
    personas = r.personas;
    out.damageTaken += r.taken;
    const tSec = tick / 20;
    let by = null;
    if (sceneDeath) {
      out.deaths++;
      if (bridge.stats.kills > 0) by = "warden";
      else if (killer && host.isChaosMob(killer.by)) by = "chaos_mob";
      else if (killer && killer.by != null) by = "director";
      else by = "other";
      out.deathsBy[by]++;
      if (tSec - lastDanger.t <= ATTRIBUTION.afterSec) out.deathsAfterDanger++;
      if (by === "warden") out.wardenKills++;
    }
    out.scenes.push({
      scene,
      deep,
      ticks: r.ticks,
      died: sceneDeath,
      by,
      taken: r.taken,
      kills: r.kills,
      spawned: r.mobs.spawned,
      warden: { emerged: bridge.stats.emerged, heard: bridge.stats.heard, lures: bridge.stats.lures, lureHeard: bridge.stats.lureHeard, melee: bridge.stats.melee, booms: bridge.stats.booms },
      policy: { ...policy.stats },
    });
  }
  out.peakShare = +(peakTicks / Math.max(1, tick)).toFixed(4);
  out.ticks = tick;
  out.hours = tick / 20 / 3600;
  out.menace = +(out.menaceSum / Math.max(1, out.menaceN)).toFixed(4);
  out.risk = +(out.riskSum / Math.max(1, out.riskN)).toFixed(4);
  out.riskHighShare = +(out.riskHigh / Math.max(1, out.riskN)).toFixed(4);
  out.damagePerMin = +(out.damageTaken / (tick / 1200)).toFixed(3);
  out.host = host.stats;
  out.taunts = host.lines.length;
  out.stream = { ...sim.stats, value: +sim.stats.value.toFixed(2) };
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
  if (events) out.events = events;
  if (timing) out.timing = { tickMs, chaosMs };
  return out;
}
