/**
 * Настройщик профиля охотников (Система A, M16): раз в 1–5 минут спрашивает LLM, каким быть характеру охотников —
 * агрессия, любопытство, осторожность, порог ухода в тень, откат и открытые ветки поведения. Строго асинхронно и вне
 * тика Директора: maybeRun() только запускает запрос и сразу возвращается, ответ забирает take() на следующем
 * опросе хоста. LLM никогда не управляет мобом: профиль — несколько чисел в границах, которые Директор читает,
 * когда раздаёт задачи (modules/ai-director/src/profile.js).
 *
 * Ответ проверяется строго (parseProfileResponse): JSON-объект ровно с ключами профиля, числа обрезаются по
 * границам, ветки — только известные и только с доказанной привычкой. Ошибка сети, отказ клиента, опоздание дольше
 * deadlineMs, неверный JSON — профиль не меняется (остаётся прежний), причина считается в stats. В запросе нет
 * смертей игрока (profilePrompt их не берёт): ветка за смерть не открывается.
 */
import { parseProfileResponse, profilePrompt } from "../../ai-director/src/profile.js";

export const TUNER = Object.freeze({
  minEverySec: 60,
  maxEverySec: 300,
  deadlineMs: 10_000,
  maxTokens: 160,
});

export class ProfileTuner {
  /**
   * @param {object} o
   * @param {{complete: Function, ready?: Function}|null} o.llm клиент LlmClient (null — настройщик выключен)
   * @param {number} [o.everySec] как часто спрашивать (60–300 с)
   * @param {number} [o.deadlineMs] сколько ждать ответа; дольше — ответ выбрасывается
   * @param {() => number} [o.now] часы, мс
   * @param {object} [o.timers] setTimeout/clearTimeout (тесты)
   */
  constructor({ llm = null, everySec = 120, deadlineMs = TUNER.deadlineMs, now = () => Date.now(), timers = globalThis } = {}) {
    this.llm = llm;
    this.everyMs = Math.max(TUNER.minEverySec, Math.min(TUNER.maxEverySec, everySec)) * 1000;
    this.deadlineMs = deadlineMs;
    this.now = now;
    this.timers = timers;
    this.lastAt = -Infinity;
    this.inFlight = false;
    this.pending = null;
    this.lastReject = null;
    this.stats = { asked: 0, accepted: 0, rejected: 0, failed: 0, late: 0, skipped: 0, clamped: 0, dropped: 0 };
  }

  get enabled() {
    return !!this.llm;
  }

  /**
   * Пора — запустить запрос (не ждёт ответа). input — AIDirector.alien.profileInput(): {profile, habits, stats}.
   * @returns {boolean} запрос отправлен
   */
  maybeRun(input) {
    if (!this.llm || this.inFlight) return false;
    const now = this.now();
    if (now - this.lastAt < this.everyMs) return false;
    if (typeof this.llm.ready === "function" && !this.llm.ready()) {
      this.stats.skipped++;
      this.lastAt = now - this.everyMs / 2; // клиент занят или предохранитель открыт — попробовать через полпериода
      return false;
    }
    this.lastAt = now;
    this.inFlight = true;
    this.stats.asked++;
    const { system, user } = profilePrompt(input);
    let timer = null;
    let done = false;
    const finish = () => {
      done = true;
      this.inFlight = false;
      if (timer) this.timers.clearTimeout(timer);
    };
    timer = this.timers.setTimeout(() => {
      if (done) return;
      this.stats.late++;
      this.lastReject = "deadline";
      finish();
    }, this.deadlineMs);
    Promise.resolve()
      .then(() => this.llm.complete({ system, user, maxTokens: TUNER.maxTokens }))
      .then((r) => {
        if (done) return; // опоздал: профиль уже не ждут
        finish();
        if (!r || r.ok !== true) {
          this.stats.failed++;
          this.lastReject = r?.reason ?? "failed";
          return;
        }
        const parsed = parseProfileResponse(r.text, { habits: input.habits ?? {}, prev: input.profile });
        if (!parsed.ok) {
          this.stats.rejected++;
          this.lastReject = parsed.reason;
          return;
        }
        this.stats.accepted++;
        this.stats.clamped += parsed.clamped.length;
        this.stats.dropped += parsed.dropped.length;
        this.pending = parsed;
      })
      .catch(() => {
        if (done) return;
        finish();
        this.stats.failed++;
        this.lastReject = "exception";
      });
    return true;
  }

  /** Принятый профиль (один раз) или null. */
  take() {
    const p = this.pending;
    this.pending = null;
    return p;
  }

  state() {
    return { enabled: this.enabled, everySec: this.everyMs / 1000, inFlight: this.inFlight, lastReject: this.lastReject, stats: { ...this.stats } };
  }
}
