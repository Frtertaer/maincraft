/**
 * Лента оверлея из живого моста (M9): сообщения Bridge Protocol v1 от плагина Paper — напрямую или через
 * show-сервис — переводятся в те же события оверлея, что даёт песочница (sandbox-feed.js), и в сущности для
 * радара. Чистый модуль без DOM и сети: работает в Node-тестах и в Web Worker оверлея (live-worker.js).
 *
 * Сообщения → события (поле t):
 * - bot.status → hud {hp, food, menace, phase, deaths, attempts, items};
 * - director.state → hud (угроза и фаза Директора);
 * - warden.state → threat {risk, warden};
 * - chaos.event → chaos {order}: executed — заказ исполнен, failed — исполнен с пометкой отказа (на сервере
 *   отказ окончательный, строка не должна висеть на доске), cancelled — заказ очереди донатов отменён без
 *   исполнения (CLEAN RUN, донаты выключены на сервере), ended — для длительных, без повторной строки;
 *   taunt с текстом — ещё и taunt {name, text, donor};
 * - persona.update → card {entityId, name, type, badge, emotion, loves, hates, thought};
 * - donation.event → donation {id, viewer, amount, currency, title, message, pending} — каждый донат ровно раз;
 *   pending — текст доната ещё на проверке (задержка для озвучки, модератор): он придёт отдельно, если выйдет;
 * - donation.text → donation_text {id: "text:<id доната>", of, viewer, amount, currency, message, by} — текст
 *   доната вышел в эфир после модерации (M15), каждый ровно раз; пустой текст не показывается;
 * - mode.state и welcome.mode → mode {mode};
 * - welcome.labels → labels {ai} — пометки площадки (Kick: реплики мобов пишет нейросеть — значок «ИИ»).
 *
 * Радар: стример (entityId из bot.status) получает id 0 — центр радара в overlay-renderer; остальные сущности —
 * свой id. Тип — индекс в LIVE_KINDS, неизвестные виды — «other».
 */
import { CATALOG, ARCHETYPE_TITLES, CURSE_TITLES } from "../../chaos-director/src/catalog.js";
import { PHASE_TITLES } from "../../ai-director/src/menace.js";

/** Виды для радара (индекс — тип в снапшоте). */
export const LIVE_KINDS = Object.freeze([
  "player",
  "zombie",
  "husk",
  "drowned",
  "zombie_villager",
  "skeleton",
  "stray",
  "bogged",
  "spider",
  "cave_spider",
  "creeper",
  "enderman",
  "witch",
  "pillager",
  "vindicator",
  "evoker",
  "ravager",
  "phantom",
  "slime",
  "silverfish",
  "breeze",
  "blaze",
  "warden",
  "other",
]);
const KIND_INDEX = Object.freeze(Object.fromEntries(LIVE_KINDS.map((k, i) => [k, i])));
const OTHER = KIND_INDEX.other;

/** Флаги сущности: те же биты, что у плагина (CHAOS 2, NEMESIS 4, HUNTING 8) и у песочницы (near 1). */
export const LIVE_FLAGS = Object.freeze({ near: 1, chaos: 2, nemesis: 4, hunting: 8, director: 16 });

const MAX_TEXT = 140;
/** Текст доната после модерации: до 200 знаков (SHOW_MODERATION_MAX_LEN), карточка переносит его в 3 строки. */
const MAX_DONATION_TEXT = 200;

/** Причины отмены заказа очередью донатов (show-сервис) — подписи на доске. */
const CANCEL_TITLES = Object.freeze({ clean_mode: "CLEAN RUN", donations_off: "донаты выключены на сервере", gameplay_off: "только оверлей", unknown_effect: "нет такого воздействия", unsupported: "не поддерживается" });

function str(v, max = 60) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Список или строка → «а, б, в» (не длиннее 60 знаков). */
function listText(v) {
  if (Array.isArray(v)) return str(v.filter((x) => typeof x === "string").join(", "), 60) ?? "";
  return str(v, 60) ?? "";
}

/** Короткая подпись детали воздействия: вариант проклятия, характер мутации, вид немезиды, текст насмешки. */
function detail(effect, d) {
  const p = isObj(d.params) ? d.params : {};
  switch (effect) {
    case "inventory_curse":
      return CURSE_TITLES[d.variant ?? p.variant] ?? str(d.variant ?? p.variant, 40) ?? "";
    case "boss_mutation":
      return ARCHETYPE_TITLES[d.archetype ?? p.archetype] ?? str(d.archetype ?? p.archetype, 40) ?? "";
    case "taunt":
      return str(d.text ?? p.text, MAX_TEXT) ?? "";
    default:
      return "";
  }
}

function targetOf(d) {
  if (isObj(d.target)) return str(d.target.name, 60) ?? str(d.target.type, 30);
  return str(d.target, 60);
}

export class BridgeFeed {
  constructor() {
    this.streamerId = null;
    this.entitiesById = new Map();
    this.hud = { hp: null, food: null, armor: 0, totems: 0, menace: 0, phase: null, deaths: 0, attempts: 1, items: "" };
    this.threatRisk = null;
    this.mode = null;
    this.tick = 0;
    this.donations = new Set(); // id донатов, уже показанных (донат ровно раз даже при повторной доставке)
    this.texts = new Set(); // id донатов, чей текст уже показан (свой набор: текст приходит позже карточки)
    this.orders = new Set(); // id заказов, которые уже закрыты (повторы и ended не дают второй строки)
    this.labels = null;
    this.counts = { messages: 0, donation: 0, text: 0, chaos: 0, taunt: 0, card: 0, hud: 0, threat: 0, mode: 0, labels: 0, unknown: 0 };
  }

  /**
   * Сообщение моста (уже разобранное, без batch) → события оверлея.
   * Мир (world.*) сюда не приходит: его ведёт WorldState клиента, сущности берутся через entities().
   * @param {{t: string, d: object, tick?: number}} msg
   * @returns {object[]}
   */
  apply(msg) {
    this.counts.messages++;
    if (typeof msg.tick === "number" && msg.tick > this.tick) this.tick = msg.tick;
    const d = isObj(msg.d) ? msg.d : {};
    const out = [];
    switch (msg.t) {
      case "welcome":
        if (d.mode === "clean" || d.mode === "show") out.push(this.modeEvent(d.mode));
        // пометки площадки приходят в каждом welcome (и после переподключения): нет поля — пометок нет
        this.labels = { ai: isObj(d.labels) && d.labels.ai === true };
        this.counts.labels++;
        out.push({ t: "labels", labels: { ...this.labels } });
        break;
      case "mode.state":
        if (d.mode === "clean" || d.mode === "show") out.push(this.modeEvent(d.mode));
        break;
      case "bot.status": {
        if (typeof d.entityId === "number") this.streamerId = d.entityId;
        const curses = Array.isArray(d.curses) ? d.curses.map((c) => CURSE_TITLES[String(c)] ?? String(c)) : [];
        const inv = Array.isArray(d.inventory)
          ? d.inventory
              .filter(isObj)
              .slice(0, 4)
              .map((it) => `${str(it.name, 30) ?? "?"} ×${num(it.count) ?? 0}`)
          : [];
        this.hud = {
          ...this.hud,
          hp: num(d.health) ?? this.hud.hp,
          food: num(d.food) ?? this.hud.food,
          armor: num(d.armor) ?? this.hud.armor,
          items: [...inv, ...curses].join(" • "),
        };
        out.push(this.hudEvent());
        break;
      }
      case "director.state": {
        const menace = num(d.menace);
        if (menace === null) break;
        this.hud = { ...this.hud, menace, phase: PHASE_TITLES[d.phase] ?? str(d.phase, 20) };
        if (num(d.risk) !== null) this.threatRisk = d.risk;
        out.push(this.hudEvent());
        break;
      }
      case "warden.state": {
        this.counts.threat++;
        const warden = d.present === false ? null : { pose: str(d.pose, 20) ?? "", activity: str(d.angerLevel, 20), anger: num(d.anger) ?? 0, dist: num(d.dist), hunting: d.hunting === true };
        out.push({ t: "threat", threat: { risk: this.threatRisk, warden } });
        break;
      }
      case "chaos.event":
        this.chaos(d, msg.tick ?? this.tick, out);
        break;
      case "persona.update": {
        const name = str(d.name, 40);
        if (typeof d.entityId !== "number" || !name) break;
        this.counts.card++;
        out.push({
          t: "card",
          card: {
            entityId: d.entityId,
            name,
            type: str(d.type, 30) ?? "mob",
            badge: str(d.badge, 30) ?? (d.nemesis ? "немезида" : ""),
            emotion: str(d.emotion, 30) ?? "",
            // протокол (CLOUD_ARCHITECTURE §5.3): likes и hates — списки; строки тоже принимаются
            loves: listText(d.likes ?? d.loves),
            hates: listText(d.hates),
            thought: str(d.thought ?? d.line, MAX_TEXT) ?? "",
          },
        });
        break;
      }
      case "donation.event": {
        const id = str(d.id, 80);
        if (!id || this.donations.has(id)) break;
        this.donations.add(id);
        if (this.donations.size > 4096) this.donations.delete(this.donations.values().next().value);
        this.counts.donation++;
        const amount = num(d.amount) ?? 0;
        out.push({
          t: "donation",
          donation: {
            id,
            viewer: str(d.viewer, 40) ?? "зритель",
            amount,
            currency: str(d.currency, 8) ?? "RUB",
            title: str(d.title, 60) ?? (d.effect && CATALOG[d.effect] ? CATALOG[d.effect].title : "Донат"),
            message: str(d.message, MAX_TEXT) ?? "",
            pending: d.textState === "pending",
          },
        });
        break;
      }
      case "donation.text": {
        const of = str(d.id, 80);
        const message = str(d.message, MAX_DONATION_TEXT);
        if (!of || !message || this.texts.has(of)) break;
        this.texts.add(of);
        if (this.texts.size > 4096) this.texts.delete(this.texts.values().next().value);
        this.counts.text++;
        out.push({
          t: "donation_text",
          text: {
            id: `text:${of}`,
            of,
            viewer: str(d.viewer, 40) ?? "зритель",
            amount: num(d.amount),
            currency: str(d.currency, 8) ?? "RUB",
            message,
            by: d.by === "moderator" ? "moderator" : "auto",
          },
        });
        break;
      }
      default:
        if (msg.t !== "telemetry.server" && msg.t !== "pong" && msg.t !== "control.ack" && msg.t !== "error") this.counts.unknown++;
        break;
    }
    return out;
  }

  chaos(d, tick, out) {
    const effect = str(d.effect, 40) ?? "";
    const status = str(d.status, 20) ?? "";
    const id = str(d.id, 80) ?? `${effect}:${status}:${tick}`;
    if (status === "ended" || this.orders.has(id)) return; // длительное кончилось: строка уже закрыта при executed
    const spec = CATALOG[effect];
    const base = {
      id,
      effect,
      title: spec?.title ?? effect,
      danger: spec?.danger ?? null,
      donor: str(d.viewer, 40),
      donors: 1,
      counterplay: spec?.beats?.counterplay ?? "",
      target: targetOf(d),
      reason: str(d.reason, 40),
      inSec: null,
      from: null,
    };
    if (status === "executed") {
      this.closeOrder(id);
      this.counts.chaos++;
      out.push({ t: "chaos", order: { ...base, status: "done", text: detail(effect, d) } });
      if (effect === "taunt") {
        const text = detail(effect, d);
        if (text) {
          this.counts.taunt++;
          out.push({ t: "taunt", taunt: { name: base.target ?? "моб", text, donor: base.donor } });
        }
      }
    } else if (status === "failed") {
      // на сервере отказ окончательный: строка закрывается с пометкой, а не висит «в очереди»
      this.closeOrder(id);
      this.counts.chaos++;
      out.push({ t: "chaos", order: { ...base, status: "done", text: `не вышло: ${base.reason ?? "отказ"}`, counterplay: "" } });
    } else if (status === "cancelled") {
      // очередь донатов отменила заказ без исполнения: строка закрывается, в игре ничего не было
      this.closeOrder(id);
      this.counts.chaos++;
      out.push({ t: "chaos", order: { ...base, status: "done", text: `отменено: ${CANCEL_TITLES[base.reason] ?? base.reason ?? "без причины"}`, counterplay: "" } });
    } else if (status) {
      // промежуточные статусы (очередь донатов show-сервиса): queued, telegraph, deferred…
      out.push({ t: "chaos", order: { ...base, status, text: detail(effect, d) } });
    }
  }

  closeOrder(id) {
    this.orders.add(id);
    if (this.orders.size > 4096) this.orders.delete(this.orders.values().next().value);
  }

  modeEvent(mode) {
    this.mode = mode;
    this.counts.mode++;
    return { t: "mode", mode };
  }

  hudEvent() {
    this.counts.hud++;
    return { t: "hud", hud: { ...this.hud } };
  }

  /**
   * Сущности мира для снапшота радара: стример — id 0, вид — индекс в LIVE_KINDS.
   * @param {Iterable<object>} world сущности WorldState клиента моста ({id, type, x, y, z, yaw, hp, maxHp, flags})
   * @param {object[]} [out] переиспользуемый массив
   */
  entities(world, out = []) {
    let n = 0;
    for (const e of world) {
      let o = out[n];
      if (!o) o = out[n] = { id: 0, type: 0, x: 0, y: 0, z: 0, yaw: 0, hp: 0, flags: 0 };
      const streamer = e.id === this.streamerId;
      // настоящий id 0 у моба не должен попасть в центр радара: сдвигаем его за пределы id сущностей Minecraft
      o.id = streamer ? 0 : e.id === 0 ? 0x7fffff : e.id;
      o.type = streamer ? KIND_INDEX.player : (KIND_INDEX[e.type] ?? OTHER);
      o.x = e.x;
      o.y = e.y;
      o.z = e.z;
      o.yaw = e.yaw ?? 0;
      o.hp = e.hp ?? 0;
      o.flags = e.flags ?? 0;
      n++;
    }
    out.length = n;
    return out;
  }
}
