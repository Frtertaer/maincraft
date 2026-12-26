/**
 * Профиль характера охотников (Система B: только числа и проверка; LLM — в Системе A, character-engine/src/
 * profile-tuner.js). Профиль — несколько чисел в границах и список открытых веток поведения:
 *
 *   aggression       0..1   короче предупреждение перед ударом, больше наездов за заход
 *   curiosity        0..1   шире круг поиска, дольше идёт на шум
 *   caution          0..1   раньше отходит раненым, дольше держится вне взгляда
 *   menaceThreshold  0.5..0.95  уровень угрозы, после которого охотники уходят в тень
 *   cooldownSec      8..60  сколько секунд охотники проводят в тени
 *   branches         ветки из BRANCHES, открытые привычками игрока
 *
 * Профиль меняется медленно (раз в 1–5 минут) и никогда не управляет мобом напрямую: Директор читает его,
 * когда раздаёт задачи и считает предупреждение. Ответ LLM проверяется строго: JSON-объект ровно с этими ключами,
 * числа — числа (обрезаются по границам), ветки — только из списка и только при доказанной привычке (счётчик
 * не меньше minEvidence). Любая ошибка — остаётся прежний профиль. Смерть игрока не входит ни в счётчики,
 * ни в запрос: ветка за смерть не открывается (правило Брэя).
 */

export const PROFILE_BOUNDS = Object.freeze({
  aggression: Object.freeze([0, 1]),
  curiosity: Object.freeze([0, 1]),
  caution: Object.freeze([0, 1]),
  menaceThreshold: Object.freeze([0.5, 0.95]),
  cooldownSec: Object.freeze([8, 60]),
});

/** Ветки поведения и привычки, которые их открывают. */
export const BRANCHES = Object.freeze({
  check_hideouts: Object.freeze({ habit: "hide_spot", title: "проверяет укрытия" }),
  flank_walls: Object.freeze({ habit: "block_walls", title: "обходит стены с фланга" }),
  wait_exit: Object.freeze({ habit: "water_escape", title: "ждёт у выхода из воды" }),
  hit_and_run: Object.freeze({ habit: "fire", title: "бьёт и отходит" }),
  // ответ на сыр: охотник берёт контрмеру по матрице (одну на сцену); какую — решает обучение, не ветка
  counter_pillar: Object.freeze({ habit: "pillar", title: "достаёт со столба" }),
  counter_moat: Object.freeze({ habit: "moat", title: "переходит ров" }),
  counter_doorway: Object.freeze({ habit: "doorway", title: "вскрывает укрытие" }),
  counter_kite: Object.freeze({ habit: "kite", title: "догоняет того, кто убегает и стреляет" }),
  counter_shield: Object.freeze({ habit: "shield", title: "обходит щит" }),
});

/** Ветка ответа на приём детектора (cheese.js TACTICS). */
export const COUNTER_BRANCH = Object.freeze({ pillar: "counter_pillar", moat_water: "counter_moat", moat_lava: "counter_moat", doorway: "counter_doorway", kite: "counter_kite", shield: "counter_shield" });

export const PROFILE_KEYS = Object.freeze([...Object.keys(PROFILE_BOUNDS), "branches"]);

export const DEFAULT_PROFILE = Object.freeze({
  aggression: 0.5,
  curiosity: 0.5,
  caution: 0.4,
  menaceThreshold: 0.8,
  cooldownSec: 20,
  branches: Object.freeze([]),
});

const clampTo = (v, [lo, hi]) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Профиль в границах: числа обрезаются, нечисловые — прежние значения, ветки — только известные, без повторов.
 * @returns {Readonly<typeof DEFAULT_PROFILE>}
 */
export function clampProfile(p, prev = DEFAULT_PROFILE) {
  const out = {};
  for (const [k, b] of Object.entries(PROFILE_BOUNDS)) {
    const v = p?.[k];
    out[k] = typeof v === "number" && Number.isFinite(v) ? +clampTo(v, b).toFixed(3) : prev[k];
  }
  const br = Array.isArray(p?.branches) ? p.branches : prev.branches;
  out.branches = Object.freeze([...new Set(br.filter((b) => typeof b === "string" && Object.hasOwn(BRANCHES, b)))].sort());
  return Object.freeze(out);
}

/**
 * Строгий разбор ответа LLM. Допускается только JSON-объект (можно в одном блоке ```json … ```), ровно с ключами
 * PROFILE_KEYS. Числа вне границ обрезаются (clamped — какие), ветки без доказанной привычки отбрасываются
 * (dropped). Ошибка — {ok: false, reason}: вызывающий оставляет прежний профиль.
 * @param {string} text
 * @param {{habits?: Record<string, number>, prev?: object, minEvidence?: number}} [o]
 */
export function parseProfileResponse(text, { habits = {}, prev = DEFAULT_PROFILE, minEvidence = 2 } = {}) {
  if (typeof text !== "string") return { ok: false, reason: "not_text" };
  if (text.length > 4000) return { ok: false, reason: "too_long" };
  let body = text.trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(body);
  if (fence) body = fence[1].trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return { ok: false, reason: "not_json_object" };
  let obj;
  try {
    obj = JSON.parse(body);
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, reason: "not_json_object" };
  const keys = Object.keys(obj);
  const unknown = keys.filter((k) => !PROFILE_KEYS.includes(k));
  if (unknown.length) return { ok: false, reason: `unknown_keys:${unknown.join(",")}` };
  const missing = PROFILE_KEYS.filter((k) => !Object.hasOwn(obj, k));
  if (missing.length) return { ok: false, reason: `missing_keys:${missing.join(",")}` };
  const clamped = [];
  for (const [k, b] of Object.entries(PROFILE_BOUNDS)) {
    const v = obj[k];
    if (typeof v !== "number" || !Number.isFinite(v)) return { ok: false, reason: `not_number:${k}` };
    if (v < b[0] || v > b[1]) clamped.push(k);
  }
  if (!Array.isArray(obj.branches) || obj.branches.some((b) => typeof b !== "string")) return { ok: false, reason: "bad_branches" };
  const unknownBranches = obj.branches.filter((b) => !Object.hasOwn(BRANCHES, b));
  if (unknownBranches.length) return { ok: false, reason: `unknown_branches:${unknownBranches.join(",")}` };
  const dropped = obj.branches.filter((b) => (habits[BRANCHES[b].habit] ?? 0) < minEvidence);
  const kept = obj.branches.filter((b) => !dropped.includes(b));
  const profile = clampProfile({ ...obj, branches: kept }, prev);
  return { ok: true, profile, clamped, dropped };
}

/**
 * Запрос к LLM (для Системы A): профиль, счётчики привычек и сводка сессии без смертей игрока.
 * @returns {{system: string, user: string}}
 */
export function profilePrompt({ profile = DEFAULT_PROFILE, habits = {}, stats = {} } = {}) {
  const bounds = Object.entries(PROFILE_BOUNDS)
    .map(([k, [lo, hi]]) => `${k}: число ${lo}..${hi}`)
    .join("; ");
  const branches = Object.entries(BRANCHES)
    .map(([k, b]) => `${k} (${b.title}; привычка ${b.habit})`)
    .join("; ");
  const system =
    "Ты настраиваешь характер охотников в Minecraft-шоу. Отвечай одним JSON-объектом без текста вокруг, ровно с ключами " +
    `${PROFILE_KEYS.join(", ")}. Границы: ${bounds}. branches — массив строк из: ${branches}. ` +
    "Открывай ветку, только если счётчик её привычки не меньше 2. Меняй числа понемногу (не больше 0.2 за раз).";
  const safeStats = {};
  for (const k of ["minutes", "contacts", "huntersLost", "damageDealt", "hidesBroken", "backstageCycles"]) if (typeof stats[k] === "number") safeStats[k] = stats[k];
  const user = JSON.stringify({ profile, habits, session: safeStats });
  return { system, user };
}

/**
 * Профиль без LLM (детерминированно): ветки — по порогу привычек, агрессия растёт, если игрок долго уходит без
 * контакта, осторожность — если охотники гибнут. Сдвиг не больше 0.1 за вызов.
 */
export function ruleProfile({ profile = DEFAULT_PROFILE, habits = {}, stats = {}, threshold = 3 } = {}) {
  const step = (v, target) => v + Math.max(-0.1, Math.min(0.1, target - v));
  const minutes = Math.max(1, stats.minutes ?? 1);
  const contactRate = (stats.contacts ?? 0) / minutes;
  const lossRate = (stats.huntersLost ?? 0) / minutes;
  const branches = new Set(profile.branches);
  for (const [b, spec] of Object.entries(BRANCHES)) if ((habits[spec.habit] ?? 0) >= threshold) branches.add(b);
  return clampProfile(
    {
      aggression: step(profile.aggression, contactRate < 1 ? 0.75 : 0.5),
      curiosity: step(profile.curiosity, (habits.hide_spot ?? 0) >= 2 ? 0.75 : 0.5),
      caution: step(profile.caution, lossRate > 1 ? 0.7 : 0.4),
      menaceThreshold: profile.menaceThreshold,
      cooldownSec: profile.cooldownSec,
      branches: [...branches],
    },
    profile,
  );
}
