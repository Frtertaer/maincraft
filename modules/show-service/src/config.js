/**
 * Настройки show-сервиса из окружения (файл .env + переменные процесса, см. env.js). Секреты только из окружения:
 * в репозитории — .env.example с пустыми значениями.
 *
 * | Переменная | По умолчанию | Смысл |
 * |---|---|---|
 * | SHOW_HTTP_HOST | 127.0.0.1 | адрес HTTP и WS сервиса; наружу — через TLS-прокси (Caddy) |
 * | SHOW_HTTP_PORT | 8790 | порт HTTP и WS |
 * | SHOW_API_SECRET | — | секрет токенов API и оверлея (≥ 32 байт); не тот же, что у моста |
 * | SHOW_OVERLAY_TOKEN_MAX_DAYS | 90 | сколько суток может жить токен оверлея с jti (0 — только 24 ч, как у плагина; до 366) |
 * | SHOW_REVOKED_TOKENS | — | отозванные токены: jti через запятую |
 * | SHOW_REVOKED_TOKENS_FILE | — | файл отзыва: jti по строке; сервис перечитывает его сам и закрывает такие соединения |
 * | SHOW_BRIDGE_URL | — | мост плагина, ws://127.0.0.1:8766/bridge |
 * | SHOW_BRIDGE_TOKEN | — | готовый токен роли operator для моста плагина (app — без смены режима)… |
 * | MAINCRAFT_BRIDGE_SECRET | — | …или секрет моста: сервис сам выпускает токен operator и обновляет его |
 * | SHOW_CORS_ORIGINS | * | откуда сайт может звать REST (через запятую) |
 * | SHOW_WS_ORIGINS | (любые) | откуда браузеры могут открыть WS (через запятую) |
 * | SHOW_WS_MAX | 256 | открытых WS сразу (1–10000): оверлеи и страницы сайта; лишнему — 503 |
 * | SHOW_EVENTS_KEEP | 500 | сколько последних событий отдаёт /api/v1/events |
 * | SHOW_DIRECTOR | 0 | 1 — ИИ-Директор в сервисе (работает только в SHOW MODE) |
 * | SHOW_DIRECTOR_SEED | show | сид Директора и личностей мобов |
 * | SHOW_DIRECTOR_LABELS | 0 | подписи над мобами Директора: вид и действие (дебаг; для эфира выключены, демо включает) |
 * | SHOW_DIRECTOR_STRESS | 0 | стресс: держать на сцене столько мобов вне бюджета (0–64) |
 * | SHOW_DIRECTOR_MAX_ALIVE | 30 | предел живых мобов Директора (1–64) |
 * | SHOW_DIRECTOR_STYLE | alien | охота: alien — 1–3 охотника с уходом в тень; horde — отряды (стресс — всегда horde) |
 * | SHOW_DIRECTOR_NO_LOOK | [] | зоны без взгляда (JSON [{"x","z","r"}], мир; до 32, r 1–64): туда охотники не ходят |
 * | SHOW_DIRECTOR_PROFILE_SEC | 120 | как часто LLM настраивает профиль охотников (60–300 с; без LLM — правила) |
 * | CE_LLM_PROVIDER … | none | LLM для реплик мобов (character-engine/src/llm.js): anthropic, openai, ollama |
 * | SHOW_LLM_TIMEOUT_MS | 4000 | таймаут запроса LLM (реплики мобов; у классификатора свой) |
 * | SHOW_LLM_DEADLINE_MS | 1500 | сколько реплика ждёт LLM; потом звучит детерминированный фолбэк |
 * | SHOW_DONATIONS | 0 | 1 — очередь донатов в сервисе (вебхук, DonationAlerts, эмулятор) |
 * | SHOW_DONATIONS_TRIGGER_GAMEPLAY | 0 | donations.triggerGameplay: 1 — донаты запускают воздействия в игре (только SHOW MODE) |
 * | SHOW_DONATIONS_SHOW_TEXT_IN_WORLD | 0 | donations.showTextInWorld: 1 — текст и ник зрителя могут попасть в мир |
 * | SHOW_DONATIONS_WEBHOOK_SECRET | — | секрет подписи вебхука (≥ 32 байт, свой); нет — вебхук выключен |
 * | SHOW_DONATIONS_EMULATOR | 0 | 1 — POST /api/v1/donations/emulate (роль app): донаты без денег |
 * | DONATIONALERTS_TOKEN | — | OAuth-токен стримера DonationAlerts; нет — DonationAlerts выключен |
 * | DONATIONALERTS_API, DONATIONALERTS_SOCKET | официальные | адреса API и Centrifugo (для эмулятора) |
 * | SHOW_DONATIONS_PER_VIEWER_PER_MIN | 3 | воздействий в игре от одного зрителя за минуту |
 * | SHOW_DONATIONS_PER_MIN | 20 | воздействий в игре от всех донатов за минуту |
 * | SHOW_DONATIONS_QUEUE_MAX | 12 | живых заказов в очереди; сверх — только оверлей |
 * | SHOW_DONATIONS_MIN_RUB | 0 | донат дешевле — только оверлей |
 * | SHOW_DONATIONS_TEXT_MIN_RUB | 0 | текст доната на оверлее — от этой суммы |
 * | SHOW_DONATIONS_DUP_WINDOW_S | 120 | тот же текст от того же зрителя за это время скрыт |
 * | SHOW_DONATIONS_BANWORDS | — | стоп-слова владельца через запятую (от 3 букв): текст с ними не идёт в эфир |
 * | SHOW_MODERATION_PLATFORMS | — | площадки эфира: twitch, youtube, kick, vk через запятую (мультистрим — самое строгое) |
 * | SHOW_MODERATION_ADULT | 0 | 1 — канал с меткой 18+: мат без оскорблений разрешён (VK — только так) |
 * | SHOW_MODERATION_TTS_DELAY_SEC | 20 | задержка текста доната перед эфиром и озвучкой: окно кнопки «снять» (0–120) |
 * | SHOW_MODERATION_HOLD_TTL_SEC | 300 | сколько текст ждёт модератора; потом не идёт в эфир (10–3600) |
 * | SHOW_MODERATION_MIN_CONFIDENCE | 0.7 | порог уверенности правил и классификатора (0.5–0.99) |
 * | SHOW_MODERATION_ACTIONS | — | ужесточить категории: links=drop_text,profanity=drop_text+notify |
 * | SHOW_MODERATION_CLASSIFIER | auto | on, off или auto (on, если задан CE_LLM_PROVIDER): LLM-классификатор текстов |
 * | SHOW_MODERATION_CLASSIFIER_ON_ERROR | hold | классификатор недоступен: hold (ждёт модератора) или drop_text |
 * | SHOW_MODERATION_CLASSIFIER_TIMEOUT_MS | 8000 | сколько ждать классификатор (500–30000) |
 * | SHOW_MODERATION_PROTECTED_NAMES | — | имена стримера и модераторов: донатеру их не взять, текст «я <имя>» ждёт модератора |
 * | SHOW_MODERATION_MAX_LEN | 200 | длина текста в эфире (40–500) |
 * | SHOW_MODERATION_DONOR_TEXTS_PER_MIN | 3 | текстов от одного донатера в минуту |
 * | SHOW_MODERATION_BLOCKLIST_FILE | — | стоп-лист донатеров (JSON); без файла — только до перезапуска |
 * | SHOW_MODERATION_JOURNAL_FILE | — | журнал решений (JSON Lines, без сырых текстов) |
 * | SHOW_DONATIONS_LEDGER_FILE | — | журнал донатов (JSON Lines, 0600): ключи повторов и незакрытые донаты переживают перезапуск |
 * | SHOW_DONATIONS_RECOVER_SEC | 300 | донат, не закрытый до перезапуска, проводится заново, если принят не раньше (0–3600; 0 — никогда) |
 * | SHOW_DONATIONS_RATES | — | курсы к рублю поверх стандартных: USD=92,EUR=99 |
 * | SHOW_DONATIONS_SEED | donations | сид режиссёра донатов |
 * | SHOW_DONATIONS_BOT_NAME | MAINCRAFT_STREAMER или «бот» | имя бота в текстах воздействий |
 */
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { MIN_SECRET_BYTES, isTokenId, tokenRole } from "../../bridge/src/token.js";
import { clientFromEnv } from "../../character-engine/src/llm.js";
import { RATES } from "../../chaos-director/src/events.js";
import { DA_API, DA_SOCKET } from "../../chaos-director/src/adapters/donationalerts.js";
import { PLATFORMS, parseOverrides, effectivePolicy } from "../../moderation/src/policy.js";
import { compileBanwords } from "../../moderation/src/check.js";
import { head } from "../../core/src/text.js";

export const SERVICE_NAME = "maincraft-show";
export const SERVICE_VERSION = "0.1.0";
export const API_PREFIX = "/api/v1";
export const BRIDGE_PATH = `${API_PREFIX}/bridge`;
/** Корень статики: modules/ (оверлей и его модули). */
export const MODULES_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export class ConfigError extends Error {}

function int(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name}: целое от ${min} до ${max}`);
  return n;
}

function flag(env, name, def) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  throw new ConfigError(`${name}: 1 или 0`);
}

function list(raw) {
  if (raw === undefined || raw === "") return null;
  const items = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

function secretOk(s) {
  return typeof s === "string" && Buffer.byteLength(s, "utf8") >= MIN_SECRET_BYTES;
}

/** Мост плагина: адрес и готовый токен или секрет, из которого сервис выпускает токены сам. */
function upstreamFromEnv(env) {
  const url = env.SHOW_BRIDGE_URL;
  if (!url || !/^wss?:\/\/[^/\s]+\/\S*$/.test(url)) throw new ConfigError("SHOW_BRIDGE_URL: адрес моста плагина, например ws://127.0.0.1:8766/bridge");
  const token = env.SHOW_BRIDGE_TOKEN || null;
  const secret = env.MAINCRAFT_BRIDGE_SECRET || null;
  if (!token && !secret) throw new ConfigError("нужен SHOW_BRIDGE_TOKEN (токен роли operator) или MAINCRAFT_BRIDGE_SECRET (сервис выпустит токен сам)");
  if (secret && !secretOk(secret)) throw new ConfigError(`MAINCRAFT_BRIDGE_SECRET: секрет от ${MIN_SECRET_BYTES} байт`);
  if (secret && secret === env.SHOW_API_SECRET) throw new ConfigError("SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET должны различаться: токен оверлея не должен открывать мост плагина");
  if (token && !tokenRole(token)) throw new ConfigError("SHOW_BRIDGE_TOKEN: токен испорчен или с незнакомой ролью");
  return { url, token, secret, tokenTtlSec: 12 * 3600 };
}

/**
 * Настройки Директора отдельным процессом (director-process.js) — из тех же переменных, что у сервиса. Секрет API ему
 * не нужен, поэтому и не требуется.
 */
export function directorProcessFromEnv(env) {
  return { upstream: upstreamFromEnv(env), director: directorFromEnv(env) };
}

/**
 * @param {Record<string, string|undefined>} env
 * @returns {object} конфиг; ошибки — ConfigError с названием переменной, без значений
 */
export function configFromEnv(env) {
  const apiSecret = env.SHOW_API_SECRET;
  if (!secretOk(apiSecret)) throw new ConfigError(`SHOW_API_SECRET: нужен секрет от ${MIN_SECRET_BYTES} байт (node scripts/bridge-token.mjs --gen-secret)`);
  const upstream = upstreamFromEnv(env);
  return {
    http: { host: env.SHOW_HTTP_HOST || "127.0.0.1", port: int(env, "SHOW_HTTP_PORT", 8790, 0, 65535) },
    apiSecret,
    tokens: tokensFromEnv(env),
    upstream,
    cors: list(env.SHOW_CORS_ORIGINS) ?? ["*"],
    wsOrigins: list(env.SHOW_WS_ORIGINS),
    wsMax: int(env, "SHOW_WS_MAX", 256, 1, 10_000),
    eventsKeep: int(env, "SHOW_EVENTS_KEEP", 500, 10, 10_000),
    restControlPerSec: 2,
    staticRoot: MODULES_ROOT,
    director: directorFromEnv(env),
    donations: donationsFromEnv(env, apiSecret, upstream.secret),
    // пометки на оверлее по профилю площадки (Kick: «ИИ»); не зависят от того, включены ли донаты
    labels: effectivePolicy({ platforms: platformsFromEnv(env) }).labels,
  };
}

function num(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) throw new ConfigError(`${name}: число от ${min} до ${max}`);
  return n;
}

function filePath(env, name) {
  const file = env[name] || null;
  if (file && (file.length > 4096 || /[\0\n]/.test(file))) throw new ConfigError(`${name}: путь к файлу`);
  return file;
}

function platformsFromEnv(env) {
  const names = (env.SHOW_MODERATION_PLATFORMS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const p of names) if (!PLATFORMS.includes(p)) throw new ConfigError(`SHOW_MODERATION_PLATFORMS: неизвестная площадка «${head(p, 20)}», можно ${PLATFORMS.join(", ")}`);
  return [...new Set(names)];
}

/**
 * Фильтр текстов зрителей (M15, moderation/): площадки, 18+, задержка, классификатор, стоп-лист и журнал.
 * Классификатор — тот же LLM-клиент, что у реплик мобов (CE_LLM_*), своим экземпляром (свой кеш и предохранитель).
 */
function moderationFromEnv(env) {
  let overrides;
  try {
    overrides = parseOverrides(env.SHOW_MODERATION_ACTIONS);
  } catch (e) {
    throw new ConfigError(`SHOW_MODERATION_ACTIONS: ${e.message}`);
  }
  const mode = (env.SHOW_MODERATION_CLASSIFIER || "auto").toLowerCase();
  if (!["auto", "on", "off"].includes(mode)) throw new ConfigError("SHOW_MODERATION_CLASSIFIER: auto, on или off");
  const provider = env.CE_LLM_PROVIDER || "none";
  if (mode === "on" && provider === "none") throw new ConfigError("SHOW_MODERATION_CLASSIFIER=on: нужен CE_LLM_PROVIDER (или off — только правила)");
  const onError = (env.SHOW_MODERATION_CLASSIFIER_ON_ERROR || "hold").toLowerCase();
  if (!["hold", "drop_text"].includes(onError)) throw new ConfigError("SHOW_MODERATION_CLASSIFIER_ON_ERROR: hold или drop_text");
  // запрос живёт столько же, сколько ждёт модератор: SHOW_LLM_TIMEOUT_MS — про реплики мобов, им нужно быстрее
  const classifierTimeoutMs = int(env, "SHOW_MODERATION_CLASSIFIER_TIMEOUT_MS", 8000, 500, 30_000);
  let llm = null;
  if (mode !== "off" && provider !== "none") {
    try {
      llm = clientFromEnv(env, { timeoutMs: classifierTimeoutMs });
    } catch (e) {
      throw new ConfigError(`CE_LLM_*: ${e.message}`);
    }
  }
  const protectedNames = (list(env.SHOW_MODERATION_PROTECTED_NAMES) ?? []).map((n) => head(n, 40)).slice(0, 50);
  return {
    platforms: platformsFromEnv(env),
    adult: flag(env, "SHOW_MODERATION_ADULT", false),
    ttsDelaySec: int(env, "SHOW_MODERATION_TTS_DELAY_SEC", 20, 0, 120),
    holdTtlSec: int(env, "SHOW_MODERATION_HOLD_TTL_SEC", 300, 10, 3600),
    minConfidence: num(env, "SHOW_MODERATION_MIN_CONFIDENCE", 0.7, 0.5, 0.99),
    overrides,
    classifier: mode,
    classifierOnError: onError,
    classifierTimeoutMs,
    protectedNames,
    maxLen: int(env, "SHOW_MODERATION_MAX_LEN", 200, 40, 500),
    donorTextsPerMin: int(env, "SHOW_MODERATION_DONOR_TEXTS_PER_MIN", 3, 1, 60),
    blocklistFile: filePath(env, "SHOW_MODERATION_BLOCKLIST_FILE"),
    journalFile: filePath(env, "SHOW_MODERATION_JOURNAL_FILE"),
    llm,
  };
}

/** Долгие токены оверлея и отзыв по jti (token.js, revocation.js). */
function tokensFromEnv(env) {
  const revoked = list(env.SHOW_REVOKED_TOKENS) ?? [];
  const bad = revoked.filter((id) => !isTokenId(id)).length;
  if (bad) throw new ConfigError(`SHOW_REVOKED_TOKENS: ${bad} знач. не похожи на jti (8–64 символа A–Z, a–z, 0–9, _ и -)`);
  const file = env.SHOW_REVOKED_TOKENS_FILE || null;
  if (file && (file.length > 4096 || /[\0\n]/.test(file))) throw new ConfigError("SHOW_REVOKED_TOKENS_FILE: путь к файлу");
  return {
    overlayMaxDays: int(env, "SHOW_OVERLAY_TOKEN_MAX_DAYS", 90, 0, 366),
    revoked,
    revokedFile: file,
    revokedPollMs: int(env, "SHOW_REVOKED_POLL_MS", 2000, 100, 60_000),
  };
}

/** "USD=92,EUR=99" → курсы поверх RATES; ошибка называет переменную. */
function ratesFromEnv(raw) {
  if (raw === undefined || raw === "") return { ...RATES };
  const out = { ...RATES };
  for (const part of String(raw).split(",")) {
    const m = /^\s*([A-Za-z]{3,4})\s*=\s*([\d.]+)\s*$/.exec(part);
    const v = m ? Number(m[2]) : NaN;
    if (!m || !Number.isFinite(v) || v <= 0 || v > 1e6) throw new ConfigError("SHOW_DONATIONS_RATES: список вида USD=92,EUR=99");
    out[m[1].toUpperCase()] = v;
  }
  return out;
}

function donationsFromEnv(env, apiSecret, bridgeSecret) {
  const webhookSecret = env.SHOW_DONATIONS_WEBHOOK_SECRET || null;
  if (webhookSecret && !secretOk(webhookSecret)) throw new ConfigError(`SHOW_DONATIONS_WEBHOOK_SECRET: секрет от ${MIN_SECRET_BYTES} байт`);
  if (webhookSecret && (webhookSecret === apiSecret || webhookSecret === bridgeSecret)) {
    throw new ConfigError("SHOW_DONATIONS_WEBHOOK_SECRET должен отличаться от SHOW_API_SECRET и MAINCRAFT_BRIDGE_SECRET");
  }
  const daToken = env.DONATIONALERTS_TOKEN || null;
  const api = env.DONATIONALERTS_API || DA_API;
  const socketUrl = env.DONATIONALERTS_SOCKET || DA_SOCKET;
  if (!/^https?:\/\/[^/\s]+\/\S*$/.test(api)) throw new ConfigError("DONATIONALERTS_API: адрес http(s)://…/api/v1");
  if (!/^wss?:\/\/[^/\s]+\/\S*$/.test(socketUrl)) throw new ConfigError("DONATIONALERTS_SOCKET: адрес ws(s)://…");
  const seed = env.SHOW_DONATIONS_SEED || "donations";
  if (seed.length > 64) throw new ConfigError("SHOW_DONATIONS_SEED: не длиннее 64 символов");
  return {
    enabled: flag(env, "SHOW_DONATIONS", false),
    triggerGameplay: flag(env, "SHOW_DONATIONS_TRIGGER_GAMEPLAY", false),
    showTextInWorld: flag(env, "SHOW_DONATIONS_SHOW_TEXT_IN_WORLD", false),
    webhookSecret,
    emulator: flag(env, "SHOW_DONATIONS_EMULATOR", false),
    da: daToken ? { token: daToken, api, socketUrl } : null,
    seed,
    botName: head(env.SHOW_DONATIONS_BOT_NAME || env.MAINCRAFT_STREAMER || "бот", 32),
    antispam: {
      perViewerPerMin: int(env, "SHOW_DONATIONS_PER_VIEWER_PER_MIN", 3, 1, 60),
      perMin: int(env, "SHOW_DONATIONS_PER_MIN", 20, 1, 600),
      queueMax: int(env, "SHOW_DONATIONS_QUEUE_MAX", 12, 1, 200),
      minRub: int(env, "SHOW_DONATIONS_MIN_RUB", 0, 0, 1_000_000),
      textMinRub: int(env, "SHOW_DONATIONS_TEXT_MIN_RUB", 0, 0, 1_000_000),
      dupWindowSec: int(env, "SHOW_DONATIONS_DUP_WINDOW_S", 120, 0, 3600),
    },
    banwords: banwordsFromEnv(env.SHOW_DONATIONS_BANWORDS),
    rates: ratesFromEnv(env.SHOW_DONATIONS_RATES),
    ledgerFile: filePath(env, "SHOW_DONATIONS_LEDGER_FILE"),
    recoverSec: int(env, "SHOW_DONATIONS_RECOVER_SEC", 300, 0, 3600),
    moderation: moderationFromEnv(env),
  };
}

/** Стоп-слова: список через запятую; каждое — от трёх букв (короче задело бы половину текстов). */
function banwordsFromEnv(raw) {
  const words = (raw === undefined || raw === "" ? [] : String(raw).split(","))
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 500);
  try {
    compileBanwords(words);
  } catch (e) {
    throw new ConfigError(`SHOW_DONATIONS_BANWORDS: ${e.message}`);
  }
  return words;
}

function directorFromEnv(env) {
  const enabled = flag(env, "SHOW_DIRECTOR", false);
  const seed = env.SHOW_DIRECTOR_SEED || "show";
  if (seed.length > 64) throw new ConfigError("SHOW_DIRECTOR_SEED: не длиннее 64 символов");
  const llmTimeoutMs = int(env, "SHOW_LLM_TIMEOUT_MS", 4000, 200, 60_000);
  const provider = env.CE_LLM_PROVIDER || "none";
  let llm = null;
  if (enabled && provider !== "none") {
    try {
      llm = clientFromEnv(env, { timeoutMs: llmTimeoutMs });
    } catch (e) {
      throw new ConfigError(`CE_LLM_*: ${e.message}`);
    }
  }
  return {
    enabled,
    seed,
    // дебаг-подписи видны в игре и в OBS: по умолчанию выключены, включает демо (scripts/demo-director.sh)
    labels: flag(env, "SHOW_DIRECTOR_LABELS", false),
    stressMobs: int(env, "SHOW_DIRECTOR_STRESS", 0, 0, 64),
    maxAlive: int(env, "SHOW_DIRECTOR_MAX_ALIVE", 30, 1, 64),
    style: directorStyle(env.SHOW_DIRECTOR_STYLE),
    noLook: noLookFromEnv(env.SHOW_DIRECTOR_NO_LOOK),
    profileSec: int(env, "SHOW_DIRECTOR_PROFILE_SEC", 120, 60, 300),
    llmDeadlineMs: int(env, "SHOW_LLM_DEADLINE_MS", 1500, 100, 60_000),
    llm,
  };
}

function directorStyle(raw) {
  const style = raw === undefined || raw === "" ? "alien" : String(raw).trim();
  if (style !== "alien" && style !== "horde") throw new ConfigError("SHOW_DIRECTOR_STYLE: alien или horde");
  return style;
}

/** Зоны без взгляда: JSON-массив {x, z, r} в координатах мира; ошибка — конфиг не принимается (не молча пусто). */
function noLookFromEnv(raw) {
  if (raw === undefined || raw === "") return [];
  let zones;
  try {
    zones = JSON.parse(raw);
  } catch {
    throw new ConfigError("SHOW_DIRECTOR_NO_LOOK: не JSON");
  }
  if (!Array.isArray(zones) || zones.length > 32) throw new ConfigError("SHOW_DIRECTOR_NO_LOOK: массив до 32 зон");
  return zones.map((z, i) => {
    const ok = z && typeof z === "object" && [z.x, z.z, z.r].every(Number.isFinite) && Math.abs(z.x) <= 30_000_000 && Math.abs(z.z) <= 30_000_000 && z.r >= 1 && z.r <= 64;
    if (!ok) throw new ConfigError(`SHOW_DIRECTOR_NO_LOOK[${i}]: нужно {x, z, r}, r от 1 до 64`);
    return { x: z.x, z: z.z, r: z.r };
  });
}
