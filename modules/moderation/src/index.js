/**
 * Фильтр текстов зрителей для стрим-площадок (M15): ядро + профиль площадки, только ужесточение.
 * Система B: без LLM-слоя и без состояния вне Moderator; классификатор передаёт хост. Документация —
 * docs/MODERATION.md.
 */
export { skeleton, tokens, candidates, phrase, foldWord } from "./normalize.js";
export { CATEGORIES, CATEGORY_TITLES, IMPERSONATION_NAMES, compileRules } from "./rules.js";
export { scan, nearMatch, foldNames, nameKey, compileBanwords } from "./check.js";
export { spokenNumbers } from "./numerals.js";
export { ACTIONS, RANK, PLATFORMS, CORE, PROFILES, parseAction, parseOverrides, stricter, effectivePolicy, decide } from "./policy.js";
export { render, redact, calm, mergeSpans, MASK } from "./render.js";
export { CLASSIFIER_SYSTEM, parseClassification, LlmClassifier } from "./classifier.js";
export { Moderator, MODERATION, STATES, PENDING_STATES } from "./moderator.js";
