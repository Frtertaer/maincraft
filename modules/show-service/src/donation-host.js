/**
 * Очередь донатов в show-сервисе (M11): донаты из вебхука (свой формат и пресет Boosty), DonationAlerts вживую
 * и эмулятора → шина (дедупликация) → фильтр и антиспам → ворота → Chaos Director (Система B: очередь, копилки,
 * кулдауны, предупреждения) → control.chaos в плагин → ack → события для оверлея и сайта.
 *
 * Ворота: донат запускает воздействие в игре, только если сервер в SHOW MODE, donations.triggerGameplay включён
 * здесь (SHOW_DONATIONS_TRIGGER_GAMEPLAY) и не выключен в плагине (донаты в telemetry.server), связь с плагином
 * есть, а антиспам пропускает. Иначе донат — overlay_only: он учтён и показан на оверлее, в мир не попадает
 * ничего. Переход в CLEAN RUN (или выключение донатов в плагине) отменяет всё живое в очереди: заказы и копилки
 * становятся cancelled с причиной — отложенных воздействий, которые сработают потом, не бывает.
 *
 * donations.showTextInWorld выключен — в мир не уходят ни текст доната, ни ник зрителя: у насмешки и немезиды
 * поля text, name и donor снимаются (плагин скажет нейтральную фразу и назовёт немезиду «Немезида»). Включён —
 * текст и ник проходят тот же фильтр, что и для оверлея. Плагин проверяет свой флаг ещё раз.
 *
 * Наружу (вниз оверлеям и сайту, в журнал /api/v1/events):
 *   donation.event {id, viewer, amount, currency, value, title, effect, message, status, reason?, source, type} —
 *     ровно раз на донат; status: queued | pooled | tribute | overlay_only;
 *   chaos.event {id, source: "donation", effect, status, viewer, …} — путь заказа: queued, deferred, telegraph,
 *     hold, executing, executed, retry, downgraded, cancelled. id заказа постоянен (tag-o<n>), tag — свой у
 *     каждого запуска сервиса, чтобы оверлей не принял новый заказ за уже закрытый.
 * chaos.event, которые плагин публикует на эти команды (их requestId начинается с tag), вниз не пересылаются:
 * сервис публикует свою версию с id заказа и подробностями из ack.
 */
import { randomBytes } from "node:crypto";
import { ViewerBus } from "../../chaos-director/src/bus.js";
import { ChaosDirector } from "../../chaos-director/src/director.js";
import { CATALOG } from "../../chaos-director/src/catalog.js";
import { isPaid } from "../../chaos-director/src/events.js";
import { AntiSpam } from "../../donations/src/antispam.js";
import { TextFilter } from "../../donations/src/filter.js";
import { DonationAlertsLive } from "../../donations/src/da-live.js";

export const DONATION_HOST = Object.freeze({ hz: 4, recent: 50, controlTimeoutMs: 8000, displayKeep: 2000 });

/** Каталог очереди сервиса: без голосования (голосам нужны чат и виджет голосования, у сервиса их нет). */
export const SERVICE_CATALOG = Object.freeze(Object.fromEntries(Object.entries(CATALOG).filter(([k]) => k !== "vote_torture")));

/** Отказы сервера, после которых повтор бессмыслен: заказ отменяется, а не повторяется и не заменяется. */
export const FINAL_REASONS = Object.freeze(new Set(["clean_mode", "donations_off", "unknown_effect", "unsupported", "bad_request", "forbidden"]));

/** Причины «только оверлей» и отмены — подписи для людей (оверлей, сайт). */
export const REASON_TITLES = Object.freeze({
  clean_mode: "CLEAN RUN",
  gameplay_off: "только оверлей",
  donations_off: "донаты выключены на сервере",
  upstream_down: "нет связи с сервером",
  below_min: "меньше минимума",
  queue_full: "очередь полна",
  rate_viewer: "лимит зрителя",
  rate_global: "лимит донатов",
});

/** Поля аргументов, нужные только оверлею и Системе A: в плагин не уходят. */
const LOCAL_ONLY = ["traitTitle", "variantTitle", "archetypeTitle", "hates", "protect", "grudge"];

/**
 * Риск смерти стримера 0..1 по тому, что шлёт плагин: здоровье (bot.status) и Варден (warden.state). Нужен воротам
 * риска лимитера: опасное ждёт, пока бот выкрутится. Грубая оценка, без прогноза — честно консервативная.
 */
export function botRisk(bot, warden) {
  let r = 0;
  const hp = Number(bot?.health);
  const max = Number(bot?.maxHealth);
  if (Number.isFinite(hp) && Number.isFinite(max) && max > 0) {
    const f = hp / max;
    r = Math.max(r, f <= 0.25 ? 0.9 : f <= 0.5 ? 0.6 : f <= 0.75 ? 0.3 : 0);
  }
  if (warden && warden.present !== false) {
    if (warden.hunting === true) r = Math.max(r, 0.9);
    else if (Number.isFinite(warden.dist) && warden.dist < 12) r = Math.max(r, 0.7);
    else if (Number.isFinite(warden.anger) && warden.anger >= 80) r = Math.max(r, 0.6);
  }
  return r;
}

function donationTitle(e) {
  const title = e.effect && CATALOG[e.effect] ? CATALOG[e.effect].title : null;
  switch (e.status) {
    case "queued":
      return e.chosenBy === "director" ? `${title} (выбор режиссёра)` : title;
    case "pooled":
      return `в копилку: ${title}`;
    case "tribute":
      return "поддержка стрима";
    default:
      return title ?? "донат";
  }
}

const bump = (o, k) => (o[k] = (o[k] ?? 0) + 1);
const intake = () => ({ accepted: 0, duplicates: 0, invalid: 0, rejected: {} });

export class DonationHost {
  /**
   * @param {object} o
   * @param {{open: boolean, world: object, control: Function}} o.upstream связь с плагином
   * @param {() => string} o.mode режим сервера (зеркало хаба)
   * @param {(t: string, d: object) => void} o.publish вниз оверлеям и в журнал
   * @param {object} o.cfg раздел donations конфига (config.js)
   * @param {Record<string, object>} [o.last] последнее сообщение каждого типа сверху (bot.status, warden.state, telemetry.server)
   * @param {(line: string) => void} [o.log]
   * @param {() => number} [o.now]
   * @param {object} [o.timers]
   * @param {Function} [o.WebSocketImpl] для DonationAlerts
   * @param {Function} [o.fetchImpl] для DonationAlerts
   */
  constructor({ upstream, mode, publish, cfg, last = {}, log = () => {}, now = () => Date.now(), timers = globalThis, WebSocketImpl, fetchImpl }) {
    this.upstream = upstream;
    this.mode = mode;
    this.publish = publish;
    this.last = last;
    this.log = log;
    this.now = now;
    this.timers = timers;
    this.cfg = { seed: "donations", botName: "бот", triggerGameplay: false, showTextInWorld: false, webhookSecret: null, emulator: false, da: null, antispam: {}, banwords: [], rates: undefined, ...cfg };
    this.tag = `d${randomBytes(3).toString("hex")}`;
    this.t0 = now();
    this.bus = new ViewerBus({ rates: this.cfg.rates });
    this.director = new ChaosDirector({ seed: this.cfg.seed, botName: this.cfg.botName, catalog: SERVICE_CATALOG });
    this.antispam = new AntiSpam(this.cfg.antispam);
    this.filter = new TextFilter({ banwords: this.cfg.banwords });
    this.display = new Map(); // ключ доната → {viewer, message} для donation.event
    this.ackData = new Map(); // заказ → data из ack сервера: что на самом деле показано в мире
    this.attempts = new Map(); // заказ → номер попытки (requestId каждой попытки свой)
    this.recent = [];
    this.overlayOnly = { count: 0, value: 0, byReason: {} };
    this.intake = { webhook: intake(), boosty: intake(), emulator: intake(), donationalerts: intake() };
    this.stats = { received: 0, duplicates: 0, invalid: 0, chat: 0, gameplay: 0, sent: 0, executed: 0, failed: {}, cancelled: 0, hiddenText: {}, published: { donation: 0, chaos: 0 }, swallowed: 0 };
    this.timer = null;
    this.da = this.cfg.da?.token
      ? new DonationAlertsLive({
          token: this.cfg.da.token,
          api: this.cfg.da.api,
          socketUrl: this.cfg.da.socketUrl,
          rates: this.cfg.rates,
          log,
          now,
          timers,
          ...(WebSocketImpl ? { WebSocket: WebSocketImpl } : {}),
          ...(fetchImpl ? { fetch: fetchImpl } : {}),
          onEvent: (e) => this.accept([e], "donationalerts"),
        })
      : null;
  }

  start() {
    this.timer = this.timers.setInterval(() => this.loop(), 1000 / DONATION_HOST.hz);
    this.da?.start();
  }

  stop() {
    if (this.timer) this.timers.clearInterval(this.timer);
    this.timer = null;
    this.da?.stop();
  }

  /** Секунды хоста (время режиссёра). */
  time() {
    return (this.now() - this.t0) / 1000;
  }

  /** Флаги плагина из telemetry.server (null — плагин их не сообщает). */
  pluginFlags() {
    const d = this.last["telemetry.server"]?.donations;
    if (!d || typeof d !== "object") return null;
    return { triggerGameplay: d.triggerGameplay === true, showTextInWorld: d.showTextInWorld === true };
  }

  /** Почему донат сейчас не может тронуть игру; null — может. */
  gate() {
    if (this.mode() !== "show") return "clean_mode";
    if (!this.cfg.triggerGameplay) return "gameplay_off";
    if (this.pluginFlags()?.triggerGameplay === false) return "donations_off";
    if (!this.upstream.open) return "upstream_down";
    return null;
  }

  // ------------------------------------------------------------------ вход

  /**
   * Донаты от адаптера (уже ViewerEvent).
   * @param {object[]} events
   * @param {"webhook"|"boosty"|"emulator"|"donationalerts"} via
   * @returns {{accepted: number, duplicates: number, invalid: number}}
   */
  accept(events, via) {
    const out = { accepted: 0, duplicates: 0, invalid: 0 };
    for (const e of events) {
      const r = this.bus.push(e);
      if (r === "ok") out.accepted++;
      else if (r === "duplicate") out.duplicates++;
      else out.invalid++;
    }
    const c = this.intake[via] ?? (this.intake[via] = intake());
    c.accepted += out.accepted;
    c.duplicates += out.duplicates;
    c.invalid += out.invalid;
    this.stats.received += out.accepted;
    this.stats.duplicates += out.duplicates;
    this.stats.invalid += out.invalid;
    if (out.accepted) {
      this.drainBus();
      // шаг очереди сразу, не дожидаясь цикла (до 250 мс): воздействие без предупреждения (насмешка) уходит в игру
      // за один тик сервера; время режиссёра — по часам, лишний шаг ничего не ускоряет
      if (this.timer && !this.gate()) this.loop();
    }
    return out;
  }

  /** Отказ адаптера до шины (подпись, разбор): только счётчик. */
  rejected(via, reason) {
    bump((this.intake[via] ?? (this.intake[via] = intake())).rejected, reason);
  }

  drainBus() {
    const t = this.time();
    for (const ev of this.bus.drain()) {
      if (!isPaid(ev)) this.stats.chat++;
      else this.paid(ev, t);
    }
    this.flushEvents();
  }

  paid(ev, t) {
    const key = `${ev.source}:${ev.id}`;
    const viewer = this.filter.name(ev.user);
    const f = this.filter.text(ev.message);
    let message = "";
    let hidden = f.ok || f.reason === "empty" ? null : f.reason;
    if (f.ok) {
      const m = this.antispam.message(viewer, f.text, ev.value, t);
      if (m.show) message = f.text;
      else hidden = m.reason;
    }
    if (hidden) bump(this.stats.hiddenText, hidden);
    let reason = this.gate();
    if (!reason) {
      const g = this.antispam.gameplay(viewer, ev.value, t, { queue: this.director.queue.length });
      if (!g.ok) reason = g.reason;
    }
    if (reason) {
      this.overlayOnly.count++;
      this.overlayOnly.value = +(this.overlayOnly.value + ev.value).toFixed(2);
      bump(this.overlayOnly.byReason, reason);
      this.publishDonation({
        id: key,
        viewer,
        amount: ev.amount,
        currency: ev.currency,
        value: ev.value,
        title: reason === "clean_mode" ? "поддержка стрима · CLEAN RUN" : "поддержка стрима",
        effect: null,
        message,
        status: "overlay_only",
        reason,
        source: ev.source,
        type: ev.type,
      });
      return;
    }
    this.stats.gameplay++;
    this.display.set(key, { viewer, message });
    if (this.display.size > DONATION_HOST.displayKeep) this.display.delete(this.display.keys().next().value);
    // режиссёр разбирает команду из исходного текста; всё, что уходит из сервиса, фильтруется на выходе
    this.director.ingest({ ...ev, user: viewer }, t);
  }

  // ------------------------------------------------------------------ цикл

  loop() {
    const gate = this.gate();
    if ((gate === "clean_mode" || gate === "gameplay_off" || gate === "donations_off") && this.live()) this.cancelAll(gate);
    const t = this.time();
    try {
      const actions = this.director.update(t, { risk: botRisk(this.last["bot.status"], this.last["warden.state"]), chaosAlive: this.chaosAlive() });
      for (const a of actions) this.send(a);
    } finally {
      this.flushEvents();
    }
  }

  /** Режим сменился: отменить сразу, не дожидаясь цикла. */
  onMode() {
    const gate = this.gate();
    if ((gate === "clean_mode" || gate === "donations_off") && this.live()) this.cancelAll(gate);
  }

  live() {
    return this.director.queue.length > 0 || Object.keys(this.director.pools).length > 0;
  }

  cancelAll(reason) {
    const n = this.director.cancelAll(this.time(), reason);
    this.log(`донаты: отменено заказов ${n} (${REASON_TITLES[reason] ?? reason})`);
    this.flushEvents();
  }

  chaosAlive() {
    const w = this.upstream.world;
    if (!w?.ready) return 0;
    let n = 0;
    for (const e of w.entities.values()) if ((e.flags & 2) !== 0) n++;
    return n;
  }

  /** Аргументы режиссёра → params для плагина: без служебных полей, текст и ник — по флагу и через фильтр. */
  worldParams(args) {
    const p = { ...(args ?? {}) };
    for (const k of LOCAL_ONLY) delete p[k];
    if (!this.cfg.showTextInWorld) {
      delete p.text;
      delete p.name;
      delete p.donor;
      return p;
    }
    if (typeof p.text === "string") {
      const f = this.filter.text(p.text, 90);
      p.text = f.ok ? f.text : null;
    }
    if (typeof p.name === "string") p.name = this.filter.nameOrNull(p.name);
    if (typeof p.donor === "string") p.donor = this.filter.nameOrNull(p.donor);
    return p;
  }

  send(a) {
    const n = (this.attempts.get(a.id) ?? 0) + 1;
    this.attempts.set(a.id, n);
    this.stats.sent++;
    const d = { effect: a.effect, params: this.worldParams(a.args), source: "donation", amount: a.value };
    this.upstream
      .control("control.chaos", d, { requestId: `${this.tag}-${a.id}-${n}`, timeoutMs: DONATION_HOST.controlTimeoutMs })
      .then((ack) => this.onAck(a, ack ?? { ok: false, reason: "no_ack" }))
      .catch(() => this.onAck(a, { ok: false, reason: "host_error" }));
  }

  onAck(a, ack) {
    if (ack.ok) {
      this.stats.executed++;
      if (ack.data && typeof ack.data === "object") this.ackData.set(a.id, ack.data);
      // заказ уже отменён (переход в CLEAN RUN, пока команда шла): плагин сам убрал всё внесённое
      if (!this.director.ack(a.id, { ok: true, target: typeof ack.target === "string" ? ack.target : null })) this.ackData.delete(a.id);
    } else {
      const reason = typeof ack.reason === "string" ? ack.reason : "failed";
      bump(this.stats.failed, reason);
      if (FINAL_REASONS.has(reason)) this.director.cancel(a.id, reason);
      else this.director.ack(a.id, { ok: false, reason });
    }
    this.flushEvents();
  }

  /** Сообщение сверху — chaos.event на команду этого сервиса? Тогда вниз не пересылается. */
  owns(d) {
    const own = typeof d?.id === "string" && d.id.startsWith(`${this.tag}-`);
    if (own) this.stats.swallowed++;
    return own;
  }

  // ------------------------------------------------------------------ выход

  flushEvents() {
    for (const e of this.director.drainEvents()) {
      if (e.t === "donation") this.publishDonation(this.donationEvent(e));
      else if (e.t === "chaos") this.publishChaos(e);
    }
  }

  donationEvent(e) {
    const disp = this.display.get(e.id) ?? { viewer: e.viewer, message: "" };
    this.display.delete(e.id);
    return {
      id: e.id,
      viewer: disp.viewer,
      amount: e.amount,
      currency: e.currency,
      value: e.value,
      title: donationTitle(e),
      effect: e.effect ?? null,
      message: disp.message,
      status: e.status,
      price: e.price ?? null,
      chosenBy: e.chosenBy ?? null,
      source: e.source,
      type: e.type,
    };
  }

  publishDonation(d) {
    this.stats.published.donation++;
    this.recent.push({ id: d.id, viewer: d.viewer, amount: d.amount, currency: d.currency, value: d.value, status: d.status, effect: d.effect, reason: d.reason ?? null, source: d.source, at: this.now() });
    if (this.recent.length > DONATION_HOST.recent) this.recent.splice(0, this.recent.length - DONATION_HOST.recent);
    this.publish("donation.event", d);
  }

  publishChaos(e) {
    const status = e.status === "done" ? "executed" : e.status;
    const out = {
      id: `${this.tag}-${e.id}`,
      source: "donation",
      effect: e.effect,
      status,
      viewer: e.donor ?? null,
      donors: e.donors ?? 1,
      amount: e.value ?? null,
      title: e.title ?? null,
      danger: e.danger ?? null,
      reason: e.reason ?? null,
      origin: e.origin ?? null,
    };
    if (e.inSec != null) out.inSec = e.inSec;
    if (e.from != null) out.from = e.from;
    if (status === "telegraph" && e.text) out.text = e.text;
    if (status === "executed") {
      const data = this.ackData.get(e.id);
      out.target = e.target ?? null;
      if (data) for (const k of ["kind", "archetype", "text", "spawned"]) if (data[k] != null) out[k] = data[k];
      if (e.effect === "inventory_curse") out.variant = e.args?.variant ?? null;
      if (e.effect === "taunt" && out.text == null && e.target === "overlay" && typeof e.args?.text === "string") {
        // насмешке не нашлось моба в игре — она звучит только на оверлее, через тот же фильтр
        const f = this.filter.text(e.args.text, 90);
        if (f.ok) out.text = f.text;
      }
    }
    if (status === "executed" || status === "cancelled") {
      this.ackData.delete(e.id);
      this.attempts.delete(e.id);
    }
    this.stats.published.chaos++;
    if (status === "cancelled") this.stats.cancelled++;
    this.publish("chaos.event", out);
  }

  // ------------------------------------------------------------------ состояние

  status() {
    const audit = this.director.audit();
    const snap = this.director.snapshot();
    const oo = this.overlayOnly.count;
    return {
      enabled: true,
      triggerGameplay: this.cfg.triggerGameplay,
      showTextInWorld: this.cfg.showTextInWorld,
      plugin: this.pluginFlags(),
      gate: this.gate() ?? "open",
      adapters: {
        webhook: { enabled: !!this.cfg.webhookSecret, ...this.intake.webhook },
        boosty: { enabled: !!this.cfg.webhookSecret, ...this.intake.boosty },
        emulator: { enabled: !!this.cfg.emulator, ...this.intake.emulator },
        donationalerts: this.da ? { ...this.da.status(), ...this.intake.donationalerts } : { enabled: false },
      },
      queue: snap.queue.map((q) => ({ ...q, id: `${this.tag}-${q.id}` })),
      pools: snap.pools,
      audit: {
        received: audit.received + oo,
        final: audit.final + oo,
        inFlight: audit.inFlight,
        lost: audit.lost,
        byState: { ...audit.byState, ...(oo ? { overlay_only: oo } : {}) },
        value: +(audit.value + this.overlayOnly.value).toFixed(2),
      },
      overlayOnly: this.overlayOnly,
      antispam: { ...this.antispam.stats },
      filter: { ...this.filter.stats },
      stats: this.stats,
      recent: this.recent.slice(-20),
    };
  }
}
