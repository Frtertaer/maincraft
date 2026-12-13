/**
 * Совместимость Rust-сервиса с Node-сервисом: те же сценарии, что в modules/show-service/test/service.test.mjs,
 * но сервис — отдельный процесс maincraft-show (Rust). Плагин — настоящий мост на Node (startBridgeServer),
 * клиенты — BridgeClient и conformance моста из modules/bridge, как у оверлея и сайта.
 *
 *   (cd rust && cargo build --release) && node --test rust/show-service/compat/
 *   MAINCRAFT_SHOW_BIN=… — другой бинарник
 *
 * Внутреннее состояние сервиса (service.hub.mode, service.upstream.open) берётся из GET /api/v1/health.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { startBridgeServer, issueToken } from "../../../modules/bridge/src/server.js";
import { BridgeClient } from "../../../modules/bridge/src/client.js";
import { runConformance } from "../../../modules/bridge/conformance/conformance.mjs";
import { spawnRust } from "./spawn.mjs";

const BRIDGE_SECRET = "show-test-bridge-secret-0123456789-abcdefgh";
const API_SECRET = "show-test-api-secret-0123456789-abcdefghijk";
const KNOWN = new Set(["taunt", "nemesis", "warden_lure", "menace_surge", "inventory_curse", "boss_mutation"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 4000, step = 20) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

/** Мост «как у плагина»: мир 20 Гц, bot.status, telemetry, воздействия с chaos.event, режим решает сам хаб. */
async function fakePlugin() {
  const executed = [];
  const srv = await startBridgeServer({
    secret: BRIDGE_SECRET,
    controls: {
      "control.chaos": (d) => {
        executed.push(d);
        const ok = KNOWN.has(d.effect);
        srv.hub.publish("chaos.event", { id: d.requestId, source: d.source ?? "app", effect: d.effect, amount: d.amount ?? null, viewer: d.params?.donor ?? null, status: ok ? "executed" : "failed", reason: ok ? null : "unknown_effect", target: ok ? "zombie" : null, ...(d.effect === "taunt" && ok ? { text: d.params?.text ?? null } : {}) });
        return ok ? { ok: true, target: "zombie" } : { ok: false, reason: "unknown_effect" };
      },
    },
  });
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    srv.hub.tick = tick;
    const ents = [{ id: 7, type: "player", x: Math.sin(tick / 30) * 3, y: 64, z: 0, yaw: tick % 360, hp: 18, maxHp: 20, flags: 0 }];
    for (let i = 0; i < 12; i++) ents.push({ id: 100 + i, type: i % 2 ? "zombie" : "skeleton", x: 10 + i, y: 64, z: -i, yaw: 0, hp: 20, maxHp: 20, flags: i === 0 ? 2 : 0 });
    srv.hub.world(ents);
    if (tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 18, maxHealth: 20, food: 17, inventory: [], curses: [] });
    if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: 13, mode: srv.hub.mode });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return {
    srv,
    executed,
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}

function tokens(secret = API_SECRET) {
  const exp = Math.floor(Date.now() / 1000) + 600;
  return {
    app: issueToken(secret, { role: "app", exp, sub: "site-admin" }),
    operator: issueToken(secret, { role: "operator", exp, sub: "owner-console" }),
    overlay: issueToken(secret, { role: "overlay", exp }),
    tool: issueToken(secret, { role: "tool", exp }),
    foreign: issueToken("show-foreign-secret-0123456789-abcdefghijkl", { role: "app", exp }),
  };
}

function startRust(env) {
  return spawnRust({ SHOW_API_SECRET: API_SECRET, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET, ...env });
}

async function startPair(env = {}) {
  const plugin = await fakePlugin();
  const service = await startRust({ SHOW_BRIDGE_URL: plugin.srv.url, ...env });
  await service.ready(tokens().tool);
  return { plugin, service, base: service.httpUrl };
}

const get = (base, path, token) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }).then(async (r) => ({ status: r.status, body: await r.json(), headers: r.headers }));
const post = (base, path, token, body) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("REST: health без токена, state и events только с токеном API, мир и HUD как у плагина", async () => {
  const { plugin, service, base } = await startPair();
  const t = tokens();
  try {
    const h = await get(base, "/api/v1/health");
    assert.equal(h.status, 200);
    assert.equal(h.body.ok, true);
    assert.equal(h.body.upstream, "open");
    assert.equal(h.body.mode.mode, "clean");
    assert.equal(h.body.service, "maincraft-show");
    assert.equal((await get(base, "/api/v1/state")).status, 401);
    assert.equal((await get(base, "/api/v1/state", t.foreign)).status, 401, "токен моста или чужой секрет не подходит к API");
    await until(async () => (await get(base, "/api/v1/state", t.overlay)).body.bot);
    const s = await get(base, "/api/v1/state?world=1", t.overlay);
    assert.equal(s.status, 200);
    assert.equal(s.body.bot.username, "Streamer");
    assert.equal(s.body.world.count, 13);
    assert.deepEqual(
      s.body.world.entities.map((e) => e.id).sort((a, b) => a - b),
      [7, ...Array.from({ length: 12 }, (_, i) => 100 + i)],
    );
    assert.ok(s.body.telemetry === null || s.body.telemetry.tps === 20);
    const e = await get(base, "/api/v1/events?after=0", t.tool);
    assert.equal(e.status, 200);
    assert.ok(e.body.events.some((x) => x.t === "service.link" && x.d.state === "open"));
    assert.equal((await get(base, "/api/v1/nope", t.tool)).status, 404);
    const pre = await fetch(base + "/api/v1/chaos", { method: "OPTIONS", headers: { origin: "https://site.example", "access-control-request-method": "POST" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  } finally {
    await service.close();
    await plugin.close();
  }
});

test("режим и воздействия через REST: clean отсекает до плагина, show — ack плагина, события в журнале и у оверлея", async () => {
  const { plugin, service, base } = await startPair();
  const t = tokens();
  const seen = [];
  const ov = new BridgeClient({ url: service.url, token: t.overlay, role: "overlay", onMessage: (m) => seen.push(m) });
  ov.start();
  try {
    await until(() => ov.state === "open" && ov.world.ready);
    assert.equal(ov.welcome.mode, "clean");
    assert.equal(ov.world.entities.size, 13, "мир плагина дошёл до оверлея через сервис");
    const clean = await post(base, "/api/v1/chaos", t.app, { effect: "taunt", params: { text: "привет", donor: "Ann" }, source: "site" });
    assert.equal(clean.status, 409);
    assert.deepEqual(clean.body, { ok: false, reason: "clean_mode" });
    assert.equal(plugin.executed.length, 0, "в CLEAN RUN команда не ушла наверх");
    assert.equal((await post(base, "/api/v1/mode", t.overlay, { mode: "show" })).status, 403);
    // токен сайта (app) управляет шоу, но SHOW MODE не включает: это право консоли владельца (operator)
    const siteMode = await post(base, "/api/v1/mode", t.app, { mode: "show" });
    assert.deepEqual([siteMode.status, siteMode.body], [403, { ok: false, reason: "forbidden" }]);
    assert.equal(plugin.srv.hub.mode, "clean");
    assert.equal((await post(base, "/api/v1/mode", t.operator, { mode: "party" })).status, 400);
    await sleep(1100); // жетоны REST: 2 в секунду
    const sw = await post(base, "/api/v1/mode", t.operator, { mode: "show" });
    assert.equal(sw.status, 200);
    assert.equal(sw.body.ok, true);
    assert.equal(sw.body.data.mode, "show");
    assert.equal(plugin.srv.hub.mode, "show", "переключился сам плагин");
    assert.ok(await until(() => service.mode().then((m) => m === "show")), "сервис зеркалит mode.state сверху");
    assert.ok(await until(() => seen.some((m) => m.t === "mode.state" && m.d.mode === "show")), "оверлей получил mode.state");
    await sleep(1100);
    // источник обязателен и только из списка, как есть: незнакомый, иначе написанный и пустой — 400 bad_source,
    // наверх не уходит (раньше незнакомый молча становился «site» — командой владельца)
    for (const source of ["evil", "Donation", "SITE", "", undefined]) {
      const r = await post(base, "/api/v1/chaos", t.app, { effect: "taunt", params: { text: "x", donor: "Ann" }, amount: 150, ...(source === undefined ? {} : { source }) });
      assert.deepEqual([r.status, r.body], [400, { ok: false, reason: "bad_source" }], String(source));
    }
    assert.equal(plugin.executed.length, 0, "ни одна команда без верного источника не ушла плагину");
    const ok = await post(base, "/api/v1/chaos", t.app, { effect: "taunt", params: { text: "держись", donor: "Ann" }, amount: 150, source: "site" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    const sent = plugin.executed.at(-1);
    assert.equal(sent.source, "site");
    assert.equal(sent.amount, 150);
    assert.deepEqual(sent.params, { text: "держись", donor: "Ann" });
    assert.ok(await until(() => seen.some((m) => m.t === "chaos.event" && m.d.effect === "taunt" && m.d.status === "executed")), "chaos.event дошёл до оверлея");
    const ev = await get(base, "/api/v1/events?types=chaos.event", t.overlay);
    assert.equal(ev.body.events.length, 1);
    assert.equal(ev.body.events[0].d.text, "держись");
    const unknown = await post(base, "/api/v1/chaos", t.app, { effect: "meteor", source: "site" });
    assert.equal(unknown.status, 422);
    assert.equal(unknown.body.reason, "unknown_effect");
    const flood = await post(base, "/api/v1/chaos", t.app, { effect: "taunt", params: { text: "x" }, source: "site" });
    assert.equal(flood.status, 429, "третья команда за секунду — лимит REST");
    assert.equal((await post(base, "/api/v1/chaos", t.overlay, { effect: "taunt" })).status, 403);
    const bad = await fetch(base + "/api/v1/chaos", { method: "POST", headers: { authorization: `Bearer ${t.app}` }, body: "{не json" });
    assert.equal(bad.status, 400);
  } finally {
    ov.stop();
    await service.close();
    await plugin.close();
  }
});

test("WS сервиса: control.mode только от operator и уходит плагину, источник воздействия обязателен, токены моста и API не взаимозаменяемы", async () => {
  const { plugin, service } = await startPair();
  const t = tokens();
  const app = new BridgeClient({ url: service.url, token: t.app, role: "app" });
  const op = new BridgeClient({ url: service.url, token: t.operator, role: "operator" });
  app.start();
  op.start();
  try {
    await until(() => app.state === "open" && op.state === "open");
    const c = await app.control("control.chaos", { effect: "taunt", params: { text: "a" }, source: "site" });
    assert.deepEqual({ ok: c.ok, reason: c.reason }, { ok: false, reason: "clean_mode" });
    const siteMode = await app.control("control.mode", { mode: "show" });
    assert.deepEqual({ ok: siteMode.ok, reason: siteMode.reason }, { ok: false, reason: "forbidden" }, "токен сайта режим не меняет");
    assert.equal(plugin.srv.hub.mode, "clean");
    const m = await op.control("control.mode", { mode: "show" });
    assert.equal(m.ok, true);
    assert.equal(plugin.srv.hub.mode, "show");
    assert.ok(await until(() => service.mode().then((m) => m === "show")));
    const noSource = await app.control("control.chaos", { effect: "nemesis", params: { donor: "Bob", kind: "zombie" } });
    assert.deepEqual({ ok: noSource.ok, reason: noSource.reason }, { ok: false, reason: "bad_source" });
    assert.equal(plugin.executed.length, 0);
    await sleep(600); // жетоны WS: 2 в секунду на клиента
    const c2 = await app.control("control.chaos", { effect: "nemesis", params: { donor: "Bob", kind: "zombie" }, source: "chat" });
    assert.equal(c2.ok, true);
    assert.equal(plugin.executed.at(-1).source, "chat", "источник доходит до плагина как есть: там он решает, от зрителей ли команда");
    const back = await op.control("control.mode", { mode: "clean" });
    assert.equal(back.ok, true);
    assert.ok(await until(() => service.mode().then((m) => m === "clean")));
    // токен, подписанный секретом моста, сервис не принимает: 4401
    const wrong = new BridgeClient({ url: service.url, token: tokens(BRIDGE_SECRET).overlay, role: "overlay" });
    wrong.start();
    assert.ok(await until(() => wrong.state === "unauthorized"), `состояние ${wrong.state}`);
    wrong.stop();
  } finally {
    app.stop();
    op.stop();
    await service.close();
    await plugin.close();
  }
});

test("плагин недоступен: команды — 503 upstream_down сразу, health это показывает, после возврата связь восстанавливается", async () => {
  const plugin = await fakePlugin();
  const port = plugin.srv.port;
  const service = await startRust({ SHOW_BRIDGE_URL: plugin.srv.url });
  const t = tokens();
  let plugin2 = null;
  try {
    assert.ok(await until(() => service.upstreamOpen()));
    await plugin.close();
    assert.ok(await until(async () => !(await service.upstreamOpen())), "сервис заметил разрыв");
    const h = await get(service.httpUrl, "/api/v1/health");
    assert.notEqual(h.body.upstream, "open");
    const r = await post(service.httpUrl, "/api/v1/mode", t.operator, { mode: "show" });
    assert.equal(r.status, 503);
    assert.equal(r.body.reason, "upstream_down");
    // плагин вернулся на том же порту (перезапуск сервера) — сервис переподключается сам
    plugin2 = await startBridgeServer({ secret: BRIDGE_SECRET, port, controls: {} });
    const tick = setInterval(() => {
      plugin2.hub.tick++;
      plugin2.hub.world([{ id: 1, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 }]);
      plugin2.hub.flush();
      plugin2.hub.sweep();
    }, 50);
    try {
      assert.ok(await until(() => service.upstreamOpen(), 12_000), "переподключился");
      assert.ok(await until(async () => (await get(service.httpUrl, "/api/v1/state", t.tool)).body.world.count === 1), "мир нового сервера");
    } finally {
      clearInterval(tick);
    }
  } finally {
    await service.close();
    await plugin2?.close();
  }
});

test("сервис проходит conformance моста как сервер для оверлея и сайта (режим — через плагин)", async () => {
  const { plugin, service } = await startPair();
  try {
    const r = await runConformance({ url: service.url, tokens: tokens() });
    const failed = r.checks.filter((c) => !c.ok);
    assert.deepEqual(failed, [], JSON.stringify(failed, null, 2));
    assert.ok(r.checks.length >= 25, `проверок ${r.checks.length}`);
    assert.equal(plugin.srv.hub.mode, "clean", "режим плагина вернулся к исходному");
  } finally {
    await service.close();
    await plugin.close();
  }
});

test("статика сервиса: /overlay сохраняет токен и ведёт на живой оверлей, модули отдаются, выход за корень — 403; сервис живёт без плагина", async () => {
  const service = await startRust({ SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge" });
  try {
    const base = service.httpUrl;
    const r = await fetch(base + "/overlay?token=abc.def&stats=1", { redirect: "manual" });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get("location"), base);
    assert.equal(loc.pathname, "/m/stream-overlay/overlay.html");
    assert.equal(loc.searchParams.get("source"), "live");
    assert.equal(loc.searchParams.get("token"), "abc.def");
    assert.equal(loc.searchParams.get("stats"), "1");
    const page = await fetch(base + loc.pathname + loc.search);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(await page.text(), /overlay-main\.js/);
    for (const p of ["/m/stream-overlay/overlay-main.js", "/m/stream-overlay/src/live-worker.js", "/m/bridge/src/client.js", "/m/stream-overlay/src/bridge-feed.js"]) {
      const js = await fetch(base + p);
      assert.equal(js.status, 200, p);
      assert.match(js.headers.get("content-type"), /javascript/, p);
      await js.arrayBuffer();
    }
    for (const p of ["/m/show-service/test/service.test.mjs", "/m/.git/HEAD.json", "/m/stream-overlay/%2e%2e%2f%2e%2e%2fpackage.json", "/m/x.sh"]) {
      const f = await fetch(base + p);
      assert.equal(f.status, 403, p);
      await f.text();
    }
    // %2e%2e клиент сворачивает сам: запрос уходит в /package.json вне /m/ — это 404, не файл
    const up = await fetch(base + "/m/%2e%2e/package.json");
    assert.equal(up.status, 404);
    await up.text();
    const ws = await fetch(base + "/api/v1/bridge");
    assert.equal(ws.status, 426, "путь моста без Upgrade — 426");
    await ws.text();
    const missing = await fetch(base + "/m/stream-overlay/nope.js");
    assert.equal(missing.status, 404);
    await missing.text();
    const h = await get(base, "/api/v1/health");
    assert.equal(h.status, 200);
    assert.equal(h.body.ok, false, "без плагина health честно говорит ok: false");
    assert.notEqual(h.body.upstream, "open");
  } finally {
    await service.close();
  }
});
