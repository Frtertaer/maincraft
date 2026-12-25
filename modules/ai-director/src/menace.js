/**
 * Макро-Директор: шкала угрозы (Menace Gauge) и фазы темпа боя — разведка → давление → пик → передышка.
 *
 * Угроза m ∈ [0, 1] — «напряжение игрока»: растёт от полученного урона (0.06 за единицу), от близких
 * известных мобов (0.02 в секунду на моба ближе 8 блоков) и от низкого здоровья; затухает с τ = 20 с.
 * Фазы:
 * - разведка: дешёвые разведчики ищут игрока; → давление, когда игрок найден или через 25 с;
 * - давление: волны по бюджету, испытания контрмер; → пик при m ≥ 0.55 или через 45 с;
 * - пик: максимум бюджета; → передышка при m ≥ 0.85, здоровье ≤ 35% или через 25 с;
 * - передышка: новых мобов нет, мобы отходят и не атакуют; → разведка через 12 с, если m ≤ 0.3 и
 *   здоровье ≥ 60% (не дольше 35 с). Здоровье ≤ 25% включает передышку из любой фазы.
 * Бюджет: скорость накопления (цена мобов в секунду) и предел суммарной цены живых мобов.
 *
 * Всплеск (surge, событие хаоса от зрителей): m += amount. Разведка сразу переходит в давление — Директор
 * стягивает силы. Пик и передышку всплеск не переключает: дальше решают те же правила (высокая угроза в пике
 * сама включает передышку, в передышке бот отдыхает до её конца).
 */
import { pushCapped } from "../../core/src/ring-buffer.js";

export const PHASES = Object.freeze(["scout", "pressure", "peak", "relief"]);

export const PHASE_TITLES = Object.freeze({ scout: "разведка", pressure: "давление", peak: "пик", relief: "передышка" });

export const PHASE_BUDGET = Object.freeze({
  scout: { rate: 0.25, maxCost: 3 },
  pressure: { rate: 0.6, maxCost: 10 },
  peak: { rate: 1.2, maxCost: 18 },
  relief: { rate: 0, maxCost: 0 },
});

export const MENACE = Object.freeze({
  tau: 20,
  perDamage: 0.06,
  perNearSec: 0.02,
  lowHpSec: 0.2,
  scoutMax: 25,
  pressureMax: 45,
  peakMin: 0.55,
  peakMax: 25,
  reliefCap: 0.85,
  reliefHp: 0.35,
  panicHp: 0.25,
  reliefMin: 12,
  reliefMax: 35,
  reliefExit: 0.3,
  reliefExitHp: 0.6,
  /** Последних смен фазы в history: за часы стрима их набираются тысячи. */
  historyKeep: 512,
});

export class MenaceGauge {
  constructor() {
    this.menace = 0;
    this.phase = "scout";
    this.phaseTime = 0;
    this.time = 0;
    this.history = []; // [время, фаза], последние historyKeep
    this.peakMenace = 0;
  }

  /**
   * @param {number} dt секунды
   * @param {object} s
   * @param {number} s.damage урон игроку за dt
   * @param {number} s.hpFrac доля здоровья игрока (подсказка сервера)
   * @param {number} s.near известных мобов ближе 8 блоков
   * @param {boolean} s.found игрок найден мобами (свежая память)
   * @returns {string|null} новая фаза при смене, иначе null
   */
  update(dt, { damage = 0, hpFrac = 1, near = 0, found = false }) {
    this.time += dt;
    this.phaseTime += dt;
    let m = this.menace * Math.exp(-dt / MENACE.tau) + MENACE.perDamage * damage + MENACE.perNearSec * near * dt;
    if (hpFrac < 0.5) m += MENACE.lowHpSec * (0.5 - hpFrac) * dt;
    this.menace = Math.min(1, Math.max(0, m));
    this.peakMenace = Math.max(this.peakMenace, this.menace);
    const p = this.phase;
    let next = null;
    if (p !== "relief" && hpFrac <= MENACE.panicHp) next = "relief";
    else if (p === "scout") {
      if (found || this.phaseTime >= MENACE.scoutMax) next = "pressure";
    } else if (p === "pressure") {
      if (this.menace >= MENACE.peakMin || this.phaseTime >= MENACE.pressureMax) next = "peak";
    } else if (p === "peak") {
      if (this.menace >= MENACE.reliefCap || hpFrac <= MENACE.reliefHp || this.phaseTime >= MENACE.peakMax) next = "relief";
    } else if (p === "relief") {
      const calm = this.phaseTime >= MENACE.reliefMin && this.menace <= MENACE.reliefExit && hpFrac >= MENACE.reliefExitHp;
      if (calm || this.phaseTime >= MENACE.reliefMax) next = "scout";
    }
    if (next) {
      this.phase = next;
      this.phaseTime = 0;
      pushCapped(this.history, [+this.time.toFixed(2), next], MENACE.historyKeep);
      return next;
    }
    return null;
  }

  /**
   * Всплеск угрозы извне (хаос): m += amount (не выше 1); из разведки — сразу давление.
   * @returns {string|null} новая фаза при смене, иначе null
   */
  surge(amount) {
    const a = Math.max(0, Number(amount) || 0);
    this.menace = Math.min(1, this.menace + a);
    this.peakMenace = Math.max(this.peakMenace, this.menace);
    if (this.phase !== "scout") return null;
    this.phase = "pressure";
    this.phaseTime = 0;
    pushCapped(this.history, [+this.time.toFixed(2), "pressure"], MENACE.historyKeep);
    return "pressure";
  }

  budget() {
    return PHASE_BUDGET[this.phase];
  }
}
