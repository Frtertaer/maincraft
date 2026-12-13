// Протокол помощника Директора (link.mjs) на подставном DirectorHost и ручных таймерах.
//   node --test rust/director-sidecar/link.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { SidecarLink, SIDECAR } from "./link.mjs";

function fakeTimers() {
  let now = 0;
  let id = 0;
  const list = new Map();
  return {
    setTimeout: (fn, ms) => (list.set(++id, { fn, at: now + ms, every: 0 }), id),
    setInterval: (fn, ms) => (list.set(++id, { fn, at: now + ms, every: ms }), id),
    clearTimeout: (i) => list.delete(i),
    clearInterval: (i) => list.delete(i),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...list.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [i, t] = due;
        now = t.at;
        if (t.every) t.at += t.every;
        else list.delete(i);
        t.fn();
      }
      now = end;
    },
  };
}

function setup() {
  const out = [];
  const timers = fakeTimers();
  const hosts = [];
  const link = new SidecarLink({
    write: (m) => out.push(m),
    timers,
    makeLlm: (cfg) => ({ llmFor: cfg.seed }),
    makeHost: (o) => {
      const h = { o, started: 0, stopped: 0, ups: [], start() { this.started++; }, stop() { this.stopped++; }, onUpstream(m) { this.ups.push(m); }, status: () => ({ enabled: true, active: o.mode() === "show" }) };
      hosts.push(h);
      return h;
    },
  });
  const send = (m) => link.onLine(JSON.stringify(m));
  return { out, timers, hosts, link, send };
}

test("init: DirectorHost с настройками сервиса, ready и статус; повторный init не создаёт второго", () => {
  const { out, hosts, send, timers } = setup();
  send({ t: "init", cfg: { seed: "s1", labels: true, stressMobs: 3, maxAlive: 12, llmDeadlineMs: 900 }, mode: "show", link: true, bot: { entityId: 7 } });
  assert.equal(hosts.length, 1);
  const h = hosts[0];
  assert.equal(h.started, 1);
  assert.deepEqual(h.o.cfg, { seed: "s1", labels: true, stressMobs: 3, maxAlive: 12, llmDeadlineMs: 900, llm: { llmFor: "s1" } });
  assert.equal(h.o.mode(), "show");
  assert.equal(h.o.upstream.open, true);
  assert.deepEqual(h.ups, [{ t: "bot.status", d: { entityId: 7 } }]);
  assert.equal(out[0].t, "ready");
  assert.equal(out[1].t, "status");
  assert.equal(out[1].d.active, true);
  send({ t: "init", cfg: {}, mode: "clean" });
  assert.equal(hosts.length, 1);
  timers.advance(SIDECAR.statusMs * 3);
  assert.equal(out.filter((m) => m.t === "status").length, 4, "статус раз в секунду");
});

test("мир, режим, связь и bot.status доходят до DirectorHost", () => {
  const { hosts, send } = setup();
  send({ t: "init", cfg: {}, mode: "clean", link: false });
  const h = hosts[0];
  send({ t: "world", ready: true, tick: 42, entities: [{ id: 7, type: "player", x: 1, y: 64, z: 2 }] });
  assert.deepEqual(h.o.upstream.world, { ready: true, tick: 42, entities: [{ id: 7, type: "player", x: 1, y: 64, z: 2 }] });
  send({ t: "mode", mode: "show" });
  assert.equal(h.o.mode(), "show");
  send({ t: "mode", mode: "chaos" });
  assert.equal(h.o.mode(), "show", "незнакомый режим не принимается");
  send({ t: "link", open: true });
  assert.equal(h.o.upstream.open, true);
  send({ t: "bot", d: { entityId: 9 } });
  assert.deepEqual(h.ups.at(-1), { t: "bot.status", d: { entityId: 9 } });
});

test("control.director: запрос сервису, ответ по id; без связи — upstream_down; молчание — timeout", async () => {
  const { out, hosts, send, timers, link } = setup();
  send({ t: "init", cfg: {}, mode: "show", link: true });
  const up = hosts[0].o.upstream;
  const p = up.control("control.director", { op: "terrain", x0: 0 }, { timeoutMs: 8000 });
  const req = out.find((m) => m.t === "control");
  assert.deepEqual([req.d, req.timeoutMs], [{ op: "terrain", x0: 0 }, 8000]);
  send({ t: "ack", id: req.id, res: { ok: true, data: { w: 1 } } });
  assert.deepEqual(await p, { ok: true, data: { w: 1 } });
  send({ t: "ack", id: req.id, res: { ok: true } });
  assert.equal(link.counts.lateAcks, 1, "второй ответ на тот же id — поздний");

  assert.deepEqual(await up.control("control.chaos", {}), { ok: false, reason: "unsupported" }, "помощник шлёт только control.director");
  send({ t: "link", open: false });
  assert.deepEqual(await up.control("control.director", { op: "frame" }), { ok: false, reason: "upstream_down" });

  send({ t: "link", open: true });
  const slow = up.control("control.director", { op: "frame" }, { timeoutMs: 4000 });
  timers.advance(4000 + SIDECAR.ackSlackMs);
  assert.deepEqual(await slow, { ok: false, reason: "timeout" });
  assert.equal(link.counts.timeouts, 1);
});

test("publish: director.state и persona.update с флагом журнала; log — строкой", () => {
  const { out, hosts, send } = setup();
  send({ t: "init", cfg: {}, mode: "show", link: true });
  const o = hosts[0].o;
  o.publish("director.state", { alive: 3 }, { log: false });
  o.publish("persona.update", { entityId: 5, line: "…" });
  o.log("Директор: включён");
  assert.deepEqual(out.slice(-3), [
    { t: "publish", type: "director.state", d: { alive: 3 }, log: false },
    { t: "publish", type: "persona.update", d: { entityId: 5, line: "…" }, log: true },
    { t: "log", line: "Директор: включён" },
  ]);
});

test("мусор и незнакомое не ломают помощника; stop останавливает Директора и отвечает ждущим", async () => {
  const { hosts, send, link } = setup();
  link.onLine("не json");
  link.onLine("[1]");
  send({ t: "exec", cmd: "rm" });
  assert.equal(link.counts.bad, 3);
  send({ t: "init", cfg: {}, mode: "show", link: true });
  const p = hosts[0].o.upstream.control("control.director", { op: "frame" });
  send({ t: "stop" });
  assert.equal(hosts[0].stopped, 1);
  assert.deepEqual(await p, { ok: false, reason: "stopped" });
  assert.equal(link.stopped, true);
  send({ t: "mode", mode: "clean" });
  assert.equal(hosts[0].o.mode(), "show", "после stop строки не принимаются");
});

test("config: пауза и снова работа; init с paused не запускает Директора", () => {
  const { out, hosts, send } = setup();
  send({ t: "init", cfg: { seed: "p" }, paused: true, mode: "show", link: true });
  const h = hosts[0];
  assert.equal(h.started, 0, "init на паузе — хост не запущен");
  assert.equal(out.find((m) => m.t === "status").d.paused, true);
  send({ t: "config", paused: false });
  assert.equal(h.started, 1);
  send({ t: "config", paused: false });
  assert.equal(h.started, 1, "повтор — второго запуска нет");
  send({ t: "config", paused: true });
  assert.equal(h.stopped, 1);
  const st = out.filter((m) => m.t === "status").at(-1).d;
  assert.equal(st.paused, true);
  assert.equal(st.settings.maxAlive, 30);
  assert.equal("seed" in st.settings, false, "зерно — только в status хоста");
  assert.ok(out.some((m) => m.t === "log" && m.line === "Директор: пауза"));
});

test("config: хост без внутренностей DirectorHost пересоздаётся с новыми настройками, зерно не меняется", () => {
  const { hosts, send } = setup();
  send({ t: "init", cfg: { seed: "z", maxAlive: 10 }, mode: "show", link: true });
  send({ t: "config", cfg: { seed: "чужое", maxAlive: 20, labels: true } });
  assert.equal(hosts.length, 2);
  assert.equal(hosts[0].stopped, 1);
  assert.equal(hosts[1].started, 1);
  assert.equal(hosts[1].o.cfg.maxAlive, 20);
  assert.equal(hosts[1].o.cfg.labels, true);
  assert.equal(hosts[1].o.cfg.seed, "z");
  send({ t: "config", cfg: { maxAlive: 20, labels: true } });
  assert.equal(hosts.length, 2, "те же настройки — хост не трогается");
});

test("config до init — мусор, не падение", () => {
  const { send, link } = setup();
  send({ t: "config", paused: true });
  assert.equal(link.counts.bad, 1);
});

test("config с настоящим DirectorHost: новая сцена с новыми настройками, матрица и немезиды остаются", async () => {
  const { DirectorHost } = await import("../../modules/show-service/src/director-host.js");
  const timers = fakeTimers();
  const out = [];
  let host;
  const link = new SidecarLink({
    write: (m) => out.push(m),
    timers,
    makeLlm: () => null,
    makeHost: (o) => (host = new DirectorHost({ ...o, timers, now: () => 0 })),
  });
  const send = (m) => link.onLine(JSON.stringify(m));
  send({ t: "init", cfg: { seed: "real", maxAlive: 30, llmDeadlineMs: 1500 }, mode: "show", link: true });
  // структура, на которую опирается перенастройка: если M16 её поменяет, этот тест покажет
  assert.equal(typeof host.deactivate, "function");
  assert.equal(typeof host.newLive, "function");
  assert.equal(host.cfg.maxAlive, 30);
  const live0 = host.live;
  const matrix = live0.matrix;
  host.active = true; // как будто сцена шла
  send({ t: "config", cfg: { maxAlive: 12, labels: true, stressMobs: 4, llmDeadlineMs: 900 } });
  assert.equal(host.cfg.maxAlive, 12);
  assert.equal(host.cfg.labels, true);
  assert.equal(host.cfg.stressMobs, 4);
  assert.equal(host.engine.llmDeadlineMs, 900);
  assert.equal(host.active, false, "сцена сброшена, в следующем тике соберётся заново");
  assert.notEqual(host.live, live0);
  assert.deepEqual(host.live.matrix.toJSON(), matrix.toJSON(), "матрица контрмер перешла в новую сцену");
  const st = out.filter((m) => m.t === "status").at(-1).d;
  assert.equal(st.enabled, true);
  assert.equal(st.stress, 4);
  assert.deepEqual(st.settings, { labels: true, stressMobs: 4, maxAlive: 12, llmDeadlineMs: 900, llmTimeoutMs: 4000 });
  send({ t: "config", paused: true });
  assert.equal(host.running, false);
  send({ t: "config", paused: false });
  assert.equal(host.running, true);
  send({ t: "stop" });
  assert.equal(host.running, false);
});
