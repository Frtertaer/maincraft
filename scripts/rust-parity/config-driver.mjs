/**
 * Настройки show-сервиса для сверки реализаций: случайные наборы переменных и файлы .env, эталон — configFromEnv и
 * parseEnv (modules/show-service/src). Значения — верные, на границе и испорченные; порядок проверок тоже сверяется:
 * из нескольких ошибок обе реализации называют одну.
 */
import { Rng } from "../../modules/core/src/rng.js";
import { configFromEnv, ConfigError, parseEnv, EnvError } from "../../modules/show-service/src/index.js";
import { issueToken } from "../../modules/bridge/src/token.js";

const secret = (name) => `parity-${name}-secret-0123456789-abcdefghijkl`;
const EXP = 4_000_000_000;
const token = (role) => issueToken(secret("bridge"), { role, exp: EXP }, EXP - 600);

const INT = (min, max) => [String(min), String(max), String(Math.floor((min + max) / 2)), ` ${min} `, "", String(min - 1), String(max + 1), "1.5", "1e2", "0x10", "abc", "-", "NaN", "Infinity"];
const FLAG = ["1", "0", "true", "FALSE", "Yes", "no", "on", "OFF", "", "2", "да", " 1"];
const PATH = ["/tmp/file", "", "относительный/путь", "a\nb", "x".repeat(4097), "x".repeat(4096)];
const URL = ["ws://127.0.0.1:8766/bridge", "wss://bridge.example/b?x=1", "ws:///bridge", "ws://host", "http://h/b", "ws://h /b", "ws://h/a b", "WS://h/b"];
const LIST = ["https://a.example, https://b.example", ",, ,", "*", "", " один ,,два "];

/** Переменная → возможные значения. */
const VARS = {
  SHOW_API_SECRET: [secret("api"), secret("api"), secret("api"), "short", "", secret("bridge"), "ключ-по-русски-1234", "x".repeat(31)],
  SHOW_BRIDGE_URL: [...URL, URL[0], URL[0], URL[0], URL[0]],
  MAINCRAFT_BRIDGE_SECRET: [secret("bridge"), secret("bridge"), "", "short", secret("api")],
  SHOW_BRIDGE_TOKEN: ["", token("operator"), token("app"), token("overlay"), "x.y", "мусор", `${Buffer.from('{"role":"king"}').toString("base64url")}.x`],
  SHOW_HTTP_HOST: ["0.0.0.0", "::1", "", "localhost"],
  SHOW_HTTP_PORT: INT(0, 65535),
  SHOW_CORS_ORIGINS: LIST,
  SHOW_WS_ORIGINS: LIST,
  SHOW_WS_MAX: INT(1, 10_000),
  SHOW_EVENTS_KEEP: INT(10, 10_000),
  SHOW_REVOKED_TOKENS: ["obs-main-0001, leaked_02-xyz", "obs-main-0001,short,ещё", "", ","],
  SHOW_REVOKED_TOKENS_FILE: PATH,
  SHOW_OVERLAY_TOKEN_MAX_DAYS: INT(0, 366),
  SHOW_REVOKED_POLL_MS: INT(100, 60_000),
  SHOW_DIRECTOR: FLAG,
  SHOW_DIRECTOR_SEED: ["show", "", "я".repeat(64), "я".repeat(65), "🎮".repeat(33)],
  SHOW_DIRECTOR_LABELS: FLAG,
  SHOW_DIRECTOR_STRESS: INT(0, 64),
  SHOW_DIRECTOR_MAX_ALIVE: INT(1, 64),
  SHOW_DIRECTOR_STYLE: ["alien", "horde", " horde ", "", "Alien", "zombie"],
  SHOW_DIRECTOR_NO_LOOK: ["", "[]", '[{"x":1,"z":2,"r":3}]', '[{"x":1,"z":2,"r":0}]', '[{"x":1,"z":2,"r":3},{"x":4e7,"z":0,"r":5}]', "{}", "не json", '[{"x":"1","z":2,"r":3}]', "[null]", JSON.stringify(Array.from({ length: 33 }, () => ({ x: 0, z: 0, r: 1 })))],
  SHOW_DIRECTOR_PROFILE_SEC: INT(60, 300),
  SHOW_LLM_TIMEOUT_MS: INT(200, 60_000),
  SHOW_LLM_DEADLINE_MS: INT(100, 60_000),
  CE_LLM_PROVIDER: ["none", "", "anthropic", "openai", "ollama", "Anthropic", "другой"],
  CE_LLM_BASE_URL: ["", "https://llm.example/"],
  CE_LLM_MODEL: ["", "model-1", "model-1"],
  CE_LLM_KEY_ENV: ["", "MY_KEY", "NO_SUCH_KEY"],
  OPUS_API_KEY: ["", "sk-offline-placeholder-not-a-key"],
  OPENAI_API_KEY: ["", "sk-offline-placeholder-not-a-key"],
  MY_KEY: ["sk-offline-placeholder-not-a-key"],
  SHOW_DONATIONS: FLAG,
  SHOW_DONATIONS_TRIGGER_GAMEPLAY: FLAG,
  SHOW_DONATIONS_SHOW_TEXT_IN_WORLD: FLAG,
  SHOW_DONATIONS_WEBHOOK_SECRET: ["", secret("hook"), secret("hook"), secret("api"), secret("bridge"), "short"],
  SHOW_DONATIONS_EMULATOR: FLAG,
  DONATIONALERTS_TOKEN: ["", "da-token"],
  DONATIONALERTS_API: ["", "http://127.0.0.1:1/api/v1", "ftp://x/y", "https://h"],
  DONATIONALERTS_SOCKET: ["", "ws://127.0.0.1:1/ws", "https://x/y"],
  SHOW_DONATIONS_SEED: ["", "сид", "x".repeat(65)],
  SHOW_DONATIONS_BOT_NAME: ["", "Стример", "я".repeat(40), "🎮".repeat(17), `${"я".repeat(31)}🎮`],
  MAINCRAFT_STREAMER: ["", "Streamer"],
  SHOW_DONATIONS_PER_VIEWER_PER_MIN: INT(1, 60),
  SHOW_DONATIONS_PER_MIN: INT(1, 600),
  SHOW_DONATIONS_QUEUE_MAX: INT(1, 200),
  SHOW_DONATIONS_MIN_RUB: INT(0, 1_000_000),
  SHOW_DONATIONS_TEXT_MIN_RUB: INT(0, 1_000_000),
  SHOW_DONATIONS_DUP_WINDOW_S: INT(0, 3600),
  SHOW_DONATIONS_BANWORDS: ["", "спойлер, арбуз", "да,нет", "...", "слово"],
  SHOW_DONATIONS_RATES: ["", "USD=92,EUR=99", " usd = 92.5 ", "USD=0", "USD=1.2.3", "US=1", "USD=92,", "XYZZ=1000000", "XYZ=1000001", "USD=9=2"],
  SHOW_DONATIONS_LEDGER_FILE: PATH,
  SHOW_DONATIONS_RECOVER_SEC: INT(0, 3600),
  SHOW_MODERATION_PLATFORMS: ["", "twitch", "Kick, YouTube ,kick", "vk,twitch,youtube,kick", "tiktok", "очень-длинное-название-площадки"],
  SHOW_MODERATION_ACTIONS: ["", "links=drop_text", "profanity=drop_text+notify, links = hold", "dragons=mask", "links=burn", "links"],
  SHOW_MODERATION_ADULT: FLAG,
  SHOW_MODERATION_CLASSIFIER: ["", "auto", "ON", "off", "maybe"],
  SHOW_MODERATION_CLASSIFIER_ON_ERROR: ["", "hold", "DROP_TEXT", "drop"],
  SHOW_MODERATION_PROTECTED_NAMES: ["", "Стример, Модератор", "я".repeat(50), Array.from({ length: 55 }, (_, i) => `имя${i}`).join(",")],
  SHOW_MODERATION_TTS_DELAY_SEC: INT(0, 120),
  SHOW_MODERATION_HOLD_TTL_SEC: INT(10, 3600),
  SHOW_MODERATION_MIN_CONFIDENCE: ["", "0.5", "0.99", "0.7", "0.499", "1", "abc", " 0.6 "],
  SHOW_MODERATION_CLASSIFIER_TIMEOUT_MS: INT(500, 30_000),
  SHOW_MODERATION_MAX_LEN: INT(40, 500),
  SHOW_MODERATION_DONOR_TEXTS_PER_MIN: INT(1, 60),
  SHOW_MODERATION_BLOCKLIST_FILE: PATH,
  SHOW_MODERATION_JOURNAL_FILE: PATH,
};

const BASE = { SHOW_API_SECRET: secret("api"), SHOW_BRIDGE_URL: URL[0], MAINCRAFT_BRIDGE_SECRET: secret("bridge") };

/** Наборы: каждое значение каждой переменной по одному, потом случайные сочетания. */
export function environments(rounds, seed = "config-parity") {
  const out = [{}, BASE];
  for (const [name, values] of Object.entries(VARS)) for (const v of values) out.push({ ...BASE, [name]: v });
  const rng = new Rng(seed);
  const names = Object.keys(VARS);
  for (let i = 0; i < rounds; i++) {
    const env = { ...BASE };
    const n = 1 + rng.int(12);
    for (let k = 0; k < n; k++) {
      const name = rng.pick(names);
      env[name] = rng.pick(VARS[name]);
    }
    out.push(env);
  }
  return out;
}

const describe = (s) => s.action + (s.notify ? "+notify" : "") + (s.noEvent ? "+no_event" : "") + (s.blockDonor ? "+block" : "") + (s.repeatBlock ? `+block@${s.repeatBlock}` : "");

/** Настройки реализации на Node в виде, общем для обеих. */
export function shown(env) {
  let c;
  try {
    c = configFromEnv(env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    // подсказка, чем создать секрет, у каждой реализации своя
    return { error: e.message.replace("node scripts/bridge-token.mjs --gen-secret", "maincraft-show gen-secret") };
  }
  const { classifier: _mode, llm, overrides, ...moderation } = c.donations.moderation;
  return {
    http: c.http,
    apiSecret: c.apiSecret,
    tokens: c.tokens,
    upstream: { url: c.upstream.url, token: c.upstream.token, secret: c.upstream.token ? null : c.upstream.secret },
    cors: c.cors,
    wsOrigins: c.wsOrigins,
    wsMax: c.wsMax,
    eventsKeep: c.eventsKeep,
    director: c.director.enabled,
    donations: {
      ...c.donations,
      moderation: {
        ...moderation,
        overrides: Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, describe(v)])),
        llm: llm && { provider: llm.provider, baseUrl: llm.baseUrl, model: llm.model, apiKey: llm.apiKey, timeoutMs: llm.timeoutMs },
      },
    },
    labels: c.labels,
  };
}

const PIECES = ["A=1", "B = два ", "export C=x", "exportD=1", "E='а # б' хвост", 'F="а\\nб\\"в\\\\"', "G=x # c", "H=x#c", "I= # c", "J=", "=x", "нет знака", "1K=x", "Л=x", "# c", "", " \t ", "M='открыта", 'N="открыта', 'O="откр\\', "P=\u00a0x\u00a0", "Q=a\u2028b", "\u{feff}R=1", "S==", "T='a''b'", "export  U=1", "V=a\\nb"];

/** Файлы .env из строк, в том числе испорченных. */
export function dotenvs(rounds, seed = "dotenv-parity") {
  const rng = new Rng(seed);
  const out = PIECES.map((p) => p);
  for (let i = 0; i < rounds; i++) out.push(Array.from({ length: 1 + rng.int(5) }, () => rng.pick(PIECES)).join(rng.pick(["\n", "\r\n"])));
  return out;
}

export function parsed(text) {
  try {
    return parseEnv(text);
  } catch (e) {
    if (!(e instanceof EnvError)) throw e;
    return { error: e.message };
  }
}
