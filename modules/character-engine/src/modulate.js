/**
 * PersonaState — единственное, что Система B читает от Системы A: только числа, без текста и без ссылок на LLM.
 *
 * Черты и эмоции переводятся в множители полезностей действий микро-мозга (WEIGHT_RANGE), порог отступления
 * по здоровью, цепкость к цели, аппетит к риску, обиду на текущего обидчика и множитель дальности чувств.
 * Намерение передаётся индексом в INTENTS и усиливает связанные действия. Все поля ограничены диапазонами:
 * личность наклоняет выбор Utility AI, но не ломает его математику.
 */
import { INTENTS } from "./intent.js";

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);
const r4 = (v) => +v.toFixed(4);

/** Действия микро-мозга, которым личность задаёт множители (имена совпадают с ai-director). */
export const BRAIN_ACTIONS = Object.freeze(["investigate", "chase", "attack", "flank", "ambush", "retreat", "call", "hold", "counter", "harass"]);

export const WEIGHT_RANGE = Object.freeze([0.5, 1.6]);

/** Диапазоны скалярных полей PersonaState. */
export const PERSONA_STATE_RANGES = Object.freeze({
  retreatHp: [0.1, 0.6],
  focus: [0, 1],
  risk: [0, 1],
  grudge: [0, 1],
  senseBoost: [0.8, 1.3],
});

/** Усиление действий намерением. */
export const INTENT_BOOST = Object.freeze({
  hunt: { chase: 1.2, attack: 1.1 },
  stalk: { investigate: 1.2, ambush: 1.1 },
  ambush: { ambush: 1.25, hold: 1.1 },
  taunt: { harass: 1.25 },
  revenge: { attack: 1.15, chase: 1.1 },
  call_pack: { call: 1.3 },
  guard: { hold: 1.25 },
  flee: { retreat: 1.3 },
  feast: { harass: 1.1, investigate: 1.1 },
});

/**
 * @param {object} t черты (8)
 * @param {object} e эмоции (7)
 * @param {object} [o]
 * @param {string} [o.intent] намерение (INTENTS)
 * @param {number} [o.grudge] обида на главного обидчика 0..1
 * @returns {object} замороженный PersonaState
 */
export function personaState(t, e, { intent = "none", grudge = 0 } = {}) {
  const w = {
    investigate: 1 + 0.6 * (t.curiosity - 0.5) + 0.3 * e.interest + 0.2 * e.paranoia,
    chase: 1 + 0.5 * (t.aggression - 0.5) + 0.3 * e.rage - 0.4 * e.fear + 0.2 * (t.thrill - 0.5),
    attack: 1 + 0.6 * (t.aggression - 0.5) + 0.4 * e.rage + 0.2 * e.triumph - 0.3 * e.fear,
    flank: 1 + 0.6 * (t.cunning - 0.5) + 0.3 * (t.teamwork - 0.5) + 0.2 * e.irritation,
    ambush: 1 + 0.7 * (t.cunning - 0.5) - 0.3 * (t.aggression - 0.5) + 0.2 * e.paranoia - 0.2 * e.rage,
    retreat: 1 + 0.7 * (t.cowardice - 0.5) + 0.6 * e.fear - 0.3 * e.rage - 0.3 * (t.thrill - 0.5),
    call: 1 + 0.8 * (t.teamwork - 0.5) + 0.3 * e.fear,
    hold: 1 + 0.4 * (t.cowardice - 0.5) + 0.3 * e.paranoia - 0.3 * e.rage,
    counter: 1 + 0.5 * (t.cunning - 0.5) + 0.4 * e.irritation + 0.2 * (t.vengefulness - 0.5),
    harass: 1 + 0.6 * (t.sadism - 0.5) + 0.4 * (t.thrill - 0.5) + 0.2 * e.triumph,
  };
  const boost = INTENT_BOOST[intent];
  if (boost) for (const k in boost) w[k] *= boost[k];
  const weights = {};
  for (const k of BRAIN_ACTIONS) weights[k] = r4(clamp(w[k], WEIGHT_RANGE[0], WEIGHT_RANGE[1]));
  const g = clamp01(grudge);
  const traits = {};
  for (const k in t) traits[k] = t[k];
  const emotions = {};
  for (const k in e) if (typeof e[k] === "number") emotions[k] = r4(e[k]);
  return Object.freeze({
    traits: Object.freeze(traits),
    emotions: Object.freeze(emotions),
    intent: Math.max(0, INTENTS.indexOf(intent)),
    weights: Object.freeze(weights),
    retreatHp: r4(clamp(0.15 + 0.35 * t.cowardice + 0.15 * e.fear - 0.15 * (t.thrill - 0.5) - 0.1 * e.rage, 0.1, 0.6)),
    focus: r4(clamp01(0.25 + 0.35 * t.vengefulness + 0.3 * g + 0.2 * e.rage)),
    risk: r4(clamp01(0.2 + 0.5 * t.thrill + 0.2 * e.rage - 0.3 * e.fear)),
    grudge: r4(g),
    senseBoost: r4(clamp(1 + 0.3 * (t.curiosity - 0.5) + 0.3 * e.paranoia, 0.8, 1.3)),
  });
}

const NEUTRAL_TRAITS = { aggression: 0.5, cunning: 0.5, cowardice: 0.5, vengefulness: 0.5, curiosity: 0.5, thrill: 0.5, sadism: 0.5, teamwork: 0.5 };
const NEUTRAL_EMOTIONS = { calm: 0.5, interest: 0, irritation: 0, rage: 0, fear: 0, triumph: 0, paranoia: 0 };

/** Состояние сущности без личности: все множители 1. */
export const NEUTRAL_STATE = personaState(NEUTRAL_TRAITS, NEUTRAL_EMOTIONS);
