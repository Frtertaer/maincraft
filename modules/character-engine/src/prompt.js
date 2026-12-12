/**
 * Промпт для LLM и разбор ответа (Система A).
 *
 * Модель получает карточку моба (имя, вид, архетип, ярко выраженные черты, «любит / ненавидит / боится»),
 * ведущие эмоции, намерение, обиду и последние события и отвечает одной строкой JSON:
 * {"line": "...", "thought": "...", "intent": "..."}. Ответ проверяется: JSON, длина, фильтр стрима,
 * намерение только из INTENTS. Всё, что не прошло проверку, заменяется детерминированным фолбэком.
 */
import { TRAITS, TRAIT_TITLES, ARCHETYPE_TITLES } from "./persona.js";
import { EMOTIONS, EMOTION_TITLES } from "./emotion.js";
import { INTENTS, INTENT_TITLES } from "./intent.js";
import { TACTIC_TITLES } from "./memory.js";
import { MAX_LINE, sanitizeText, isSafeText } from "./lines.js";

const SITUATION_TEXT = Object.freeze({
  spawn: "ты только что появился в мире",
  hurt: "тебя ранили",
  ally_died: "погиб твой союзник",
  hit_target: "ты попал по игроку",
  missed: "ты промахнулся",
  target_unreachable: "до игрока не добраться",
  cheese_detected: "игрок прячется от тебя нечестным приёмом",
  counter_worked: "игрок прятался нечестным приёмом, но твоя стая его обошла, и приём больше не помогает игроку",
  player_low_hp: "у игрока мало здоровья",
  player_fled: "игрок убегает",
  player_hidden: "игрок спрятался, ты его потерял",
  player_died: "игрок погиб",
  noise: "ты услышал шум",
  promoted: "ты стал немезидой игрока: тебя запомнили",
  taunted: "игрок насмехается над тобой",
  topic_like: "рядом то, что ты любишь",
  topic_hate: "рядом то, что ты ненавидишь",
  topic_fear: "рядом то, чего ты боишься",
  revenge: "перед тобой твой обидчик",
  mutation: "твой характер только что изменился",
  idle: "вокруг тихо",
});

/** Системный промпт: роль, формат и ограничения. Одинаков для всех мобов (кешируется провайдером). */
export const SYSTEM_PROMPT = [
  "Ты пишешь реплики мобов для Minecraft-стрима на русском языке.",
  'Отвечай ровно одной строкой JSON без пояснений: {"line": "...", "thought": "...", "intent": "..."}.',
  `line — реплика вслух от первого лица, до ${MAX_LINE - 10} символов; thought — мысль, до ${MAX_LINE - 10} символов.`,
  `intent — одно из: ${INTENTS.filter((i) => i !== "none").join(", ")}.`,
  "Говори в характере моба: угрожай, дразни, злись или бойся по ситуации. Без мата, без ссылок,",
  "без оскорблений по признакам людей, не упоминай, что ты программа. Не повторяй прошлую реплику.",
].join("\n");

const level = (v) => (v >= 0.7 ? "очень высокая" : v >= 0.58 ? "высокая" : v <= 0.3 ? "очень низкая" : v <= 0.42 ? "низкая" : null);

/**
 * @param {object} c
 * @param {object} c.persona личность
 * @param {object} c.traits текущие черты (с учётом мутации)
 * @param {string} c.archetype текущий архетип
 * @param {object} c.emotions значения эмоций
 * @param {string} c.intent намерение
 * @param {string} c.situation ситуация
 * @param {string} [c.tactic] приём игрока
 * @param {string} c.player имя игрока
 * @param {object} [c.grudge] {level, tactic}
 * @param {string[]} [c.recent] последние события (тексты)
 * @param {string} [c.lastLine] прошлая реплика
 */
export function buildUserPrompt(c) {
  const p = c.persona;
  const traits = TRAITS.map((t) => [t, level(c.traits[t])])
    .filter(([, l]) => l)
    .map(([t, l]) => `${TRAIT_TITLES[t]} ${l}`);
  const emo = EMOTIONS.map((k) => [k, c.emotions[k] ?? 0])
    .filter(([k, v]) => k !== "calm" && v >= 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${EMOTION_TITLES[k]} ${Math.round(v * 100)}%`);
  const lines = [
    `Моб: ${p.name}, вид ${p.kind}, архетип «${ARCHETYPE_TITLES[c.archetype] ?? c.archetype}».`,
    `Черты: ${traits.length ? traits.join(", ") : "все средние"}.`,
    `Любит: ${p.likes.join(", ")}. Ненавидит: ${p.hates.join(", ")}. Боится: ${p.fears.join(", ")}.`,
    `Эмоции: ${emo.length ? emo.join(", ") : `спокойствие ${Math.round((c.emotions.calm ?? 0.5) * 100)}%`}.`,
    `Намерение сейчас: ${INTENT_TITLES[c.intent] ?? c.intent}.`,
    `Игрок: ${c.player}.`,
  ];
  if (c.grudge && c.grudge.level >= 0.2) {
    const tac = c.grudge.tactic ? `, любимый приём игрока — ${TACTIC_TITLES[c.grudge.tactic]}` : "";
    lines.push(`Обида на игрока: ${Math.round(c.grudge.level * 100)}%${tac}.`);
  }
  if (c.recent?.length) lines.push(`Недавно: ${c.recent.join("; ")}.`);
  const withTactic = c.situation === "cheese_detected" || c.situation === "counter_worked";
  const tac = withTactic && TACTIC_TITLES[c.tactic] ? `; приём игрока — ${TACTIC_TITLES[c.tactic]} (это сделал игрок, не ты)` : "";
  lines.push(`Ситуация: ${SITUATION_TEXT[c.situation] ?? c.situation}${tac}.`);
  if (c.lastLine) lines.push(`Прошлая реплика: «${c.lastLine}».`);
  return lines.join("\n");
}

/**
 * Разбор ответа модели.
 * @returns {{line: string, thought: string|null, intent: string|null} | null} null — ответ не годится
 */
export function parseReply(text, { lastLine = null } = {}) {
  if (typeof text !== "string") return null;
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let obj;
  try {
    obj = JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const line = sanitizeText(obj.line);
  if (!line || line.length < 2 || !isSafeText(line) || line === lastLine) return null;
  let thought = sanitizeText(obj.thought);
  if (!thought || !isSafeText(thought)) thought = null;
  const intent = typeof obj.intent === "string" && INTENTS.includes(obj.intent.trim()) && obj.intent.trim() !== "none" ? obj.intent.trim() : null;
  return { line, thought, intent };
}
