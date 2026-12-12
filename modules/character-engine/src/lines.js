/**
 * Реплики и мысли без LLM (детерминированный фолбэк Системы A) и фильтр текста для стрима.
 *
 * Реплика выбирается по ситуации (событию), приёму игрока, намерению, ведущей эмоции и архетипу генератором
 * Rng(hashSeed("line", seed, entityId, ситуация, n)), где n — номер реплики сущности: одна и та же история
 * событий даёт одни и те же реплики. Подстановки — в именительном падеже: {name}, {player}, {like}, {hate},
 * {fear}, {tactic}. Один и тот же текст два раза подряд не повторяется.
 *
 * sanitizeText и isSafeText фильтруют любой текст, который попадёт на стрим (ответы LLM, имена от донатеров):
 * управляющие символы, разметка, ссылки, упоминания, мат, выход из роли («я — ИИ»).
 */
import { Rng, hashSeed } from "../../core/src/rng.js";
import { ARCHETYPE_TITLES } from "./persona.js";

export const MAX_LINE = 90;

export const TACTIC_PHRASES = Object.freeze({
  pillar: "столб",
  moat: "ров",
  doorway: "заделанный проход",
  kite: "беготня с луком",
  shield: "щит",
});

const L = Object.freeze({
  spawn: [
    "{name} проснулся. Кто тут шумит?",
    "Свежий воздух… и свежая добыча.",
    "{player}, я знаю, что ты рядом.",
    "Снова эта ночь. Снова охота.",
    "Ну здравствуй, мир. Где тут {like}?",
  ],
  hurt: [
    "Ах ты!.. Это ты зря, {player}.",
    "Больно. Запомню.",
    "Ещё раз — и пожалеешь.",
    "Царапина. Продолжаем.",
    "{name} такого не прощает.",
  ],
  ally_died: [
    "Они забрали одного из нас!",
    "Брат пал… {player} ответит.",
    "Нас стало меньше. Злее — больше.",
    "Не стой столбом, мстим за своего!",
  ],
  hit_target: [
    "Попал! Как тебе, {player}?",
    "Вот так. Ещё хочешь?",
    "Чувствуешь? Это только начало.",
    "Ха! Прямо в цель.",
  ],
  missed: [
    "Мимо… В следующий раз не промахнусь.",
    "Вертлявый попался.",
    "Стой смирно, {player}!",
  ],
  target_unreachable: [
    "Не дотянуться… Пока что.",
    "Думаешь, я тебя не достану?",
    "Ничего, я подожду. Я умею ждать.",
    "Где-то должен быть обход.",
  ],
  counter_worked: [
    "Не сработало, да, {player}?",
    "Я учусь быстрее, чем ты думаешь.",
    "Твои фокусы кончились.",
  ],
  player_low_hp: [
    "Еле держишься, {player}?",
    "Осталось чуть-чуть…",
    "Слышу, как бьётся твоё сердце.",
  ],
  player_fled: [
    "Беги-беги. Я найду.",
    "Куда же ты, {player}? Мы не закончили.",
    "Трус! Возвращайся!",
  ],
  player_hidden: [
    "Куда ты делся?..",
    "Прячься лучше, {player}.",
    "Тихо… Слишком тихо.",
  ],
  player_died: [
    "Готово. {name} снова победил.",
    "Это было даже слишком просто.",
    "Отдыхай, {player}. До следующей ночи.",
  ],
  noise: [
    "Что это было?",
    "Слышу шаги…",
    "Кто-то шумит. Пойду взгляну.",
  ],
  promoted: [
    "Запомните имя: {name}.",
    "Теперь меня будут бояться.",
    "Я стал сильнее. И злее.",
  ],
  taunted: [
    "Смеёшься? Посмотрим, кто посмеётся последним.",
    "Это ты мне, {player}?",
    "Ну всё, ты меня разозлил.",
  ],
  topic_like: [
    "{like}… Вот это мне по душе.",
    "О, {like}. Хороший знак.",
  ],
  topic_hate: [
    "Опять {hate}. Ненавижу.",
    "{hate}? Терпеть не могу.",
  ],
  topic_fear: [
    "Только не {fear}…",
    "{fear}… Нет-нет-нет.",
  ],
  revenge: [
    "{player}, я помню каждый твой удар.",
    "Ты мне должен, {player}. Плати.",
    "{name} не забывает обид.",
  ],
  mutation: [
    "Что-то во мне изменилось…",
    "Теперь я — {archetype}.",
    "Новая сила. Новые правила.",
  ],
});

/** Реплики на «сыр»: свои для каждого приёма игрока. */
const CHEESE = Object.freeze({
  pillar: [
    "Опять столб? Думаешь, спасёт?",
    "Сиди-сиди наверху. Столбы не вечные.",
    "{player} на столбике. Как мило.",
    "Спускайся, или я поднимусь.",
  ],
  moat: [
    "Ров? Серьёзно, {player}?",
    "Водичкой отгородился? Ненадолго.",
    "Жидкость кончится раньше, чем терпение.",
  ],
  doorway: [
    "Замуровался? Я слышу, как ты дышишь.",
    "Блоки не спасут, {player}.",
    "Стук-стук. Открывай.",
  ],
  kite: [
    "Бегаешь с луком? Ну-ну.",
    "Стреляй сколько хочешь — я ближе, чем кажется.",
    "Опять беготня с луком. Скучно.",
  ],
  shield: [
    "Спрятался за щитом? Он не вечный.",
    "Щит, щит, щит… Надоело!",
    "Посмотрим, сколько выдержит твой щит.",
  ],
});

/** Реплики, когда контрмера сработала против конкретного приёма. */
const COUNTERED = Object.freeze({
  pillar: ["Ну что, высоко сидишь? Уже нет.", "Столб рухнул. Привет, {player}!"],
  moat: ["Ров не помог, да?", "Переплыли. Дальше что?"],
  doorway: ["Тук-тук. Я вошёл.", "Стены кончились, {player}."],
  kite: ["Добегался.", "Зажали. Лук теперь не поможет."],
  shield: ["Щит треснул!", "Без щита ты совсем другой, {player}."],
});

/** Мысли (карточка оверлея «текущая мысль») по намерению. */
const THOUGHTS = Object.freeze({
  none: ["Тихо. Просто жду.", "{like} — вот что мне сейчас нужно.", "Ничего интересного."],
  hunt: ["{player} где-то рядом. Иду по следу.", "Догнать. Ударить. Повторить.", "Сегодня без промахов."],
  stalk: ["Не спешить. Пусть думает, что один.", "Держусь в тени и смотрю.", "Подожду, пока отвернётся."],
  ambush: ["Подожду у прохода.", "Отсюда он пойдёт обратно.", "Терпение — моё оружие."],
  taunt: ["Пусть понервничает.", "Обожаю, когда они паникуют.", "Поиграю с ним немного."],
  revenge: ["{player} ответит за каждый удар.", "Я всё помню.", "Месть — блюдо горячее."],
  call_pack: ["Одному не справиться. Зову своих.", "Вместе мы его зажмём.", "Стая, ко мне!"],
  guard: ["Моё место здесь.", "Никто не пройдёт.", "Охраняю. Жду."],
  flee: ["Не сейчас. Отступаю.", "Надо отдышаться.", "Жить хочется."],
  feast: ["Пахнет едой. Где {player} прячет припасы?", "Сначала отберу еду, потом всё остальное.", "Голодный игрок — слабый игрок."],
});

/** Короткие возгласы по ведущей эмоции. */
const EMOTION_TAGS = Object.freeze({
  calm: [],
  interest: ["Хм.", "Любопытно…"],
  irritation: ["Тц.", "Надоело!"],
  rage: ["Р-р-р!", "Хватит!"],
  fear: ["Эй…", "Ой."],
  triumph: ["Ха!", "Ха-ха!"],
  paranoia: ["Кто здесь?", "Тсс…"],
});

/** Фразы архетипа для тишины (idle). */
const IDLE = Object.freeze({
  berserker: ["Где драка? Хочу драку!", "Скучно без крови."],
  stalker: ["Тень — мой дом.", "Смотрю. Запоминаю."],
  food_hunter: ["Чую жареное мясо…", "Еда сама себя не отберёт."],
  avenger: ["Список обидчиков длинный.", "Я никого не прощаю."],
  coward: ["Только бы не меня…", "Может, ну его?"],
  gambler: ["Сыграем, {player}? Ставка — жизнь.", "Риск — вот что я люблю."],
  sadist: ["Люблю, когда они кричат.", "Не торопись умирать, {player}."],
  packleader: ["Держимся вместе.", "Стая сильнее одиночки."],
  trickster: ["У меня есть идея получше.", "Зачем драться, если можно перехитрить?"],
});

export const SITUATIONS = Object.freeze([...Object.keys(L), "cheese_detected", "idle"]);

function fill(tpl, v) {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? String(v[k]) : m));
}

const capFirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const TAG_SET = new Set(Object.values(EMOTION_TAGS).flat());

/** Реплика без возгласа эмоции в начале (для сравнения «не повторяться»). */
export function baseOfLine(s) {
  if (typeof s !== "string") return s;
  for (const tag of TAG_SET) if (s.startsWith(`${tag} `)) return s.slice(tag.length + 1);
  return s;
}

function pickNoRepeat(rng, list, last, render) {
  if (!list.length) return null;
  const lastBase = baseOfLine(last);
  const i0 = rng.int(0, list.length - 1);
  for (let j = 0; j < list.length; j++) {
    const s = render(list[(i0 + j) % list.length]);
    if (s !== lastBase || list.length === 1) return s;
  }
  return render(list[i0]);
}

/**
 * Реплика и мысль без LLM.
 * @param {object} o
 * @param {object} o.persona личность (makePersona)
 * @param {string} o.situation ситуация (SITUATIONS) — тип события или idle/revenge/mutation/topic_like/…
 * @param {string} [o.emotion] ведущая эмоция
 * @param {string} [o.intent] намерение
 * @param {string} [o.tactic] приём игрока для cheese_detected / counter_worked
 * @param {string} [o.player] имя игрока
 * @param {string} [o.archetypeTitle] название текущего архетипа
 * @param {number} [o.n] номер реплики сущности
 * @param {string} [o.lastLine] предыдущая реплика (не повторять)
 * @param {string} [o.lastThought] предыдущая мысль (не повторять)
 * @returns {{line: string, thought: string}}
 */
export function fallbackLine({ persona, situation, emotion = "calm", intent = "none", tactic = null, player = "игрок", archetypeTitle, n = 0, lastLine = null, lastThought = null }) {
  const rng = new Rng(hashSeed("line", persona.seed, persona.id, situation, n));
  const v = {
    name: persona.name,
    player,
    like: persona.likes[0],
    hate: persona.hates[0],
    fear: persona.fears?.[0] ?? persona.hates[1],
    tactic: TACTIC_PHRASES[tactic] ?? "этот трюк",
    archetype: (archetypeTitle ?? ARCHETYPE_TITLES[persona.archetype] ?? persona.archetype).toLowerCase(),
  };
  let list;
  if (situation === "cheese_detected") list = CHEESE[tactic] ?? CHEESE.pillar;
  else if (situation === "counter_worked" && COUNTERED[tactic]) list = [...COUNTERED[tactic], ...L.counter_worked];
  else if (situation === "idle") list = IDLE[persona.archetype] ?? L.spawn;
  else list = L[situation] ?? THOUGHTS[intent] ?? THOUGHTS.none;
  const render = (tpl) => capFirst(fill(tpl, v));
  let line = pickNoRepeat(rng, list, lastLine, render);
  const tags = EMOTION_TAGS[emotion] ?? [];
  if (tags.length && rng.chance(0.35)) {
    const withTag = `${rng.pick(tags)} ${line}`;
    if (withTag.length <= MAX_LINE) line = withTag;
  }
  const thought = pickNoRepeat(rng, THOUGHTS[intent] ?? THOUGHTS.none, lastThought, render);
  return { line: clip(line, MAX_LINE), thought: clip(thought, MAX_LINE) };
}

function clip(s, max) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + "…";
}

// ---------------------------------------------------------------- фильтр текста для стрима

const cc = (a, b) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`;
/** Управляющие символы C0, C1 и разделители строк (заменяются пробелом). */
const CONTROL = new RegExp(`[${cc(0x00, 0x1f)}${cc(0x7f, 0x9f)}${cc(0x2028, 0x2029)}]`, "g");
/** Невидимые символы: нулевой ширины, направление письма, маркер BOM (удаляются). */
const INVISIBLE = new RegExp(`[${cc(0x200b, 0x200f)}${cc(0x202a, 0x202e)}${cc(0x2060, 0x206f)}${cc(0xfeff, 0xfeff)}]`, "g");
const MARKUP = /[*_`#~|<>[\]{}\\]/g;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|ru|net|org|io|gg|tv|me|shop|xyz)\b)/i;
const MENTION_RE = /(^|\s)@\w/;
const PROFANITY_RE =
  /(?<!\p{L})(?:(?:за|вы|на|у|по|от|до|про|раз|въ|съ|при)?[её]б[аеиоуыёл]|х[уy][йеёияю]|п[иi]зд|бл[яa]д|бля(?!\p{L})|сук[аи]|муда[кч]|мудил|пид[оа]р|шлюх|залуп|д[оа]лб[оа][её]б)|\b(?:fuck|shit|bitch|cunt|nigg|fag)/iu;
const OUT_OF_ROLE_RE =
  /(?<!\p{L})ии(?!\p{L})|нейросет|языков\p{L}* модел|искусственн\p{L}* интеллект|\b(?:as an ai|language model|i am an ai|chatgpt|openai|claude|anthropic)\b/iu;

/** Чистит текст для стрима; возвращает строку (может быть пустой). */
export function sanitizeText(text, maxLen = MAX_LINE) {
  if (typeof text !== "string") return "";
  let s = text.replace(INVISIBLE, "").replace(CONTROL, " ").replace(MARKUP, "");
  s = s.replace(/^[\s"'«»„“”‘’—–-]+|[\s"'«»„“”‘’]+$/g, "");
  s = s.replace(/\s+/g, " ").trim();
  return s ? clip(s, maxLen) : "";
}

/** Можно ли показать текст на стриме: без ссылок, упоминаний, мата и выхода из роли. */
export function isSafeText(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  return !URL_RE.test(text) && !MENTION_RE.test(text) && !PROFANITY_RE.test(text) && !OUT_OF_ROLE_RE.test(text);
}

/**
 * Имя от донатера: буквы, цифры, пробел, дефис, подчёркивание; до 24 символов; null, если нельзя. Ссылка или
 * упоминание в исходном тексте — сразу null: иначе «vk.com/x» после чистки точек и слэшей стал бы именем «vkcomx».
 */
export function sanitizeName(name, maxLen = 24) {
  if (typeof name !== "string") return null;
  if (URL_RE.test(name) || MENTION_RE.test(name)) return null;
  const s = name.replace(INVISIBLE, "").replace(CONTROL, "").replace(/[^\p{L}\p{N} _-]/gu, "").replace(/\s+/g, " ").trim().slice(0, maxLen).trim();
  return s && isSafeText(s) ? s : null;
}
