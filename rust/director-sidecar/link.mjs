/**
 * Помощник Директора для Rust show-сервиса: ведёт DirectorHost из modules/show-service (тот же код, что у
 * Node-сервиса с SHOW_DIRECTOR=1) и говорит с Rust-сервисом строками JSON через stdin/stdout.
 *
 * Сервис → помощник (по строке JSON на сообщение):
 *   {t:"init", cfg:{seed, labels, stressMobs, maxAlive, llmDeadlineMs, llmTimeoutMs}, paused, mode, link, bot}
 *   {t:"config", cfg, paused}   настройки из панели: без перезапуска процесса; матрица контрмер и немезиды остаются
 *   {t:"mode", mode}            зеркало режима плагина: clean | show
 *   {t:"link", open}            связь сервиса с плагином
 *   {t:"bot", d}                bot.status плагина (стример: entityId)
 *   {t:"world", ready, tick, entities}   мир моста, не чаще 20 раз в секунду
 *   {t:"ack", id, res}          ответ плагина на команду помощника
 *   {t:"stop"}                  остановиться (так же — конец stdin)
 * Помощник → сервис:
 *   {t:"ready"}                 init принят, Директор запущен
 *   {t:"control", id, d, timeoutMs}      control.director наверх (кадр или op terrain)
 *   {t:"publish", type, d, log}          director.state | persona.update вниз оверлеям
 *   {t:"status", d}             DirectorHost.status() + paused и settings раз в секунду, для /api/v1/state
 *   {t:"log", line}
 *
 * Секретов помощник не получает: токены моста и API остаются у сервиса, наверх ходит только сервис. В CLEAN RUN
 * сервис сам отклоняет control.director и не пересылает publish, даже если помощник ещё не узнал о смене режима.
 */

export const SIDECAR = Object.freeze({
  statusMs: 1000,
  /** Запас сверх timeoutMs команды: сервис отвечает сам (upstream_down, timeout), это — на случай его молчания. */
  ackSlackMs: 2000,
  defaultTimeoutMs: 5000,
  maxIdLen: 64,
});

const MODES = new Set(["clean", "show"]);

/** Настройки Директора от сервиса → настройки DirectorHost (что не так — значение по умолчанию). */
export function hostSettings(cfg) {
  const c = cfg && typeof cfg === "object" ? cfg : {};
  return {
    seed: typeof c.seed === "string" ? c.seed : "show",
    labels: c.labels === true,
    stressMobs: Number.isInteger(c.stressMobs) ? c.stressMobs : 0,
    maxAlive: Number.isInteger(c.maxAlive) ? c.maxAlive : 30,
    llmDeadlineMs: Number.isInteger(c.llmDeadlineMs) ? c.llmDeadlineMs : 1500,
    llmTimeoutMs: Number.isInteger(c.llmTimeoutMs) ? c.llmTimeoutMs : 4000,
  };
}

/** DirectorHost, который можно перенастроить на ходу (PR #8, M10). Иначе — пересоздание хоста. */
const tunable = (h) => !!h && typeof h.deactivate === "function" && typeof h.newLive === "function" && !!h.cfg && !!h.engine;

export class SidecarLink {
  /**
   * @param {object} o
   * @param {(msg: object) => void} o.write строка наверх (сервису)
   * @param {(o: object) => {start: Function, stop: Function, onUpstream: Function, status: Function}} o.makeHost
   *   фабрика DirectorHost: получает {upstream, mode, publish, cfg, log}
   * @param {(cfg: object) => object|null} [o.makeLlm] клиент LLM для реплик мобов (нет — детерминированный фолбэк)
   * @param {object} [o.timers]
   */
  constructor({ write, makeHost, makeLlm = () => null, timers = globalThis }) {
    this.write = write;
    this.makeHost = makeHost;
    this.makeLlm = makeLlm;
    this.timers = timers;
    this.mode = "clean";
    this.host = null;
    this.settings = null;
    this.paused = false;
    this.statusTimer = null;
    this.seq = 0;
    this.pending = new Map(); // id → {resolve, timer}
    this.counts = { lines: 0, bad: 0, acks: 0, lateAcks: 0, timeouts: 0 };
    this.stopped = false;
    const link = this;
    /** Upstream для DirectorHost: мир и связь — от сервиса, команды — сервису. */
    this.upstream = {
      open: false,
      world: { ready: false, tick: 0, entities: [] },
      control(t, d, { timeoutMs } = {}) {
        return link.control(t, d, timeoutMs);
      },
    };
  }

  /** Строка от сервиса. Ошибка разбора — счётчик, не падение: сервис мог прислать то, чего помощник не знает. */
  onLine(text) {
    if (this.stopped) return;
    this.counts.lines++;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      this.counts.bad++;
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") {
      this.counts.bad++;
      return;
    }
    this.handle(msg);
  }

  handle(msg) {
    switch (msg.t) {
      case "init":
        return this.init(msg);
      case "mode":
        if (MODES.has(msg.mode)) this.mode = msg.mode;
        else this.counts.bad++;
        return;
      case "link":
        this.upstream.open = msg.open === true;
        return;
      case "bot":
        if (msg.d && typeof msg.d === "object") this.host?.onUpstream({ t: "bot.status", d: msg.d });
        return;
      case "world":
        this.upstream.world = {
          ready: msg.ready === true,
          tick: Number.isFinite(msg.tick) ? msg.tick : 0,
          entities: Array.isArray(msg.entities) ? msg.entities : [],
        };
        return;
      case "ack":
        return this.ack(msg.id, msg.res);
      case "config":
        return this.configure(msg);
      case "stop":
        return this.stop();
      default:
        this.counts.bad++;
    }
  }

  init(msg) {
    if (this.host) return; // повторный init — от того же сервиса, состояние уже идёт отдельными сообщениями
    this.settings = hostSettings(msg.cfg);
    this.paused = msg.paused === true;
    if (MODES.has(msg.mode)) this.mode = msg.mode;
    this.upstream.open = msg.link === true;
    this.host = this.newHost();
    if (msg.bot && typeof msg.bot === "object") this.host.onUpstream({ t: "bot.status", d: msg.bot });
    if (!this.paused) this.host.start();
    this.statusTimer = this.timers.setInterval(() => this.sendStatus(), SIDECAR.statusMs);
    this.write({ t: "ready" });
    this.sendStatus();
  }

  newHost() {
    const s = this.settings;
    return this.makeHost({
      upstream: this.upstream,
      mode: () => this.mode,
      publish: (type, d, o = {}) => this.write({ t: "publish", type, d, log: o.log !== false }),
      cfg: { seed: s.seed, labels: s.labels, stressMobs: s.stressMobs, maxAlive: s.maxAlive, llmDeadlineMs: s.llmDeadlineMs, llm: this.makeLlm(s) },
      log: (line) => this.write({ t: "log", line: String(line) }),
    });
  }

  /**
   * Настройки из панели оператора. Хост остаётся тем же: новая сцена собирается с новыми настройками (как после
   * CLEAN RUN → SHOW MODE), матрица контрмер и немезиды переходят в неё. Мобы прошлой сцены новый Директор убирает
   * сам (чужие мобы Директора). Пауза — хост остановлен, мобов плагину убирает сервис (op clear).
   */
  configure(msg) {
    if (!this.host) {
      this.counts.bad++;
      return;
    }
    const prev = this.settings;
    const next = { ...hostSettings({ ...prev, ...(msg.cfg && typeof msg.cfg === "object" ? msg.cfg : {}) }), seed: prev.seed };
    const paused = typeof msg.paused === "boolean" ? msg.paused : this.paused;
    const tuned = ["labels", "stressMobs", "maxAlive", "llmDeadlineMs", "llmTimeoutMs"].some((k) => next[k] !== prev[k]);
    this.settings = next;
    if (tuned) {
      if (tunable(this.host)) {
        const h = this.host;
        const llm = next.llmTimeoutMs !== prev.llmTimeoutMs ? this.makeLlm(next) : h.cfg.llm;
        h.cfg = { ...h.cfg, labels: next.labels, stressMobs: next.stressMobs, maxAlive: next.maxAlive, llmDeadlineMs: next.llmDeadlineMs, llm };
        h.engine.llm = llm;
        h.engine.llmDeadlineMs = next.llmDeadlineMs;
        if (h.active) h.deactivate("новые настройки");
        else h.live = h.newLive();
      } else {
        // другой DirectorHost (после переделки M16): пересоздать, матрица этого хоста не переживёт
        const wasRunning = !this.paused;
        this.host.stop();
        this.host = this.newHost();
        if (wasRunning && !paused) this.host.start();
      }
      this.write({ t: "log", line: `Директор: новые настройки (подписи ${next.labels ? "да" : "нет"}, мобов до ${next.maxAlive}, стресс ${next.stressMobs}, реплики ${next.llmDeadlineMs}/${next.llmTimeoutMs} мс)` });
    }
    if (paused !== this.paused) {
      this.paused = paused;
      if (paused) this.host.stop();
      else this.host.start();
      this.write({ t: "log", line: paused ? "Директор: пауза" : "Директор: снова работает" });
    }
    this.sendStatus();
  }

  sendStatus() {
    if (!this.host) return;
    const { seed, ...settings } = this.settings;
    this.write({ t: "status", d: { ...this.host.status(), paused: this.paused, settings, sidecar: { ...this.counts, pending: this.pending.size } } });
  }

  /**
   * control.director наверх через сервис. Без связи — сразу upstream_down, как Upstream.control у Node-сервиса:
   * очередь сервиса — для переподключений, а не для простоя.
   */
  control(t, d, timeoutMs) {
    if (t !== "control.director") return Promise.resolve({ ok: false, reason: "unsupported" });
    if (!this.upstream.open) return Promise.resolve({ ok: false, reason: "upstream_down" });
    const id = `d${(++this.seq).toString(36)}`;
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : SIDECAR.defaultTimeoutMs;
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        this.counts.timeouts++;
        resolve({ ok: false, reason: "timeout" });
      }, ms + SIDECAR.ackSlackMs);
      this.pending.set(id, { resolve, timer });
      this.write({ t: "control", id, d, timeoutMs: ms });
    });
  }

  ack(id, res) {
    const p = typeof id === "string" ? this.pending.get(id) : null;
    if (!p) {
      this.counts.lateAcks++;
      return;
    }
    this.pending.delete(id);
    this.timers.clearTimeout(p.timer);
    this.counts.acks++;
    p.resolve(res && typeof res === "object" ? res : { ok: false, reason: "bad_ack" });
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.statusTimer) this.timers.clearInterval(this.statusTimer);
    this.statusTimer = null;
    this.host?.stop();
    for (const [id, p] of this.pending) {
      this.timers.clearTimeout(p.timer);
      p.resolve({ ok: false, reason: "stopped" });
      this.pending.delete(id);
    }
  }
}
