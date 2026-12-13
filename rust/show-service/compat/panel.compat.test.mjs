/**
 * REST для веб-панели (только Rust-сервис): /whoami, ключи оверлея из API, короткий адрес /panel и статика панели.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridgeServer, issueToken } from "../../../modules/bridge/src/server.js";
import { spawnRust, runRust } from "./spawn.mjs";

const BRIDGE_SECRET = "panel-compat-bridge-secret-0123456789-abcdef";
const API_SECRET = "panel-compat-api-secret-0123456789-abcdefghi";
const base = { SHOW_API_SECRET: API_SECRET, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET };
const exp = () => Math.floor(Date.now() / 1000) + 600;
const call = (url, token, body) =>
  fetch(url, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

async function operatorToken() {
  const r = await runRust(["token", "--role", "operator", "--ttl", "1h", "--sub", "owner"], { SHOW_API_SECRET: API_SECRET });
  assert.equal(r.code, 0, r.err);
  return r.out.trim();
}

test("whoami: роль, срок и права (режим — только operator); без токена — 401", async () => {
  const srv = await startBridgeServer({ secret: BRIDGE_SECRET });
  const svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: srv.url });
  try {
    const app = issueToken(API_SECRET, { role: "app", exp: exp(), sub: "site" });
    const r = await call(`${svc.httpUrl}/api/v1/whoami`, app);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      ok: true, role: "app", sub: "site", exp: r.body.exp, modeRole: "operator",
      can: { mode: false, chaos: true, overlayKeys: false, overlayKeysManage: false, director: false, directorManage: false },
      overlayKeys: { enabled: false, manage: false },
      director: { enabled: false },
    });
    assert.ok(r.body.exp > Date.now() / 1000);
    const o = await call(`${svc.httpUrl}/api/v1/whoami`, issueToken(API_SECRET, { role: "overlay", exp: exp() }));
    assert.deepEqual(o.body.can, { mode: false, chaos: false, overlayKeys: false, overlayKeysManage: false, director: false, directorManage: false });
    assert.equal(o.body.sub, null);
    assert.equal((await fetch(`${svc.httpUrl}/api/v1/whoami`)).status, 401);
    const p = await fetch(`${svc.httpUrl}/panel/`, { redirect: "manual" });
    assert.equal(p.status, 302);
    assert.equal(p.headers.get("location"), "/m/web-panel/index.html");
    const page = await fetch(`${svc.httpUrl}/m/web-panel/index.html`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Content-Security-Policy/);
  } finally {
    await svc.close();
    await srv.close();
  }
});

test("ключи оверлея из API: только operator; выдача, список, отзыв; файл 600 без ключей", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-panel-keys-"));
  const file = join(dir, "overlay-keys");
  const srv = await startBridgeServer({ secret: BRIDGE_SECRET });
  const svc = await spawnRust({ ...base, SHOW_BRIDGE_URL: srv.url, SHOW_OVERLAY_KEYS_FILE: file, SHOW_OVERLAY_KEYS_MANAGE: "1" });
  const api = `${svc.httpUrl}/api/v1`;
  try {
    const op = await operatorToken();
    const app = issueToken(API_SECRET, { role: "app", exp: exp(), sub: "site" });
    assert.equal((await call(`${api}/whoami`, app)).body.can.mode, false, "токен app режим не меняет");
    assert.equal((await call(`${api}/overlay-keys`, app)).status, 403);
    assert.equal((await call(`${api}/overlay-keys`, app, { name: "x" })).status, 403);
    assert.deepEqual((await call(`${api}/overlay-keys`, op)).body, { ok: true, manage: true, keys: [] });

    const add = await call(`${api}/overlay-keys`, op, { name: "obs" });
    assert.equal(add.status, 200);
    assert.match(add.body.key, /^ovk_[A-Za-z0-9_-]{43}$/);
    assert.equal(add.body.path, `/overlay?token=${add.body.key}`);
    assert.ok(!readFileSync(file, "utf8").includes(add.body.key));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal((await call(`${api}/state`, add.body.key)).status, 200);
    assert.equal((await call(`${api}/mode`, add.body.key, { mode: "show" })).status, 403, "ключ оверлея не управляет");
    assert.equal((await call(`${api}/overlay-keys`, op, { name: "obs" })).body.reason, "name_taken");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await call(`${api}/overlay-keys`, op, { name: "../etc" })).status, 400);
    const list = await call(`${api}/overlay-keys`, op);
    assert.deepEqual(list.body.keys.map((k) => k.name), ["obs"]);
    assert.match(list.body.keys[0].fp, /^[0-9a-f]{8}$/);

    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual((await call(`${api}/overlay-keys/revoke`, op, { name: "obs" })).body, { ok: true, name: "obs", removed: 1 });
    assert.equal((await call(`${api}/state`, add.body.key)).status, 401, "отзыв сразу");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await call(`${api}/overlay-keys/revoke`, op, { name: "obs" })).status, 404);
    assert.ok(!svc.log().includes(add.body.key), "ключ не в логе");
  } finally {
    await svc.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("без SHOW_OVERLAY_KEYS_MANAGE список только читается; без файла — keys_off; MANAGE без файла — код 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-panel-keys-"));
  const file = join(dir, "overlay-keys");
  const srv = await startBridgeServer({ secret: BRIDGE_SECRET });
  const ro = await spawnRust({ ...base, SHOW_BRIDGE_URL: srv.url, SHOW_OVERLAY_KEYS_FILE: file });
  const none = await spawnRust({ ...base, SHOW_BRIDGE_URL: srv.url });
  try {
    const op = await operatorToken();
    assert.deepEqual((await call(`${ro.httpUrl}/api/v1/overlay-keys`, op)).body, { ok: true, manage: false, keys: [] });
    assert.equal((await call(`${ro.httpUrl}/api/v1/overlay-keys`, op, { name: "obs" })).body.reason, "keys_readonly");
    const w = (await call(`${ro.httpUrl}/api/v1/whoami`, op)).body;
    assert.deepEqual([w.can.overlayKeys, w.can.overlayKeysManage], [true, false]);
    const n = await call(`${none.httpUrl}/api/v1/overlay-keys`, op);
    assert.deepEqual([n.status, n.body.reason], [404, "keys_off"]);
    const bad = await runRust(["serve"], { ...base, SHOW_BRIDGE_URL: srv.url, SHOW_OVERLAY_KEYS_MANAGE: "1" });
    assert.equal(bad.code, 2);
    assert.match(bad.err, /SHOW_OVERLAY_KEYS_FILE/);
  } finally {
    await ro.close();
    await none.close();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
