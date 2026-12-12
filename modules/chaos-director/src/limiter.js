/**
 * Режиссёрский лимитер анти-фрустрации: не даёт заспамить ботом смерть за секунду, но держит напряжение.
 *
 * Пять правил, все — чистая арифметика от времени режиссёра (секунды) и оценки риска бота (0..1):
 * 1. Кулдаун воздействия: base × (1 + γ·стресс), стресс — экспоненциальное среднее риска бота (τ = 30 с):
 *    после долгой опасности воздействия идут реже.
 * 2. Пауза между опасными (класс ≥ 2) воздействиями: не меньше gapSec, у бота есть время выдохнуть.
 * 3. Ведро жетонов опасности: ёмкость bucketCap, пополнение refillPerSec; класс 1 тратит 0.5 жетона,
 *    класс 2 — 1, класс 3 — 2. Это общий потолок «урона от зрителей» в минуту.
 * 4. Ворота риска: воздействие класса d начинается, только если риск бота держится ниже riskGate[d]
 *    не меньше calmSec секунд подряд. Классы 0 (насмешка) и 1 (паника) почти не ограничены: напряжение растёт,
 *    а смертельное ждёт, пока бот выкрутится. Если хост знает, каким станет риск после воздействия (прогноз:
 *    приманка приведёт Вардена к точке рядом с ботом), прогноз тоже должен быть ниже ворот — и перед самым
 *    срабатыванием ниже holdRisk: опасность, которая наступит через полминуты, видна уже сейчас.
 * 5. Цена растёт со спросом: base × min(priceMaxMul, 1 + α·D), где D — спрос на воздействие
 *    (сумма запросов в долях базовой цены с затуханием τ = demandTau); округление вверх до priceStep.
 */
import { CATALOG, DANGER_TOKENS } from "./catalog.js";

export const LIMITER = Object.freeze({
  gapSec: 10,
  bucketCap: 4,
  refillPerSec: 1 / 15,
  demandTau: 90,
  priceAlpha: 0.15,
  priceMaxMul: 3,
  priceStep: 10,
  stressTau: 30,
  cooldownGamma: 1,
  riskGate: Object.freeze([Infinity, 0.85, 0.65, 0.5]),
  calmSec: 3,
  holdRisk: 0.8,
  maxChaosAlive: 3,
});

const decay = (v, dt, tau) => (dt > 0 ? v * Math.exp(-dt / tau) : v);

export class ChaosLimiter {
  /**
   * @param {object} [o]
   * @param {object} [o.catalog]
   * @param {object} [o.params] переопределение LIMITER
   */
  constructor({ catalog = CATALOG, params = {} } = {}) {
    this.catalog = catalog;
    this.p = { ...LIMITER, ...params };
    this.t = 0;
    this.last = {};
    this.lastDanger = -Infinity;
    this.tokens = this.p.bucketCap;
    this.tokensAt = 0;
    this.demand = {}; // effect → {v, at}
    this.stress = 0;
    this.stressAt = 0;
    this.risk = 0;
    this.calmSince = [0, 0, 0, 0]; // класс → с какого момента риск ниже ворот (null — сейчас выше)
  }

  /** Новая оценка риска бота в момент t (вызывать при каждом обновлении режиссёра). */
  observe(t, risk) {
    const r = Math.min(1, Math.max(0, Number(risk) || 0));
    const dt = Math.max(0, t - this.stressAt);
    const k = 1 - Math.exp(-dt / this.p.stressTau);
    this.stress = this.stress + (r - this.stress) * k;
    this.stressAt = t;
    this.refill(t);
    for (let d = 1; d <= 3; d++) {
      if (r < this.p.riskGate[d]) {
        if (this.calmSince[d] === null) this.calmSince[d] = t;
      } else this.calmSince[d] = null;
    }
    this.risk = r;
    this.t = Math.max(this.t, t);
  }

  refill(t) {
    const dt = Math.max(0, t - this.tokensAt);
    this.tokens = Math.min(this.p.bucketCap, this.tokens + dt * this.p.refillPerSec);
    this.tokensAt = t;
  }

  /** Запрос зрителя (покупка или взнос в копилку): спрос в долях базовой цены. */
  request(effect, value, t) {
    const e = this.catalog[effect];
    if (!e) return;
    const d = this.demand[effect] ?? { v: 0, at: t };
    d.v = decay(d.v, t - d.at, this.p.demandTau) + Math.max(0, value) / e.price;
    d.at = t;
    this.demand[effect] = d;
  }

  demandOf(effect, t) {
    const d = this.demand[effect];
    return d ? decay(d.v, t - d.at, this.p.demandTau) : 0;
  }

  /** Текущая цена воздействия, ₽. */
  price(effect, t) {
    const e = this.catalog[effect];
    const mul = Math.min(this.p.priceMaxMul, 1 + this.p.priceAlpha * this.demandOf(effect, t));
    const step = this.p.priceStep;
    return Math.ceil((e.price * mul) / step - 1e-9) * step;
  }

  prices(t) {
    return Object.fromEntries(Object.keys(this.catalog).map((k) => [k, this.price(k, t)]));
  }

  /** Текущий кулдаун воздействия, с. */
  cooldown(effect) {
    return this.catalog[effect].cooldown * (1 + this.p.cooldownGamma * this.stress);
  }

  tokenCost(effect) {
    return DANGER_TOKENS[this.catalog[effect].danger];
  }

  /**
   * Можно ли начать воздействие сейчас.
   * @param {string} effect
   * @param {number} t
   * @param {object} [ctx]
   * @param {number} [ctx.chaosAlive] сколько мобов от зрителей живо (для немезид)
   * @param {number|null} [ctx.projected] прогноз риска бота после воздействия (null — хост не прогнозирует)
   * @returns {{ok: boolean, reason?: string, wait?: number}} wait — оценка, через сколько секунд проверить снова
   */
  check(effect, t, { chaosAlive = 0, projected = null } = {}) {
    const e = this.catalog[effect];
    if (!e) return { ok: false, reason: "unknown" };
    this.refill(t);
    const since = t - (this.last[effect] ?? -Infinity);
    const cd = this.cooldown(effect);
    if (since < cd) return this.no("cooldown", cd - since);
    const d = e.danger;
    if (d >= 2 && t - this.lastDanger < this.p.gapSec) return this.no("gap", this.p.gapSec - (t - this.lastDanger));
    if (d >= 1) {
      const calm = this.calmSince[d];
      if (calm === null) return this.no("risk", this.p.calmSec);
      if (t - calm < this.p.calmSec) return this.no("risk", this.p.calmSec - (t - calm));
      if (projected != null && projected >= this.p.riskGate[d]) return this.no("projected", this.p.calmSec);
    }
    const cost = this.tokenCost(effect);
    if (this.tokens + 1e-9 < cost) return this.no("tokens", (cost - this.tokens) / this.p.refillPerSec);
    if (effect === "nemesis" && chaosAlive >= this.p.maxChaosAlive) return this.no("capacity", 5);
    return { ok: true };
  }

  no(reason, wait) {
    return { ok: false, reason, wait: Math.max(0, wait) };
  }

  /** Воздействие началось: кулдаун, пауза, жетоны. */
  commit(effect, t) {
    const e = this.catalog[effect];
    this.refill(t);
    this.last[effect] = t;
    if (e.danger >= 2) this.lastDanger = t;
    this.tokens -= this.tokenCost(effect);
  }

  /** Воздействие не состоялось (хост не смог): жетоны возвращаются, кулдаун остаётся. */
  refund(effect, t) {
    this.refill(t);
    this.tokens = Math.min(this.p.bucketCap, this.tokens + this.tokenCost(effect));
  }

  /**
   * Держать ли воздействие перед самым срабатыванием: риск (или прогноз хоста) подскочил за время предупреждения.
   * @param {string} effect
   * @param {number|null} [projected]
   */
  hold(effect, projected = null) {
    return this.catalog[effect].danger >= 2 && Math.max(this.risk, projected ?? 0) >= this.p.holdRisk;
  }

  snapshot(t) {
    this.refill(t);
    return {
      tokens: +this.tokens.toFixed(3),
      stress: +this.stress.toFixed(3),
      risk: +this.risk.toFixed(3),
      prices: this.prices(t),
      cooldowns: Object.fromEntries(Object.keys(this.catalog).map((k) => [k, +Math.max(0, this.cooldown(k) - (t - (this.last[k] ?? -Infinity))).toFixed(1)])),
    };
  }
}
