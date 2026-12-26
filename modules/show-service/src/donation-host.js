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
 * Тексты и имена зрителей (M15) идут через фильтр moderation/ (ядро + профиль площадки): имя — сразу (нельзя —
 * «Аноним»), текст — после решения и задержки для озвучки (SHOW_MODERATION_TTS_DELAY_SEC, 20 с): модератор может
 * снять его одной кнопкой (REST /api/v1/moderation). Пока классификатор проверяет текст, ждёт и воздействие доната:
 * опасное задание (real_world_dare) его отменяет (overlay_only, причина moderation). Свободный текст команды (имя
 * немезиды, текст насмешки) попадает в мир и на оверлей не раньше, чем сам текст вышел в эфир: пока он в окне
 * модератора, режиссёр получает команду без него, а заказ ждёт (deferred, text_review); вышел — заказ получает имя
 * или насмешку из вышедшего текста (с масками), снят или истёк — идёт без них. Команда без свободного текста
 * (!угроза, !немезида хитрость) ждать не должна и не ждёт.
 *
 * donations.showTextInWorld выключен — в мир не уходят ни текст доната, ни ник зрителя: у насмешки и немезиды
 * поля text, name и donor снимаются (плагин скажет нейтральную фразу и назовёт немезиду «Немезида»). Включён —
 * текст и ник ещё раз проходят правила фильтра. Плагин проверяет свой флаг ещё раз.
 *
 * Наружу (вниз оверлеям и сайту, в журнал /api/v1/events):
 *   donation.event {id, viewer, amount, currency, value, title, effect, message, textState, status, reason?, source,
 *     type} — ровно раз на донат; status: queued | pooled | tribute | overlay_only; textState: none (текста нет),
 *     shown (текст в message), pending (придёт donation.text, если модерация его выпустит), hidden (не покажется);
 *   donation.text {id, viewer, amount, currency, message, tts, by} — текст доната вышел в эфир (после задержки или
 *     кнопки модератора); message — для экрана (маски «***»), tts — для озвучки (замаскированное убрано);
 *   chaos.event {id, source: "donation", effect, status, viewer, …} — путь заказа: queued, deferred, telegraph,
 *     hold, executing, executed, retry, downgraded, cancelled. id заказа постоянен (tag-o<n>), tag — свой у
 *     каждого запуска сервиса, чтобы оверлей не принял новый заказ за уже закрытый.
 * chaos.event, которые плагин публикует на эти команды (их requestId начинается с tag), вниз не пересылаются:
 * сервис публикует свою версию с id заказа и подробностями из ack.
 *
 * Перезапуск (журнал донатов, donation-ledger.js, SHOW_DONATIONS_LEDGER_FILE): ключи source:id принятых донатов
 * поднимаются в шину — повтор вебхука после перезапуска даёт duplicate. Донат, не закрытый до перезапуска,
 * проводится заново (фильтр, ворота, очередь), если принят не раньше SHOW_DONATIONS_RECOVER_SEC назад; старше —
 * overlay_only с причиной restart. Заказ, ушедший в плагин без ответа, заново не отправляется (мог исполниться):
 * overlay_only с причиной restart_unconfirmed — стример видит его в журнале и на оверлее. Проведение ждёт связи с
 * плагином до DONATION_HOST.recoverWaitMs: без неё донат стал бы «только оверлей» из-за upstream_down.
 */
import { randomBytes } from "node:crypto";
import { ViewerBus } from "../../chaos-director/src/bus.js";
import { ChaosDirector } from "../../chaos-director/src/director.js";
import { CATALOG } from "../../chaos-director/src/catalog.js";
import { isPaid } from "../../chaos-director/src/events.js";
import { parseCommand, hasFreeText, EFFECT_WORDS, TRAIT_WORDS, MUTATION_WORDS, CURSE_WORDS } from "../../chaos-director/src/commands.js";
import { AntiSpam } from "../../donations/src/antispam.js";
import { DonationAlertsLive } from "../../donations/src/da-live.js";
import { pushCapped } from "../../core/src/ring-buffer.js";
import { head, isSafeText } from "../../core/src/text.js";
import { Moderator } from "../../moderation/src/moderator.js";
import { MASK } from "../../moderation/src/render.js";

export const DONATION_HOST = Object.freeze({ hz: 4, recent: 50, controlTimeoutMs: 8000, displayKeep: 2000, recoverWaitMs: 30_000 });

/** Длина насмешки в мире, символов. */
const WORLD_LINE = 90;

/** Состояния записи режиссёра, после которых донат закрыт (ChaosDirector.finalize). */
const CLOSED = new Set(["executed", "tribute", "voted", "cancelled"]);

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
  moderation: "отменено модерацией",
  restart: "перезапуск сервиса",
  restart_unconfirmed: "перезапуск: исполнение не подтверждено",
});

/** Имя зрителя, которое нельзя показать (фильтр, стоп-лист). */
export const ANONYMOUS = "Аноним";

/** Состояние текста модерации → что видит оверлей. */
export function textStateOf(state) {
  switch (state) {
    case "released":
      return "shown";
    case "classifying":
    case "held":
    case "delayed":
      return "pending";
    case "none":
    case undefined:
    case null:
      return "none";
    default:
      return "hidden";
  }
}

/**
 * Команда без свободного текста: «!немезида хитрость Гриша» → «!немезида хитрость», «!насмешка …» → «!насмешка».
 * Остаются только слова из словарей команд (черта, мутация, вариант проклятия) — их нечем подделать.
 */
export function commandOnly(message) {
  const cmd = parseCommand(message);
  if (!cmd) return "";
  if (cmd.vote) return `!${cmd.vote}`;
  const word = EFFECT_WORDS[cmd.effect]?.[0];
  if (!word) return "";
  const a = cmd.args ?? {};
  const extra = a.trait ? TRAIT_WORDS[a.trait]?.[0] : a.archetype ? MUTATION_WORDS[a.archetype]?.[0] : a.variant ? CURSE_WORDS[a.variant]?.[0] : null;
  return extra ? `!${word} ${extra}` : `!${word}`;
}

/** Текст для мира: маски фильтра «***» → «…» (очистка разметки в мире звёздочки убирает). */
export function worldText(text) {
  return typeof text === "string" ? text.split(MASK).join("…") : "";
}

/** Поля аргументов, нужные только оверлею и Системе A: в плагин не уходят. */
export const LOCAL_ONLY = Object.freeze(["traitTitle", "variantTitle", "archetypeTitle", "hates", "protect", "grudge"]);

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
   * @param {{enabled: boolean, classify: Function}|null} [o.classifier] классификатор текстов (LlmClassifier)
   * @param {{loadBlocked: Function, saveBlocked: Function, journal: Function, status?: Function}|null} [o.store]
   *   стоп-лист и журнал модерации на диске (moderation-store.js)
   * @param {import("./donation-ledger.js").DonationLedger|null} [o.ledger] журнал донатов на диске: дедупликация и
   *   незакрытые донаты после перезапуска
   */
  constructor({ upstream, mode, publish, cfg, last = {}, log = () => {}, now = () => Date.now(), timers = globalThis, WebSocketImpl, fetchImpl, classifier = null, store = null, ledger = null }) {
    this.upstream = upstream;
    this.mode = mode;
    this.publish = publish;
    this.last = last;
    this.log = log;
    this.now = now;
    this.timers = timers;
    this.cfg = { seed: "donations", botName: "бот", triggerGameplay: false, showTextInWorld: false, webhookSecret: null, emulator: false, da: null, antispam: {}, banwords: [], rates: undefined, moderation: {}, recoverSec: 300, ...cfg };
    this.tag = `d${randomBytes(3).toString("hex")}`;
    this.t0 = now();
    this.bus = new ViewerBus({ rates: this.cfg.rates });
    this.director = new ChaosDirector({ seed: this.cfg.seed, botName: this.cfg.botName, catalog: SERVICE_CATALOG });
    this.antispam = new AntiSpam(this.cfg.antispam);
    this.store = store;
    this.moderator = this.makeModerator(classifier);
    this.waiting = new Map(); // ключ доната → донат, чей текст ещё у классификатора: воздействие ждёт решения
    this.cardText = new Set(); // донаты, чей текст уже ушёл в карточке: donation.text для них не нужен
    this.display = new Map(); // ключ доната → {viewer, message, textState} для donation.event
    this.ackData = new Map(); // заказ → data из ack сервера: что на самом деле показано в мире
    this.attempts = new Map(); // заказ → номер попытки (requestId каждой попытки свой)
    this.recent = [];
    this.overlayOnly = { count: 0, value: 0, byReason: {} };
    this.intake = { webhook: intake(), boosty: intake(), emulator: intake(), donationalerts: intake() };
    this.stats = { received: 0, duplicates: 0, invalid: 0, chat: 0, gameplay: 0, sent: 0, executed: 0, failed: {}, cancelled: 0, hiddenText: {}, waitedForClassifier: 0, waitedForText: 0, notices: 0, published: { donation: 0, chaos: 0, text: 0 }, swallowed: 0 };
    this.timer = null;
    // журнал донатов: ключи до перезапуска — в шину, незакрытые донаты — на проведение (recover)
    this.ledger = ledger;
    this.open = new Set(); // ключи донатов у режиссёра, ещё не закрытые (для отметки done в журнале)
    const before = ledger ? ledger.load() : null;
    if (before) this.bus.remember(before.seen);
    this.recovering = before?.pending ?? [];
    this.recovery = { found: this.recovering.length, recovered: 0, restart: 0, restart_unconfirmed: 0 };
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

  /** Фильтр текстов и имён (moderation/): политика площадок, классификатор, стоп-лист и журнал из store. */
  makeModerator(classifier) {
    const m = this.cfg.moderation ?? {};
    const params = {};
    if (m.ttsDelaySec != null) params.ttsDelayMs = m.ttsDelaySec * 1000;
    if (m.holdTtlSec != null) params.holdTtlMs = m.holdTtlSec * 1000;
    if (m.classifierTimeoutMs != null) params.classifyTimeoutMs = m.classifierTimeoutMs;
    if (m.classifierOnError) params.onError = m.classifierOnError;
    if (m.maxLen != null) params.maxLen = m.maxLen;
    if (m.donorTextsPerMin != null) params.donorTextsPerMin = m.donorTextsPerMin;
    return new Moderator({
      policy: { platforms: m.platforms ?? [], adult: !!m.adult, overrides: m.overrides ?? {}, minConfidence: m.minConfidence ?? 0.7 },
      classifier,
      protectedNames: [this.cfg.botName, ...(m.protectedNames ?? [])].filter((x) => typeof x === "string" && x),
      banwords: this.cfg.banwords ?? [],
      params,
      blocked: this.store?.loadBlocked() ?? [],
      now: this.now,
      onEvent: (e) => this.onModeration(e),
      onJournal: (e) => this.store?.journal(e),
      onBlocklist: (list) => this.store?.saveBlocked(list),
    });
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
      const paid = isPaid(ev);
      this.ledger?.accepted(`${ev.source}:${ev.id}`, paid ? ev : null);
      if (!paid) this.stats.chat++;
      else this.paid(ev, t);
    }
    this.flushEvents();
  }

  /**
   * Платный донат: имя — сразу через фильтр; текст — антиспам (повтор, сумма) и модерация. Пока классификатор
   * проверяет текст, донат ждёт его ответа (событие verdict), потом — ворота и очередь режиссёра.
   */
  paid(ev, t) {
    const key = `${ev.source}:${ev.id}`;
    const viewer = this.moderator.name(ev.user) ?? ANONYMOUS;
    const raw = typeof ev.message === "string" ? ev.message : "";
    let v = null;
    let textState = "none";
    if (raw.trim()) {
      const m = this.antispam.message(viewer, raw, ev.value, t);
      if (!m.show) {
        textState = "hidden";
        bump(this.stats.hiddenText, m.reason);
        this.moderator.note({ id: key, donor: ev.user, source: ev.source, reason: m.reason });
      } else {
        v = this.moderator.submit({ id: key, text: raw, donor: ev.user, source: ev.source, kind: "donation", meta: { viewer, amount: ev.amount, currency: ev.currency } });
        textState = textStateOf(v.state);
        if (textState === "hidden") bump(this.stats.hiddenText, v.categories[0] ?? v.reason ?? "moderation");
      }
    }
    const entry = { ev, key, viewer, v, textState };
    if (v?.state === "classifying") {
      this.stats.waitedForClassifier++;
      this.waiting.set(key, entry);
      return;
    }
    this.dispatch(entry, t);
  }

  /** Решение по тексту есть: ворота, антиспам, очередь режиссёра или только оверлей. */
  dispatch({ ev, key, viewer, v, textState }, t) {
    const message = textState === "shown" && v?.text ? v.text : "";
    let reason = this.gate();
    if (!reason && v?.noEvent) reason = "moderation";
    if (!reason) {
      const g = this.antispam.gameplay(viewer, ev.value, t, { queue: this.director.queue.length });
      if (!g.ok) reason = g.reason;
    }
    if (reason) {
      this.overlayOnly.count++;
      this.overlayOnly.value = +(this.overlayOnly.value + ev.value).toFixed(2);
      bump(this.overlayOnly.byReason, reason);
      this.ledger?.done(key, "overlay_only");
      this.publishDonation({
        id: key,
        viewer,
        amount: ev.amount,
        currency: ev.currency,
        value: ev.value,
        title: reason === "clean_mode" ? "поддержка стрима · CLEAN RUN" : "поддержка стрима",
        effect: null,
        message,
        textState,
        status: "overlay_only",
        reason,
        source: ev.source,
        type: ev.type,
      });
      return;
    }
    this.stats.gameplay++;
    this.display.set(key, { viewer, message, textState });
    if (this.display.size > DONATION_HOST.displayKeep) this.display.delete(this.display.keys().next().value);
    // режиссёру — текст, который уже в эфире (маски «***»); текст ещё в окне модератора или не разрешён — только
    // команда без свободного текста: имя немезиды и насмешка не попадут ни в мир, ни в предупреждение. Если
    // свободный текст был, заказ ждёт выхода текста (resolveText из onModeration)
    const pending = v?.state === "delayed" || v?.state === "held";
    const textWait = pending && hasFreeText(parseCommand(ev.message));
    if (textWait) this.stats.waitedForText++;
    const text = v?.state === "released" && v.checked ? worldText(v.checked) : commandOnly(ev.message);
    this.director.ingest({ ...ev, user: viewer, message: text, ...(textWait ? { textWait: true } : {}) }, t);
    if (this.ledger) this.open.add(key);
  }

  /** Донаты, закрытые режиссёром (исполнен, дань, голос, отменён), — в журнал донатов. */
  settle() {
    for (const key of this.open) {
      const e = this.director.ledger.get(key);
      if (e && !CLOSED.has(e.state)) continue;
      this.open.delete(key);
      this.ledger.done(key, e?.state ?? "lost");
    }
  }

  /**
   * Донаты, не закрытые до перезапуска: заново (свежий донат — фильтр, ворота, очередь), «только оверлей» с
   * причиной restart (давно) или restart_unconfirmed (заказ ушёл в плагин без ответа). Ждёт связи с плагином до
   * recoverWaitMs.
   */
  recover() {
    // до связи режим сервера ещё не известен (хаб — clean по умолчанию): ждать welcome, а не проводить как CLEAN RUN
    if (!this.upstream.open && this.now() - this.t0 < DONATION_HOST.recoverWaitMs) return;
    const list = this.recovering;
    this.recovering = [];
    const t = this.time();
    for (const p of list) {
      const ev = { ...p.ev };
      const ageSec = (this.now() - p.at) / 1000;
      const why = p.sent ? "restart_unconfirmed" : ageSec > this.cfg.recoverSec ? "restart" : null;
      if (!why) {
        this.recovery.recovered++;
        this.paid(ev, t);
        continue;
      }
      this.recovery[why]++;
      this.overlayOnly.count++;
      this.overlayOnly.value = +(this.overlayOnly.value + (Number(ev.value) || 0)).toFixed(2);
      bump(this.overlayOnly.byReason, why);
      this.ledger?.done(p.key, "overlay_only");
      this.publishDonation({
        id: p.key,
        viewer: this.moderator.name(ev.user) ?? ANONYMOUS,
        amount: ev.amount ?? null,
        currency: ev.currency ?? null,
        value: Number(ev.value) || 0,
        title: `поддержка стрима · ${REASON_TITLES[why]}`,
        effect: null,
        message: "",
        textState: typeof ev.message === "string" && ev.message.trim() ? "hidden" : "none",
        status: "overlay_only",
        reason: why,
        source: ev.source ?? null,
        type: ev.type ?? null,
      });
    }
    if (list.length) this.log(`донаты после перезапуска: заново ${this.recovery.recovered}, давно — ${this.recovery.restart}, без подтверждения — ${this.recovery.restart_unconfirmed}`);
    this.flushEvents();
  }

  /** События фильтра: решение классификатора, выход текста в эфир, уведомления модератору. */
  onModeration(e) {
    switch (e.t) {
      case "verdict": {
        const entry = this.waiting.get(e.id);
        if (!entry) return;
        this.waiting.delete(e.id);
        entry.v = e;
        entry.textState = textStateOf(e.state);
        if (entry.textState === "shown") this.cardText.add(e.id); // текст вышел сразу — уже в карточке
        if (entry.textState === "hidden") bump(this.stats.hiddenText, e.categories?.[0] ?? e.reason ?? "moderation");
        this.dispatch(entry, this.time());
        this.flushEvents();
        return;
      }
      case "release":
        this.publishText(e);
        // заказ этого доната ждал текста: имя немезиды или насмешка — из вышедшего текста, как он вышел; маска
        // «***» в мире — «…» (звёздочки съедает очистка разметки, а обрыв фразы видно)
        this.director.resolveText(e.id, parseCommand(worldText(e.text))?.args ?? null, this.time());
        return;
      case "final":
        // текст в эфир не пошёл (снят, истёк, убран классификатором): заказ идёт без свободного текста
        this.director.resolveText(e.id, null, this.time());
        return;
      case "notice":
        this.stats.notices++;
        this.log(`модерация: ${e.why === "notify" ? "внимание" : "ждёт модератора"} — ${e.id} (${(e.titles ?? []).join(", ") || e.reason || "без категории"})`);
        return;
      default:
        return;
    }
  }

  /** Текст доната вышел в эфир: отдельным событием, позже карточки доната. */
  publishText(e) {
    if (this.cardText.delete(e.id)) return;
    const m = e.meta ?? {};
    this.stats.published.text++;
    this.publish("donation.text", { id: e.id, viewer: m.viewer ?? ANONYMOUS, amount: m.amount ?? null, currency: m.currency ?? null, message: e.text, tts: e.say, by: e.by === "auto" ? "auto" : "moderator" });
  }

  // ------------------------------------------------------------------ цикл

  loop() {
    if (this.recovering.length) this.recover();
    this.moderator.tick(); // тексты, дождавшиеся задержки; истёкшие ожидания; зависшие у классификатора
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
    // аргументы уже из разрешённого текста (dispatch); здесь — ещё раз правила и проверка «выхода из роли» моба
    if (typeof p.text === "string") p.text = this.worldLine(p.text);
    if (typeof p.name === "string") p.name = this.moderator.name(p.name);
    if (typeof p.donor === "string") p.donor = p.donor === ANONYMOUS ? null : this.moderator.name(p.donor);
    return p;
  }

  /** Насмешка из разрешённого текста: ещё раз по правилам, и без «выхода из роли» моба; null — нельзя. */
  worldLine(text) {
    const t = this.moderator.inline(text, WORLD_LINE, { checked: true });
    return t && isSafeText(t) ? t : null;
  }

  send(a) {
    const n = (this.attempts.get(a.id) ?? 0) + 1;
    this.attempts.set(a.id, n);
    this.stats.sent++;
    if (this.ledger) for (const e of this.director.orders.get(a.id)?.entries ?? []) this.ledger.sent(e.key);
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
      if (FINAL_REASONS.has(reason)) this.director.cancel(a.id, reason, this.time());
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
    if (this.open.size) this.settle();
  }

  donationEvent(e) {
    const disp = this.display.get(e.id) ?? { viewer: e.viewer, message: "", textState: "none" };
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
      textState: disp.textState,
      status: e.status,
      price: e.price ?? null,
      chosenBy: e.chosenBy ?? null,
      source: e.source,
      type: e.type,
    };
  }

  publishDonation(d) {
    this.stats.published.donation++;
    const { id, viewer, amount, currency, value, status, effect, reason, source } = d;
    pushCapped(this.recent, { id, viewer, amount, currency, value, status, effect, reason: reason ?? null, source, at: this.now() }, DONATION_HOST.recent);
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
        const text = this.worldLine(e.args.text);
        if (text) out.text = text;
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

  // ------------------------------------------------------------------ модератор (REST /api/v1/moderation)

  /** Очередь с сырыми текстами (только для ролей operator и moderator), журнал и стоп-лист. */
  moderationView(limit = 50) {
    return { ok: true, status: this.moderator.status(), queue: this.moderator.queue(), journal: this.moderator.journalTail(limit), blocklist: this.moderator.blocklist() };
  }

  /**
   * Действие модератора: approve | remove (id), block (donor или id), unblock (donor или key).
   * @returns {{ok: boolean, reason?: string}}
   */
  moderate(action, body, by) {
    const b = body ?? {};
    const str = (x) => (typeof x === "string" && x.length > 0 && x.length <= 200 ? x : null);
    let r;
    switch (action) {
      case "approve":
        r = str(b.id) ? this.moderator.approve(b.id, by) : { ok: false, reason: "bad_request" };
        break;
      case "remove":
        r = str(b.id) ? this.moderator.remove(b.id, by) : { ok: false, reason: "bad_request" };
        break;
      case "block":
        r = str(b.id) || str(b.donor) ? this.moderator.block({ id: str(b.id), donor: str(b.donor), by, reason: str(b.reason) && head(b.reason, 80) }) : { ok: false, reason: "bad_request" };
        break;
      case "unblock":
        r = str(b.key) || str(b.donor) ? this.moderator.unblock({ key: str(b.key), donor: str(b.donor), by }) : { ok: false, reason: "bad_request" };
        break;
      default:
        r = { ok: false, reason: "not_found" };
    }
    this.flushEvents();
    return r;
  }

  // ------------------------------------------------------------------ состояние

  /**
   * Сверка: каждый принятый донат (и незакрытый с прошлого запуска) либо закрыт, либо в работе — у режиссёра, у
   * классификатора или ждёт проведения после перезапуска. lost — донаты, которых нет нигде; обязан быть 0.
   */
  audit() {
    const a = this.director.audit();
    const only = this.overlayOnly;
    const waiting = this.waiting.size + this.recovering.length;
    const received = this.stats.received - this.stats.chat + this.recovery.found;
    const final = a.final + only.count;
    const inFlight = a.inFlight + waiting;
    return {
      received,
      final,
      inFlight,
      lost: received - final - inFlight,
      byState: { ...a.byState, ...(only.count ? { overlay_only: only.count } : {}), ...(waiting ? { waiting } : {}) },
      value: +(a.value + only.value).toFixed(2),
    };
  }

  status() {
    const snap = this.director.snapshot();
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
      audit: this.audit(),
      overlayOnly: this.overlayOnly,
      antispam: { ...this.antispam.stats },
      moderation: { ...this.moderator.status(), waitingForClassifier: this.waiting.size, store: this.store?.status?.() ?? null },
      ledger: this.ledger ? { ...this.ledger.status(), recovery: { ...this.recovery, waiting: this.recovering.length } } : { file: false },
      stats: this.stats,
      recent: this.recent.slice(-20),
    };
  }
}
