/**
 * Ролевые намерения (Система A): что моб «хочет» сейчас — охотиться, выслеживать, мстить, звать стаю.
 *
 * Детерминированный выбор: полезность каждого намерения из черт, эмоций, обиды и обстановки, с гистерезисом
 * (новое намерение должно обогнать текущее на HYSTERESIS). Без известной цели остаются только «—», охрана
 * и бегство. LLM может предложить намерение из того же списка:
 * оно получает бонус SUGGESTION_BONUS на время окна, но не отменяет расчёт (влияние ограничено).
 * Намерение переходит в Систему B только числом (индекс в INTENTS) через PersonaState.
 */
export const INTENTS = Object.freeze(["none", "hunt", "stalk", "ambush", "taunt", "revenge", "call_pack", "guard", "flee", "feast"]);

export const INTENT_TITLES = Object.freeze({
  none: "—",
  hunt: "охота",
  stalk: "выслеживание",
  ambush: "засада",
  taunt: "издёвка",
  revenge: "месть",
  call_pack: "сбор стаи",
  guard: "охрана",
  flee: "бегство",
  feast: "охота за едой",
});

export const HYSTERESIS = 0.1;
export const SUGGESTION_BONUS = 0.3;

/**
 * @param {object} t черты
 * @param {object} e эмоции (поля EMOTIONS)
 * @param {object} c обстановка: targetKnown, targetVisible, allies, hpFrac, grudge, phase, cheese, playerEating, archetype
 * @param {string} current текущее намерение
 * @param {string|null} suggested предложение LLM (действует, пока его не сняли)
 * @returns {string}
 */
export function chooseIntent(t, e, c = {}, current = "none", suggested = null) {
  const known = c.targetKnown ? 1 : 0;
  const u = {
    none: known ? -1 : 0.45,
    hunt: known * (0.4 + 0.5 * t.aggression + 0.3 * e.rage + 0.2 * e.interest),
    stalk: known * (0.2 + 0.5 * t.cunning + 0.3 * t.curiosity * (c.targetVisible ? 0 : 1) + 0.2 * e.paranoia),
    ambush: known * (0.15 + 0.6 * t.cunning - 0.2 * t.aggression + (c.cheese ? 0.15 : 0)),
    taunt: known * (0.1 + 0.6 * t.sadism + 0.3 * e.triumph + 0.2 * t.thrill),
    revenge: known * (0.05 + 0.9 * t.vengefulness * (c.grudge ?? 0) + 0.3 * e.rage * Math.min(1, 2 * (c.grudge ?? 0))),
    call_pack: known && (c.allies ?? 0) > 0 ? 0.1 + 0.6 * t.teamwork + 0.3 * e.fear * t.teamwork : -1,
    guard: 0.1 + 0.4 * t.cowardice + 0.2 * e.calm + (c.phase === "relief" ? 0.2 : 0),
    flee: -0.2 + 0.8 * e.fear + 0.4 * t.cowardice + ((c.hpFrac ?? 1) < 0.3 ? 0.4 : 0),
    feast: known * ((c.archetype === "food_hunter" ? 0.55 : 0.05) + (c.playerEating ? 0.3 : 0)),
  };
  if (suggested && suggested in u) u[suggested] += SUGGESTION_BONUS;
  let best = current in u ? current : "none";
  let bu = u[best] + HYSTERESIS;
  for (const k of INTENTS) {
    if (u[k] > bu) {
      bu = u[k];
      best = k;
    }
  }
  return best;
}
