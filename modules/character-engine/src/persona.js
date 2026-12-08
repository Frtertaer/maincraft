/**
 * Личность сущности — детерминированная часть Системы A: из seed мира, entityId и вида моба, без LLM.
 *
 * Восемь черт 0..1: агрессия, хитрость, трусость, мстительность, любопытство, азарт, садизм, командность.
 * Среднее черты — 0.5 плюс склонность вида (зомби агрессивнее, крипер хитрее и азартнее, эндермен мстительнее),
 * разброс нормальный, σ = 0.18. Архетип — ближайший по профилю черт; имя — из слогов; «любит», «ненавидит»
 * и «боится» — темы из общего списка, у пяти тем есть связь с приёмами игрока (столб, ров, застройка проёма,
 * кайтинг луком, щит). Один и тот же (seed, entityId, kind) даёт одну и ту же личность на любой машине.
 */
import { Rng, hashSeed } from "../../core/src/rng.js";

export const TRAITS = Object.freeze(["aggression", "cunning", "cowardice", "vengefulness", "curiosity", "thrill", "sadism", "teamwork"]);

export const TRAIT_TITLES = Object.freeze({
  aggression: "агрессия",
  cunning: "хитрость",
  cowardice: "трусость",
  vengefulness: "мстительность",
  curiosity: "любопытство",
  thrill: "азарт",
  sadism: "садизм",
  teamwork: "командность",
});

/** Склонности видов: сдвиг среднего черты. */
export const KIND_BIAS = Object.freeze({
  zombie: { aggression: 0.15, cunning: -0.15, cowardice: -0.1, teamwork: 0.1 },
  husk: { aggression: 0.15, sadism: 0.05, cowardice: -0.05 },
  drowned: { cunning: 0.05, vengefulness: 0.1 },
  skeleton: { cunning: 0.1, cowardice: 0.05, sadism: 0.1, thrill: -0.05 },
  stray: { cunning: 0.1, vengefulness: 0.05 },
  spider: { cunning: 0.15, curiosity: 0.1, teamwork: -0.1 },
  creeper: { cunning: 0.15, thrill: 0.2, aggression: -0.1, teamwork: -0.15 },
  enderman: { vengefulness: 0.25, curiosity: 0.1, teamwork: -0.2 },
  pillager: { teamwork: 0.15, sadism: 0.05 },
  vindicator: { aggression: 0.2, sadism: 0.1 },
  witch: { cunning: 0.2, sadism: 0.15, cowardice: 0.05 },
  piglin: { thrill: 0.15, curiosity: 0.1, vengefulness: 0.1 },
  warden: { aggression: 0.2, vengefulness: 0.15, cowardice: -0.2, teamwork: -0.2 },
});

/** Архетипы: веса черт; профиль сравнивается с отклонениями черт от 0.5. */
export const ARCHETYPES = Object.freeze({
  berserker: { aggression: 1, cowardice: -1, thrill: 0.5 },
  stalker: { cunning: 1, vengefulness: 0.5, teamwork: -0.5 },
  food_hunter: { curiosity: 0.8, cunning: 0.5, sadism: 0.4 },
  avenger: { vengefulness: 1, aggression: 0.3 },
  coward: { cowardice: 1, aggression: -0.5 },
  gambler: { thrill: 1, cowardice: -0.5 },
  sadist: { sadism: 1, cunning: 0.3 },
  packleader: { teamwork: 1, aggression: 0.3, cowardice: -0.3 },
  trickster: { cunning: 0.7, curiosity: 0.7, aggression: -0.3 },
});

export const ARCHETYPE_TITLES = Object.freeze({
  berserker: "Берсерк",
  stalker: "Сталкер",
  food_hunter: "Охотник за едой",
  avenger: "Мститель",
  coward: "Трус",
  gambler: "Азартный игрок",
  sadist: "Садист",
  packleader: "Вожак",
  trickster: "Плут",
});

/**
 * Значения черт, к которым тянет мутация характера (событие хаоса «мутация босса», M4).
 * Черты, которых нет в пресете, не меняются.
 */
export const MUTATION_PRESETS = Object.freeze({
  berserker: { aggression: 0.95, cowardice: 0.05, thrill: 0.85, cunning: 0.3 },
  stalker: { cunning: 0.9, aggression: 0.45, teamwork: 0.15, curiosity: 0.6, vengefulness: 0.75 },
  food_hunter: { curiosity: 0.85, cunning: 0.7, sadism: 0.65, aggression: 0.55 },
});

/** Темы «любит / ненавидит / боится». */
export const TOPICS = Object.freeze([
  "тьма", "огонь", "вода", "высота", "шум", "тишина", "золото", "факелы", "стрелы",
  "щиты", "двери", "ночь", "дождь", "кирки", "мясо", "хлеб", "лодки", "колокол",
]);

/** Связь тем с приёмами игрока (для эмоций: ненавистный приём злит сильнее). */
export const TOPIC_TACTICS = Object.freeze({
  высота: "pillar",
  вода: "moat",
  огонь: "moat",
  двери: "doorway",
  стрелы: "kite",
  щиты: "shield",
});

const NAME_START = ["Гро", "Ска", "Мор", "Ве", "Ру", "Зар", "Кра", "Ил", "Тор", "Шэ", "Ну", "Вал", "Дре", "Ор", "Хал", "Сит"];
const NAME_MID = ["ка", "ри", "до", "ше", "ла", "мо", "ви", "", "", "гу"];
const NAME_END = ["рг", "т", "кс", "н", "ль", "д", "ш", "р", "м", "з"];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Ближайший архетип: максимум скалярного произведения весов на отклонения черт от 0.5. */
export function archetypeOf(traits) {
  let best = null;
  let bs = -Infinity;
  for (const [name, w] of Object.entries(ARCHETYPES)) {
    let s = 0;
    for (const [t, k] of Object.entries(w)) s += k * (traits[t] - 0.5);
    if (s > bs) {
      bs = s;
      best = name;
    }
  }
  return best;
}

/**
 * @param {object} o
 * @param {string|number} o.seed seed мира
 * @param {string|number} o.entityId id сущности (UUID или число)
 * @param {string} [o.kind] вид моба
 */
export function makePersona({ seed, entityId, kind = "zombie" }) {
  const rng = new Rng(hashSeed("persona", seed, entityId, kind));
  const bias = KIND_BIAS[kind] ?? {};
  const traits = {};
  for (const t of TRAITS) traits[t] = +clamp01(rng.gaussian(0.5 + (bias[t] ?? 0), 0.18)).toFixed(4);
  const name = rng.pick(NAME_START) + rng.pick(NAME_MID) + rng.pick(NAME_END);
  const topics = rng.shuffle([...TOPICS]);
  return Object.freeze({
    id: String(entityId),
    kind,
    seed: String(seed),
    name,
    archetype: archetypeOf(traits),
    traits: Object.freeze(traits),
    likes: Object.freeze(topics.slice(0, 2)),
    hates: Object.freeze(topics.slice(2, 4)),
    fears: Object.freeze(topics.slice(4, 5)),
  });
}

/**
 * Личность с переопределёнными чертами (немезида от зрителя: черта из команды доната). Неизвестные черты
 * отбрасываются, значения — в [0, 1]; архетип пересчитывается. Имя, темы и вид — прежние.
 * @returns {object} новая замороженная личность (или та же, если переопределять нечего)
 */
export function withTraits(persona, overrides) {
  const clean = cleanTraits(overrides);
  if (!clean) return persona;
  const traits = Object.freeze({ ...persona.traits, ...clean });
  return Object.freeze({ ...persona, traits, archetype: archetypeOf(traits) });
}

/** Переопределения черт: только известные черты, числа в [0, 1] (4 знака); null — если ничего не осталось. */
export function cleanTraits(overrides) {
  if (!overrides || typeof overrides !== "object") return null;
  const out = {};
  for (const t of TRAITS) {
    const v = Number(overrides[t]);
    if (overrides[t] != null && Number.isFinite(v)) out[t] = +clamp01(v).toFixed(4);
  }
  return Object.keys(out).length ? Object.freeze(out) : null;
}

/** Черты, сдвинутые к пресету мутации с силой strength (0..1). */
export function mutateTraits(traits, archetype, strength = 0.8) {
  const preset = MUTATION_PRESETS[archetype];
  if (!preset) throw new Error(`нет пресета мутации: ${archetype}`);
  const s = clamp01(strength);
  const out = { ...traits };
  for (const [t, v] of Object.entries(preset)) out[t] = +(traits[t] + (v - traits[t]) * s).toFixed(4);
  return Object.freeze(out);
}

const pct = (v) => Math.round(clamp01(v) * 100);

/**
 * Совместимость с персонажами приложения (`app/src/shared/types.ts`: Traits 0..100, likes, dislikes, fears):
 * карточка моба показывается тем же редактором персонажей.
 */
export function toAppCharacterFields(persona, traits = persona.traits) {
  const t = traits;
  return {
    name: persona.name,
    traits: {
      friendliness: pct(0.5 * t.teamwork + 0.5 * (1 - t.sadism)),
      humor: pct(0.6 * t.curiosity + 0.4 * t.cunning),
      courage: pct(1 - t.cowardice),
      talkativeness: pct(0.5 * t.thrill + 0.5 * t.teamwork),
      curiosity: pct(t.curiosity),
    },
    likes: [...persona.likes],
    dislikes: [...persona.hates],
    fears: [...persona.fears],
  };
}

/** Обратное отображение: черты движка для бота-персонажа из приложения (Traits 0..100). */
export function fromAppTraits(app) {
  const f = clamp01((app.friendliness ?? 50) / 100);
  const h = clamp01((app.humor ?? 50) / 100);
  const c = clamp01((app.courage ?? 50) / 100);
  const tk = clamp01((app.talkativeness ?? 50) / 100);
  const cu = clamp01((app.curiosity ?? 50) / 100);
  const r = (v) => +clamp01(v).toFixed(4);
  return Object.freeze({
    aggression: r(0.6 * (1 - f) + 0.4 * c),
    cunning: r(0.5 * h + 0.5 * cu),
    cowardice: r(1 - c),
    vengefulness: r(0.7 * (1 - f) + 0.15),
    curiosity: r(cu),
    thrill: r(0.5 * c + 0.3 * h + 0.2 * tk),
    sadism: r(0.6 * (1 - f) * (1 - h * 0.5)),
    teamwork: r(0.7 * f + 0.3 * tk),
  });
}
