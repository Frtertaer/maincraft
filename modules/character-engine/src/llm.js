/**
 * Асинхронный провайдер-агностичный LLM-клиент Системы A: Anthropic (/v1/messages), OpenAI-совместимый
 * (/v1/chat/completions) и локальный Ollama (/api/chat).
 *
 * Клиент никогда не бросает исключений и не блокирует: complete() всегда завершается за timeoutMs и возвращает
 * {ok: true, text} или {ok: false, reason}. Защита:
 * - нет ключа или провайдер "none" → мгновенный отказ "disabled" (движок берёт детерминированный фолбэк);
 * - кеш LRU с TTL по хешу запроса (одинаковый контекст не тратит токены);
 * - автомат-предохранитель: после breakerFailures ошибок подряд запросы не отправляются breakerCooldownMs,
 *   затем один пробный (half-open); каждая новая ошибка удваивает паузу до breakerMaxCooldownMs;
 * - не больше maxConcurrent запросов одновременно и maxQueue в очереди, не больше maxPerMinute в минуту;
 * - тайм-аут через AbortController, ограничение размера ответа.
 * Ключ хранится только в заголовке запроса: в stats() и ошибки он не попадает.
 * Модули Системы B этот файл не импортируют (инвариант I2).
 */
import { hashSeed } from "../../core/src/rng.js";
import { percentile } from "../../core/src/stats.js";
import { pushCapped } from "../../core/src/ring-buffer.js";

export const PROVIDERS = Object.freeze(["none", "anthropic", "openai", "ollama"]);

export const PROVIDER_DEFAULTS = Object.freeze({
  anthropic: { baseUrl: "https://api.anthropic.com", model: "claude-haiku-5-5" },
  openai: { baseUrl: "https://api.openai.com", model: null },
  ollama: { baseUrl: "http://127.0.0.1:11434", model: null },
});

const trimSlash = (s) => String(s).replace(/\/+$/, "");

/** Запас max_tokens на размышления: они считаются в тот же предел, что и ответ. */
const THINKING_TOKENS = 1024;

/** Claude до версии 4.6: размышляет только по просьбе, температуру принимает, параметра effort не знает. */
const OLD_CLAUDE = Object.freeze(["claude-3", "claude-haiku-4", "claude-sonnet-4-5"]);

/**
 * Модели Claude, которые размышляют без просьбы и на temperature, отличную от 1, отвечают 400. Остальные имена —
 * старые Claude и модели других поставщиков за Anthropic-совместимым адресом: им — обычный запрос с температурой.
 */
function thinks(model) {
  return model.includes("claude") && !OLD_CLAUDE.some((old) => model.includes(old));
}

/**
 * Настройки ответа для Anthropic. Размышляющей модели вместо температуры задаётся малое усилие (реплика и оценка
 * короткого текста — простые задачи, а ждать нельзя), и к длине ответа добавляется запас: с пределом под короткий
 * ответ она остановилась бы на размышлениях, не написав ни слова.
 */
function anthropicLimits(model, maxTokens, temperature) {
  if (thinks(model)) return { max_tokens: maxTokens + THINKING_TOKENS, output_config: { effort: "low" } };
  return { max_tokens: maxTokens, temperature };
}

/** Запрос к провайдеру: {url, init} без сигнала отмены. */
export function buildRequest(provider, { baseUrl, model, apiKey, system, user, maxTokens, temperature }) {
  const base = trimSlash(baseUrl);
  if (provider === "anthropic") {
    return {
      url: `${base}/v1/messages`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, ...anthropicLimits(model, maxTokens, temperature), system, messages: [{ role: "user", content: user }] }),
      },
    };
  }
  if (provider === "openai") {
    return {
      url: `${base}/v1/chat/completions`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      },
    };
  }
  if (provider === "ollama") {
    return {
      url: `${base}/api/chat`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          options: { num_predict: maxTokens, temperature },
        }),
      },
    };
  }
  throw new Error(`неизвестный провайдер: ${provider}`);
}

/** Текст ответа провайдера или null. */
export function parseResponse(provider, data) {
  if (!data || typeof data !== "object") return null;
  if (provider === "anthropic") {
    if (!Array.isArray(data.content)) return null;
    return data.content
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("");
  }
  if (provider === "openai") {
    const c = data.choices?.[0]?.message?.content;
    return typeof c === "string" ? c : null;
  }
  if (provider === "ollama") {
    const c = data.message?.content;
    return typeof c === "string" ? c : null;
  }
  return null;
}

/** Отказалась ли модель отвечать на этот запрос: ответ пришёл, но текста в нём нет или он оборван. */
const refused = (provider, data) => provider === "anthropic" && data?.stop_reason === "refusal";

export class LlmClient {
  /**
   * @param {object} [o]
   * @param {"none"|"anthropic"|"openai"|"ollama"} [o.provider]
   * @param {string} [o.baseUrl]
   * @param {string} [o.model]
   * @param {string|null} [o.apiKey] ключ (для ollama не нужен)
   * @param {Function} [o.fetch] реализация fetch (в тестах — мок)
   * @param {Function} [o.now] часы, мс (в тестах — управляемые)
   */
  constructor({
    provider = "none",
    baseUrl,
    model,
    apiKey = null,
    fetch: fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    timeoutMs = 12_000,
    maxConcurrent = 2,
    maxQueue = 16,
    cacheSize = 256,
    cacheTtlMs = 10 * 60_000,
    breakerFailures = 3,
    breakerCooldownMs = 30_000,
    breakerMaxCooldownMs = 300_000,
    maxPerMinute = 20,
    maxTokens = 200,
    temperature = 0.9,
    maxResponseBytes = 65_536,
  } = {}) {
    if (!PROVIDERS.includes(provider)) throw new Error(`неизвестный провайдер: ${provider}`);
    const d = PROVIDER_DEFAULTS[provider] ?? {};
    this.provider = provider;
    this.baseUrl = baseUrl ?? d.baseUrl ?? null;
    this.model = model ?? d.model ?? null;
    if (provider !== "none" && !this.model) throw new Error(`для провайдера ${provider} нужна модель (model)`);
    Object.defineProperty(this, "apiKey", { value: apiKey, enumerable: false, writable: false });
    this.fetchImpl = fetchImpl;
    this.now = now;
    Object.assign(this, { timeoutMs, maxConcurrent, maxQueue, cacheSize, cacheTtlMs, maxPerMinute, maxTokens, temperature, maxResponseBytes });
    this.breaker = { failures: breakerFailures, base: breakerCooldownMs, max: breakerMaxCooldownMs };
    this.state = "closed";
    this.failStreak = 0;
    this.openUntil = 0;
    this.cooldown = breakerCooldownMs;
    this.trialInFlight = false;
    this.inFlight = 0;
    this.queue = [];
    this.cache = new Map();
    this.sent = [];
    this.latencies = [];
    this.counters = { requests: 0, ok: 0, failed: 0, timeouts: 0, cacheHits: 0, rejected: {}, reasons: {}, breakerOpened: 0, maxInFlight: 0 };
  }

  /** Есть ли смысл вообще обращаться к провайдеру. */
  get enabled() {
    return this.provider !== "none" && typeof this.fetchImpl === "function" && (this.provider === "ollama" || !!this.apiKey);
  }

  /** Примет ли клиент запрос прямо сейчас (без побочных эффектов): для планировщика движка. */
  ready() {
    if (!this.enabled) return false;
    if (this.state === "open" && this.now() < this.openUntil) return false;
    if (this.state === "half_open" && this.trialInFlight) return false;
    if (this.inFlight + this.queue.length >= this.maxConcurrent + this.maxQueue) return false;
    return this.windowCount() < this.maxPerMinute;
  }

  /**
   * @param {{system: string, user: string, maxTokens?: number}} req
   * @returns {Promise<{ok: true, text: string, cached: boolean, ms: number} | {ok: false, reason: string}>}
   */
  async complete({ system, user, maxTokens = this.maxTokens }) {
    if (!this.enabled) return this.reject("disabled");
    const key = hashSeed(this.provider, this.model, maxTokens, this.temperature, system, user).join(".");
    const hit = this.cacheGet(key);
    if (hit != null) {
      this.counters.cacheHits++;
      return { ok: true, text: hit, cached: true, ms: 0 };
    }
    if (this.windowCount() >= this.maxPerMinute) return this.reject("rate_limited");
    if (!this.admit()) return this.reject("breaker_open");
    const isTrial = this.state === "half_open";
    const slot = this.acquire();
    if (slot === null) {
      if (isTrial) this.trialInFlight = false;
      return this.reject("queue_full");
    }
    await slot;
    if (!isTrial && this.state === "open") {
      this.release();
      return this.reject("breaker_open");
    }
    this.sent.push(this.now());
    this.counters.requests++;
    const t0 = performance.now();
    let r;
    try {
      r = await this.send(system, user, maxTokens);
    } finally {
      this.release();
    }
    const ms = performance.now() - t0;
    if (r.ok) {
      this.onSuccess();
      this.counters.ok++;
      pushCapped(this.latencies, ms, 512);
      this.cacheSet(key, r.text);
      return { ok: true, text: r.text, cached: false, ms };
    }
    // отказ модели отвечать на этот текст — работа исправного сервиса: предохранитель считает только поломки, иначе
    // трёх таких текстов подряд от зрителей хватило бы, чтобы отключить модель для всех
    if (r.reason === "refusal") this.onSuccess();
    else this.onFailure();
    this.counters.failed++;
    if (r.reason === "timeout") this.counters.timeouts++;
    this.counters.reasons[r.reason] = (this.counters.reasons[r.reason] ?? 0) + 1;
    return { ok: false, reason: r.reason };
  }

  async send(system, user, maxTokens) {
    const { url, init } = buildRequest(this.provider, {
      baseUrl: this.baseUrl,
      model: this.model,
      apiKey: this.apiKey,
      system,
      user,
      maxTokens,
      temperature: this.temperature,
    });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: ac.signal });
      if (!res?.ok) return { ok: false, reason: `http_${res?.status ?? 0}` };
      const raw = await res.text();
      if (raw.length > this.maxResponseBytes) return { ok: false, reason: "too_large" };
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { ok: false, reason: "bad_json" };
      }
      if (refused(this.provider, data)) return { ok: false, reason: "refusal" };
      const text = parseResponse(this.provider, data);
      if (typeof text !== "string" || !text.trim()) return { ok: false, reason: "empty" };
      return { ok: true, text };
    } catch {
      return { ok: false, reason: ac.signal.aborted ? "timeout" : "network" };
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------ предохранитель

  /** Пропускает ли предохранитель запрос; в half-open пропускает ровно один пробный. */
  admit() {
    if (this.state === "closed") return true;
    if (this.state === "open") {
      if (this.now() < this.openUntil) return false;
      this.state = "half_open";
      this.trialInFlight = false;
    }
    if (this.trialInFlight) return false;
    this.trialInFlight = true;
    return true;
  }

  onSuccess() {
    this.state = "closed";
    this.failStreak = 0;
    this.trialInFlight = false;
    this.cooldown = this.breaker.base;
  }

  onFailure() {
    this.failStreak++;
    if (this.state === "half_open") {
      this.trialInFlight = false;
      this.cooldown = Math.min(this.breaker.max, this.cooldown * 2);
      this.open();
    } else if (this.state === "closed" && this.failStreak >= this.breaker.failures) {
      this.open();
    }
  }

  open() {
    this.state = "open";
    this.openUntil = this.now() + this.cooldown;
    this.counters.breakerOpened++;
  }

  // ------------------------------------------------------------ очередь, окно, кеш

  acquire() {
    if (this.inFlight < this.maxConcurrent) {
      this.inFlight++;
      this.counters.maxInFlight = Math.max(this.counters.maxInFlight, this.inFlight);
      return Promise.resolve();
    }
    if (this.queue.length >= this.maxQueue) return null;
    return new Promise((resolve) => this.queue.push(resolve));
  }

  /** Освобождает слот: передаёт его следующему в очереди или уменьшает счётчик. */
  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.inFlight--;
  }

  windowCount() {
    const cut = this.now() - 60_000;
    while (this.sent.length && this.sent[0] <= cut) this.sent.shift();
    return this.sent.length;
  }

  cacheGet(key) {
    const e = this.cache.get(key);
    if (!e) return null;
    if (this.now() - e.at > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, e);
    return e.text;
  }

  cacheSet(key, text) {
    this.cache.delete(key);
    this.cache.set(key, { text, at: this.now() });
    while (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value);
  }

  reject(reason) {
    this.counters.rejected[reason] = (this.counters.rejected[reason] ?? 0) + 1;
    return { ok: false, reason };
  }

  stats() {
    const l = this.latencies;
    return {
      provider: this.provider,
      model: this.model,
      enabled: this.enabled,
      breaker: this.state,
      inFlight: this.inFlight,
      queued: this.queue.length,
      cacheSize: this.cache.size,
      ...this.counters,
      rejected: { ...this.counters.rejected },
      reasons: { ...this.counters.reasons },
      latencyMs: l.length ? { p50: +percentile(l, 50).toFixed(1), p95: +percentile(l, 95).toFixed(1), n: l.length } : null,
    };
  }
}

/**
 * Клиент из переменных окружения (Node): CE_LLM_PROVIDER, CE_LLM_BASE_URL, CE_LLM_MODEL, ключ — из переменной,
 * имя которой в CE_LLM_KEY_ENV (по умолчанию OPUS_API_KEY для anthropic, OPENAI_API_KEY для openai).
 */
export function clientFromEnv(env = globalThis.process?.env ?? {}, extra = {}) {
  // пустое значение — как незаданное: в .env.example все эти переменные есть и пусты
  const provider = env.CE_LLM_PROVIDER || "none";
  if (provider === "none") return new LlmClient({ provider: "none", ...extra });
  const keyEnv = env.CE_LLM_KEY_ENV || (provider === "openai" ? "OPENAI_API_KEY" : "OPUS_API_KEY");
  return new LlmClient({
    provider,
    baseUrl: env.CE_LLM_BASE_URL || undefined,
    model: env.CE_LLM_MODEL || undefined,
    apiKey: env[keyEnv] || null,
    ...extra,
  });
}
