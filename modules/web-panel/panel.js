/**
 * Веб-панель Maincraft: одна страница поверх REST API v1 show-сервиса (Rust или Node).
 * Опрос: /health раз в 3 с, /state раз в 2 с, /events раз в 1,5 с (в фоновой вкладке реже).
 * Токен — в заголовке Authorization, в адрес страницы он не попадает. Текст зрителей — только через textContent.
 */
import {
  decodeToken,
  capsForRole,
  normalizeBase,
  reasonText,
  modeLabel,
  UPSTREAM_TITLES,
  ROLE_TITLES,
  fmtDuration,
  fmtTime,
  fmtMoney,
  fmtNum,
  eventSummary,
  donationRows,
  EVENT_KINDS,
  EFFECT_FIELDS,
  buildChaosBody,
  overlayUrl,
  clip,
  DIRECTOR_FIELDS,
  directorInfo,
  directorRows,
  directorRecent,
  directorPatch,
} from "./lib.js";

const STORE_KEY = "maincraft-panel";
const MAX_EVENTS = 300;
const $ = (id) => document.getElementById(id);

const S = {
  base: "",
  token: "",
  who: null,
  caps: capsForRole("overlay"),
  health: null,
  state: null,
  events: [],
  after: 0,
  filters: new Set(["donation.event", "chaos.event", "mode.state", "service.link"]),
  pendingMode: null,
  failures: 0,
  timers: [],
  busy: new Set(),
  director: null,
  dirDirty: false,
};

// ------------------------------------------------------------------ хранение входа

function loadSaved() {
  for (const st of [sessionStorage, localStorage]) {
    try {
      const v = JSON.parse(st.getItem(STORE_KEY) || "null");
      if (v && typeof v.token === "string" && v.token) return { ...v, remember: st === localStorage };
    } catch {
      /* испорченная запись — как будто её нет */
    }
  }
  return null;
}

function save(remember) {
  forget();
  (remember ? localStorage : sessionStorage).setItem(STORE_KEY, JSON.stringify({ base: S.base, token: S.token }));
}

function forget() {
  sessionStorage.removeItem(STORE_KEY);
  localStorage.removeItem(STORE_KEY);
}

/** Если панель открыли по ссылке с ?token=… (например, скопировали адрес оверлея), токен из адреса убирается. */
function scrubUrl() {
  const u = new URL(location.href);
  if (u.searchParams.has("token") || u.hash) {
    u.searchParams.delete("token");
    u.hash = "";
    history.replaceState(null, "", u.pathname + u.search);
  }
}

// ------------------------------------------------------------------ сеть

async function api(path, { method = "GET", body, token = S.token, base = S.base } = {}) {
  const headers = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    const r = await fetch(`${base}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", credentials: "omit" });
    let data = null;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    return { status: r.status, data: data ?? { ok: false, reason: `http_${r.status}` } };
  } catch {
    return { status: 0, data: { ok: false, reason: "network" } };
  }
}

// ------------------------------------------------------------------ вход и выход

async function login(base, token, remember) {
  const who = await api("/whoami", { base, token });
  if (who.status === 401) return { ok: false, error: `Токен не принят: ${reasonText(who.data.reason)}.` };
  if (who.status === 0) return { ok: false, error: "Сервис не отвечает. Проверьте адрес." };
  let info;
  if (who.status === 200 && who.data.ok) {
    info = { role: who.data.role, sub: who.data.sub, exp: who.data.exp, caps: who.data.can, modeRole: who.data.modeRole, keys: who.data.overlayKeys, whoami: true };
  } else if (who.status === 404) {
    // сервис без /whoami (Node): проверяем токен чтением /state, права — по роли из токена
    const st = await api("/state", { base, token });
    if (st.status === 401) return { ok: false, error: `Токен не принят: ${reasonText(st.data.reason)}.` };
    if (st.status !== 200) return { ok: false, error: `Сервис ответил ${st.status}.` };
    const t = decodeToken(token) ?? { role: "overlay", exp: null, sub: null };
    info = { role: t.role, sub: t.sub, exp: t.exp, caps: capsForRole(t.role), modeRole: null, keys: null, whoami: false };
  } else {
    return { ok: false, error: `Сервис ответил ${who.status}: ${reasonText(who.data.reason)}.` };
  }
  S.base = base;
  S.token = token;
  S.who = info;
  S.caps = info.caps;
  save(remember);
  return { ok: true };
}

function logout(message) {
  stop();
  forget();
  S.token = "";
  S.who = null;
  S.events = [];
  S.after = 0;
  S.director = null;
  S.dirDirty = false;
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-token").value = "";
  $("login-error").textContent = message || "";
  $("login-token").focus();
}

// ------------------------------------------------------------------ опрос

let generation = 0;

/** Повтор fn раз в ms (в фоновой вкладке — раз в 10 с); после stop() цикл больше не планируется. */
function every(ms, fn) {
  const gen = generation;
  const slot = S.timers.length;
  S.timers.push(null);
  const run = async () => {
    try {
      await fn();
    } catch {
      /* ошибка одного опроса не останавливает панель */
    } finally {
      if (gen === generation) S.timers[slot] = setTimeout(run, document.hidden ? Math.max(ms, 10_000) : ms);
    }
  };
  run();
}

function stop() {
  generation++;
  for (const t of S.timers) clearTimeout(t);
  S.timers = [];
}

function unauthorized(r) {
  if (r.status === 401) {
    logout(`Сессия закончилась: ${reasonText(r.data.reason)}. Войдите снова.`);
    return true;
  }
  return false;
}

async function pollHealth() {
  const r = await fetch(`${S.base}/api/v1/health`, { cache: "no-store", credentials: "omit" })
    .then(async (x) => ({ status: x.status, data: await x.json() }))
    .catch(() => ({ status: 0, data: null }));
  S.health = r.status === 200 ? r.data : null;
  S.failures = r.status === 200 ? 0 : S.failures + 1;
  renderTop();
  renderStatus();
}

async function pollState() {
  const r = await api("/state");
  if (unauthorized(r)) return;
  if (r.status === 200) {
    S.state = r.data;
    renderMode();
    renderStatus();
    renderDonations();
    renderChaos();
    if (!S.caps.director) renderDirector();
  }
}

/** Директор: подробно — /director (Rust, роли tool/app/operator); иначе — кратко из /state. */
async function pollDirector() {
  if (!S.caps.director) return renderDirector();
  const r = await api("/director");
  if (unauthorized(r)) return;
  S.director = r.status === 200 ? r.data : null;
  renderDirector();
}

async function pollEvents() {
  const r = await api(`/events?after=${S.after}&limit=200`);
  if (unauthorized(r) || r.status !== 200) return;
  const { events = [], last = 0 } = r.data;
  if (last < S.after) {
    // сервис перезапустился: журнал начался заново
    S.events = [];
    S.after = 0;
    return pollEvents();
  }
  if (events.length) {
    S.events.push(...events);
    if (S.events.length > MAX_EVENTS) S.events.splice(0, S.events.length - MAX_EVENTS);
    renderEvents();
    renderDonations();
  }
  S.after = Math.max(S.after, last);
}

async function pollKeys() {
  if (!S.caps.overlayKeys) return renderKeys(null);
  const r = await api("/overlay-keys");
  if (unauthorized(r)) return;
  renderKeys(r.status === 200 ? r.data : { ok: false, reason: r.data.reason });
}

function start() {
  $("login").hidden = true;
  $("app").hidden = false;
  renderWho();
  renderFilters();
  renderEvents();
  every(3000, pollHealth);
  every(2000, pollState);
  every(1500, pollEvents);
  every(30_000, pollKeys);
  every(2000, pollDirector);
}

// ------------------------------------------------------------------ отрисовка

let toastTimer = null;
function toast(text, tone = "info") {
  const el = $("toast");
  el.textContent = text;
  el.dataset.tone = tone;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), tone === "bad" ? 7000 : 4000);
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = String(text);
  if (cls) e.className = cls;
  return e;
}

function kv(dl, rows) {
  dl.replaceChildren();
  for (const [k, v, cls] of rows) {
    dl.append(el("dt", k), el("dd", v, cls));
  }
}

function currentMode() {
  return S.state?.mode?.mode ?? S.health?.mode?.mode ?? null;
}

function renderWho() {
  const w = S.who;
  if (!w) return;
  const parts = [ROLE_TITLES[w.role] ?? w.role];
  if (w.sub) parts.push(w.sub);
  if (w.exp) parts.push(`до ${fmtTime(w.exp * 1000)}`);
  $("who").textContent = parts.join(" · ");
}

function renderTop() {
  const mode = currentMode();
  const badge = $("mode-badge");
  badge.dataset.mode = mode ?? "unknown";
  badge.textContent = mode ? modeLabel(mode) : "…";
  const link = $("link");
  const txt = $("link-text");
  if (!S.health) {
    link.dataset.state = "down";
    txt.textContent = S.failures > 1 ? "сервис не отвечает" : "подключение…";
  } else if (S.health.upstream === "open") {
    link.dataset.state = "open";
    txt.textContent = "Paper на связи";
  } else {
    link.dataset.state = "down";
    txt.textContent = `Paper: ${UPSTREAM_TITLES[S.health.upstream] ?? S.health.upstream}`;
  }
}

function renderMode() {
  renderTop();
  const m = S.state?.mode;
  const big = $("mode-big");
  big.dataset.mode = m?.mode ?? "unknown";
  big.textContent = m ? modeLabel(m.mode) : "…";
  $("mode-since").textContent = m?.since ? `с ${fmtTime(m.since)}${m.source ? ` · ${m.source}` : ""}` : "";
  const can = S.caps.mode;
  const linkOpen = S.state?.upstream?.state === "open";
  for (const b of document.querySelectorAll(".mode-btn")) {
    b.classList.toggle("current", b.dataset.target === m?.mode);
    b.disabled = !can || !linkOpen || b.dataset.target === m?.mode || S.busy.has("mode");
  }
  let note = "";
  if (!can) {
    note = S.who?.modeRole === "operator" ? "Режим переключает только токен владельца (operator)." : "Этот токен не может переключать режим.";
  } else if (!linkOpen) {
    note = "Нет связи с плагином: режим сейчас не переключить.";
  } else {
    note = "Режим не переживает перезапуск плагина: после него снова из config.yml.";
  }
  $("mode-note").textContent = note;
}

function renderStatus() {
  const h = S.health;
  const s = S.state;
  const rows = [];
  if (h) {
    rows.push(["Сервис", `${h.service ?? "?"} ${h.version ?? ""}${h.impl ? ` (${h.impl})` : " (node)"}`]);
    rows.push(["Работает", fmtDuration(h.uptimeS)]);
  } else {
    rows.push(["Сервис", "не отвечает", "bad"]);
  }
  const up = s?.upstream;
  if (up) {
    rows.push(["Связь с Paper", UPSTREAM_TITLES[up.state] ?? up.state, up.state === "open" ? "good" : "bad"]);
    rows.push(["Задержка", up.rttMs == null ? "—" : `${up.rttMs} мс`]);
    rows.push(["Переподключений", String(up.reconnects ?? 0)]);
  }
  const t = s?.telemetry;
  if (t) {
    const tps = Number(t.tps);
    rows.push(["TPS", fmtNum(tps, 1), tps >= 19.5 ? "good" : tps >= 15 ? "warn" : "bad"]);
    if (t.mspt) {
      const p99 = Number(t.mspt.p99);
      rows.push(["MSPT p50 / p95 / p99", `${fmtNum(t.mspt.p50)} / ${fmtNum(t.mspt.p95)} / ${fmtNum(p99)} мс`, p99 < 35 ? "" : "bad"]);
    }
    rows.push(["Игроки", String(t.players ?? "—")]);
    rows.push(["Сущности", String(t.entities ?? "—")]);
  } else if (up) {
    rows.push(["TPS", "плагин ещё не присылал"]);
  }
  if (s?.world) rows.push(["Мир", s.world.ready ? `тик ${s.world.tick}, объектов ${s.world.count}` : "ещё не пришёл"]);
  const bot = s?.bot;
  if (bot) {
    rows.push(["Стример", `${clip(bot.username ?? "?", 32)}: ❤ ${fmtNum(Number(bot.health))}/${fmtNum(Number(bot.maxHealth ?? 20))}, еда ${bot.food ?? "—"}`]);
  }
  const d = s?.director;
  if (d) rows.push(["Директор", `угроза ${fmtNum(Number(d.menace) * 100, 0)}%, фаза ${d.phase ?? "—"}, мобов ${d.alive ?? "—"}`]);
  if (s?.warden) rows.push(["Варден", s.warden.state ?? s.warden.phase ?? "есть"]);
  if (h) rows.push(["Клиентов", String(h.clients ?? "—")]);
  kv($("status-list"), rows);
}

function renderDonations() {
  const d = S.state?.donations;
  const on = !!d?.enabled;
  $("don-on").hidden = !on;
  const off = $("don-off");
  off.hidden = on || !S.state;
  if (!on) {
    off.textContent =
      S.health?.impl === "rust"
        ? "Очередь донатов пока работает только в Node-сервисе (SHOW_DONATIONS=1). Эта панель подключена к Rust-сервису: история ниже появится, когда донаты пойдут через Node-сервис. Его адрес можно указать при входе."
        : "Очередь донатов в сервисе выключена (SHOW_DONATIONS=0).";
  } else {
    const a = d.audit ?? {};
    const gate = d.gate === "open" ? ["открыты", "good"] : [d.gate ?? "—", "warn"];
    kv($("don-stats"), [
      ["Донаты в игру", gate[0], gate[1]],
      ["Запускают воздействия", d.triggerGameplay ? "да" : "нет"],
      ["Текст в мире", d.showTextInWorld ? "да" : "нет"],
      ["Получено", String(a.received ?? 0)],
      ["Сумма", fmtMoney(Number(a.value ?? 0))],
      ["Потеряно", String(a.lost ?? 0), a.lost ? "bad" : ""],
      ...Object.entries(d.adapters ?? {})
        .filter(([, v]) => v && v.enabled)
        .map(([k, v]) => [k, v.state ? `${v.state}, принято ${v.received ?? v.accepted ?? 0}` : `принято ${v.accepted ?? 0}`]),
    ]);
    const q = $("don-queue");
    q.replaceChildren();
    if (Array.isArray(d.queue) && d.queue.length) {
      q.append(el("h3", "Очередь"));
      const ul = el("ul", null, "keys");
      for (const o of d.queue.slice(0, 10)) {
        const li = el("li");
        li.append(el("span", `${o.effect ?? "?"} · ${o.status ?? ""}`, "name"), el("span", clip(o.donor ?? "", 32), "muted"));
        ul.append(li);
      }
      q.append(ul);
    }
  }
  const rows = donationRows(S.events);
  const tb = $("don-table").tBodies[0];
  tb.replaceChildren();
  for (const r of rows.slice(0, 100)) {
    const tr = el("tr");
    tr.append(
      el("td", fmtTime(r.at), "num"),
      el("td", clip(r.viewer, 40)),
      el("td", fmtMoney(r.amount, r.currency), "num"),
      el("td", [r.title, r.status, r.reason].filter(Boolean).join(" · ")),
      el("td", clip(r.message, 300), "msg"),
    );
    tb.append(tr);
  }
  $("don-empty").hidden = rows.length > 0;
}

function renderFilters() {
  const box = $("ev-filters");
  box.replaceChildren();
  for (const [t, title] of Object.entries(EVENT_KINDS)) {
    const label = el("label");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = S.filters.has(t);
    cb.addEventListener("change", () => {
      if (cb.checked) S.filters.add(t);
      else S.filters.delete(t);
      renderEvents();
    });
    label.append(cb, document.createTextNode(title));
    box.append(label);
  }
}

function renderEvents() {
  const list = $("ev-list");
  list.replaceChildren();
  const shown = S.events.filter((e) => S.filters.has(e.t)).slice(-150).reverse();
  for (const e of shown) {
    const s = eventSummary(e);
    const li = el("li");
    li.dataset.tone = s.tone;
    li.append(el("span", fmtTime(e.at), "t"), el("span", clip(s.title, 160), "ti"));
    if (s.detail) li.append(el("span", clip(s.detail, 300), "d"));
    list.append(li);
  }
  $("ev-empty").hidden = shown.length > 0;
}

function renderChaos() {
  const show = currentMode() === "show";
  const can = S.caps.chaos;
  const eff = $("chaos-effect").value;
  for (const f of document.querySelectorAll("#chaos-form .field")) f.hidden = !EFFECT_FIELDS[eff]?.includes(f.dataset.field);
  $("chaos-send").disabled = !can || !show || S.busy.has("chaos");
  $("chaos-note").textContent = !can ? "Этот токен только читает." : !show ? "Воздействия работают только в SHOW MODE." : "Уйдёт плагину с источником site.";
}

function renderKeys(data) {
  const note = $("ovl-note");
  const list = $("ovl-list");
  const form = $("ovl-form");
  list.replaceChildren();
  form.hidden = true;
  if (!S.caps.overlayKeys) {
    if (!S.who?.whoami) note.textContent = "Этот сервис не выдаёт адреса из панели. Выпуск на сервере: maincraft-show overlay-key --name obs --file <файл ключей>.";
    else if (S.who.role !== "operator") note.textContent = "Адресами оверлея управляет только токен владельца (operator).";
    else note.textContent = "Долгие ключи оверлея не включены: задайте SHOW_OVERLAY_KEYS_FILE (и SHOW_OVERLAY_KEYS_MANAGE=1, чтобы выдавать их здесь).";
    return;
  }
  if (!data || !data.ok) {
    note.textContent = `Список ключей недоступен: ${reasonText(data?.reason)}.`;
    return;
  }
  note.textContent = data.manage
    ? "Каждый адрес — отдельный ключ только на чтение. Отзыв действует сразу, без перезапуска."
    : "Список только для чтения: чтобы выдавать и отзывать адреса здесь, включите SHOW_OVERLAY_KEYS_MANAGE=1.";
  form.hidden = !data.manage;
  if (!data.keys.length) list.append(el("li", "Ключей нет.", "muted"));
  for (const k of data.keys) {
    const li = el("li");
    li.append(el("span", k.name, "name"), el("code", k.fp));
    if (data.manage) {
      const b = el("button", "Отозвать");
      b.type = "button";
      b.dataset.name = k.name;
      b.addEventListener("click", () => revokeKey(k.name, li, b));
      li.append(b);
    }
    list.append(li);
  }
}


const DIR_INPUTS = ["maxAlive", "stressMobs", "llmDeadlineMs", "llmTimeoutMs"];

function renderDirector() {
  const info = directorInfo(S.director, S.state);
  const off = $("dir-off");
  const on = $("dir-on");
  if (!info.d || !info.enabled) {
    on.hidden = true;
    off.hidden = !S.state;
    off.textContent = "Директор в сервисе выключен. Включается на сервере: SHOW_DIRECTOR=1 (на стенде — ещё SHOW_BUILD_TARGET=director в stand/.env).";
    return;
  }
  off.hidden = true;
  on.hidden = false;
  const d = info.d;
  kv($("dir-status"), directorRows(d));
  const list = $("dir-recent");
  list.replaceChildren();
  const recent = directorRecent(d);
  for (const r of recent) {
    const li = el("li");
    li.dataset.tone = r.kind === "process" && /вышел|не запустился/.test(r.text) ? "bad" : "info";
    li.append(el("span", fmtTime(r.at), "t"), el("span", r.text, "ti"));
    if (r.by) li.append(el("span", `оператор ${r.by}`, "d"));
    list.append(li);
  }
  $("dir-recent-empty").hidden = recent.length > 0;
  const manage = !!S.caps.directorManage && info.full;
  const form = $("dir-form");
  form.hidden = !manage;
  let note = "";
  if (!info.full) note = "Подробности и настройки Директора — в Rust-сервисе с /api/v1/director; здесь — краткое состояние из /state.";
  else if (!manage) note = "Настройки Директора меняет только токен владельца (operator).";
  $("dir-note").textContent = note;
  if (!manage) return;
  const cur = d.settings ?? {};
  if (!S.dirDirty) {
    $("dir-labels").checked = cur.labels === true;
    for (const k of DIR_INPUTS) $(`dir-${k}`).value = cur[k] ?? "";
  }
  const changed = Array.isArray(d.changed) ? d.changed : [];
  $("dir-changed").textContent = changed.length
    ? `Отличается от конфига: ${changed.map((k) => DIRECTOR_FIELDS[k]?.short ?? k).join(", ")}.`
    : "Как в конфиге сервиса.";
  const busy = S.busy.has("director");
  const pause = $("dir-pause");
  if (pause.dataset.confirm !== "1") pause.textContent = d.paused ? "Снять с паузы" : "Пауза";
  pause.classList.toggle("primary", !!d.paused && pause.dataset.confirm !== "1");
  for (const id of ["dir-apply", "dir-pause", "dir-reset", "dir-restart"]) $(id).disabled = busy;
  $("dir-reset").hidden = changed.length === 0 && !d.paused;
}

function dirForm() {
  const f = { labels: $("dir-labels").checked };
  for (const k of DIR_INPUTS) f[k] = $(`dir-${k}`).value;
  return f;
}

async function sendDirector(path, body, okText) {
  S.busy.add("director");
  renderDirector();
  const r = await api(path, { method: "POST", body });
  S.busy.delete("director");
  if (unauthorized(r)) return;
  if (r.data.ok) {
    toast(okText, "ok");
    S.dirDirty = false;
  } else {
    const f = r.data.field ? ` (${DIRECTOR_FIELDS[r.data.field]?.title ?? r.data.field})` : "";
    toast(`Директор: ${reasonText(r.data.reason)}${f}.`, "bad");
  }
  await pollDirector();
}

async function applyDirector(ev) {
  ev.preventDefault();
  const cur = S.director?.settings ?? {};
  const p = directorPatch(dirForm(), cur);
  if (!p.ok) return toast(p.error, "bad");
  if (!p.changed.length) {
    S.dirDirty = false;
    return toast("Настройки и так такие.");
  }
  await sendDirector("/director/settings", p.body, "Настройки Директора применены: новая сцена соберётся с ними.");
}

/** Кнопка с подтверждением вторым нажатием (5 с), как отзыв адреса оверлея. */
function confirmClick(btn, ask, fn) {
  if (btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.dataset.label = btn.textContent;
    btn.textContent = ask;
    btn.classList.add("primary");
    setTimeout(() => {
      if (btn.isConnected && btn.dataset.confirm === "1") {
        btn.dataset.confirm = "";
        btn.textContent = btn.dataset.label;
        btn.classList.remove("primary");
        renderDirector();
      }
    }, 5000);
    return;
  }
  btn.dataset.confirm = "";
  btn.textContent = btn.dataset.label;
  btn.classList.remove("primary");
  fn();
}

// ------------------------------------------------------------------ действия

async function switchMode(target) {
  S.busy.add("mode");
  renderMode();
  const r = await api("/mode", { method: "POST", body: { mode: target } });
  S.busy.delete("mode");
  if (unauthorized(r)) return;
  if (r.data.ok) {
    toast(`Режим: ${modeLabel(r.data.data?.mode ?? target)}`, "ok");
    await pollState();
  } else {
    toast(`Режим не переключён: ${reasonText(r.data.reason)}.`, "bad");
    renderMode();
  }
}

async function sendChaos(ev) {
  ev.preventDefault();
  const v = (id) => $(id).value;
  const b = buildChaosBody(v("chaos-effect"), { text: v("chaos-text"), kind: v("chaos-kind"), donor: v("chaos-donor"), amount: v("chaos-amount"), variant: v("chaos-variant"), archetype: v("chaos-archetype"), duration: v("chaos-duration") });
  if (!b.ok) return toast(b.error, "bad");
  S.busy.add("chaos");
  renderChaos();
  const r = await api("/chaos", { method: "POST", body: b.body });
  S.busy.delete("chaos");
  renderChaos();
  if (unauthorized(r)) return;
  if (r.data.ok) toast("Воздействие отправлено.", "ok");
  else toast(`Не отправлено: ${reasonText(r.data.reason)}.`, "bad");
}

async function createKey(ev) {
  ev.preventDefault();
  const name = $("ovl-name").value.trim();
  const r = await api("/overlay-keys", { method: "POST", body: { name } });
  if (unauthorized(r)) return;
  if (!r.data.ok) return toast(`Адрес не выдан: ${reasonText(r.data.reason)}.`, "bad");
  $("ovl-name").value = "";
  $("ovl-url").value = overlayUrl(S.base, location.origin, r.data.path);
  $("ovl-new").hidden = false;
  $("ovl-url").select();
  await pollKeys();
}

async function revokeKey(name, li, btn) {
  if (btn.dataset.confirm !== "1") {
    btn.dataset.confirm = "1";
    btn.textContent = "Точно отозвать?";
    btn.classList.add("primary");
    setTimeout(() => {
      if (btn.isConnected) {
        btn.dataset.confirm = "";
        btn.textContent = "Отозвать";
        btn.classList.remove("primary");
      }
    }, 5000);
    return;
  }
  btn.disabled = true;
  const r = await api("/overlay-keys/revoke", { method: "POST", body: { name } });
  if (unauthorized(r)) return;
  if (r.data.ok) toast(`Адрес «${name}» отозван: OBS с ним больше не подключится.`, "ok");
  else toast(`Не отозван: ${reasonText(r.data.reason)}.`, "bad");
  await pollKeys();
}

async function copyUrl() {
  const input = $("ovl-url");
  try {
    await navigator.clipboard.writeText(input.value);
    toast("Адрес скопирован.", "ok");
  } catch {
    input.select();
    toast("Скопируйте адрес вручную: он выделен.");
  }
}

// ------------------------------------------------------------------ запуск

function wire() {
  $("login-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nb = normalizeBase($("login-base").value);
    const token = $("login-token").value.trim();
    if (!nb.ok) return ($("login-error").textContent = nb.error);
    if (!token) return ($("login-error").textContent = "Нужен токен.");
    $("login-submit").disabled = true;
    $("login-error").textContent = "";
    const r = await login(nb.base, token, $("login-remember").checked);
    $("login-submit").disabled = false;
    if (!r.ok) return ($("login-error").textContent = r.error);
    $("login-token").value = "";
    start();
  });
  $("logout").addEventListener("click", () => logout());
  for (const b of document.querySelectorAll(".mode-btn")) {
    b.addEventListener("click", () => {
      S.pendingMode = b.dataset.target;
      $("mode-confirm-text").textContent =
        b.dataset.target === "show"
          ? "Включить SHOW MODE? Директор, донаты и воздействия зрителей начнут менять мир."
          : "Включить CLEAN RUN? Плагин снимет всё, что внесли зрители и Директор.";
      $("mode-confirm").hidden = false;
      $("mode-yes").focus();
    });
  }
  $("mode-yes").addEventListener("click", () => {
    $("mode-confirm").hidden = true;
    if (S.pendingMode) switchMode(S.pendingMode);
    S.pendingMode = null;
  });
  $("mode-no").addEventListener("click", () => {
    $("mode-confirm").hidden = true;
    S.pendingMode = null;
  });
  $("chaos-effect").addEventListener("change", renderChaos);
  $("chaos-form").addEventListener("submit", sendChaos);
  $("ovl-form").addEventListener("submit", createKey);
  $("dir-form").addEventListener("submit", applyDirector);
  $("dir-form").addEventListener("input", () => (S.dirDirty = true));
  $("dir-pause").addEventListener("click", (ev) => {
    const paused = !!S.director?.paused;
    if (paused) return sendDirector("/director/settings", { paused: false }, "Директор снова работает.");
    const show = currentMode() === "show";
    confirmClick(ev.currentTarget, show ? "Точно? Мобы Директора исчезнут" : "Точно поставить на паузу?", () =>
      sendDirector("/director/settings", { paused: true }, "Директор на паузе."),
    );
  });
  $("dir-reset").addEventListener("click", (ev) =>
    confirmClick(ev.currentTarget, "Точно вернуть как в конфиге?", () => sendDirector("/director/settings", { reset: true }, "Настройки Директора — как в конфиге сервиса.")),
  );
  $("dir-restart").addEventListener("click", (ev) =>
    confirmClick(ev.currentTarget, "Точно перезапустить?", () => sendDirector("/director/restart", {}, "Помощник Директора перезапущен.")),
  );
  $("ovl-copy").addEventListener("click", copyUrl);
  $("ovl-hide").addEventListener("click", () => {
    $("ovl-url").value = "";
    $("ovl-new").hidden = true;
  });
}

async function boot() {
  scrubUrl();
  wire();
  renderChaos();
  const saved = loadSaved();
  if (saved) {
    const nb = normalizeBase(saved.base);
    const r = nb.ok ? await login(nb.base, saved.token, saved.remember) : { ok: false, error: "" };
    if (r.ok) return start();
    forget();
    $("login-error").textContent = r.error || "";
  }
  $("login").hidden = false;
  $("login-token").focus();
}

boot();
