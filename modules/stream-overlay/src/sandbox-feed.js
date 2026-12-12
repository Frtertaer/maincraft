/**
 * Лента оверлея из песочницы хаоса (M4.1b): ChaosStream идёт по тику, лента переводит то, что случилось на тике,
 * в события оверлея и сущности для радара. Те же события примет живой мост приложения (M5). Без DOM: работает
 * в Node-тестах и в Web Worker оверлея.
 *
 * События (поле t):
 * - donation {donation: {id, viewer, amount, currency, title, message}} — каждый платный донат режиссёра ровно раз;
 * - chaos {order: {id, status, effect, title, danger, donor, donors, text, counterplay, inSec, reason, from, target}};
 * - vote {vote: {status, id, options: [{n, title}], tally, voters, left, winner}};
 * - pool {pool: {effect, title, value, price, contributors, closed}}; pools {pools: {effect: value}} — сверка копилок;
 * - taunt {taunt: {name, text, donor}} — насмешка зрителя голосом моба (или только на оверлее);
 * - card {card: {entityId, name, type, badge, emotion, loves, hates, thought}} — личность Системы A: немезида
 *   зрителя или немезида Директора;
 * - adapt {text} — приёмы бота и контрмеры ИИ-Директора;
 * - hud {hud: {hp, food, menace, phase, deaths, attempts, items}};
 * - threat {threat: {risk, warden: null | {pose, activity, anger, dist, hunting}}};
 * - scene {scene, deep}; death {deaths, attempts}.
 */
import { ChaosStream } from "../../chaos-director/sim/stream.js";
import { CATALOG } from "../../chaos-director/src/catalog.js";
import { MOBS } from "../../ai-director/src/mobs.js";
import { PHASE_TITLES } from "../../ai-director/src/menace.js";

/** Виды для радара: индекс в списке — тип сущности в снапшоте. */
export const SANDBOX_KINDS = Object.freeze([...Object.keys(MOBS), "warden"]);
const KIND_INDEX = Object.freeze(Object.fromEntries(SANDBOX_KINDS.map((k, i) => [k, i])));
export const WARDEN_ID = 1 << 20;

/** Флаги сущности в снапшоте (битовая маска). */
export const FLAGS = Object.freeze({ near: 1, chaos: 2, nemesis: 4, hunting: 8 });

export const TACTIC_TITLES = Object.freeze({
  pillar: "столб",
  moat_water: "ров с водой",
  moat_lava: "ров с лавой",
  doorway: "застроенный проход",
  kite: "кайтинг луком",
  shield: "щит",
});

export const COUNTER_TITLES = Object.freeze({
  ranged_focus: "лучники",
  spider_climb: "пауки по стенам",
  creeper_breach: "подрыв крипером",
  tower: "башня из зомби",
  breach_blocks: "ломать блоки",
  potion: "ведьма с зельями",
  siege: "осада",
  teleport: "эндермен",
  swim: "утопленники",
  bridge: "мост",
  fast_units: "быстрые мобы",
  zigzag: "зигзаг под стрелами",
  surround: "окружение",
  axe_disable: "топоры против щита",
  sync_strike: "синхронный удар",
});

const OUTCOME_TITLES = Object.freeze({ abandoned: "приём сломан", wiped: "отряд погиб", timeout: "время вышло" });

/** Подпись доната на карточке оверлея по решению режиссёра. */
export function donationTitle(e) {
  const title = e.effect && CATALOG[e.effect] ? CATALOG[e.effect].title : null;
  switch (e.status) {
    case "queued":
      return e.chosenBy === "director" ? `${title} (выбор режиссёра)` : title;
    case "pooled":
      return `в копилку: ${title}`;
    case "voted":
      return "голос в голосовании";
    case "tribute":
      return "поддержка стрима";
    default:
      return title ?? e.status;
  }
}

export class SandboxFeed {
  /**
   * @param {object} [o] параметры ChaosStream (seed, variant, minutes, drainMinutes, stream, deepDarkShare, strategy)
   * @param {number} [o.cardEveryTicks] как часто обновлять карточку личности
   */
  constructor({ seed = "overlay", variant = "limiter", minutes = 600, drainMinutes = 2, strategy = "mixed", deepDarkShare = 0.5, stream = {}, cardEveryTicks = 20 } = {}) {
    this.cs = new ChaosStream({ seed, variant, minutes, drainMinutes, strategy, deepDarkShare, stream });
    this.cardEveryTicks = cardEveryTicks;
    this.knownChaos = new Set();
    this.lastMessage = new Map(); // зритель → текст его последнего доната без команды (уже очищенный режиссёром)
    this.focus = null; // id моба, чья карточка на экране
    this.cardKey = "";
    this.hudKey = "";
    this.threatKey = "";
    this.counts = { donations: 0, chaos: 0, votes: 0, cards: 0, taunts: 0, adapt: 0, deaths: 0, scenes: 0 };
  }

  get tick() {
    return this.cs.tick;
  }

  get done() {
    return this.cs.done;
  }

  /**
   * Состояние для оверлея, подключившегося к идущему стриму: сцена сейчас; HUD, угроза и карточка уйдут
   * с ближайшим тиком (ключи сброшены).
   * @returns {object[]}
   */
  sync() {
    this.hudKey = "";
    this.threatKey = "";
    this.cardKey = "";
    const cs = this.cs;
    return cs.cur ? [{ t: "scene", scene: cs.scene, deep: cs.cur.deep }] : [];
  }

  /**
   * Один тик песочницы (50 мс игры) → события оверлея.
   * @returns {object[]|null} null — стрим закончился
   */
  step() {
    const cs = this.cs;
    if (!cs.step()) return null;
    const ev = [];
    if (cs.sceneStarted) {
      this.knownChaos.clear();
      this.focus = null;
      this.counts.scenes++;
      ev.push({ t: "scene", scene: cs.scene, deep: cs.cur?.deep ?? false });
    }
    for (const e of cs.chaosEvents) this.chaosEvent(e, ev);
    for (const e of cs.dirEvents) this.directorEvent(e, ev);
    if (cs.sceneEnded) {
      if (cs.sceneEnded.died) {
        this.counts.deaths++;
        ev.push({ t: "death", deaths: cs.out.deaths, attempts: cs.out.deaths + 1 });
      }
      return ev; // сцены больше нет: мир следующей — на следующем тике
    }
    this.cards(ev);
    this.hud(ev);
    this.threat(ev);
    return ev;
  }

  chaosEvent(e, ev) {
    switch (e.t) {
      case "donation":
        this.counts.donations++;
        if (e.message && !e.message.startsWith("!")) {
          this.lastMessage.delete(e.viewer);
          this.lastMessage.set(e.viewer, e.message);
          if (this.lastMessage.size > 256) this.lastMessage.delete(this.lastMessage.keys().next().value);
        }
        ev.push({ t: "donation", donation: { id: e.id, viewer: e.viewer, amount: e.amount, currency: e.currency, title: donationTitle(e), message: e.message ?? "" } });
        return;
      case "chaos": {
        this.counts.chaos++;
        const order = { id: e.id, status: e.status, effect: e.effect, title: e.title, danger: e.danger, donor: e.donor, donors: e.donors, text: e.text ?? "", counterplay: e.counterplay ?? "", inSec: e.inSec ?? null, reason: e.reason ?? null, from: e.from ? (CATALOG[e.from]?.title ?? e.from) : null, target: e.target ?? null };
        ev.push({ t: "chaos", order });
        if (e.status === "done" && e.effect === "taunt") {
          // моб передаёт текст команды, иначе слова из доната зрителя, иначе говорит своё (реплика Системы A)
          const name = e.target && e.target !== "overlay" ? e.target : null;
          const text = e.args?.text || this.lastMessage.get(e.donor) || (name ? this.personaLine(name) : "") || "";
          this.counts.taunts++;
          ev.push({ t: "taunt", taunt: { name, text, donor: e.donor } });
        }
        return;
      }
      case "vote":
        this.counts.votes++;
        ev.push({ t: "vote", vote: { status: e.status, id: e.id, options: e.options, tally: e.tally, voters: e.voters, left: e.left, winner: e.winner ?? null } });
        return;
      case "pool":
        ev.push({ t: "pool", pool: { effect: e.effect, title: CATALOG[e.effect]?.title ?? e.effect, value: e.value, price: e.price ?? null, contributors: e.contributors ?? null, closed: e.status === "tribute" } });
        return;
      case "prices":
        ev.push({ t: "pools", pools: e.pools ?? {} });
        return;
      default:
        return;
    }
  }

  directorEvent(e, ev) {
    let text = null;
    switch (e.type) {
      case "cheese":
        text = `Директор распознал приём: ${TACTIC_TITLES[e.tactic] ?? e.tactic}`;
        break;
      case "counter_start":
        text = `${TACTIC_TITLES[e.tactic] ?? e.tactic} → ${COUNTER_TITLES[e.counter] ?? e.counter}`;
        break;
      case "counter_end":
        text = `${COUNTER_TITLES[e.counter] ?? e.counter}: ${OUTCOME_TITLES[e.outcome] ?? e.outcome}, награда ${e.reward}`;
        break;
      case "nemesis_return":
        text = `Немезида Директора вернулась (уровень ${e.level})`;
        break;
      case "promoted":
        text = "Моб, ранивший бота, стал немезидой";
        break;
      default:
        return;
    }
    this.counts.adapt++;
    ev.push({ t: "adapt", text });
  }

  /** Последняя реплика моба с этим именем на сцене (Система A, детерминированный фолбэк). */
  personaLine(name) {
    const s = this.cs.session;
    if (!s) return "";
    for (const m of s.world.mobs) {
      const key = m.alive ? s.personaKey(m.id) : null;
      const c = key ? s.engine.card(key) : null;
      if (c && c.name === name) return c.line || c.thought || "";
    }
    return "";
  }

  /** Карточка личности: новая немезида зрителя сразу, иначе раз в cardEveryTicks — обновление фокуса. */
  cards(ev) {
    const cs = this.cs;
    const s = cs.session;
    let fresh = null;
    for (const id of cs.host.chaosMobs.keys()) {
      if (this.knownChaos.has(id)) continue;
      this.knownChaos.add(id);
      fresh = id;
    }
    if (fresh != null) this.focus = fresh;
    else if (cs.tick % this.cardEveryTicks !== 0 && this.cardKey !== "") return;
    if (this.focus == null || !s.world.byId.get(this.focus)?.alive) this.focus = this.pickFocus();
    if (this.focus == null) return;
    const card = this.card(this.focus);
    if (!card) return;
    const key = `${card.entityId}|${card.name}|${card.emotion}|${card.thought}|${card.badge}`;
    if (key === this.cardKey) return;
    this.cardKey = key;
    this.counts.cards++;
    ev.push({ t: "card", card });
  }

  /** Фокус карточки: последняя живая немезида зрителя, иначе живая немезида Директора, иначе никого. */
  pickFocus() {
    const cs = this.cs;
    const world = cs.world;
    let best = null;
    for (const id of cs.host.chaosMobs.keys()) if (world.byId.get(id)?.alive) best = id;
    if (best != null) return best;
    for (const m of world.mobs) if (m.alive && cs.session.dir.nemesis.nemesisOf(m.id) != null) return m.id;
    return null;
  }

  card(mobId) {
    const cs = this.cs;
    const s = cs.session;
    const key = s.personaKey(mobId);
    const c = key ? s.engine.card(key) : null;
    if (!c) return null;
    const chaos = cs.host.chaosMobs.get(mobId);
    const nemId = s.dir.nemesis.nemesisOf(mobId);
    const rec = nemId != null ? s.dir.nemesis.record(nemId) : null;
    const badge = chaos ? `немезида от ${chaos.donor}` : nemId != null ? `немезида Директора, ур. ${rec?.level ?? 1}` : c.archetypeTitle;
    return {
      entityId: mobId,
      name: c.name,
      type: c.kind,
      badge,
      emotion: `${c.emotionTitle} • ${c.intentTitle}`,
      loves: c.likes.join(", "),
      hates: c.hates.join(", "),
      thought: c.line || c.thought || "…",
    };
  }

  hud(ev) {
    const cs = this.cs;
    const b = cs.world.bot;
    const m = cs.session.dir.menace;
    const curse = cs.host.curse ? (cs.host.curse.variant === "rotten_food" ? "гнилая еда" : null) : null;
    const hud = {
      hp: Math.max(0, Math.ceil(b.hp)),
      food: Math.max(0, Math.round(b.food)),
      menace: +m.menace.toFixed(2),
      phase: PHASE_TITLES[m.phase] ?? m.phase,
      deaths: cs.out.deaths,
      attempts: cs.out.deaths + 1,
      items: `стрелы ${b.arrows} • блоки ${b.blocks} • стейки ${b.steaks}${curse ? ` • ${curse}` : ""}`,
    };
    const key = `${hud.hp}|${hud.food}|${hud.menace}|${hud.phase}|${hud.deaths}|${hud.items}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    ev.push({ t: "hud", hud });
  }

  threat(ev) {
    const cs = this.cs;
    const w = cs.bridge.active();
    const b = cs.world.bot;
    const risk = Math.round(cs.risk * 100) / 100;
    const warden = w ? { pose: w.pose, activity: w.activity, anger: Math.round(w.anger), dist: Math.round(Math.hypot(w.x - b.x, w.z - b.z)), hunting: cs.bridge.hunting() } : null;
    const key = warden ? `${risk}|${warden.pose}|${warden.activity}|${warden.anger}|${warden.dist}|${warden.hunting}` : `${risk}`;
    if (key === this.threatKey) return;
    this.threatKey = key;
    ev.push({ t: "threat", threat: { risk, warden } });
  }

  /**
   * Сущности для снапшота радара: бот (id 0, тип −1), мобы (тип — индекс в SANDBOX_KINDS), Варден.
   * @param {object[]} [out] переиспользуемый массив
   */
  entities(out = []) {
    const cs = this.cs;
    const world = cs.world;
    if (!world) return out; // между сценами (тик смерти): радар держит последний кадр, новая сцена — со следующего тика
    out.length = 0;
    const b = world.bot;
    out.push({ id: 0, type: -1, x: b.x, y: b.y, z: b.z, yaw: b.facing, hp: b.hp, flags: 0 });
    const nem = cs.session.dir.nemesis;
    for (const m of world.mobs) {
      if (!m.alive) continue;
      const d = Math.hypot(m.x - b.x, m.z - b.z);
      const flags = (d < 3 ? FLAGS.near : 0) | (cs.host.chaosMobs.has(m.id) ? FLAGS.chaos : 0) | (nem.nemesisOf(m.id) != null ? FLAGS.nemesis : 0);
      out.push({ id: m.id, type: KIND_INDEX[m.kind], x: m.x, y: m.y, z: m.z, yaw: m.facing, hp: m.hp, flags });
    }
    const w = cs.bridge?.active();
    if (w) {
      const d = Math.hypot(w.x - b.x, w.z - b.z);
      out.push({ id: WARDEN_ID + cs.bridge.wardens, type: KIND_INDEX.warden, x: w.x, y: w.y - 1, z: w.z, yaw: 0, hp: w.health, flags: (d < 3 ? FLAGS.near : 0) | (cs.bridge.hunting() ? FLAGS.hunting : 0) });
    }
    return out;
  }
}
