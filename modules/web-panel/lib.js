/**
 * Веб-панель Maincraft: чистые функции без DOM (их проверяет test/lib.test.mjs в Node).
 * Работает с REST API v1 show-сервиса (Rust и Node отвечают одинаково, docs/WEB_API.md).
 */

/** Роли токенов сервиса. */
export const ROLES = ["overlay", "tool", "app", "operator"];

export const ROLE_TITLES = {
  overlay: "оверлей (только чтение)",
  tool: "мониторинг (только чтение)",
  app: "управление (app)",
  operator: "владелец (operator)",
};

function b64urlDecode(s) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Что написано в токене (подпись не проверяется: это делает сервис). Для подсказок в интерфейсе, когда у сервиса
 * нет /whoami (Node-версия). Долгий ключ оверлея `ovk_…` — всегда роль overlay.
 * @returns {{role: string, exp: number|null, sub: string|null, key: boolean} | null}
 */
export function decodeToken(token) {
  if (typeof token !== "string") return null;
  const t = token.trim();
  if (t.startsWith("ovk_")) return { role: "overlay", exp: null, sub: null, key: true };
  const parts = t.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const c = JSON.parse(b64urlDecode(parts[0]));
    if (!c || !ROLES.includes(c.role) || !Number.isInteger(c.exp)) return null;
    return { role: c.role, exp: c.exp, sub: typeof c.sub === "string" ? c.sub : null, key: false };
  } catch {
    return null;
  }
}

/** Права по роли, если сервис не умеет /whoami (Node): воздействия — app и operator, режим — только operator; ключи оверлея — нет. */
export function capsForRole(role) {
  const control = role === "app" || role === "operator";
  return { mode: role === "operator", chaos: control, overlayKeys: false, overlayKeysManage: false };
}

/**
 * Адрес сервиса из поля входа: пусто — тот же сайт, что панель. Только http(s), без логина в адресе,
 * без пути (API всегда /api/v1 от корня).
 * @returns {{ok: true, base: string} | {ok: false, error: string}}
 */
export function normalizeBase(input) {
  const s = String(input ?? "").trim();
  if (!s) return { ok: true, base: "" };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: "адрес сервиса: например https://show.example.com" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "адрес сервиса: только http:// или https://" };
  if (u.username || u.password) return { ok: false, error: "адрес сервиса без логина и пароля" };
  return { ok: true, base: u.origin };
}

/** Тексты причин отказа сервиса и плагина (коды — docs/WEB_API.md, раздел «Коды ответа»). */
export const REASONS = {
  no_token: "нет токена",
  malformed: "токен испорчен",
  too_long: "токен слишком длинный",
  bad_signature: "токен не подходит к этому сервису",
  expired: "срок токена истёк",
  bad_role: "у токена неизвестная роль",
  forbidden: "этому токену это не разрешено",
  clean_mode: "сервер в CLEAN RUN: воздействия выключены",
  rate_limited: "слишком часто, повторите через секунду",
  upstream_down: "нет связи с плагином Paper",
  timeout: "плагин не ответил за 5 с",
  bad_mode: "неизвестный режим",
  bad_request: "неполный запрос",
  bad_json: "тело запроса не JSON",
  too_big: "запрос больше 16 КБ",
  service_error: "ошибка сервиса",
  not_found: "сервис этого не умеет",
  offline: "стримера нет на сервере",
  unknown_effect: "плагин не знает такое воздействие",
  capacity: "мобов уже слишком много",
  no_spot: "не нашлось места для моба",
  peaceful: "на сервере мирная сложность",
  no_warden: "Вардена нет",
  warden_far: "Варден слишком далеко",
  warden_busy: "Варден занят",
  unknown_variant: "неизвестный вариант",
  no_boss: "нет босса",
  unknown_archetype: "неизвестный характер",
  donations_off: "донаты выключены в плагине",
  keys_off: "долгие ключи оверлея не включены (SHOW_OVERLAY_KEYS_FILE)",
  keys_readonly: "сервис не выдаёт ключи сам (SHOW_OVERLAY_KEYS_MANAGE=0)",
  bad_name: "имя ключа: латинские буквы, цифры, - и _, до 64 знаков",
  name_taken: "ключ с таким именем уже есть",
  unknown_key: "такого ключа нет",
  keys_io: "сервис не смог записать файл ключей",
  network: "сервис не отвечает",
  director_off: "Директор в сервисе выключен (SHOW_DIRECTOR=0)",
  director_paused: "Директор на паузе",
  unknown_field: "сервис не меняет эту настройку",
  bad_value: "значение вне допустимых пределов",
};

export function reasonText(reason) {
  if (!reason) return "отказ без причины";
  return REASONS[reason] ?? `отказ: ${reason}`;
}

export const MODE_LABEL = { clean: "CLEAN RUN", show: "SHOW MODE" };

export function modeLabel(mode) {
  return MODE_LABEL[mode] ?? "неизвестно";
}

export const UPSTREAM_TITLES = {
  idle: "не запущена",
  connecting: "подключается",
  open: "на связи",
  reconnecting: "переподключается",
  unauthorized: "плагин не принял токен моста",
  protocol_error: "ошибка протокола",
  stopped: "остановлена",
};

/** 3725 → «1 ч 2 мин»; меньше минуты — секунды. */
export function fmtDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "—";
  const s = Math.floor(sec);
  if (s < 60) return `${s} с`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} д ${h} ч`;
  if (h) return `${h} ч ${m} мин`;
  return `${m} мин`;
}

/** Время события по местному часу браузера: «14:03:21», для другого дня — с датой. */
export function fmtTime(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const n = new Date(now);
  const pad = (x) => String(x).padStart(2, "0");
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (d.toDateString() === n.toDateString()) return hms;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${hms}`;
}

export function fmtMoney(amount, currency = "RUB") {
  if (!Number.isFinite(amount)) return "—";
  const cur = typeof currency === "string" && currency ? currency.toUpperCase() : "RUB";
  const sign = cur === "RUB" ? "₽" : cur;
  const n = Math.round(amount * 100) / 100;
  return `${n.toLocaleString("ru-RU")} ${sign}`;
}

export function fmtNum(x, digits = 1) {
  if (!Number.isFinite(x)) return "—";
  return (Math.round(x * 10 ** digits) / 10 ** digits).toLocaleString("ru-RU");
}

const CHAOS_STATUS = {
  executed: "исполнено",
  failed: "не вышло",
  ended: "закончилось",
  queued: "в очереди",
  deferred: "ждёт",
  telegraph: "предупреждение",
  hold: "держится",
  executing: "отправлено плагину",
  retry: "повтор",
  downgraded: "смягчено",
  cancelled: "отменено",
};

const DONATION_STATUS = {
  queued: "в очереди",
  pooled: "в копилке",
  tribute: "благодарность",
  overlay_only: "только оверлей",
};

export const EFFECT_TITLES = {
  taunt: "Насмешка",
  nemesis: "Немезида",
  menace_surge: "Волна угрозы",
  warden_lure: "Приманка Вардена",
  inventory_curse: "Проклятие инвентаря",
  boss_mutation: "Мутация босса",
};

const LINK_TITLES = { ...UPSTREAM_TITLES };

/** Типы ленты и их названия (фильтры панели). */
export const EVENT_KINDS = {
  "donation.event": "донаты",
  "chaos.event": "воздействия",
  "mode.state": "режим",
  "service.link": "связь",
  "persona.update": "мобы",
  "director.settings": "Директор",
};

/**
 * Строка ленты для события /api/v1/events. Текст зрителей (ники, сообщения) возвращается как есть:
 * панель вставляет его только через textContent.
 * @returns {{kind: string, title: string, detail: string, tone: "ok"|"bad"|"info"}}
 */
export function eventSummary(e) {
  const d = e && typeof e.d === "object" && e.d !== null ? e.d : {};
  switch (e?.t) {
    case "mode.state":
      return { kind: e.t, title: `Режим: ${modeLabel(d.mode)}`, detail: d.source ? `источник: ${d.source}` : "", tone: d.mode === "show" ? "bad" : "ok" };
    case "service.link": {
      const title = `Связь с плагином: ${LINK_TITLES[d.state] ?? d.state ?? "?"}`;
      return { kind: e.t, title, detail: d.code ? `код ${d.code}` : "", tone: d.state === "open" ? "ok" : "bad" };
    }
    case "chaos.event": {
      const eff = EFFECT_TITLES[d.effect] ?? d.effect ?? "воздействие";
      const st = CHAOS_STATUS[d.status] ?? d.status ?? "";
      const who = d.viewer || d.donor || (d.source && d.source !== "donation" ? d.source : "");
      const parts = [who, d.reason ? reasonText(d.reason) : "", d.text ? `«${d.text}»` : ""].filter(Boolean);
      const tone = d.status === "failed" || d.status === "cancelled" ? "bad" : "info";
      return { kind: e.t, title: `${eff}: ${st}`, detail: parts.join(" · "), tone };
    }
    case "donation.event": {
      const st = DONATION_STATUS[d.status] ?? d.status ?? "";
      const parts = [d.title || "", st, d.reason ? reasonText(d.reason) : "", d.message ? `«${d.message}»` : ""].filter(Boolean);
      return { kind: e.t, title: `Донат ${fmtMoney(Number(d.amount), d.currency)} от ${d.viewer || "Аноним"}`, detail: parts.join(" · "), tone: "ok" };
    }
    case "director.settings": {
      const ch = Array.isArray(d.changed) ? d.changed.map((k) => DIRECTOR_FIELDS[k]?.short ?? k).join(", ") : "";
      return { kind: e.t, title: d.paused === true && d.changed?.includes("paused") ? "Директор: пауза" : "Директор: новые настройки", detail: [d.by ? `оператор ${d.by}` : "", ch].filter(Boolean).join(" · "), tone: "info" };
    }
    case "director.restart":
      return { kind: e.t, title: "Директор: перезапуск помощника", detail: d.by ? `оператор ${d.by}` : "", tone: "info" };
    case "persona.update": {
      const name = d.name || d.type || "моб";
      return { kind: e.t, title: `${name}${d.emotionTitle ? `: ${d.emotionTitle}` : ""}`, detail: d.line ? `«${d.line}»` : d.thought || "", tone: "info" };
    }
    default:
      return { kind: String(e?.t ?? "?"), title: String(e?.t ?? "событие"), detail: "", tone: "info" };
  }
}

/** Донаты из ленты событий, новые сверху. */
export function donationRows(events) {
  const out = [];
  for (const e of events) {
    if (e?.t !== "donation.event" || !e.d) continue;
    const d = e.d;
    out.push({
      id: String(d.id ?? e.id),
      at: e.at,
      viewer: String(d.viewer || "Аноним"),
      amount: Number(d.amount),
      currency: d.currency || "RUB",
      value: Number(d.value),
      title: d.title ? String(d.title) : "",
      status: DONATION_STATUS[d.status] ?? String(d.status ?? ""),
      reason: d.reason ? reasonText(d.reason) : "",
      message: typeof d.message === "string" ? d.message : "",
      source: d.source ? String(d.source) : "",
    });
  }
  return out.reverse();
}

/** Поля формы воздействия: какие параметры у какого эффекта (docs/WEB_API.md, POST /chaos). */
export const EFFECT_FIELDS = {
  taunt: ["text"],
  nemesis: ["kind", "donor"],
  menace_surge: ["amount"],
  warden_lure: [],
  inventory_curse: ["variant"],
  boss_mutation: ["archetype", "duration"],
};

/**
 * Тело POST /api/v1/chaos из формы панели.
 * @returns {{ok: true, body: object} | {ok: false, error: string}}
 */
export function buildChaosBody(effect, f = {}) {
  if (!Object.hasOwn(EFFECT_FIELDS, effect)) return { ok: false, error: "выберите воздействие" };
  const params = {};
  const body = { effect, source: "site", params };
  const str = (v) => String(v ?? "").trim();
  switch (effect) {
    case "taunt":
      if (!str(f.text)) return { ok: false, error: "нужен текст насмешки" };
      if (str(f.text).length > 120) return { ok: false, error: "насмешка до 120 знаков" };
      params.text = str(f.text);
      break;
    case "nemesis":
      params.kind = str(f.kind) || "zombie";
      if (str(f.donor)) params.donor = str(f.donor).slice(0, 32);
      break;
    case "menace_surge": {
      const a = Number(str(f.amount) || "300");
      if (!Number.isFinite(a) || a < 0) return { ok: false, error: "сумма — число от 0" };
      body.amount = a;
      break;
    }
    case "inventory_curse":
      params.variant = str(f.variant) || "rotten_food";
      break;
    case "boss_mutation": {
      params.archetype = str(f.archetype) || "berserker";
      const dur = Number(str(f.duration) || "30");
      if (!Number.isInteger(dur) || dur < 1 || dur > 600) return { ok: false, error: "длительность — целое от 1 до 600 с" };
      params.duration = dur;
      break;
    }
    default:
      break;
  }
  return { ok: true, body };
}

/** Адрес оверлея для OBS по ответу POST /overlay-keys: путь сервиса + база панели или текущего сайта. */
export function overlayUrl(base, origin, path) {
  const root = base || origin;
  return new URL(path, root.endsWith("/") ? root : root + "/").toString();
}

/** Ник и подписи зрителей — без управляющих символов и не длиннее limit. */
export function clip(s, limit = 200) {
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");
  return t.length > limit ? t.slice(0, limit - 1) + "…" : t;
}

// ------------------------------------------------------------------ ИИ-Директор

/** Настройки Директора, которые оператор меняет из панели (POST /api/v1/director/settings). Пределы — как в сервисе. */
export const DIRECTOR_FIELDS = {
  paused: { title: "Пауза", short: "пауза", type: "bool" },
  labels: { title: "Подписи над мобами", short: "подписи", type: "bool", hint: "видны в игре и в OBS" },
  maxAlive: { title: "Мобов одновременно", short: "мобов", type: "int", min: 1, max: 64 },
  stressMobs: { title: "Стресс-отряд", short: "стресс", type: "int", min: 0, max: 64, hint: "мобы вне бюджета угрозы; 0 — нет" },
  llmDeadlineMs: { title: "Ждать реплику модели, мс", short: "ждать реплику", type: "int", min: 100, max: 60_000 },
  llmTimeoutMs: { title: "Таймаут запроса к модели, мс", short: "таймаут модели", type: "int", min: 200, max: 60_000 },
};

export const PROCESS_TITLES = { running: "работает", starting: "запускается", restarting: "перезапускается" };

/**
 * Ответ GET /api/v1/director или, если сервис его не знает (Node, старый Rust), state.directorHost из /state.
 * @returns {{enabled: boolean, full: boolean, d: object|null}}
 */
export function directorInfo(director, state) {
  if (director && director.ok && typeof director.enabled === "boolean") return { enabled: director.enabled, full: true, d: director };
  const h = state?.directorHost;
  if (h && typeof h === "object") return { enabled: h.enabled !== false, full: false, d: h };
  return { enabled: false, full: false, d: null };
}

/** Строки «ключ — значение» для блока Директора. Только числа и подписи сервиса: ни ключа, ни адреса модели тут нет. */
export function directorRows(d) {
  if (!d) return [];
  const rows = [];
  const p = d.process ?? {};
  const scene = d.paused ? ["на паузе", "warn"] : d.active ? ["идёт (SHOW MODE)", "good"] : ["ждёт SHOW MODE и стримера", ""];
  rows.push(["Сцена", scene[0], scene[1]]);
  const st = PROCESS_TITLES[p.state] ?? p.state ?? "—";
  rows.push(["Помощник", p.pid ? `${st}, pid ${p.pid}` : st, p.state === "running" ? "good" : "bad"]);
  const restarts = Math.max(0, Number(p.starts ?? 0) - 1);
  rows.push(["Перезапусков", String(restarts), restarts > 0 ? "warn" : ""]);
  if (p.lastExit) rows.push(["Последний выход", clip(p.lastExit, 120), "warn"]);
  if (p.spawnFailed) rows.push(["Не запустился", String(p.spawnFailed), "bad"]);
  const live = d.director;
  if (live && typeof live === "object") {
    rows.push(["Угроза", `${fmtNum(Number(live.menace) * 100, 0)}%`]);
    rows.push(["Фаза", String(live.phase ?? "—")]);
    rows.push(["Мобов", `${live.alive ?? "—"}${d.settings?.maxAlive ? ` из ${d.settings.maxAlive}` : ""}`]);
  }
  const c = d.counts;
  if (c) {
    const failed = Object.values(c.failed ?? {}).reduce((a, b) => a + Number(b || 0), 0);
    rows.push(["Кадров плагину", `${c.frames ?? 0}, принято ${c.acked ?? 0}${failed ? `, отказов ${failed}` : ""}`, failed ? "warn" : ""]);
    if (c.errors) rows.push(["Ошибок в цикле", String(c.errors), "bad"]);
  }
  if (d.rttMs) rows.push(["Ответ плагина p50 / p99", `${fmtNum(d.rttMs.p50, 0)} / ${fmtNum(d.rttMs.p99, 0)} мс`]);
  const provider = d.llmProvider ?? d.llm?.provider ?? "none";
  const e = d.engine;
  const lines = e ? `, реплик ${e.lines ?? 0} (от модели ${e.llmLines ?? 0}, запасных ${e.fallback ?? 0})` : "";
  rows.push(["Реплики", provider === "none" ? `без модели${lines}` : `${provider}${d.llm?.breaker && d.llm.breaker !== "closed" ? `, предохранитель ${d.llm.breaker}` : ""}${lines}`]);
  if (d.lastError) rows.push(["Последняя ошибка", clip(d.lastError, 160), "bad"]);
  return rows;
}

/** Последние действия Директора, новые сверху. */
export function directorRecent(d, limit = 12) {
  const list = Array.isArray(d?.recent) ? d.recent : [];
  return list
    .slice(-limit)
    .reverse()
    .map((r) => ({ at: Number(r.at), text: clip(r.text, 200), by: r.by ? clip(r.by, 64) : "", kind: String(r.kind ?? "") }));
}

/**
 * Тело POST /api/v1/director/settings из формы: только изменённые поля, с проверкой пределов.
 * @param {object} form значения формы (строки или boolean)
 * @param {object} cur текущие настройки (d.settings) и paused
 * @returns {{ok: true, body: object, changed: string[]} | {ok: false, error: string}}
 */
export function directorPatch(form, cur = {}) {
  const body = {};
  for (const [k, f] of Object.entries(DIRECTOR_FIELDS)) {
    if (!(k in form)) continue;
    const v = form[k];
    if (f.type === "bool") {
      const b = v === true || v === "true" || v === "on";
      if (b !== (cur[k] === true)) body[k] = b;
      continue;
    }
    const n = Number(String(v ?? "").trim());
    if (String(v ?? "").trim() === "" || !Number.isInteger(n) || n < f.min || n > f.max) return { ok: false, error: `${f.title}: целое от ${f.min} до ${f.max}` };
    if (n !== cur[k]) body[k] = n;
  }
  return { ok: true, body, changed: Object.keys(body) };
}
