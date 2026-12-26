/**
 * WardenTactic — бой с Варденом для любого бота Mineflayer 4.x на 1.21.1 одним вызовом: проверка снаряжения,
 * прогрев JIT, адаптер (снимок мира → контроллер → управление), исход боя, уборка за собой.
 *
 * Система B: решения — только по наблюдению и номеру тика physicsTick, без LLM, без часов и случайностей.
 * performance.now — только в статистике времени тика. Тайм-аут — тоже в тиках.
 *
 *   const tactic = new WardenTactic(bot);            // веса — weights/warden-tactics.json модуля
 *   await tactic.prepare();                          // прогрев заранее, пока Вардена нет (раз на процесс)
 *   const check = tactic.canEngage();                // {ok, reasons, warnings, warden, distance}
 *   const r = await tactic.engage();                 // {outcome: "win" | "death" | "dug" | ..., ticks, used, plan…}
 *   tactic.abort("agent");                           // досрочно: outcome "aborted"
 *
 * На время боя управление ботом принадлежит тактике: агент не должен ставить цели pathfinder, жать клавиши и
 * брать предметы, пока tactic.active (подробно — docs/WARDEN_AGENT_INTEGRATION.md).
 */
import { EventEmitter } from "node:events";
import { WardenAdapter, META, countInventory, poseOf, enchantLevel } from "../adapter/mineflayer.js";
import { BOT_ENGINE, engineOf } from "../src/engines.js";
import { loadWeights } from "../src/weights.js";
import { potionWireCheck } from "../adapter/protocol-fix.js";

/** Версия пакета тактики (scripts/pack-warden-tactic.mjs пишет её в package.json копии). */
export const TACTIC_VERSION = "1.0.0";

/** Исходы боя. */
export const TACTIC_OUTCOME = Object.freeze({
  WIN: "win", // Варден убит
  DEATH: "death", // бот погиб
  DUG: "dug", // Варден закопался (ушёл под землю)
  LOST: "lost", // Варден пропал из вида живым и не вернулся за lostTicks (дальность отслеживания, телепорт, выгрузка)
  TIMEOUT: "timeout", // не уложились в maxTicks
  ABORTED: "aborted", // abort() агента
  DISCONNECTED: "disconnected", // бот отключился (end, kicked)
  ERROR: "error", // контроллер или адаптер падали errorTicks тиков подряд (adapter_errors) или bot.dig() отказывал (dig_failed)
  REFUSED: "refused", // бой не начат, причины — reasons
});

const FOOD = ["steak", "bread", "golden_carrot", "golden_apple", "enchanted_golden_apple"];

/** Прогрев — один на процесс и движок: горячий код анализа и контроллера компилируется до первого настоящего тика. */
const prepared = new Map(); // движок → {promise, done}

/**
 * Прогреть тактику (раз на процесс и движок; повторные вызовы ждут первый).
 * @param {object} [o]
 * @param {"js"|"wasm"} [o.engine] движок (src/engines.js)
 * @param {"sim"|"none"|((params: object) => unknown)} [o.warmup] "sim" — эпизоды симулятора (src/warmup.js,
 *   грузится лениво); "none" — без прогрева; функция — свой прогрев
 * @param {object} [o.params] параметры тактики
 * @returns {Promise<{kind: string, ms: number, detail?: unknown}>}
 */
export function prepareTactic({ engine = BOT_ENGINE, warmup = "sim", params = {} } = {}) {
  const known = prepared.get(engine);
  if (known) return known.promise;
  const state = { promise: prepareEngine(engine, warmup, params), done: false };
  prepared.set(engine, state);
  state.promise.then(
    () => {
      state.done = true;
    },
    () => prepared.delete(engine), // упавший прогрев можно повторить
  );
  return state.promise;
}

async function prepareEngine(engine, warmup, params) {
  const t0 = performance.now();
  if (warmup === "none") return { kind: "none", ms: 0 };
  if (typeof warmup === "function") {
    const detail = await warmup(params);
    return { kind: "custom", ms: performance.now() - t0, detail };
  }
  if (warmup !== "sim") throw new Error(`prepareTactic: warmup "${warmup}" — ожидается "sim", "none" или функция`);
  const mod = await import("../src/warmup.js");
  const detail = mod.warmup({ engine, params });
  return { kind: "sim", ms: performance.now() - t0, detail };
}

/** Прогрев движка закончен. */
export function isPrepared(engine = BOT_ENGINE) {
  return prepared.get(engine)?.done ?? false;
}

/** Ближайший Варден в радиусе radius от бота (или null). */
export function findWarden(bot, radius = Infinity) {
  const me = bot.entity?.position;
  if (!me) return null;
  let best = null;
  let bd = radius;
  for (const e of Object.values(bot.entities ?? {})) {
    if (e?.name !== "warden" || e.isValid === false) continue;
    const d = e.position.distanceTo(me);
    if (d <= bd) {
      best = e;
      bd = d;
    }
  }
  return best;
}

/**
 * Снаряжение для тактики. reasons — без этого бой не начинается; warnings — бой возможен, но часть планов
 * недоступна или рискованнее.
 * @returns {{ok: boolean, reasons: string[], warnings: string[], inv: object}}
 */
export function checkLoadout(bot) {
  const items = bot.inventory?.items?.() ?? [];
  const inv = countInventory(bot);
  const reasons = [];
  const warnings = [];
  const bow = items.find((it) => it.name === "bow");
  if (!bow) reasons.push("no_bow");
  if (!((inv.arrow ?? 0) > 0)) reasons.push("no_arrows");
  const blocks = (inv.wool ?? 0) + (inv.cobbled_deepslate ?? 0) + (inv.deepslate_bricks ?? 0);
  if (blocks === 0) warnings.push("no_blocks"); // столба не будет: только готовые места и тоннель
  else if (!((inv.wool ?? 0) > 0)) warnings.push("no_wool"); // столб из камня слышен Вардену
  if (!items.some((it) => it.name.endsWith("_pickaxe"))) warnings.push("no_pickaxe"); // тоннеля не будет
  if (!((inv.snowball ?? 0) > 0)) warnings.push("no_snowballs"); // ни отвлечения, ни подманивания снежком
  if (!FOOD.some((k) => (inv[k] ?? 0) > 0)) warnings.push("no_food");
  const infinity = bow && hasInfinity(bow, bot.registry);
  if (!infinity && (inv.arrow ?? 0) > 0 && inv.arrow < 48) warnings.push("few_arrows"); // в среднем уходит 37 стрел
  if (typeof bot.health === "number" && bot.health < 14) warnings.push("low_health");
  if (potionWireCheck(bot) === false) warnings.push("potions_unreadable"); // 1.21.1 без patchMinecraftData: зелий бот не видит
  return { ok: reasons.length === 0, reasons, warnings, inv };
}

function hasInfinity(bow, registry) {
  return enchantLevel(bow, "infinity", registry) > 0;
}

export class WardenTactic extends EventEmitter {
  /**
   * @param {object} bot бот Mineflayer 4.x (1.21.1) или совместимый мок (adapter/simbot.js)
   * @param {object} [o]
   * @param {object} [o.params] параметры тактики; по умолчанию — веса модуля (weights/warden-tactics.json)
   * @param {string|URL} [o.weights] свой файл весов
   * @param {"js"|"wasm"} [o.engine] чем считать решения (src/engines.js): решения одни, время тика разное
   * @param {"sim"|"none"|Function} [o.warmup] прогрев JIT (prepareTactic)
   * @param {number} [o.maxTicks] предел боя в тиках physicsTick (12 000 — 10 минут, как в симуляторе)
   * @param {number} [o.engageRadius] Варден дальше — canEngage отказывает (no_warden)
   * @param {number} [o.errorTicks] столько тиков подряд с ошибкой адаптера или новым отказом bot.dig() — исход "error"
   * @param {number} [o.lostTicks] сколько ждать, пока живой Варден снова станет виден (Paper по умолчанию отслеживает
   *   монстров в 48 блоках: entity-tracking-range в spigot.yml); пока его не видно, бот стоит на месте
   * @param {boolean} [o.pauseOthers] на старте и в конце снять цель pathfinder и отпустить клавиши
   * @param {(bot) => void} [o.onPause] свой стоп для плагинов агента (pvp, автоеда…) на время боя
   * @param {(bot) => void} [o.onResume] вернуть их после боя
   * @param {object} [o.adapter] настройки WardenAdapter (size, below)
   * @param {(bot, o) => WardenAdapter} [o.adapterFactory] замена адаптера (тесты)
   */
  constructor(bot, { params, weights, engine = BOT_ENGINE, warmup = "sim", maxTicks = 12000, engageRadius = 48, errorTicks = 20, lostTicks = 600, pauseOthers = true, onPause = null, onResume = null, adapter = {}, adapterFactory = null } = {}) {
    super();
    this.bot = bot;
    this.params = params ?? (weights ? loadWeights(weights) : loadWeights())?.params ?? {};
    this.engine = engine;
    this.Controller = engineOf(engine).Controller;
    this.warmup = warmup;
    this.maxTicks = maxTicks;
    this.engageRadius = engageRadius;
    this.errorTicks = errorTicks;
    this.lostTicks = lostTicks;
    this.pauseOthers = pauseOthers;
    this.onPause = onPause;
    this.onResume = onResume;
    this.adapterOptions = adapter;
    this.adapterFactory = adapterFactory ?? ((b, o) => new WardenAdapter(b, o));
    this.active = false;
    this.adapter = null;
    this.fight = null;
  }

  /** Прогрев (раз на процесс): вызвать при старте бота, а не рядом с Варденом — прогрев занимает основной поток. */
  prepare() {
    return prepareTactic({ engine: this.engine, warmup: this.warmup, params: this.params });
  }

  /**
   * Можно ли начать бой сейчас.
   * @param {object} [o]
   * @param {object} [o.warden] сущность Вардена; по умолчанию — ближайший в engageRadius
   */
  canEngage({ warden = null } = {}) {
    const bot = this.bot;
    const reasons = [];
    if (this.active) reasons.push("busy");
    if (!bot.entity) reasons.push("not_spawned");
    else if (typeof bot.health === "number" && bot.health <= 0) reasons.push("dead");
    const W = warden ?? (bot.entity ? findWarden(bot, this.engageRadius) : null);
    const distance = W && bot.entity ? W.position.distanceTo(bot.entity.position) : null;
    if (!W || W.isValid === false) reasons.push("no_warden");
    else if (distance > this.engageRadius) reasons.push("too_far");
    const lo = bot.inventory ? checkLoadout(bot) : { ok: false, reasons: ["no_inventory"], warnings: [], inv: {} };
    reasons.push(...lo.reasons);
    return { ok: reasons.length === 0, reasons, warnings: lo.warnings, warden: W ?? null, distance, inv: lo.inv };
  }

  /**
   * Бой до исхода. Промис не отклоняется: всё, что пошло не так, — в outcome и reason.
   * @param {object} [o]
   * @param {object} [o.warden] сущность Вардена (по умолчанию — ближайший в engageRadius)
   * @param {number} [o.maxTicks] предел этого боя
   * @returns {Promise<object>} итог: outcome, reason, ticks, plan, phases, used, gained, timing, adapter…
   */
  async engage({ warden = null, maxTicks = this.maxTicks } = {}) {
    const check = this.canEngage({ warden });
    if (!check.ok) return { outcome: TACTIC_OUTCOME.REFUSED, reason: check.reasons[0], reasons: check.reasons, warnings: check.warnings, ticks: 0 };
    this.active = true; // занято сразу: второй engage во время прогрева получит busy
    if (!isPrepared(this.engine)) {
      // прогрев не сделан заранее — сейчас (бой начнётся после него); прогретый процесс стартует в этом же тике
      try {
        await this.prepare();
      } catch (err) {
        this.active = false;
        return { outcome: TACTIC_OUTCOME.ERROR, reason: "warmup_failed", error: String(err?.stack ?? err), ticks: 0 };
      }
    }
    const W = check.warden;
    if (W.isValid === false || !this.bot.entities?.[W.id]) {
      this.active = false;
      return { outcome: TACTIC_OUTCOME.REFUSED, reason: "no_warden", reasons: ["no_warden"], warnings: check.warnings, ticks: 0 };
    }
    return new Promise((resolve) => this.begin(W, maxTicks, check, resolve));
  }

  /** Досрочно закончить бой (outcome "aborted"). false — боя нет. */
  abort(reason = "aborted") {
    if (!this.fight) return false;
    this.finish(TACTIC_OUTCOME.ABORTED, reason);
    return true;
  }

  /** Состояние для HUD и логов агента. */
  status() {
    const f = this.fight;
    const ctl = this.adapter?.ctl;
    return {
      active: this.active,
      phase: ctl?.phase ?? null,
      plan: ctl?.plan?.type ?? null,
      ticks: f?.ticks ?? 0,
      warden: f ? { id: f.wardenId, hp: f.hp, pose: f.pose, anger: f.anger, visible: f.lostAt === null } : null,
    };
  }

  // ---------- бой ----------
  begin(W, maxTicks, check, resolve) {
    const bot = this.bot;
    const startInv = countInventory(bot);
    if (this.pauseOthers) this.pause();
    this.onPause?.(bot);
    let ad;
    try {
      ad = this.adapterFactory(bot, { ...this.adapterOptions, params: this.params, Controller: this.Controller, warden: W });
      ad.start();
    } catch (err) {
      this.resume();
      this.active = false;
      resolve({ outcome: TACTIC_OUTCOME.ERROR, reason: "adapter_start", error: String(err?.stack ?? err), ticks: 0 });
      return;
    }
    this.adapter = ad;
    const f = {
      resolve,
      wardenId: W.id,
      warden: W,
      maxTicks,
      startInv,
      ticks: 0,
      hp: W.metadata?.[META.health] ?? null,
      pose: poseOf(W.metadata?.[META.pose]),
      anger: W.metadata?.[META.wardenAnger] ?? 0,
      phase: ad.ctl?.phase ?? null,
      phases: [{ phase: ad.ctl?.phase ?? null, tick: 0 }],
      errors: ad.stats?.errors ?? 0,
      errStreak: 0,
      digFails: ad.stats?.digFails ?? 0,
      digStreak: 0, // тиков подряд с новым отказом bot.dig()
      lostAt: null, // тик, когда живой Варден пропал из вида
      outOfView: [], // [{from, to}] — сколько его не было видно
      listeners: [],
    };
    this.fight = f;
    const on = (emitter, ev, fn) => {
      emitter.on(ev, fn);
      f.listeners.push([emitter, ev, fn]);
    };
    // после адаптера: его physicsTick подписан в start(), этот — следом, в том же тике
    on(bot, "physicsTick", () => this.onTick());
    on(bot, "entityDead", (e) => {
      if (e?.id !== f.wardenId) return;
      f.hp = 0; // entity_status 3 может прийти раньше метаданных здоровья
      this.finish(TACTIC_OUTCOME.WIN, "warden_dead");
    });
    on(bot, "entityGone", (e) => {
      if (e?.id !== f.wardenId) return;
      if (typeof f.hp === "number" && f.hp <= 0) this.finish(TACTIC_OUTCOME.WIN, "warden_dead");
      else if (f.pose === "digging") this.finish(TACTIC_OUTCOME.DUG, "warden_dug");
      else if (f.lostAt === null) f.lostAt = f.ticks; // живой ушёл из дальности отслеживания: ждём lostTicks
    });
    on(bot, "entitySpawn", (e) => {
      if (f.lostAt === null || e?.id !== f.wardenId) return;
      f.outOfView.push({ from: f.lostAt, to: f.ticks });
      f.lostAt = null;
      f.warden = e;
      ad.rebindWarden?.(e);
    });
    on(bot, "death", () => this.finish(TACTIC_OUTCOME.DEATH, "bot_died"));
    on(bot, "end", (why) => this.finish(TACTIC_OUTCOME.DISCONNECTED, `end:${why ?? ""}`));
    on(bot, "kicked", (why) => this.finish(TACTIC_OUTCOME.DISCONNECTED, `kicked:${typeof why === "string" ? why : JSON.stringify(why)}`));
    this.emit("start", { warden: W, check, snapshot: ad.snapshotInfo ?? null, plan: null });
  }

  onTick() {
    const f = this.fight;
    if (!f) return;
    f.ticks++;
    const ad = this.adapter;
    const W = f.warden;
    const md = W.metadata ?? [];
    if (typeof md[META.health] === "number") f.hp = md[META.health];
    f.pose = poseOf(md[META.pose]);
    f.anger = md[META.wardenAnger] ?? f.anger;
    const phase = ad.ctl?.phase ?? null;
    if (phase !== f.phase) {
      f.phase = phase;
      f.phases.push({ phase, tick: f.ticks });
      this.emit("phase", { phase, tick: f.ticks, plan: ad.ctl?.planSummary?.() ?? null });
    }
    const errors = ad.stats?.errors ?? 0;
    f.errStreak = errors > f.errors ? f.errStreak + 1 : 0;
    f.errors = errors;
    const digFails = ad.stats?.digFails ?? 0;
    f.digStreak = digFails > f.digFails ? f.digStreak + 1 : 0;
    f.digFails = digFails;
    if (typeof f.hp === "number" && f.hp <= 0) return this.finish(TACTIC_OUTCOME.WIN, "warden_dead");
    if (f.errStreak >= this.errorTicks) return this.finish(TACTIC_OUTCOME.ERROR, "adapter_errors");
    if (f.digStreak >= this.errorTicks) return this.finish(TACTIC_OUTCOME.ERROR, "dig_failed"); // стоять у Вардена с неломающимся тоннелем хуже, чем вернуть управление
    if (f.lostAt !== null && f.ticks - f.lostAt >= this.lostTicks) return this.finish(TACTIC_OUTCOME.LOST, "warden_gone");
    if (f.ticks >= f.maxTicks) return this.finish(TACTIC_OUTCOME.TIMEOUT, "max_ticks");
  }

  finish(outcome, reason) {
    const f = this.fight;
    if (!f) return;
    this.fight = null;
    const bot = this.bot;
    const ad = this.adapter;
    for (const [em, ev, fn] of f.listeners) em.removeListener(ev, fn);
    let stopError = null;
    try {
      ad.stop();
    } catch (err) {
      stopError = String(err?.stack ?? err);
    }
    this.resume();
    const inv = countInventory(bot);
    const used = {};
    const gained = {};
    for (const k of new Set([...Object.keys(f.startInv), ...Object.keys(inv)])) {
      const d = (f.startInv[k] ?? 0) - (inv[k] ?? 0);
      if (d > 0) used[k] = d;
      else if (d < 0) gained[k] = -d;
    }
    const result = {
      outcome,
      reason,
      ticks: f.ticks,
      phase: f.phase,
      phases: f.phases,
      plan: ad.ctl?.planSummary?.() ?? null,
      warden: { id: f.wardenId, hp: f.hp, pose: f.pose, anger: f.anger },
      outOfView: f.lostAt === null ? f.outOfView : [...f.outOfView, { from: f.lostAt, to: f.ticks }],
      bot: { hp: bot.health ?? null, food: bot.food ?? null },
      used,
      gained,
      timing: ad.timing?.() ?? null,
      snapshot: ad.snapshotInfo ?? null,
      adapter: {
        errors: ad.stats?.errors ?? 0,
        lastError: ad.lastError ? String(ad.lastError.stack ?? ad.lastError) : null,
        digFails: ad.stats?.digFails ?? 0,
        lastDigError: ad.lastDigError ? String(ad.lastDigError.message ?? ad.lastDigError) : null,
        stopError,
      },
    };
    this.adapter = null;
    this.active = false;
    this.emit("end", result);
    f.resolve(result);
  }

  pause() {
    const bot = this.bot;
    try {
      bot.pathfinder?.setGoal?.(null);
    } catch {
      /* у агента может не быть pathfinder */
    }
    bot.clearControlStates?.();
  }

  resume() {
    if (this.pauseOthers) this.bot.clearControlStates?.();
    this.onResume?.(this.bot);
  }
}
