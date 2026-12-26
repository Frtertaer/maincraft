/**
 * ChaosDirector — режиссёр воздействий зрителей (Система B: детерминированная арифметика, без сети и LLM).
 *
 * Поток: ViewerEvent (шина) → ingest() → бухгалтерия (каждый платный донат учтён) → заказ, копилка, голос
 * или дань → update() раз в 0.25–1 с: лимитер (кулдауны, пауза, жетоны, ворота риска) → предупреждение
 * (telegraph) → действие для хоста → ack() хоста. Наружу — действия для игры (actions) и события для
 * оверлея и Bridge Protocol (chaos.event).
 *
 * Деньги не теряются: у каждого платного события ровно одна запись в бухгалтерии, она проходит состояния
 *   pooled → queued → telegraph → executing → executed
 * или сразу становится конечной: tribute (донат без команды дешевле freeformMin), voted (голос в голосовании),
 * cancelled (хост отменил заказ без исполнения: сервер перешёл в CLEAN RUN, донаты выключены на сервере).
 * Донат дешевле текущей цены идёт в копилку воздействия (цена копилки фиксируется при открытии).
 * Копилка ждёт не дольше poolMaxSec, заказ — не дольше maxWaitSec: дальше — лучшее доступное воздействие
 * или мягкая замена (класс опасности ≤ 1). Неудача хоста — повтор (до maxRetries), потом мягкая замена.
 * Замена ждёт не дольше substituteWaitSec, потом становится насмешкой (класс 0, ворот риска нет). Так задержка
 * доната ограничена: poolMaxSec + maxWaitSec + substituteWaitSec и секунды на исполнение — и для голосований
 * (заказ победителя считает ожидание от заказа голосования).
 *
 * Текст на проверке (M15): хост помечает донат textWait, если свободный текст команды (имя немезиды, текст
 * насмешки) ещё в окне модератора, и отдаёт команду без него. Заказ из такого доната не стартует (deferred,
 * причина text_review), пока хост не скажет resolveText: вышел текст — заказ получает его имя или насмешку, не
 * вышел — идёт без них. Ожидание текста не считается в maxWaitSec: оно ограничено самой модерацией.
 *
 * Хост (песочница, Paper-плагин через мост) исполняет действия:
 *   nemesis {kind, trait, name, donor, hpMul, grudge, hates} — моб вне взгляда бота, личность с чертой и обидой;
 *   menace_surge {amount} — всплеск шкалы угрозы Директора;
 *   warden_lure {distance, event} — вибрация (projectile_land, без источника) в distance блоках от бота;
 *   inventory_curse {variant, duration, protect} — временное проклятие, предметы спасения не трогаются;
 *   boss_mutation {archetype, duration} — мутация характера ближайшего босса (CharacterEngine.mutate);
 *   taunt {text, donor} — моб рядом с ботом передаёт насмешку.
 */
import { Rng } from "../../core/src/rng.js";
import { sanitizeName, sanitizeText, isSafeText } from "../../core/src/text.js";
import { CATALOG, NEMESIS_KINDS, TRAIT_TITLES, ARCHETYPE_TITLES, CURSE_TITLES, PROTECTED_ITEMS, fillBeat } from "./catalog.js";
import { ChaosLimiter } from "./limiter.js";
import { parseCommand, FREE_TEXT_ARGS } from "./commands.js";
import { Vote } from "./votes.js";
import { isPaid } from "./events.js";

export const CHAOS = Object.freeze({
  poolMaxSec: 180,
  maxWaitSec: 600,
  substituteWaitSec: 60,
  maxRetries: 2,
  retryAfterSec: 5,
  freeformMin: 50,
  fairnessSec: 120,
  fairnessWindow: 600,
  pricesEverySec: 5,
  voteEverySec: 2,
});

const FINAL = new Set(["executed", "tribute", "voted", "cancelled"]);
const TRAITS = Object.keys(NEMESIS_KINDS);

export class ChaosDirector {
  /**
   * @param {object} o
   * @param {string|number} o.seed
   * @param {string} [o.botName] имя бота для текстов («ненавидит …»)
   * @param {object} [o.catalog]
   * @param {object} [o.limiter] параметры лимитера
   * @param {object} [o.params] переопределение CHAOS
   * @param {"director"|"tribute"} [o.freeform] донат без команды: выбор режиссёра или только дань
   */
  constructor({ seed, botName = "бот", catalog = CATALOG, limiter = {}, params = {}, freeform = "director" } = {}) {
    if (seed == null) throw new Error("ChaosDirector: нужен seed");
    this.seed = String(seed);
    this.rng = new Rng(`chaos:${seed}`);
    this.botName = sanitizeName(botName) ?? "бот";
    this.catalog = catalog;
    this.p = { ...CHAOS, ...params };
    this.freeform = freeform;
    this.limiter = new ChaosLimiter({ catalog, params: limiter });
    this.t = 0;
    this.ledger = new Map(); // ключ события → запись
    this.orders = new Map(); // id → заказ (живые)
    this.queue = []; // id заказов в очереди / предупреждении / удержании
    this.pools = {};
    this.vote = null;
    this.nextOrder = 1;
    this.nextVote = 1;
    this.events = [];
    this.actions = [];
    this.started = new Map(); // зритель → [моменты начала его заказов]
    this.lastPricesAt = -Infinity;
    this.lastVoteAt = -Infinity;
    this.log = []; // начала и срабатывания воздействий: {t, kind: "start"|"fire"|"done"|"fail"|"hold"|"cancel", effect, danger, order}
    this.latencies = []; // секунды от доната до исполнения
    this.stats = { paid: 0, value: 0, chat: 0, freeChatCommands: 0, votes: 0, tribute: 0, pooled: 0, orders: 0, executed: 0, downgraded: 0, failed: 0, retries: 0, holds: 0, overlayOnly: 0, cancelled: 0, deferred: {} };
  }

  // ------------------------------------------------------------------ вход

  /** Событие шины в момент t (секунды режиссёра). */
  ingest(ev, t = this.t) {
    this.t = Math.max(this.t, t);
    if (isPaid(ev)) this.ingestPaid(ev, t);
    else this.ingestChat(ev, t);
  }

  ingestChat(ev, t) {
    this.stats.chat++;
    const cmd = parseCommand(ev.message);
    if (!cmd) return;
    if (cmd.vote) {
      if (this.vote && this.vote.vote(ev.user, cmd.vote, t, 0)) this.stats.votes++;
      return;
    }
    this.stats.freeChatCommands++;
  }

  ingestPaid(ev, t) {
    const key = `${ev.source}:${ev.id}`;
    if (this.ledger.has(key)) return; // повтор мимо шины
    const entry = { key, user: ev.user, value: ev.value, amount: ev.amount, currency: ev.currency, at: t, state: "new", effect: null, order: null, textWait: ev.textWait === true };
    this.ledger.set(key, entry);
    this.stats.paid++;
    this.stats.value += ev.value;
    const cmd = parseCommand(ev.message);
    const message = sanitizeText(ev.message, 120);
    const donation = { t: "donation", id: key, viewer: ev.user, amount: ev.amount, currency: ev.currency, value: ev.value, message: isSafeText(message) ? message : "", source: ev.source, type: ev.type };
    if (cmd?.vote) {
      if (this.vote && this.vote.vote(ev.user, cmd.vote, t, ev.value)) {
        this.stats.votes++;
        this.finalize(entry, "voted", t);
        this.emit({ ...donation, effect: "vote", status: "voted" });
        return;
      }
      // голосования нет: донат без команды
    }
    if (cmd?.effect && this.catalog[cmd.effect]) {
      const effect = cmd.effect;
      const price = this.limiter.price(effect, t);
      this.limiter.request(effect, ev.value, t);
      entry.effect = effect;
      if (ev.value >= price) {
        this.emit({ ...donation, effect, price, status: "queued" });
        this.newOrder(effect, cmd.args, [entry], t, "donation");
      } else {
        this.emit({ ...donation, effect, price, status: "pooled" });
        this.contribute(effect, entry, cmd.args, t, price);
      }
      return;
    }
    // донат без команды
    const pick = this.freeform === "director" && ev.value >= this.p.freeformMin ? this.chooseFreeform(ev.value, t) : null;
    if (!pick) {
      this.stats.tribute++;
      this.finalize(entry, "tribute", t);
      this.emit({ ...donation, effect: null, status: "tribute" });
      return;
    }
    entry.effect = pick;
    this.limiter.request(pick, ev.value, t);
    this.emit({ ...donation, effect: pick, price: this.limiter.price(pick, t), status: "queued", chosenBy: "director" });
    this.newOrder(pick, {}, [entry], t, "freeform", null);
  }

  /** Выбор режиссёра для доната без команды: самое дорогое доступное по цене, чьи ворота риска открыты. */
  chooseFreeform(value, t) {
    const affordable = Object.keys(this.catalog)
      .filter((k) => k !== "vote_torture" && this.limiter.price(k, t) <= value)
      .sort((a, b) => this.catalog[b].price - this.catalog[a].price || (a < b ? -1 : 1));
    if (!affordable.length) return null;
    const lim = this.limiter;
    for (const k of affordable) {
      const d = this.catalog[k].danger;
      const calm = d === 0 || (lim.calmSince[d] !== null && t - lim.calmSince[d] >= lim.p.calmSec);
      if (calm) return k;
    }
    return affordable[affordable.length - 1];
  }

  /** Взнос в копилку. Цена копилки фиксируется при её открытии: взносы не отодвигают цель. */
  contribute(effect, entry, args, t, price) {
    const pool = (this.pools[effect] ??= { value: 0, contributors: [], since: t, price });
    pool.value += entry.value;
    pool.contributors.push({ entry, args });
    entry.state = "pooled";
    this.stats.pooled++;
    this.emit({ t: "pool", effect, value: +pool.value.toFixed(2), price: pool.price, contributors: pool.contributors.length });
    if (pool.value >= pool.price) this.firePool(effect, t, effect);
  }

  /** Копилка → заказ (args — от самого крупного взноса). */
  firePool(effect, t, as) {
    const pool = this.pools[effect];
    delete this.pools[effect];
    if (!pool) return;
    let top = pool.contributors[0];
    for (const c of pool.contributors) if (c.entry.value > top.entry.value) top = c;
    const entries = pool.contributors.map((c) => c.entry);
    if (!as) {
      for (const e of entries) this.finalize(e, "tribute", t);
      this.stats.tribute += entries.length;
      this.emit({ t: "pool", effect, value: +pool.value.toFixed(2), status: "tribute" });
      return;
    }
    const o = this.newOrder(as, as === effect ? top.args : {}, entries, t, "pool", as === effect ? top.entry : null);
    if (as !== effect) {
      o.downgradedFrom = effect;
      this.stats.downgraded++;
    }
  }

  // ------------------------------------------------------------------ заказы

  /** @param {object|null} [textFrom] запись, чьи аргументы у заказа: ждёт ли он её текста (resolveText) */
  newOrder(effect, args, entries, t, origin, textFrom = entries.length === 1 ? entries[0] : null) {
    const id = `o${this.nextOrder++}`;
    const donors = entries.map((e) => e.user);
    const o = {
      id,
      effect,
      rawArgs: args ?? {},
      args: null,
      entries,
      donors,
      donor: entries.length ? entries.reduce((a, b) => (b.value > a.value ? b : a)).user : "чат",
      value: +entries.reduce((s, e) => s + e.value, 0).toFixed(2),
      createdAt: t,
      queuedAt: t, // начало отсчёта maxWaitSec: после ожидания текста — момент resolveText
      textWait: textFrom?.textWait && FREE_TEXT_ARGS[effect] ? textFrom.key : null,
      origin,
      status: "queued",
      reason: null,
      notBefore: t,
      fireAt: null,
      tries: 0,
      downgradedFrom: null,
    };
    for (const e of entries) {
      e.state = "queued";
      e.order = id;
    }
    this.orders.set(id, o);
    this.queue.push(id);
    this.stats.orders++;
    this.emitOrder(o, "queued");
    return o;
  }

  /** Аргументы воздействия: из команды, остальное — детерминированно от сида. */
  resolveArgs(o) {
    const c = this.catalog[o.effect];
    const a = o.rawArgs ?? {};
    const r = this.rng;
    switch (o.effect) {
      case "nemesis": {
        const trait = TRAITS.includes(a.trait) ? a.trait : r.pick(TRAITS);
        const kind = r.pick(NEMESIS_KINDS[trait]);
        const name = sanitizeName(a.name ?? "") ?? sanitizeName(o.donor) ?? "Немезида";
        return { kind, trait, traitTitle: TRAIT_TITLES[trait], name, donor: o.donor, hpMul: c.hpMul ?? 1.5, grudge: c.grudge ?? 0.6, hates: [this.botName] };
      }
      case "menace_surge":
        return { amount: c.amount ?? 0.3 };
      case "warden_lure": {
        const [d0, d1] = c.distance ?? [6, 10];
        return { distance: +r.range(d0, d1).toFixed(1), event: "projectile_land" };
      }
      case "inventory_curse": {
        const variant = c.variants.includes(a.variant) ? a.variant : r.pick(c.variants);
        return { variant, variantTitle: CURSE_TITLES[variant], duration: c.duration, protect: [...PROTECTED_ITEMS] };
      }
      case "boss_mutation": {
        const archetype = c.archetypes.includes(a.archetype) ? a.archetype : r.pick(c.archetypes);
        return { archetype, archetypeTitle: ARCHETYPE_TITLES[archetype], duration: c.duration };
      }
      case "taunt": {
        const text = sanitizeText(a.text ?? "", 90);
        return { text: isSafeText(text) ? text : null, donor: o.donor };
      }
      case "vote_torture":
        return { duration: c.duration };
      default:
        return {};
    }
  }

  /** Порядок рассмотрения: время заказа + штраф за недавние заказы того же зрителя (никто не монополизирует очередь). */
  priority(o, t) {
    const recent = (this.started.get(o.donor) ?? []).filter((x) => t - x < this.p.fairnessWindow).length;
    return o.createdAt + recent * this.p.fairnessSec;
  }

  /**
   * Шаг режиссёра.
   * @param {number} t секунды
   * @param {object} [ctx]
   * @param {number} [ctx.risk] риск смерти бота 0..1 (Hardcore Governor или песочница)
   * @param {number} [ctx.chaosAlive] живых мобов от зрителей
   * @param {Object<string, number>} [ctx.projected] прогноз риска бота после воздействия по видам (хост знает,
   *   куда придёт Варден на приманку); нет вида — нет прогноза
   * @returns {object[]} действия для хоста: {id, effect, args, donor, donors, value}
   */
  update(t, { risk = 0, chaosAlive = 0, projected = null } = {}) {
    this.t = Math.max(this.t, t);
    this.limiter.observe(t, risk);
    for (const [effect, pool] of Object.entries(this.pools)) {
      if (t - pool.since >= this.p.poolMaxSec) this.firePool(effect, t, this.bestAffordable(pool.value, t));
    }
    if (this.vote && t >= this.vote.endAt) this.finishVote(t);
    // ожидание и замена: заказ — maxWaitSec от создания, замена — substituteWaitSec от замены, насмешка — без предела
    for (const id of this.queue) {
      const o = this.orders.get(id);
      if (o.effect === "taunt" || o.textWait || (o.status !== "queued" && o.status !== "deferred" && o.status !== "hold")) continue;
      const limit = o.waitFrom == null ? this.p.maxWaitSec : this.p.substituteWaitSec;
      if (t - (o.waitFrom ?? o.queuedAt) >= limit) this.downgrade(o, t, "wait");
    }
    // текст доната ещё у модератора: заказ ждёт resolveText
    for (const id of this.queue) {
      const o = this.orders.get(id);
      if (o.textWait && (o.status === "queued" || o.status === "deferred")) this.defer(o, "text_review");
    }
    // старт: по приоритету, пока лимитер пускает; при равном — кто раньше создан (queue — в этом порядке, sort устойчив)
    const ready = this.queue
      .map((id) => this.orders.get(id))
      .filter((o) => (o.status === "queued" || o.status === "deferred") && t >= o.notBefore && !o.textWait)
      .sort((a, b) => this.priority(a, t) - this.priority(b, t));
    for (const o of ready) {
      if (o.effect === "vote_torture" && this.vote) {
        this.defer(o, "vote_running");
        continue;
      }
      const ok = this.limiter.check(o.effect, t, { chaosAlive, projected: projected?.[o.effect] ?? null });
      if (!ok.ok) {
        this.defer(o, ok.reason);
        continue;
      }
      this.start(o, t);
    }
    // срабатывание после предупреждения
    const out = [];
    for (const id of this.queue) {
      const o = this.orders.get(id);
      if ((o.status !== "telegraph" && o.status !== "hold") || t < o.fireAt) continue;
      if (this.limiter.hold(o.effect, projected?.[o.effect] ?? null)) {
        if (o.status !== "hold") {
          o.status = "hold";
          this.stats.holds++;
          this.log.push({ t, kind: "hold", effect: o.effect, danger: this.catalog[o.effect].danger, order: o.id });
          this.emitOrder(o, "hold");
        }
        continue;
      }
      o.status = "executing";
      for (const e of o.entries) e.state = "executing";
      this.log.push({ t, kind: "fire", effect: o.effect, danger: this.catalog[o.effect].danger, order: o.id });
      out.push({ id: o.id, effect: o.effect, args: o.args, donor: o.donor, donors: o.donors, value: o.value });
      this.emitOrder(o, "executing");
    }
    if (this.vote && t - this.lastVoteAt >= this.p.voteEverySec) {
      this.lastVoteAt = t;
      this.emit({ t: "vote", status: "running", ...this.vote.snapshot(t) });
    }
    if (t - this.lastPricesAt >= this.p.pricesEverySec) {
      this.lastPricesAt = t;
      this.emit({ t: "prices", ...this.limiter.snapshot(t), queue: this.queue.length, pools: Object.fromEntries(Object.entries(this.pools).map(([k, p]) => [k, +p.value.toFixed(2)])) });
    }
    this.actions.push(...out);
    return out;
  }

  /**
   * Текст доната вышел из окна модератора: args — аргументы команды из вышедшего текста (с масками), null — текст
   * в эфир не пошёл (снят, истёк, убран). Заказ (или взнос в копилке) этого доната получает свободные поля
   * (FREE_TEXT_ARGS) из args или остаётся без них — и может стартовать.
   * @param {string} key ключ доната (source:id)
   * @param {object|null} args
   * @param {number} [t]
   * @returns {boolean} ждал ли донат текста
   */
  resolveText(key, args, t = this.t) {
    const entry = this.ledger.get(key);
    if (!entry?.textWait) return false;
    entry.textWait = false;
    const merge = (effect, base) => {
      const out = { ...(base ?? {}) };
      for (const k of FREE_TEXT_ARGS[effect] ?? []) {
        if (typeof args?.[k] === "string" && args[k]) out[k] = args[k];
        else delete out[k];
      }
      return out;
    };
    for (const [effect, pool] of Object.entries(this.pools)) {
      for (const c of pool.contributors) if (c.entry === entry) c.args = merge(effect, c.args);
    }
    const o = entry.order ? this.orders.get(entry.order) : null;
    if (o && o.textWait === key) {
      o.textWait = null;
      o.rawArgs = merge(o.effect, o.rawArgs);
      o.queuedAt = t;
    }
    return true;
  }

  defer(o, reason) {
    if (o.status === "deferred" && o.reason === reason) return;
    o.status = "deferred";
    o.reason = reason;
    this.stats.deferred[reason] = (this.stats.deferred[reason] ?? 0) + 1;
    this.emitOrder(o, "deferred");
  }

  start(o, t) {
    const c = this.catalog[o.effect];
    this.limiter.commit(o.effect, t);
    o.args = this.resolveArgs(o);
    o.reason = null;
    const list = this.started.get(o.donor) ?? [];
    list.push(t);
    this.started.set(o.donor, list.filter((x) => t - x < this.p.fairnessWindow));
    this.log.push({ t, kind: "start", effect: o.effect, danger: c.danger, order: o.id });
    if (o.effect === "vote_torture") {
      this.startVote(o, t);
      return;
    }
    o.status = "telegraph";
    o.fireAt = t + c.telegraph;
    for (const e of o.entries) e.state = "telegraph";
    this.emitOrder(o, "telegraph", { inSec: c.telegraph });
  }

  /** Результат хоста. ok = false → повтор через retryAfterSec, после maxRetries — мягкая замена. */
  ack(id, { ok = true, reason = null, target = null } = {}) {
    const o = this.orders.get(id);
    if (!o || o.status !== "executing") return false;
    const t = this.t;
    if (ok) {
      o.status = "done";
      o.target = target;
      for (const e of o.entries) this.finalize(e, "executed", t);
      this.stats.executed++;
      this.log.push({ t, kind: "done", effect: o.effect, danger: this.catalog[o.effect].danger, order: o.id });
      this.emitOrder(o, "done", { target });
      this.orders.delete(id);
      this.queue = this.queue.filter((x) => x !== id);
      return true;
    }
    this.stats.failed++;
    this.limiter.refund(o.effect, t);
    this.log.push({ t, kind: "fail", effect: o.effect, danger: this.catalog[o.effect].danger, order: o.id, reason });
    o.tries++;
    if (o.tries > this.p.maxRetries) {
      if (o.effect === "taunt") {
        // насмешке некому прозвучать в игре (рядом нет мобов): она остаётся на оверлее
        o.status = "executing";
        this.stats.overlayOnly++;
        return this.ack(id, { ok: true, target: "overlay" });
      }
      this.downgrade(o, t, reason ?? "host");
      return true;
    }
    this.stats.retries++;
    o.status = "queued";
    o.notBefore = t + this.p.retryAfterSec;
    for (const e of o.entries) e.state = "queued";
    this.emitOrder(o, "retry", { reason });
    return true;
  }

  /**
   * Отмена заказа без исполнения: хост не может и не должен его исполнять (CLEAN RUN, донаты выключены на сервере,
   * сервер отказал окончательно). Донаты заказа — конечное состояние cancelled с причиной; жетоны опасности
   * возвращаются, кулдаун остаётся (как при отказе хоста).
   * @returns {boolean} был ли такой живой заказ
   */
  cancel(id, reason, t = this.t) {
    const o = this.orders.get(id);
    if (!o) return false;
    this.t = Math.max(this.t, t);
    if (o.status === "telegraph" || o.status === "hold" || o.status === "executing") this.limiter.refund(o.effect, t);
    if (o.status === "voting" && this.vote?.order === o) this.vote = null;
    o.status = "cancelled";
    o.reason = reason;
    for (const e of o.entries) this.finalize(e, "cancelled", t);
    this.stats.cancelled += o.entries.length;
    this.log.push({ t, kind: "cancel", effect: o.effect, danger: this.catalog[o.effect].danger, order: o.id, reason });
    this.emitOrder(o, "cancelled", { reason });
    this.orders.delete(id);
    this.queue = this.queue.filter((x) => x !== id);
    return true;
  }

  /** Отменить всё живое: копилки, очередь, предупреждения, голосование (переход в CLEAN RUN). @returns {number} заказов */
  cancelAll(t, reason) {
    this.t = Math.max(this.t, t);
    for (const [effect, pool] of Object.entries(this.pools)) {
      delete this.pools[effect];
      for (const c of pool.contributors) this.finalize(c.entry, "cancelled", t);
      this.stats.cancelled += pool.contributors.length;
      this.emit({ t: "pool", effect, value: +pool.value.toFixed(2), price: pool.price, contributors: pool.contributors.length, status: "cancelled", reason });
    }
    const ids = [...this.queue];
    for (const id of ids) this.cancel(id, reason, t);
    this.vote = null;
    return ids.length;
  }

  /** Мягкая замена: опасное → всплеск угрозы, остальное → насмешка. */
  downgrade(o, t, reason) {
    const from = o.effect;
    if (o.status === "telegraph" || o.status === "hold") this.limiter.refund(from, t);
    o.effect = this.catalog[from].danger >= 2 && from !== "menace_surge" ? "menace_surge" : "taunt";
    o.rawArgs = {};
    o.textWait = null; // у замены свободного текста нет
    o.args = null;
    o.downgradedFrom = from;
    o.tries = 0;
    o.status = "queued";
    o.notBefore = t;
    o.waitFrom = t;
    o.reason = reason;
    for (const e of o.entries) e.state = "queued";
    this.stats.downgraded++;
    this.emitOrder(o, "downgraded", { from, reason });
  }

  /** Самое дорогое воздействие (кроме голосования) по текущей цене не дороже value; null — только дань. */
  bestAffordable(value, t) {
    let best = null;
    for (const k of Object.keys(this.catalog)) {
      if (k === "vote_torture") continue;
      if (this.limiter.price(k, t) <= value + 1e-9 && (!best || this.catalog[k].price > this.catalog[best].price)) best = k;
    }
    return best;
  }

  // ------------------------------------------------------------------ голосование

  startVote(o, t) {
    const c = this.catalog.vote_torture;
    const options = this.voteOptions(c.options ?? 3);
    this.vote = new Vote({ id: `v${this.nextVote++}`, options, startAt: t, endAt: t + (c.duration ?? 40), catalog: this.catalog });
    this.vote.order = o;
    o.status = "voting";
    for (const e of o.entries) e.state = "voting";
    this.lastVoteAt = t;
    this.emitOrder(o, "voting", { vote: this.vote.id });
    this.emit({ t: "vote", status: "started", ...this.vote.snapshot(t) });
  }

  /** Варианты: по одному из классов опасности ≤ 1, 2 и 3 (если есть), остальное — случайно. */
  voteOptions(n) {
    const pool = Object.keys(this.catalog).filter((k) => k !== "vote_torture" && k !== "taunt");
    const byDanger = [[], [], [], []];
    for (const k of pool) byDanger[Math.max(1, this.catalog[k].danger)].push(k);
    const chosen = [];
    for (const d of [1, 2, 3]) if (byDanger[d].length && chosen.length < n) chosen.push(this.rng.pick(byDanger[d]));
    const rest = pool.filter((k) => !chosen.includes(k));
    while (chosen.length < n && rest.length) chosen.push(rest.splice(this.rng.int(0, rest.length - 1), 1)[0]);
    return chosen.map((effect) => ({ effect }));
  }

  finishVote(t) {
    const v = this.vote;
    this.vote = null;
    const i = v.winner(this.rng);
    const win = v.options[i];
    const o = v.order;
    this.emit({ t: "vote", status: "ended", winner: i + 1, effect: win.effect, ...v.snapshot(t) });
    // заказ голосования превращается в заказ победителя с теми же донатами
    o.effect = win.effect;
    o.rawArgs = win.args ?? {};
    o.args = null;
    o.origin = "vote";
    o.status = "queued";
    o.notBefore = t;
    o.createdAt = Math.min(o.createdAt, t);
    for (const e of o.entries) e.state = "queued";
    this.emitOrder(o, "queued", { vote: v.id });
  }

  // ------------------------------------------------------------------ конец эфира, отчёты

  /** Конец эфира: копилки — в лучшее доступное (или дань), голосование — к итогу. */
  flush(t) {
    for (const [effect, pool] of Object.entries(this.pools)) this.firePool(effect, t, this.bestAffordable(pool.value, t));
    if (this.vote) this.finishVote(t);
  }

  finalize(entry, state, t) {
    entry.state = state;
    entry.doneAt = t;
    if (state === "executed") this.latencies.push(t - entry.at);
  }

  /**
   * Сверка: каждый донат либо закрыт (final), либо лежит в живом заказе или открытой копилке (inFlight). lost — донаты,
   * которых нет нигде: заказ удалили, а их не закрыли. Обязан быть 0.
   */
  audit() {
    const by = {};
    let final = 0;
    let value = 0;
    for (const e of this.ledger.values()) {
      by[e.state] = (by[e.state] ?? 0) + 1;
      value += e.value;
      if (FINAL.has(e.state)) final++;
    }
    let inFlight = 0;
    for (const o of this.orders.values()) inFlight += o.entries.length;
    for (const p of Object.values(this.pools)) inFlight += p.contributors.length;
    return { received: this.ledger.size, final, inFlight, lost: this.ledger.size - final - inFlight, byState: by, value: +value.toFixed(2) };
  }

  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  emit(e) {
    this.events.push({ ts: +this.t.toFixed(3), ...e });
  }

  emitOrder(o, status, extra = {}) {
    const c = this.catalog[o.effect];
    const fields = { donor: o.donor, bot: this.botName, ...(o.args ?? {}), duration: c.duration };
    const text = status === "telegraph" ? fillBeat(c.beats.telegraph, fields) : status === "done" ? fillBeat(c.beats.active, { ...fields, target: extra.target ?? "босс" }) : "";
    this.emit({
      t: "chaos",
      id: o.id,
      status,
      effect: o.effect,
      title: c.title,
      danger: c.danger,
      donor: o.donor,
      donors: o.donors.length,
      value: o.value,
      origin: o.origin,
      reason: o.reason,
      args: o.args,
      text,
      counterplay: status === "done" ? c.beats.counterplay : undefined,
      ...extra,
    });
  }

  snapshot() {
    return {
      t: +this.t.toFixed(3),
      queue: this.queue.map((id) => {
        const o = this.orders.get(id);
        return { id, effect: o.effect, status: o.status, reason: o.reason, donor: o.donor, waited: +(this.t - o.createdAt).toFixed(1) };
      }),
      pools: Object.fromEntries(Object.entries(this.pools).map(([k, p]) => [k, { value: +p.value.toFixed(2), price: p.price, contributors: p.contributors.length }])),
      vote: this.vote ? this.vote.snapshot(this.t) : null,
      limiter: this.limiter.snapshot(this.t),
    };
  }
}
