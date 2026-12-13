/**
 * ИИ-Директор при Rust-сервисе (SHOW_DIRECTOR=1): сервис запускает Node-помощника rust/director-sidecar с тем же
 * DirectorHost, что у Node-сервиса, а «плагин» — мост из modules/bridge с семантикой DirectorHost.java (как в
 * modules/show-service/test/director-host.test.mjs): срез рельефа, кадр spawn/orders/despawn → ack, clear.
 *
 *   (cd rust && cargo build --release) && node --test rust/show-service/compat/director.compat.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { startBridgeServer, issueToken } from "../../../modules/bridge/src/server.js";
import { BridgeClient } from "../../../modules/bridge/src/client.js";
import { CELL } from "../../../modules/ai-director/live/terrain.js";
import { spawnRust, runRust } from "./spawn.mjs";

const BRIDGE_SECRET = "director-compat-bridge-secret-0123456789-ab";
const API_SECRET = "director-compat-api-secret-0123456789-abcdef";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 8000, step = 25) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Срез как у TerrainSlice.toJson(): ровный пол, стена вдоль z = 30 с проходом при |x| < 4. */
function slice({ x0, z0, w, d, refY = 64 }) {
  const cls = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      cls[i] = z0 + gz === 30 && Math.abs(x0 + gx) >= 4 ? CELL.wall : CELL.floor;
      if (cls[i] === CELL.floor) reached++;
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: b64(cls), dy: b64(new Uint8Array(dy.buffer)) };
}

/** Мост «как у плагина»: мир 20 Гц со стримером 7 и мобами Директора (флаг 16), control.director как в Java. */
async function fakePaper() {
  const st = { tick: 0, nextId: 1000, mobs: new Map(), events: [], frames: 0, terrains: 0, spawned: 0, endAll: 0, framesInClean: 0 };
  const streamer = { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
  let srv;
  const frame = (d) => {
    if (srv.hub.mode !== "show") st.framesInClean++;
    st.frames++;
    for (const id of d.despawn ?? []) st.mobs.delete(id);
    const spawned = [];
    const failed = [];
    for (const s of d.spawn ?? []) {
      if (st.mobs.size >= 32) {
        failed.push({ did: s.did, reason: "capacity" });
        continue;
      }
      const id = st.nextId++;
      st.mobs.set(id, { id, kind: s.kind, x: s.x, y: s.y, z: s.z, mode: "engage", goal: null });
      st.spawned++;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of d.orders ?? []) {
      const m = st.mobs.get(o.id);
      if (!m) missing.push(o.id);
      else {
        m.mode = o.mode;
        if (o.mode === "move") m.goal = { x: o.x, z: o.z };
      }
    }
    return { ok: true, data: { spawned, failed, missing, alive: st.mobs.size, events: st.events.splice(0, 256), dirty: false } };
  };
  srv = await startBridgeServer({
    secret: BRIDGE_SECRET,
    controls: {
      "control.director": (d) => {
        if (d.op === "terrain") {
          st.terrains++;
          return { ok: true, data: slice(d) };
        }
        if (d.op === "clear") {
          st.mobs.clear();
          return { ok: true, data: { removed: 0 } };
        }
        if (d.op === "frame") return frame(d);
        return { ok: false, reason: "unknown_op" };
      },
    },
  });
  srv.hub.onMode((mode) => {
    if (mode === "clean") {
      st.endAll++;
      st.mobs.clear();
    }
  });
  const timer = setInterval(() => {
    st.tick++;
    srv.hub.tick = st.tick;
    streamer.x = 0.5 + Math.sin(st.tick / 60) * 3;
    streamer.z = 0.5 + Math.cos(st.tick / 60) * 3;
    for (const m of st.mobs.values()) {
      const tx = m.mode === "engage" ? streamer.x : m.goal?.x;
      const tz = m.mode === "engage" ? streamer.z : m.goal?.z;
      if (tx != null) {
        const dx = tx - m.x;
        const dz = tz - m.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 1e-6) {
          m.x += (dx / dist) * Math.min(dist, 0.12);
          m.z += (dz / dist) * Math.min(dist, 0.12);
        }
      }
    }
    const ents = [{ ...streamer }];
    for (const m of st.mobs.values()) ents.push({ id: m.id, type: m.kind, x: m.x, y: m.y, z: m.z, yaw: 0, hp: 20, maxHp: 20, flags: 16 });
    srv.hub.world(ents);
    if (st.tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 20, maxHealth: 20, food: 20, inventory: [], curses: [] });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return {
    srv,
    st,
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}

function tokens() {
  const exp = Math.floor(Date.now() / 1000) + 600;
  return { operator: issueToken(API_SECRET, { role: "operator", exp, sub: "owner" }), overlay: issueToken(API_SECRET, { role: "overlay", exp }) };
}

const base = (plugin) => ({
  SHOW_API_SECRET: API_SECRET,
  SHOW_BRIDGE_URL: plugin.srv.url,
  MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
  SHOW_DIRECTOR: "1",
  SHOW_DIRECTOR_SEED: "rust-director-compat",
  SHOW_DIRECTOR_STRESS: "8",
  SHOW_DIRECTOR_MAX_ALIVE: "16",
});

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("Директор при Rust-сервисе: SHOW MODE ведёт мобов, CLEAN RUN молчит, помощник без секретов и перезапускается", { timeout: 90_000 }, async () => {
  const plugin = await fakePaper();
  const svc = await spawnRust(base(plugin));
  const t = tokens();
  const seen = [];
  const overlay = new BridgeClient({ url: svc.url, token: t.overlay, role: "overlay", onMessage: (m) => seen.push(m) });
  const op = new BridgeClient({ url: svc.url, token: t.operator, role: "operator" });
  const state = () => fetch(`${svc.httpUrl}/api/v1/state`, { headers: { authorization: `Bearer ${t.overlay}` } }).then((r) => r.json());
  try {
    await svc.ready(t.overlay);
    overlay.start();
    op.start();
    assert.ok(await until(() => overlay.state === "open" && op.state === "open"), "клиенты подключились");

    // помощник поднялся, но в CLEAN RUN Директор не активен и наверх ничего не шлёт
    const st0 = await until(async () => {
      const s = await state();
      return s.directorHost?.process?.state === "running" ? s : null;
    });
    assert.ok(st0, "помощник Директора запущен");
    assert.equal(st0.directorHost.enabled, true);
    assert.equal(st0.directorHost.active, false, "CLEAN RUN: Директор выключен");
    await sleep(600);
    assert.equal(plugin.st.frames, 0, "в CLEAN RUN кадров нет");

    // секретов у помощника нет: окружение — только PATH, HOME, MAINCRAFT_MODULES, NODE_ENV
    const pid = st0.directorHost.process.pid;
    assert.ok(Number.isInteger(pid) && pidAlive(pid));
    if (existsSync(`/proc/${pid}/environ`)) {
      const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((l) => l.split("=")[0]);
      for (const k of env) assert.ok(["PATH", "HOME", "MAINCRAFT_MODULES", "NODE_ENV"].includes(k), `лишняя переменная у помощника: ${k}`);
      const raw = readFileSync(`/proc/${pid}/environ`, "utf8");
      assert.ok(!raw.includes(API_SECRET) && !raw.includes(BRIDGE_SECRET), "секреты сервиса не у помощника");
    }

    // SHOW MODE: срез, кадры, мобы, состояние и карточки — вниз оверлею
    const r = await op.control("control.mode", { mode: "show" });
    assert.equal(r.ok, true);
    assert.ok(await until(() => plugin.st.terrains > 0 && plugin.st.spawned >= 4, 15_000), `Директор работает: срезов ${plugin.st.terrains}, мобов ${plugin.st.spawned}`);
    assert.ok(await until(() => seen.some((m) => m.t === "director.state") && seen.some((m) => m.t === "persona.update"), 15_000), "director.state и persona.update дошли до оверлея");
    const st1 = await until(async () => {
      const s = await state();
      return s.directorHost?.active && s.directorHost.counts?.acked > 0 ? s : null;
    });
    assert.ok(st1, "в /state Директор активен и получил ответы плагина");
    assert.equal(st1.directorHost.seed, "rust-director-compat");
    assert.equal(st1.directorHost.labels, false, "подписи над мобами по умолчанию выключены");
    assert.equal(st1.directorHost.process.cleanRefused, 0);

    // чужие кадры Директора при Директоре сервиса — отказ, как у Node-сервиса
    const foreign = await op.control("control.director", { op: "clear" });
    assert.deepEqual([foreign.ok, foreign.reason], [false, "service_director"]);

    // CLEAN RUN: плагин снимает мобов, Директор выключается, новых кадров и реплик нет
    assert.equal((await op.control("control.mode", { mode: "clean" })).ok, true);
    assert.ok(await until(async () => (await state()).directorHost?.active === false), "Директор выключился в CLEAN RUN");
    await sleep(500);
    const frames = plugin.st.frames;
    const personas = seen.filter((m) => m.t === "persona.update").length;
    await sleep(1500);
    assert.equal(plugin.st.frames, frames, "в CLEAN RUN кадры не уходят");
    assert.equal(plugin.st.framesInClean, 0, "плагин не получил ни одного кадра в CLEAN RUN");
    assert.equal(seen.filter((m) => m.t === "persona.update").length, personas, "реплик в CLEAN RUN нет");

    // помощник упал — сервис его перезапускает, Директор снова работает в SHOW MODE
    process.kill(pid, "SIGKILL");
    const st2 = await until(async () => {
      const s = await state();
      return s.directorHost?.process?.starts >= 2 && s.directorHost.process.state === "running" ? s : null;
    }, 10_000);
    assert.ok(st2, "помощник перезапущен");
    assert.notEqual(st2.directorHost.process.pid, pid);
    assert.match(st2.directorHost.process.lastExit, /сигнал 9/);
    assert.equal((await svc.health()).upstream, "open", "сервис и связь с плагином пережили падение помощника");
    const before = plugin.st.frames;
    assert.equal((await op.control("control.mode", { mode: "show" })).ok, true);
    assert.ok(await until(() => plugin.st.frames > before + 5, 15_000), "после перезапуска Директор снова шлёт кадры");

    // остановка сервиса останавливает и помощника
    const pid2 = st2.directorHost.process.pid;
    overlay.stop();
    op.stop();
    const c = await svc.close();
    assert.equal(c.code, 0);
    assert.ok(await until(() => !pidAlive(pid2), 5000), "помощник вышел вместе с сервисом");
  } finally {
    overlay.stop();
    op.stop();
    await svc.close().catch(() => {});
    await plugin.close();
  }
});

test("Директор при Rust-сервисе: ошибки настроек — код 2 без секретов в тексте", async () => {
  const env = { SHOW_API_SECRET: API_SECRET, SHOW_BRIDGE_URL: "ws://127.0.0.1:9/bridge", MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET, SHOW_DIRECTOR: "1" };
  const cases = [
    [{ SHOW_DIRECTOR_NODE: "/nonexistent/node" }, /Node\.js/],
    [{ SHOW_DIRECTOR_SEED: "s".repeat(65) }, /SHOW_DIRECTOR_SEED/],
    [{ SHOW_DIRECTOR_MAX_ALIVE: "0" }, /SHOW_DIRECTOR_MAX_ALIVE/],
    [{ SHOW_DIRECTOR_SIDECAR: "/nonexistent/sidecar.mjs" }, /SHOW_DIRECTOR_SIDECAR/],
    [{ CE_LLM_PROVIDER: "gpt" }, /CE_LLM_PROVIDER/],
    [{ CE_LLM_PROVIDER: "openai", CE_LLM_KEY_ENV: "SHOW_API_SECRET" }, /CE_LLM_KEY_ENV/],
  ];
  for (const [extra, re] of cases) {
    const r = await runRust(["serve"], { ...env, SHOW_STATIC_ROOT: new URL("../../../modules", import.meta.url).pathname, ...extra });
    assert.equal(r.code, 2, JSON.stringify(extra));
    assert.match(r.err + r.out, re);
    assert.ok(!(r.err + r.out).includes(API_SECRET) && !(r.err + r.out).includes(BRIDGE_SECRET));
  }
  // донаты по-прежнему ждут переноса (после фильтра M15 в PR #8)
  const d = await runRust(["serve"], { ...env, SHOW_DIRECTOR: "0", SHOW_DONATIONS: "1", SHOW_STATIC_ROOT: new URL("../../../modules", import.meta.url).pathname });
  assert.equal(d.code, 2);
  assert.match(d.err + d.out, /SHOW_DONATIONS/);
});
