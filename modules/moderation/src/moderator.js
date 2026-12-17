/**
 * Модератор текстов зрителей (M15): конвейер целиком.
 *
 *   правила (check.js) → решение (policy.js) → классификатор (если включён) → задержка для озвучки или ожидание
 *   модератора → эфир; журнал каждого решения с причиной.
 *
 * - drop_text: текст не идёт в эфир; донат, имя и воздействие остаются (noEvent — воздействие не запускается).
 * - hold: текст ждёт модератора holdTtlMs; не дождался — не идёт в эфир (expired).
 * - allow / mask: текст ждёт ttsDelayMs от прихода (10–30 с по спецификации, 20 по умолчанию); модератор может
 *   снять его одной кнопкой (remove) или выпустить сразу (approve). Задержка 0 — текст выходит сразу.
 * - Классификатор включён: проверяется каждый текст, который правила не убрали; ошибка, таймаут, ответ не по
 *   формату — onError (hold по умолчанию): без проверки текст в эфир не идёт. Пока классификатор думает, хост
 *   держит и воздействие: категория real_world_dare от классификатора тоже должна его отменить (событие verdict).
 * - Стоп-лист: block_donor, повторы (hate — со второго раза, любые drop_text — с strikesToBlock-го), ручная
 *   блокировка. Тексты заблокированного не идут в эфир, имя не показывается.
 * - Лимит текстов донатера (donorTextsPerMin) и «рейд» — один и тот же текст от raidRepeats разных донатеров за
 *   raidWindowMs: scam_spam.
 *
 * Сырой текст хранится только в очереди, пока ждёт решения, и показывается только модератору (queue()). В журнале —
 * текст, ушедший в эфир, как ушёл; для убранного правилами — вид с категориями вместо найденных мест (не строже
 * эфира: остальное в этом тексте правила пропустили бы и в эфир); для убранного классификатором или модератором,
 * истёкшего и непроверенного — без текста.
 *
 * Время — this.now(); очередь двигает tick(), который хост зовёт из своего цикла: таймеров на каждый текст нет, а в
 * тестах время подставное.
 */
import { scan, foldNames, nameKey, compileBanwords, warmUp } from "./check.js";
import { decide, effectivePolicy, stricter, RANK } from "./policy.js";
import { render, redact } from "./render.js";
import { IMPERSONATION_NAMES, CATEGORY_TITLES } from "./rules.js";
import { sanitizeName } from "../../character-engine/src/lines.js";

export const MODERATION = Object.freeze({
  ttsDelayMs: 20_000,
  holdTtlMs: 300_000,
  classifyTimeoutMs: 10_000,
  uncertain: 0.4,
  journalSize: 500,
  maxPending: 200,
  donorTextsPerMin: 3,
  strikesToBlock: 3,
  raidRepeats: 3,
  raidWindowMs: 300_000,
  raidMinLen: 12,
  maxLen: 200,
  maxInput: 600,
  onError: "hold",
});

/** Состояния текста. none — текста нет; released — в эфире; dropped, removed, expired — в эфир не пошёл. */
export const STATES = Object.freeze(["none", "classifying", "held", "delayed", "released", "dropped", "removed", "expired"]);
export const PENDING_STATES = Object.freeze(["classifying", "held", "delayed"]);
/** Причины, при которых в журнал можно положить текст с категориями вместо найденных мест. */
const RULE_REASONS = new Set(["rules", "nothing_left"]);
const FIRST_PERSON = new Set(["я", "это", "am", "im", "is"]);
const LRU = 5000;

const unique = (a) => [...new Set(a)];
/** Положить в Map как самый свежий и выкинуть самый старый сверх limit. */
function touch(map, key, value, limit = LRU) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

export class Moderator {
  /**
   * @param {object} [o]
   * @param {object} [o.policy] параметры effectivePolicy: {platforms, adult, overrides, minConfidence}
   * @param {{enabled: boolean, classify: Function, stats?: Function}|null} [o.classifier]
   * @param {string[]} [o.protectedNames] имена стримера, бота, модераторов: их не взять донатеру
   * @param {string[]} [o.banwords] стоп-слова владельца
   * @param {object} [o.params] переопределение MODERATION
   * @param {() => number} [o.now]
   * @param {(e: object) => void} [o.onEvent] verdict, release, final, notice
   * @param {(e: object) => void} [o.onJournal] каждая запись журнала (хост пишет её в файл)
   * @param {(list: object[]) => void} [o.onBlocklist] стоп-лист изменился (хост сохраняет)
   * @param {object[]} [o.blocked] стоп-лист при старте [{key, name, at, by, reason}]
   */
  constructor({ policy = {}, classifier = null, protectedNames = [], banwords = [], params = {}, now = () => Date.now(), onEvent = () => {}, onJournal = () => {}, onBlocklist = () => {}, blocked = [] } = {}) {
    this.p = { ...MODERATION, ...params };
    if (!["hold", "drop_text"].includes(this.p.onError)) throw new RangeError("onError — hold или drop_text");
    this.policy = effectivePolicy(policy);
    this.classifier = classifier && classifier.enabled ? classifier : null;
    this.names = foldNames(protectedNames);
    this.nameKeys = unique(protectedNames.map(nameKey).filter((k) => k.length >= 3));
    this.extra = compileBanwords(banwords);
    // прогрев правил (один раз на процесс) и стоп-слов этого экземпляра: первый донат не ждёт компиляции выражений
    this.warmMs = warmUp();
    if (this.extra.size) this.scan("прогрев стоп слов владельца");
    this.now = now;
    this.onEvent = onEvent;
    this.onJournal = onJournal;
    this.onBlocklist = onBlocklist;
    this.items = new Map(); // id → текст, который ждёт (classifying, held, delayed)
    this.blocked = new Map();
    for (const b of blocked ?? []) if (b && typeof b.key === "string" && b.key) this.blocked.set(b.key, { key: b.key, name: typeof b.name === "string" ? b.name : null, at: Number(b.at) || 0, by: typeof b.by === "string" ? b.by : "file", reason: typeof b.reason === "string" ? b.reason : null });
    this.strikes = new Map(); // донатер → {total, byCat}
    this.rate = new Map(); // донатер → моменты текстов за минуту
    this.raids = new Map(); // свёрнутый текст → {at, donors}
    this.clean = new Map(); // свёрнутый текст → классификатор сказал «чисто»
    this.log = [];
    this.seq = 0;
    this.anon = 0;
    this.stats = { texts: 0, none: 0, released: 0, dropped: 0, held: 0, removed: 0, expired: 0, approved: 0, delayed: 0, classified: 0, classifierErrors: 0, notices: 0, blockedDonors: 0, names: 0, namesHidden: 0, byCategory: {} };
  }

  scan(text) {
    return scan(text, { names: this.names, extra: this.extra });
  }

  // ------------------------------------------------------------------ имена

  /**
   * Имя зрителя для эфира или null: та же проверка, что у текста, плюс чужие имена (стример, «модератор», площадка)
   * и стоп-лист. Мягкое попадание имя тоже прячет: имя ждать модератора не может.
   */
  name(raw) {
    this.stats.names++;
    const n = sanitizeName(typeof raw === "string" ? raw : "");
    const hide = () => {
      this.stats.namesHidden++;
      return null;
    };
    if (!n) return hide();
    const key = nameKey(n);
    if (!key || this.blocked.has(key) || this.blocked.has(nameKey(String(raw)))) return hide();
    if (IMPERSONATION_NAMES.includes(key)) return hide();
    for (const k of this.nameKeys) if (key === k || (k.length >= 4 && key.includes(k))) return hide();
    // и очищенное имя, и исходное: «vk.cc/abc» после чистки — «vkccabc», а ссылкой было исходное
    const bad = (s) => this.scan(s).hits.some((h) => this.policy.table[h.cat].action !== "allow");
    if (bad(n) || bad(String(raw).slice(0, 64))) return hide();
    return n;
  }

  /** Имя для журнала, очереди и стоп-листа: то, что можно показать модератору, иначе null. */
  safeName(raw) {
    const n = sanitizeName(typeof raw === "string" ? raw : "");
    if (!n) return null;
    return this.scan(n).hits.some((h) => this.policy.table[h.cat].action !== "allow") ? null : n;
  }

  // ------------------------------------------------------------------ тексты

  /**
   * Текст зрителя в конвейер. Ответ синхронный: что с текстом сейчас. Если решение придёт позже — событие verdict
   * (классификатор ответил), release (текст выходит в эфир), final (в эфир не пойдёт).
   * @param {{id: string, text: string, donor?: string|null, source?: string|null, kind?: string, meta?: any}} input
   * @returns {{id: string, state: string, action: string|null, categories: string[], notify: boolean, noEvent: boolean,
   *   text: string|null, say: string|null, reason: string|null}}
   */
  submit({ id, text, donor = null, source = null, kind = "donation", meta = null }) {
    const at = this.now();
    const raw = typeof text === "string" ? text.slice(0, this.p.maxInput) : "";
    const donorKey = typeof donor === "string" && donor ? nameKey(donor) : "";
    const item = { id: String(id), kind, source, donor: typeof donor === "string" ? donor : null, donorKey, raw, at, meta, hits: [], decision: null, state: null, reason: null, classifier: null, out: null, by: "auto", textKey: "" };
    if (this.items.has(item.id)) return this.verdict(this.items.get(item.id)); // повтор того же id — уже в работе
    if (!raw.trim()) {
      this.stats.none++;
      item.state = "none";
      return this.verdict(item);
    }
    this.stats.texts++;
    if (donorKey && this.blocked.has(donorKey)) return this.close(item, "dropped", "blocked_donor");
    if (donorKey && !this.allowRate(donorKey, at)) return this.close(item, "dropped", "donor_rate");

    const s = this.scan(raw);
    item.textKey = s.words.join(" ");
    item.hits = [...s.hits, ...this.impersonationHits(s.words), ...this.raidHits(item.textKey, donorKey, at)];
    const d = decide(item.hits, this.policy);
    item.decision = { action: d.action, notify: d.notify, noEvent: d.noEvent, blockDonor: d.blockDonor, categories: d.categories, masks: d.masks, review: d.review };
    this.count(d.categories);
    this.strike(item, d.strikes);

    if (d.action === "drop_text") return this.close(item, "dropped", "rules");
    if (d.action === "hold") return this.hold(item, "rules");
    if (this.classifier && !this.clean.get(item.textKey)) return this.classify(item);
    if (d.review && !this.clean.get(item.textKey)) return this.hold(item, "needs_review");
    return this.schedule(item);
  }

  /**
   * Текст для мира (насмешка на табличке, имя немезиды): сразу и только по правилам. null — нельзя или нельзя
   * проверить: мягкое попадание, hold, классификатор включён и этот текст ещё не проверял (checked — проверял весь
   * текст, из которого взят этот кусок).
   */
  inline(text, maxLen = 90, { checked = false } = {}) {
    const raw = typeof text === "string" ? text.slice(0, this.p.maxInput) : "";
    if (!raw.trim()) return null;
    const s = this.scan(raw);
    const d = decide([...s.hits, ...this.impersonationHits(s.words)], this.policy);
    if (RANK[d.action] > RANK.mask || d.review) return null;
    // checked: кусок текста, который уже прошёл весь конвейер (аргумент команды из verdict.checked)
    if (this.classifier && !checked && !this.clean.get(s.words.join(" "))) return null;
    const r = render(raw, d.masks, maxLen);
    return r.say ? r.text : null;
  }

  /** Решение не фильтра (антиспам хоста: повтор, донат меньше порога, текст выключен) — тоже в журнал. */
  note({ id, donor = null, source = null, kind = "donation", reason }) {
    this.stats.dropped++;
    this.journal({ id: String(id), kind, source, donor, raw: "", hits: [], decision: { action: "drop_text", categories: [] }, state: "dropped", reason: String(reason ?? "host"), classifier: null, out: null, by: "host" });
  }

  // ------------------------------------------------------------------ попадания от состояния

  /** «я <имя стримера>», «это <имя бота>». */
  impersonationHits(words) {
    for (let i = 1; i < words.length; i++) {
      if (FIRST_PERSON.has(words[i - 1]) && this.names.includes(words[i])) return [{ cat: "impersonation", rule: "impersonation.name", conf: 0.9, span: null, via: "names" }];
    }
    return [];
  }

  /** Один и тот же текст от raidRepeats разных донатеров за окно — рейд ботов. */
  raidHits(key, donorKey, at) {
    if (key.length < this.p.raidMinLen) return [];
    let r = this.raids.get(key);
    if (!r || at - r.at > this.p.raidWindowMs) r = { at, donors: new Set() };
    r.donors.add(donorKey || `anon:${++this.anon}`);
    touch(this.raids, key, r, 2000);
    return r.donors.size >= this.p.raidRepeats ? [{ cat: "scam_spam", rule: "scam_spam.raid", conf: 0.9, span: null, via: "state" }] : [];
  }

  allowRate(donorKey, at) {
    const list = (this.rate.get(donorKey) ?? []).filter((x) => at - x < 60_000);
    const ok = list.length < this.p.donorTextsPerMin;
    if (ok) list.push(at);
    touch(this.rate, donorKey, list);
    return ok;
  }

  count(categories) {
    for (const c of categories) this.stats.byCategory[c] = (this.stats.byCategory[c] ?? 0) + 1;
  }

  /** Повторы: hate (repeatBlock) и любые drop_text (strikesToBlock) → стоп-лист. */
  strike(item, cats) {
    if (!item.donorKey || !cats.length) return;
    const s = this.strikes.get(item.donorKey) ?? { total: 0, byCat: {} };
    s.total++;
    let block = item.decision?.blockDonor === true;
    for (const c of cats) {
      s.byCat[c] = (s.byCat[c] ?? 0) + 1;
      const rb = this.policy.table[c]?.repeatBlock;
      if (rb && s.byCat[c] >= rb) block = true;
    }
    if (this.p.strikesToBlock > 0 && s.total >= this.p.strikesToBlock) block = true;
    touch(this.strikes, item.donorKey, s);
    if (block) this.block({ donor: item.donor, by: "auto", reason: cats.join(",") });
  }

  // ------------------------------------------------------------------ переходы

  /** Новое состояние; уход из classifying — событие verdict: хост решает, запускать ли отложенное воздействие. */
  setState(item, state) {
    const was = item.state;
    item.state = state;
    if (was === "classifying" && state !== "classifying") {
      this.onEvent({ t: "verdict", id: item.id, kind: item.kind, source: item.source, meta: item.meta, ...this.verdict(item) });
    }
  }

  classify(item) {
    this.setState(item, "classifying");
    item.deadline = item.at + this.p.classifyTimeoutMs;
    this.track(item);
    let p;
    try {
      p = Promise.resolve(this.classifier.classify(item.raw));
    } catch {
      p = Promise.resolve({ ok: false, reason: "error" });
    }
    p.catch(() => ({ ok: false, reason: "error" })).then((r) => this.onClassified(item.id, item, r));
    return this.verdict(item);
  }

  onClassified(id, item, r) {
    if (this.items.get(id) !== item || item.state !== "classifying") return; // уже снят, выпущен или вышел по таймауту
    this.items.delete(id);
    if (!r?.ok) {
      this.stats.classifierErrors++;
      item.classifier = { error: typeof r?.reason === "string" ? r.reason.slice(0, 40) : "error" };
      this.onError(item);
      return;
    }
    this.stats.classified++;
    item.classifier = { category: r.category, confidence: r.confidence, ms: Math.round(Number(r.ms) || 0), cached: !!r.cached };
    const spec = this.policy.table[r.category];
    const flagged = r.category !== "none" && spec && spec.action !== "allow";
    if (flagged && r.confidence >= this.policy.minConfidence) {
      const next = stricter(item.decision, spec);
      item.decision = { ...item.decision, ...next, categories: unique([...item.decision.categories, r.category]) };
      this.count([r.category]);
      if (next.action === "drop_text") {
        this.strike(item, [r.category]);
        this.close(item, "dropped", "classifier");
        return;
      }
      if (next.action === "hold") {
        this.hold(item, "classifier");
        return;
      }
      // mask: где именно — классификатор не говорит; маски правил остаются, остальное решает модератор
      this.hold(item, "classifier_mask");
      return;
    }
    if (flagged && r.confidence >= this.p.uncertain) {
      this.hold(item, "classifier_uncertain");
      return;
    }
    if (item.textKey) touch(this.clean, item.textKey, true, 500);
    this.schedule(item);
  }

  onError(item) {
    if (this.p.onError === "drop_text") this.close(item, "dropped", "classifier_error");
    else this.hold(item, "classifier_error");
  }

  /** Разрешено (allow / mask): ждать задержку для озвучки или выйти сразу. */
  schedule(item) {
    item.out = render(item.raw, item.decision.masks, this.p.maxLen);
    if (!item.out.say) return this.close(item, "dropped", "nothing_left");
    const releaseAt = item.at + this.p.ttsDelayMs;
    if (releaseAt <= this.now()) return this.release(item, "auto");
    item.releaseAt = releaseAt;
    this.stats.delayed++;
    this.setState(item, "delayed");
    this.track(item);
    return this.verdict(item);
  }

  hold(item, reason) {
    item.reason = reason;
    item.expiresAt = this.now() + this.p.holdTtlMs;
    this.stats.held++;
    this.setState(item, "held");
    this.track(item);
    this.notice(item, "held");
    if (item.decision?.notify) this.notice(item, "notify");
    return this.verdict(item);
  }

  /**
   * В эфир. Синхронный выход (задержка 0, ответ submit) — текст в ответе; позже — событие release: хост публикует
   * текст и отдаёт его озвучке.
   */
  release(item, by) {
    const async = this.items.has(item.id) || item.state === "classifying";
    this.items.delete(item.id);
    item.by = by;
    this.stats.released++;
    this.setState(item, "released");
    this.journal(item);
    if (async) this.onEvent({ t: "release", id: item.id, kind: item.kind, source: item.source, meta: item.meta, text: item.out.text, say: item.out.say, by });
    return this.verdict(item);
  }

  /** Финал без эфира: dropped, removed, expired. */
  close(item, state, reason) {
    const async = this.items.has(item.id) || item.state === "classifying";
    this.items.delete(item.id);
    item.reason = reason;
    this.stats[state]++;
    this.setState(item, state);
    this.journal(item);
    if (item.decision?.notify && state === "dropped") this.notice(item, "notify");
    if (async) this.onEvent({ t: "final", id: item.id, kind: item.kind, source: item.source, meta: item.meta, state, reason });
    return this.verdict(item);
  }

  /** Очередь ограничена: при переполнении самый старый ждущий текст истекает (в эфир не идёт). */
  track(item) {
    this.items.set(item.id, item);
    while (this.items.size > this.p.maxPending) {
      const old = this.items.values().next().value;
      this.close(old, "expired", "queue_full");
    }
  }

  notice(item, why) {
    this.stats.notices++;
    const categories = item.decision?.categories ?? [];
    this.onEvent({ t: "notice", why, id: item.id, kind: item.kind, source: item.source, state: item.state, reason: item.reason, categories, titles: categories.map((c) => CATEGORY_TITLES[c] ?? c) });
  }

  /**
   * text и say — только у вышедшего в эфир. checked — вид текста после правил и классификатора (маски «***») у
   * разрешённого машиной (delayed, released): из него хост берёт команду и её аргументы для игры; на оверлей и в
   * озвучку он идёт только с release.
   */
  verdict(item) {
    const released = item.state === "released";
    const allowed = released || item.state === "delayed";
    return {
      id: item.id,
      state: item.state,
      action: item.decision?.action ?? null,
      categories: item.decision?.categories ?? [],
      notify: !!item.decision?.notify,
      noEvent: !!item.decision?.noEvent,
      text: released ? item.out.text : null,
      say: released ? item.out.say : null,
      checked: allowed ? item.out?.text ?? null : null,
      reason: item.reason ?? null,
    };
  }

  // ------------------------------------------------------------------ время

  /** Выпустить дождавшиеся задержки, закрыть истёкшие, снять зависшие у классификатора. */
  tick(now = this.now()) {
    for (const item of [...this.items.values()]) {
      if (item.state === "delayed" && now >= item.releaseAt) this.release(item, "auto");
      else if (item.state === "held" && now >= item.expiresAt) this.close(item, "expired", item.reason ?? "hold_ttl");
      else if (item.state === "classifying" && now >= item.deadline) {
        this.items.delete(item.id);
        this.stats.classifierErrors++;
        item.classifier = { error: "timeout" };
        this.onError(item);
      }
    }
  }

  // ------------------------------------------------------------------ действия модератора

  /** Выпустить текст сейчас (held, delayed или ещё у классификатора): решение человека. */
  approve(id, by = "moderator") {
    const item = this.items.get(String(id));
    if (!item) return { ok: false, reason: "not_found" };
    item.out ??= render(item.raw, item.decision?.masks ?? [], this.p.maxLen);
    if (!item.out.say) {
      this.close(item, "dropped", "nothing_left");
      return { ok: false, reason: "nothing_left" };
    }
    this.stats.approved++;
    this.release(item, by);
    return { ok: true, state: "released" };
  }

  /** Снять текст одной кнопкой: в эфир он не пойдёт. */
  remove(id, by = "moderator") {
    const item = this.items.get(String(id));
    if (!item) return { ok: false, reason: "not_found" };
    item.by = by;
    this.close(item, "removed", "moderator");
    return { ok: true, state: "removed" };
  }

  /**
   * Донатер в стоп-лист: по имени или по id его текста в очереди. Его ждущие тексты снимаются.
   * @param {{donor?: string, id?: string, by?: string, reason?: string|null}} o
   */
  block({ donor = null, id = null, by = "moderator", reason = null } = {}) {
    const name = id != null ? this.items.get(String(id))?.donor ?? null : donor;
    const key = typeof name === "string" && name ? nameKey(name) : "";
    if (!key) return { ok: false, reason: id != null ? "not_found" : "no_donor" };
    const fresh = !this.blocked.has(key);
    this.blocked.set(key, { key, name: this.safeName(name), at: this.now(), by, reason });
    if (fresh) this.stats.blockedDonors++;
    for (const it of [...this.items.values()]) {
      if (it.donorKey !== key) continue;
      it.by = by;
      this.close(it, "removed", "blocked_donor");
    }
    this.onBlocklist(this.blocklist());
    this.journal({ id: `block:${key}`, kind: "block", source: null, donor: name, raw: "", hits: [], decision: null, state: "blocked", reason, classifier: null, out: null, by });
    return { ok: true, key };
  }

  /** Убрать из стоп-листа (по имени или по ключу из blocklist()). Счётчик нарушений обнуляется. */
  unblock({ donor = null, key = null, by = "moderator" } = {}) {
    const k = key && this.blocked.has(key) ? key : typeof donor === "string" ? nameKey(donor) : "";
    if (!k || !this.blocked.has(k)) return { ok: false, reason: "not_found" };
    const entry = this.blocked.get(k);
    this.blocked.delete(k);
    this.strikes.delete(k);
    this.onBlocklist(this.blocklist());
    this.journal({ id: `unblock:${k}`, kind: "block", source: null, donor: entry.name, raw: "", hits: [], decision: null, state: "unblocked", reason: null, classifier: null, out: null, by });
    return { ok: true, key: k };
  }

  isBlocked(donor) {
    return typeof donor === "string" && this.blocked.has(nameKey(donor));
  }

  // ------------------------------------------------------------------ журнал и состояние

  journal(item) {
    const relevant = (item.hits ?? []).filter((h) => this.policy.table[h.cat]?.action !== "allow");
    let text = null;
    if (item.state === "released") text = item.out.text;
    else if (item.raw && RULE_REASONS.has(item.reason) && !item.classifier?.category) text = redact(item.raw, relevant);
    const e = {
      seq: ++this.seq,
      at: this.now(),
      id: item.id,
      kind: item.kind,
      source: item.source ?? null,
      donor: this.safeName(item.donor),
      state: item.state,
      action: item.decision?.action ?? null,
      categories: item.decision?.categories ?? [],
      rules: unique(relevant.map((h) => h.rule)).slice(0, 8),
      reason: item.reason ?? null,
      classifier: item.classifier ?? null,
      by: item.by ?? "auto",
      text,
    };
    this.log.push(e);
    if (this.log.length > this.p.journalSize) this.log.splice(0, this.log.length - this.p.journalSize);
    this.onJournal(e);
    return e;
  }

  /** Очередь для модератора: здесь, и только здесь, — сырой текст (его надо прочесть, чтобы решить). */
  queue() {
    const now = this.now();
    return [...this.items.values()].map((it) => {
      const categories = it.decision?.categories ?? [];
      return {
        id: it.id,
        kind: it.kind,
        source: it.source,
        donor: this.safeName(it.donor),
        state: it.state,
        reason: it.reason,
        categories,
        titles: categories.map((c) => CATEGORY_TITLES[c] ?? c),
        text: it.raw,
        preview: it.out?.text ?? null,
        waitedMs: now - it.at,
        releaseInMs: it.state === "delayed" ? Math.max(0, it.releaseAt - now) : null,
        expiresInMs: it.state === "held" ? Math.max(0, it.expiresAt - now) : null,
      };
    });
  }

  journalTail(limit = 100) {
    const n = Math.max(1, Math.min(Number(limit) || 100, this.p.journalSize));
    return this.log.slice(-n);
  }

  blocklist() {
    return [...this.blocked.values()].map((b) => ({ ...b }));
  }

  /** Сводка без сырых текстов: годится для /api/v1/state. */
  status() {
    return {
      platforms: this.policy.platforms,
      adult: this.policy.adult,
      minConfidence: this.policy.minConfidence,
      labels: this.policy.labels,
      ttsDelaySec: this.p.ttsDelayMs / 1000,
      holdTtlSec: this.p.holdTtlMs / 1000,
      maxLen: this.p.maxLen,
      donorTextsPerMin: this.p.donorTextsPerMin,
      banwords: this.extra.size,
      classifier: this.classifier ? { enabled: true, onError: this.p.onError, ...(typeof this.classifier.stats === "function" ? { stats: this.classifier.stats() } : {}) } : { enabled: false },
      table: Object.fromEntries(Object.entries(this.policy.table).map(([k, v]) => [k, [v.action, v.notify && "notify", v.noEvent && "no_event", v.blockDonor && "block_donor", v.repeatBlock && `block@${v.repeatBlock}`].filter(Boolean).join("+")])),
      pending: this.items.size,
      blocked: this.blocked.size,
      stats: { ...this.stats, byCategory: { ...this.stats.byCategory } },
    };
  }
}
