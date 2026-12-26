/**
 * ИИ-Директор в show-сервисе (M10): живой Директор (modules/ai-director/live) и личности мобов (Система A) рядом
 * с сервером Paper, а не в плагине. Плагин исполняет его кадры (control.director) и шлёт мир по мосту.
 *
 * Цикл 20 Гц на таймере процесса (по сетке времени, без накопления задержки):
 *   мир моста (upstream.world) → LiveDirector.observe → step() → кадр (10 Гц) и запрос среза — командами наверх.
 * Команды не ждутся в цикле: ответы (ack) применяются, когда придут; кадров в полёте не больше maxInFlight, лишний
 * кадр снимается (его появления не состоялись, приказы уйдут в следующем). Система A обновляется отдельным таймером
 * (4 Гц): LLM у неё асинхронная, с дедлайном; пока ответа нет — детерминированный фолбэк, цикл Директора её не ждёт.
 *
 * Директор работает только в SHOW MODE при живой связи с плагином и стримере на сервере. Переход в clean (или
 * обрыв) — сцена сбрасывается (мобов плагин убирает сам), матрица контрмер и немезиды остаются до следующего show.
 * Наружу: director.state (4 Гц) и persona.update (все реплики; карточки без слов — не чаще personaPerSec) — вниз
 * оверлеям и сайту.
 *
 * До первого показа — прогрев (ai-director/live/warmup.js): V8 собирает быстрый код Системы B на подставной сцене,
 * порциями между делами цикла событий. Пока он идёт (доли секунды после запуска), на сцену Директор не выходит.
 *
 * Замеры (performance.now, доли миллисекунды) — журнал тиков (tick-log.js): stepMs — только шаг Системы B
 * (LiveDirector.step), observeMs — разбор мира моста, loopMs — весь тик (разбор, шаг, кадр и его отправка наверх),
 * waitMs — сколько из шага поток ждал процессор, пока ОС отдавала ядро другим (Paper, бот, кодировщик; только Linux,
 * по точному счётчику ядра, cpu-wait.js); lateMs — опоздание тика к сроку (по часам хоста). Порог «шаг Системы B
 * p99 < 2 мс» (по stepMs, с ожиданием) проверяет живой стресс (server-pack/scripts/director-stress.mjs).
 *
 * M16: режим охоты alien (1–3 охотника, уход в тень, поиск) по умолчанию; привычки стримера и профиль охотников
 * переживают сессии вместе с матрицей. Раз в profileSec (60–300 с) Система A (ProfileTuner) спрашивает LLM о профиле —
 * асинхронно, на таймере состояния (4 Гц), не в цикле Директора; принятый ответ (строгий JSON, числа в границах,
 * ветки — только доказанные привычкой) уходит в Директор через setProfile. Без LLM профиль ведут правила Директора.
 */
import { LiveDirector } from "../../ai-director/live/live-director.js";
import { WarmUp, WARMUP } from "../../ai-director/live/warmup.js";
import { CharacterEngine } from "../../character-engine/src/engine.js";
import { ProfileTuner } from "../../character-engine/src/profile-tuner.js";
import { pushCapped } from "../../core/src/ring-buffer.js";
import { cpuWaitReader } from "./cpu-wait.js";
import { TickLog, TICK_LOG, summary } from "./tick-log.js";

export const DIRECTOR_HOST = Object.freeze({
  hz: 20,
  personaHz: 4,
  stateHz: 4,
  maxInFlight: 3,
  frameTimeoutMs: 4000,
  terrainTimeoutMs: 8000,
  personaPerSec: 4,
});

export class DirectorHost {
  /**
   * @param {object} o
   * @param {{open: boolean, world: object, control: Function}} o.upstream связь с плагином (Upstream)
   * @param {() => string} o.mode режим сервера сейчас (зеркало хаба)
   * @param {(t: string, d: object, o?: object) => void} o.publish вниз оверлеям (service.publish)
   * @param {object} [o.cfg] {seed, stressMobs, labels, maxAlive, style, noLook, profileSec, llm: LlmClient|null,
   *   llmDeadlineMs, warmupSteps: шагов прогрева (0 — без него)}
   * @param {(line: string) => void} [o.log]
   * @param {() => number} [o.now]
   * @param {object} [o.timers]
   */
  constructor({ upstream, mode, publish, cfg = {}, log = () => {}, now = () => Date.now(), timers = globalThis }) {
    this.upstream = upstream;
    this.mode = mode;
    this.publish = publish;
    this.log = log;
    this.now = now;
    this.timers = timers;
    this.cfg = { seed: "show", stressMobs: 0, labels: false, maxAlive: 30, style: "alien", noLook: [], profileSec: 120, llm: null, llmDeadlineMs: 1500, warmupSteps: WARMUP.steps, ...cfg };
    this.engine = new CharacterEngine({ seed: `${this.cfg.seed}:personas`, llm: this.cfg.llm, now, llmDeadlineMs: this.cfg.llmDeadlineMs });
    this.tuner = new ProfileTuner({ llm: this.cfg.llm, everySec: this.cfg.profileSec, now, timers });
    this.live = this.newLive();
    this.active = false;
    this.streamerId = null;
    this.inFlight = 0;
    this.terrainInFlight = false;
    this.timer = null;
    this.running = false;
    this.personaTimer = null;
    this.stateTimer = null;
    this.warmTimer = null;
    this.warmup = null; // идёт прогрев; null — не начат или закончен
    this.warmed = null; // {steps, ms} — итог прогрева
    this.expected = 0;
    this.ticks = null; // журнал тиков (пока цикл запущен)
    this.cpuWait = null;
    this.lateMs = [];
    this.rttMs = [];
    this.personaMs = [];
    this.personaBudget = 0;
    this.personaAt = 0;
    this.counts = { activations: 0, frames: 0, acked: 0, failed: {}, skipped: 0, terrain: 0, terrainFailed: {}, personas: 0, lines: 0, personasDropped: 0, errors: 0 };
    this.lastError = null;
  }

  /** Новый живой Директор; память между сессиями (матрица, немезиды, привычки, профиль) переходит из прошлого. */
  newLive() {
    const prev = this.live;
    return new LiveDirector({
      seed: this.cfg.seed,
      maxAlive: this.cfg.maxAlive,
      stressMobs: this.cfg.stressMobs,
      engine: this.engine,
      labels: this.cfg.labels,
      now: this.now,
      matrix: prev?.matrix.toJSON() ?? null,
      nemesis: prev?.nemesis.toJSON() ?? null,
      style: this.cfg.style,
      noLook: this.cfg.noLook,
      habits: prev?.habits ?? null,
      profile: prev?.profile ?? null,
    });
  }

  /**
   * Цикл 20 Гц по сетке времени: следующий тик назначается к сроку (expected), а не через период после прошлого —
   * setInterval накапливает задержку колбэка и опоздание перестаёт что-то значить. lateMs — насколько тик позже срока.
   */
  start() {
    const period = 1000 / DIRECTOR_HOST.hz;
    this.running = true;
    this.ticks = new TickLog();
    this.cpuWait ??= cpuWaitReader(); // из потока цикла: счётчик ядра — этого потока
    if (this.cfg.warmupSteps > 0) {
      this.warmup = new WarmUp({ steps: this.cfg.warmupSteps, engineFor: (clock) => new CharacterEngine({ seed: "warm-up", now: clock }) });
      this.warmTimer = this.timers.setTimeout(() => this.warm(), 0);
    }
    this.expected = this.now() + period;
    const tick = () => {
      if (!this.running) return;
      this.loop();
      this.expected += period;
      const now = this.now();
      if (now - this.expected > period) this.expected = now; // отстали больше чем на тик — сетка сдвигается, без пачки тиков
      this.timer = this.timers.setTimeout(tick, Math.max(0, this.expected - now));
    };
    this.timer = this.timers.setTimeout(tick, period);
    this.personaTimer = this.timers.setInterval(() => this.personas(), 1000 / DIRECTOR_HOST.personaHz);
    this.stateTimer = this.timers.setInterval(() => this.state(), 1000 / DIRECTOR_HOST.stateHz);
  }

  stop() {
    this.running = false;
    for (const t of [this.timer, this.warmTimer]) if (t) this.timers.clearTimeout(t);
    for (const t of [this.personaTimer, this.stateTimer]) if (t) this.timers.clearInterval(t);
    this.timer = this.warmTimer = this.personaTimer = this.stateTimer = null;
    this.warmup = null;
    this.cpuWait?.close();
    this.cpuWait = null;
    this.ticks?.close();
    if (this.active) this.deactivate("stop");
  }

  /** Порция прогрева; ошибка в нём показу не мешает — Директор выйдет холодным. */
  warm() {
    const w = this.warmup;
    this.warmTimer = null;
    if (!w) return;
    try {
      if (!w.slice()) {
        this.warmTimer = this.timers.setTimeout(() => this.warm(), 0);
        return;
      }
      this.warmed = { steps: w.done, ms: Math.round(w.ms) };
      this.log(`Директор: прогрет (${this.warmed.steps} шагов, ${this.warmed.ms} мс)`);
    } catch (e) {
      this.fail(e);
      this.log(`Директор: прогрев не удался (${this.lastError}), первые секунды показа будут медленнее`);
    }
    this.warmup = null;
  }

  fail(e) {
    this.counts.errors++;
    this.lastError = e?.message ?? String(e);
  }

  /** Сообщения сверху: стример (bot.status.entityId). */
  onUpstream(msg) {
    if (msg.t === "bot.status" && Number.isInteger(msg.d?.entityId)) this.streamerId = msg.d.entityId;
  }

  ready() {
    return !this.warmup && this.upstream.open && this.mode() === "show" && this.upstream.world?.ready === true;
  }

  activate() {
    this.active = true;
    this.counts.activations++;
    this.personaBudget = DIRECTOR_HOST.personaPerSec;
    this.personaAt = this.now();
    this.log(`Директор: включён (SHOW MODE)${this.cfg.stressMobs ? `, стресс ${this.cfg.stressMobs} мобов` : ""}${this.cfg.labels ? ", подписи над мобами" : ""}`);
  }

  deactivate(reason) {
    this.active = false;
    const st = this.live.state();
    this.live.reset();
    this.live = this.newLive();
    this.inFlight = 0;
    this.terrainInFlight = false;
    this.log(`Директор: выключен (${reason}), мобов было ${st.alive}`);
  }

  /** Тик цикла (20 Гц). */
  loop() {
    pushCapped(this.lateMs, Math.max(0, this.now() - this.expected), TICK_LOG.keep);
    if (!this.ready()) {
      if (this.active) this.deactivate(!this.upstream.open ? "нет связи с плагином" : this.mode() !== "show" ? "CLEAN RUN" : "нет мира");
      return;
    }
    if (!this.active) this.activate();
    const t0 = performance.now();
    try {
      const w = this.upstream.world;
      this.live.observe({ entities: w.entities, streamerId: this.streamerId, tick: w.tick });
      const w1 = this.cpuWait ? this.cpuWait.waitMs() : null;
      const t1 = performance.now();
      const r = this.live.step();
      const t2 = performance.now();
      const waitMs = w1 == null ? null : Math.max(0, Math.min(this.cpuWait.waitMs() - w1, t2 - t1));
      if (r.terrain) this.requestTerrain(r.terrain);
      if (r.frame) this.sendFrame(r.frame);
      this.ticks.add({ at: t1, observeMs: t1 - t0, stepMs: t2 - t1, waitMs, loopMs: performance.now() - t0, tick: 0, mobs: 0, fields: 0, cells: 0, macro: false, ...r.work });
    } catch (e) {
      this.fail(e);
    }
  }

  requestTerrain(area) {
    if (this.terrainInFlight) return;
    this.terrainInFlight = true;
    const live = this.live;
    this.upstream
      .control("control.director", { op: "terrain", ...area }, { timeoutMs: DIRECTOR_HOST.terrainTimeoutMs })
      .then((ack) => {
        if (live !== this.live) return; // сцену сбросили, пока считался срез
        if (ack?.ok && ack.data) {
          const r = live.setTerrain(ack.data);
          this.counts.terrain++;
          if (r.reanchored) this.log(`Директор: карта переехала к стримеру (${area.x0}, ${area.z0})`);
        } else {
          const reason = ack?.reason ?? "failed";
          this.counts.terrainFailed[reason] = (this.counts.terrainFailed[reason] ?? 0) + 1;
        }
      })
      .catch((e) => this.fail(e))
      .finally(() => {
        if (live === this.live) this.terrainInFlight = false;
      });
  }

  sendFrame(frame) {
    const live = this.live;
    if (this.inFlight >= DIRECTOR_HOST.maxInFlight) {
      this.counts.skipped++;
      live.frameFailed(frame, "backlog");
      return;
    }
    this.inFlight++;
    this.counts.frames++;
    const t0 = this.now();
    this.upstream
      .control("control.director", frame, { timeoutMs: DIRECTOR_HOST.frameTimeoutMs })
      .then((ack) => {
        if (live !== this.live) return;
        pushCapped(this.rttMs, this.now() - t0, TICK_LOG.keep);
        if (ack?.ok) {
          this.counts.acked++;
          live.applyAck(ack.data);
        } else {
          const reason = ack?.reason ?? "failed";
          this.counts.failed[reason] = (this.counts.failed[reason] ?? 0) + 1;
          live.frameFailed(frame, reason);
        }
      })
      .catch((e) => this.fail(e))
      .finally(() => {
        if (live === this.live) this.inFlight--;
      });
  }

  /**
   * Система A (4 Гц) вне цикла Директора. Реплики уходят вниз все (их частоту уже держит движок: пауза между
   * репликами и откат у каждого моба); карточки без слов — последняя на моба за шаг и не чаще personaPerSec.
   */
  personas() {
    if (!this.active) return;
    const t0 = performance.now();
    let updates;
    try {
      updates = this.live.updatePersonas(1 / DIRECTOR_HOST.personaHz);
    } catch (e) {
      this.fail(e);
      return;
    }
    pushCapped(this.personaMs, performance.now() - t0, TICK_LOG.keep);
    const now = this.now();
    this.personaBudget = Math.min(DIRECTOR_HOST.personaPerSec, this.personaBudget + ((now - this.personaAt) / 1000) * DIRECTOR_HOST.personaPerSec);
    this.personaAt = now;
    const spoke = new Set();
    const cards = new Map();
    for (const u of updates) {
      if (u.line) {
        spoke.add(u.entityId);
        this.counts.personas++;
        this.counts.lines++;
        this.publish("persona.update", u, { log: true });
      } else cards.set(u.entityId, u);
    }
    for (const [id, u] of cards) {
      if (spoke.has(id)) continue; // карточка с репликой уже ушла
      if (this.personaBudget < 1) {
        this.counts.personasDropped++;
        continue;
      }
      this.personaBudget -= 1;
      this.counts.personas++;
      this.publish("persona.update", u, { log: false });
    }
  }

  state() {
    if (!this.active) return;
    this.tune();
    this.publish("director.state", { ...this.live.state(), tuner: this.tuner.state() }, { log: false });
  }

  /**
   * Профиль охотников от Системы A: запрос уходит асинхронно (maybeRun не ждёт), принятый ответ забирается на
   * следующем опросе. Только в режиме alien: у отрядов (horde, стресс) охотников нет.
   */
  tune() {
    const d = this.live.dir;
    if (!d || d.style !== "alien" || !this.tuner.enabled) return;
    const got = this.tuner.take();
    if (got) {
      try {
        const p = d.setProfile(got.profile, "llm");
        this.log(`Директор: профиль охотников от LLM — агрессия ${p.aggression}, любопытство ${p.curiosity}, осторожность ${p.caution}, ветки [${p.branches.join(", ")}]`);
      } catch (e) {
        this.fail(e);
      }
    }
    this.tuner.maybeRun(d.alien.profileInput());
  }

  /** Для /api/v1/state. */
  status() {
    const llm = this.cfg.llm;
    const ec = this.engine.counters;
    const ticks = this.ticks;
    return {
      enabled: true,
      active: this.active,
      seed: this.cfg.seed,
      stress: this.cfg.stressMobs,
      labels: this.cfg.labels,
      style: this.cfg.style,
      noLook: this.cfg.noLook.length,
      director: this.active ? this.live.state() : null,
      tuner: this.tuner.state(),
      warmup: this.warmup ? { steps: this.warmup.done, of: this.warmup.steps } : this.warmed,
      loopMs: ticks?.summary("loopMs") ?? null,
      stepMs: ticks?.summary("stepMs") ?? null,
      stepRunMs: ticks?.runSummary() ?? null,
      cpuWait: ticks?.waits() ?? null,
      observeMs: ticks?.summary("observeMs") ?? null,
      slowSteps: ticks?.slowest(3) ?? [],
      lateMs: summary(this.lateMs, 1),
      rttMs: summary(this.rttMs, 1),
      personaMs: summary(this.personaMs),
      inFlight: this.inFlight,
      counts: { ...this.counts, failed: { ...this.counts.failed }, terrainFailed: { ...this.counts.terrainFailed } },
      engine: { entities: this.engine.entities.size, lines: ec.lines, fallback: ec.fallback, llmLines: ec.llmLines, llmLate: ec.llmLate, llmRequests: ec.llmRequests, llmRejected: ec.llmRejected },
      llm: llm && typeof llm.stats === "function" ? llm.stats() : null,
      lastError: this.lastError,
    };
  }
}
