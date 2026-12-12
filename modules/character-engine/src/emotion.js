/**
 * Эмоции сущности — детерминированная модель Системы A (без LLM и без случайностей).
 *
 * Семь эмоций 0..1: спокойствие, интерес, раздражение, ярость, страх, триумф, паранойя. У каждой есть базовый
 * уровень от черт и время релаксации τ: e ← base + (e − base)·exp(−dt/τ). События дают импульсы, сила которых
 * зависит от черт: трусливого сильнее пугает рана, мстительного сильнее злит «сыр» игрока, садиста больше радует
 * попадание. Ненавистная тема (TOPIC_TACTICS) усиливает раздражение от соответствующего приёма игрока.
 * Время — секунды игрового времени, которые передаёт хозяин (тики / 20), а не часы.
 */
import { TOPIC_TACTICS } from "./persona.js";

export const EMOTIONS = Object.freeze(["calm", "interest", "irritation", "rage", "fear", "triumph", "paranoia"]);

export const EMOTION_TITLES = Object.freeze({
  calm: "спокойствие",
  interest: "интерес",
  irritation: "раздражение",
  rage: "ярость",
  fear: "страх",
  triumph: "триумф",
  paranoia: "паранойя",
});

/** Время релаксации к базовому уровню, с. */
export const TAU = Object.freeze({ calm: 12, interest: 6, irritation: 15, rage: 8, fear: 6, triumph: 10, paranoia: 20 });

/** Типы событий, на которые реагируют эмоции и память. */
export const EVENT_TYPES = Object.freeze([
  "spawn",
  "hurt",
  "ally_died",
  "hit_target",
  "missed",
  "target_unreachable",
  "cheese_detected",
  "counter_worked",
  "player_low_hp",
  "player_fled",
  "player_hidden",
  "player_died",
  "noise",
  "promoted",
  "taunted",
  "topic_seen",
]);

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Базовые уровни эмоций по чертам. */
export function baseline(t) {
  return {
    calm: clamp01(0.55 - 0.3 * (t.aggression - 0.5) - 0.2 * (t.thrill - 0.5) - 0.2 * (t.cowardice - 0.5)),
    interest: clamp01(0.15 + 0.4 * (t.curiosity - 0.5)),
    irritation: clamp01(0.05 + 0.2 * (t.aggression - 0.5) + 0.1 * (t.vengefulness - 0.5)),
    rage: clamp01(0.02 + 0.1 * (t.aggression - 0.5)),
    fear: clamp01(0.05 + 0.3 * (t.cowardice - 0.5)),
    triumph: clamp01(0.02 + 0.1 * (t.sadism - 0.5)),
    paranoia: clamp01(0.05 + 0.25 * (t.cowardice - 0.5) + 0.15 * (t.cunning - 0.5)),
  };
}

/**
 * Импульсы события.
 * @param {string} type тип (EVENT_TYPES)
 * @param {object} t черты
 * @param {object} e поля события: hpFrac (доля здоровья получателя), tactic, topic
 * @param {object} [p] личность (likes, hates, fears) — для тем
 */
export function impulse(type, t, e = {}, p = null) {
  const d = {};
  const add = (k, v) => (d[k] = (d[k] ?? 0) + v);
  switch (type) {
    case "spawn":
      add("interest", 0.2 * (0.5 + t.curiosity));
      break;
    case "hurt": {
      const low = 1 - clamp01(e.hpFrac ?? 1);
      add("fear", (0.1 + 0.6 * low) * (0.5 + t.cowardice));
      add("rage", 0.2 * (0.5 + t.aggression) + 0.15 * t.vengefulness);
      add("irritation", 0.1);
      add("calm", -0.2);
      break;
    }
    case "ally_died":
      add("fear", 0.15 * (0.5 + t.cowardice));
      add("rage", 0.15 * (0.5 + t.teamwork));
      add("paranoia", 0.1);
      add("calm", -0.15);
      break;
    case "hit_target":
      add("triumph", 0.1 * (0.5 + t.sadism));
      add("irritation", -0.1);
      add("calm", 0.05);
      break;
    case "missed":
      add("irritation", 0.08 * (1.2 - 0.4 * t.cunning));
      break;
    case "target_unreachable":
      add("irritation", 0.15);
      add("rage", 0.05 * (0.5 + t.aggression));
      add("interest", 0.05 * (0.5 + t.cunning));
      break;
    case "cheese_detected": {
      const hated = p && tacticTopic(p.hates, e.tactic);
      const liked = p && tacticTopic(p.likes, e.tactic);
      add("irritation", 0.25 + (hated ? 0.15 : 0));
      add("rage", 0.15 * (0.5 + t.vengefulness) + (hated ? 0.1 : 0));
      add("interest", 0.1 * (0.5 + t.cunning) + (liked ? 0.1 : 0));
      add("calm", -0.2);
      break;
    }
    case "counter_worked":
      add("triumph", 0.2 * (0.5 + t.sadism));
      add("irritation", -0.2);
      add("calm", 0.1);
      break;
    case "player_low_hp":
      add("triumph", 0.15 * (0.5 + t.sadism));
      add("fear", -0.1);
      add("interest", 0.1 * t.thrill);
      break;
    case "player_fled":
      add("triumph", 0.1);
      add("interest", 0.1 * (0.5 + t.curiosity));
      break;
    case "player_hidden":
      add("paranoia", 0.15 * (0.5 + t.cowardice));
      add("interest", 0.1 * (0.5 + t.curiosity));
      break;
    case "player_died":
      add("triumph", 0.6);
      add("calm", 0.1);
      add("irritation", -0.3);
      add("rage", -0.3);
      break;
    case "noise":
      add("interest", 0.15 * (0.5 + t.curiosity));
      add("paranoia", 0.05 * (0.5 + t.cowardice));
      break;
    case "promoted":
      add("triumph", 0.3);
      add("calm", 0.1);
      break;
    case "taunted":
      add("rage", 0.2 * (0.5 + t.vengefulness));
      add("irritation", 0.1);
      add("calm", -0.1);
      break;
    case "topic_seen":
      if (p?.hates?.includes(e.topic)) {
        add("irritation", 0.15);
        add("rage", 0.05);
      }
      if (p?.likes?.includes(e.topic)) {
        add("interest", 0.15);
        add("calm", 0.05);
      }
      if (p?.fears?.includes(e.topic)) {
        add("fear", 0.2);
        add("paranoia", 0.1);
      }
      break;
    default:
      break;
  }
  return d;
}

function tacticTopic(topics, tactic) {
  if (!topics || !tactic) return false;
  for (const x of topics) if (TOPIC_TACTICS[x] === tactic) return true;
  return false;
}

export class EmotionState {
  /**
   * @param {object} traits черты личности
   * @param {object} [persona] личность (темы для событий topic_seen и cheese_detected)
   */
  constructor(traits, persona = null) {
    this.persona = persona;
    this.setTraits(traits);
    for (const k of EMOTIONS) this[k] = this.base[k];
  }

  /** Смена черт (мутация): базовые уровни пересчитываются, текущие значения сохраняются. */
  setTraits(traits) {
    this.traits = traits;
    this.base = baseline(traits);
  }

  /** Событие type (EVENT_TYPES) с полями e. */
  apply(type, e = {}) {
    const d = impulse(type, this.traits, e, this.persona);
    for (const k in d) this[k] = clamp01(this[k] + d[k]);
  }

  /** Релаксация за dt секунд. */
  decay(dt) {
    if (!(dt > 0)) return;
    for (const k of EMOTIONS) {
      const b = this.base[k];
      this[k] = b + (this[k] - b) * Math.exp(-dt / TAU[k]);
    }
  }

  values() {
    const o = {};
    for (const k of EMOTIONS) o[k] = +this[k].toFixed(4);
    return o;
  }

  /** Ведущая эмоция: самая сильная из возбуждённых, если она выше 0.25 и выше «спокойствия − 0.2». */
  dominant() {
    let best = "calm";
    let bv = Math.max(0.25, this.calm - 0.2);
    for (const k of EMOTIONS) {
      if (k === "calm") continue;
      if (this[k] > bv) {
        bv = this[k];
        best = k;
      }
    }
    return best;
  }

  restore(values) {
    for (const k of EMOTIONS) if (typeof values?.[k] === "number") this[k] = clamp01(values[k]);
  }
}
