/**
 * Действия фильтра, ядро категорий и профили платформ (M15, шаг 4 конвейера). Система B, без состояния.
 *
 * Действие — {action, notify, noEvent, blockDonor}:
 *   allow — текст показывается и озвучивается;
 *   mask — плохие места заменяются звёздочками, остальное идёт;
 *   hold — текст ждёт модератора (не дождался — в эфир не идёт);
 *   drop_text — текст не показывается и не озвучивается, донат, имя и воздействие остаются;
 *   notify — уведомление модератору; noEvent — воздействие в игре не запускается; blockDonor — донатер в стоп-лист.
 * banned — стоп-слова владельца (SHOW_DONATIONS_BANWORDS): чего нет в словарях, но нельзя в эфир у этого канала.
 * Строгость: allow < mask < hold < drop_text, флаги складываются. Профиль платформы, мультистрим и переопределения
 * владельца только ужесточают ядро: итог по каждой категории — самое строгое из всех источников.
 */
import { CATEGORIES } from "./rules.js";

export const ACTIONS = Object.freeze(["allow", "mask", "hold", "drop_text"]);
export const RANK = Object.freeze({ allow: 0, mask: 1, hold: 2, drop_text: 3 });
export const PLATFORMS = Object.freeze(["twitch", "youtube", "kick", "vk"]);

/**
 * «drop_text», «drop_text_notify», «drop_text_no_event», «block_donor», «mask», «hold», «allow» и сочетания через
 * «+» («drop_text+notify+no_event»). null — строка не разобрана.
 */
export function parseAction(s) {
  const out = { action: "allow", notify: false, noEvent: false, blockDonor: false };
  const parts = String(s ?? "")
    .trim()
    .toLowerCase()
    .split("+")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  for (const p of parts) {
    switch (p) {
      case "allow":
      case "mask":
      case "hold":
      case "drop_text":
        if (RANK[p] > RANK[out.action]) out.action = p;
        break;
      case "drop_text_notify":
        out.action = "drop_text";
        out.notify = true;
        break;
      case "drop_text_no_event":
        out.action = "drop_text";
        out.noEvent = true;
        break;
      case "block_donor":
        out.action = "drop_text";
        out.blockDonor = true;
        break;
      case "notify":
        out.notify = true;
        break;
      case "no_event":
        out.noEvent = true;
        break;
      default:
        return null;
    }
  }
  return out;
}

/** Самое строгое из двух. repeatBlock — меньшее (раньше в стоп-лист). */
export function stricter(a, b) {
  if (!a) return { ...b };
  if (!b) return { ...a };
  const rb = [a.repeatBlock, b.repeatBlock].filter((x) => Number.isInteger(x) && x > 0);
  return {
    action: RANK[b.action] > RANK[a.action] ? b.action : a.action,
    notify: !!(a.notify || b.notify),
    noEvent: !!(a.noEvent || b.noEvent),
    blockDonor: !!(a.blockDonor || b.blockDonor),
    ...(rb.length ? { repeatBlock: Math.min(...rb) } : {}),
  };
}

const A = (s, extra = {}) => Object.freeze({ ...parseAction(s), ...extra });

/** Ядро для всех платформ — таблица из спецификации владельца. */
export const CORE = Object.freeze({
  hate: A("drop_text", { repeatBlock: 2 }),
  harassment: A("drop_text"),
  sexual: A("drop_text"),
  self_harm: A("drop_text_notify"),
  violence_threat: A("drop_text_notify"),
  pii: A("drop_text"),
  links: A("mask"),
  gambling: A("drop_text"),
  scam_spam: A("drop_text"),
  other_platforms: A("mask"),
  real_world_dare: A("drop_text_no_event"),
  impersonation: A("hold"),
  profanity: A("mask"),
  vpn_ads: A("allow"),
  banned: A("drop_text"),
});

/**
 * Профили: что добавить к ядру. labels.ai — пометка «ИИ» на оверлее (Kick требует помечать реалистичный
 * ИИ-контент). Kick мягче к лицензированным спонсорам-казино, но ослабить ядро профиль не может: gambling на Kick
 * остаётся drop_text, своего спонсора владелец показывает сам, не через тексты донатов.
 */
export const PROFILES = Object.freeze({
  twitch: Object.freeze({
    title: "Twitch",
    actions: Object.freeze({ other_platforms: A("drop_text"), real_world_dare: A("drop_text_no_event+notify"), gambling: A("drop_text", { repeatBlock: 2 }) }),
    labels: Object.freeze({}),
  }),
  youtube: Object.freeze({
    title: "YouTube",
    actions: Object.freeze({ links: A("drop_text"), gambling: A("drop_text", { repeatBlock: 2 }), scam_spam: A("drop_text", { repeatBlock: 2 }) }),
    labels: Object.freeze({}),
  }),
  kick: Object.freeze({
    title: "Kick",
    actions: Object.freeze({}),
    labels: Object.freeze({ ai: true }),
  }),
  vk: Object.freeze({
    title: "VK Видео",
    actions: Object.freeze({ vpn_ads: A("drop_text"), gambling: A("drop_text", { repeatBlock: 2 }) }),
    labels: Object.freeze({}),
  }),
});

/**
 * «links=drop_text,profanity=drop_text+notify» → {links: …, profanity: …}. Ошибка — исключение с понятным текстом.
 */
export function parseOverrides(raw) {
  const out = {};
  if (raw == null || raw === "") return out;
  for (const part of String(raw).split(",")) {
    if (!part.trim()) continue;
    const m = /^\s*([a-z_]+)\s*=\s*([a-z_+]+)\s*$/.exec(part);
    if (!m || !CATEGORIES.includes(m[1])) throw new RangeError(`неизвестная категория в «${part.trim()}»`);
    const a = parseAction(m[2]);
    if (!a) throw new RangeError(`неизвестное действие в «${part.trim()}»`);
    out[m[1]] = a;
  }
  return out;
}

/**
 * Действующая таблица: ядро (с учётом метки 18+) → профили включённых площадок → переопределения владельца;
 * везде — только ужесточение.
 * @param {object} [o]
 * @param {string[]} [o.platforms] twitch, youtube, kick, vk (несколько — мультистрим)
 * @param {boolean} [o.adult] канал с меткой 18+: мат без оскорблений разрешён
 * @param {Record<string, object>} [o.overrides] parseOverrides()
 * @param {number} [o.minConfidence] порог уверенности 0.5…0.99
 */
export function effectivePolicy({ platforms = [], adult = false, overrides = {}, minConfidence = 0.7 } = {}) {
  const list = [...new Set(platforms)];
  for (const p of list) if (!PROFILES[p]) throw new RangeError(`неизвестная площадка ${p}: можно ${PLATFORMS.join(", ")}`);
  if (!(minConfidence >= 0.5 && minConfidence <= 0.99)) throw new RangeError("порог уверенности — от 0.5 до 0.99");
  const table = {};
  for (const cat of CATEGORIES) {
    let spec = { ...CORE[cat] };
    if (cat === "profanity" && adult) spec = { ...spec, action: "allow" };
    for (const p of list) if (PROFILES[p].actions[cat]) spec = stricter(spec, PROFILES[p].actions[cat]);
    if (overrides[cat]) spec = stricter(spec, overrides[cat]);
    table[cat] = Object.freeze(spec);
  }
  const labels = {};
  for (const p of list) Object.assign(labels, PROFILES[p].labels);
  return Object.freeze({ platforms: Object.freeze(list), adult: !!adult, minConfidence, table: Object.freeze(table), labels: Object.freeze(labels) });
}

/**
 * Решение по попаданиям: жёсткие (conf ≥ порога) дают действие сразу, мягкие — повод спросить классификатор или
 * модератора (если жёсткие уже не убрали текст).
 * @param {object[]} hits scan().hits
 * @param {ReturnType<typeof effectivePolicy>} policy
 * @returns {{action: string, notify: boolean, noEvent: boolean, blockDonor: boolean, categories: string[],
 *   hard: object[], soft: object[], review: boolean, masks: number[][], strikes: string[]}}
 */
export function decide(hits, policy) {
  const hard = [];
  const soft = [];
  for (const h of hits) (h.conf >= policy.minConfidence ? hard : soft).push(h);
  let spec = { action: "allow", notify: false, noEvent: false, blockDonor: false };
  const cats = new Set();
  for (const h of hard) {
    const s = policy.table[h.cat];
    if (s.action === "allow" && !s.notify && !s.noEvent && !s.blockDonor) continue; // категория разрешена (VPN вне VK, мат на 18+)
    spec = stricter(spec, s);
    cats.add(h.cat);
  }
  // маска нужна, только если итог — mask: участки категорий с действием mask (мат, ссылки)
  const masks = [];
  if (spec.action === "mask") {
    for (const h of hard) if (policy.table[h.cat].action === "mask" && h.span) masks.push(h.span);
  }
  const review = soft.some((h) => policy.table[h.cat].action !== "allow") && RANK[spec.action] < RANK.drop_text;
  const strikes = [...cats].filter((c) => policy.table[c].action === "drop_text");
  return { ...spec, categories: [...cats], hard, soft, review, masks, strikes };
}
