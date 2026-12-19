import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../core/src/rng.js";
import {
  LIMITS,
  ROLES,
  ProtocolError,
  decode,
  encode,
  encodeBatch,
  envelope,
  unpack,
  utf8Length,
  grantedChannels,
  canWrite,
  isRole,
  channelOf,
  WorldTracker,
  WorldState,
  splitKeyframe,
  quantizeEntity,
} from "../src/protocol.js";

test("decode: конверт проверяется, ошибки с кодами", () => {
  const ok = decode(encode(envelope("chaos.event", { id: 1 }, 5, 10, 123)));
  assert.equal(ok.t, "chaos.event");
  assert.equal(ok.seq, 5);
  const code = (text) => {
    try {
      decode(text);
      return null;
    } catch (e) {
      assert.ok(e instanceof ProtocolError);
      return e.code;
    }
  };
  assert.equal(code("{"), "bad_json");
  assert.equal(code("[1]"), "bad_envelope");
  assert.equal(code("null"), "bad_envelope");
  assert.equal(code(JSON.stringify({ v: 2, t: "ping", d: {} })), "bad_version");
  assert.equal(code(JSON.stringify({ v: 1, t: "Ping", d: {} })), "bad_type");
  assert.equal(code(JSON.stringify({ v: 1, t: "ping.x.y", d: {} })), "bad_type");
  assert.equal(code(JSON.stringify({ v: 1, t: "ping" })), "bad_envelope");
  assert.equal(code(JSON.stringify({ v: 1, t: "ping", d: [] })), "bad_envelope");
  assert.equal(code(JSON.stringify({ v: 1, t: "batch", d: {} })), "bad_envelope");
});

test("encodeBatch: склейка строк — валидный JSON с исходными сообщениями по порядку", () => {
  const msgs = [envelope("bot.status", { hp: 20, name: "Стример \"бот\"" }, 1, 7, 9), envelope("chaos.event", { id: "a", text: "😀\n" }, 2, 7, 9)];
  const text = encodeBatch(msgs.map(encode), 2, 7, 9);
  const m = decode(text);
  assert.equal(m.t, "batch");
  assert.equal(m.seq, 2);
  assert.deepEqual(unpack(m), msgs);
  assert.deepEqual(unpack(decode(encode(msgs[0]))), [msgs[0]]);
});

test("utf8Length совпадает с Buffer.byteLength на случайных строках (кириллица, эмодзи, суррогаты)", () => {
  const rng = new Rng(42);
  const alphabet = ["a", "Ж", "€", "😀", "\u0000", "\n", "\"", "ё", "𝄞", "z"];
  for (let i = 0; i < 500; i++) {
    let s = "";
    const n = rng.int(0, 40);
    for (let k = 0; k < n; k++) s += alphabet[rng.int(0, alphabet.length - 1)];
    assert.equal(utf8Length(s), Buffer.byteLength(s, "utf8"), JSON.stringify(s));
  }
});

test("роли: overlay только читает и без telemetry; app пишет control.* без режима; operator ещё и режим; tool читает всё без control", () => {
  assert.deepEqual(grantedChannels("overlay"), ["world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"]);
  assert.deepEqual(grantedChannels("overlay", ["world", "telemetry", "control"]), ["world"]);
  assert.ok(grantedChannels("app").includes("control"));
  assert.ok(!grantedChannels("tool").includes("control"));
  assert.ok(grantedChannels("tool").includes("telemetry"));
  assert.deepEqual(grantedChannels("hacker"), []);
  // ключи прототипа — не роли (раньше ROLES["toString"] находился через прототип объекта)
  for (const r of ["toString", "__proto__", "constructor"]) {
    assert.deepEqual(grantedChannels(r), [], r);
    assert.equal(canWrite(r, "control.chaos"), false, r);
    assert.equal(isRole(r), false, r);
  }
  assert.equal(isRole("moderator"), true);
  assert.equal(canWrite("overlay", "control.chaos"), false);
  assert.equal(canWrite("tool", "control.chaos"), false);
  assert.equal(canWrite("app", "control.chaos"), true);
  assert.equal(canWrite("app", "control.console"), false);
  // внешний критик, раунд 0: токен сайта (app) не должен включать SHOW MODE — это право консоли владельца
  assert.equal(canWrite("app", "control.mode"), false);
  assert.equal(canWrite("operator", "control.mode"), true);
  for (const t of ["control.chaos", "control.director", "control.bot"]) assert.equal(canWrite("operator", t), canWrite("app", t), t);
  assert.equal(canWrite("operator", "control.console"), false);
  assert.deepEqual(grantedChannels("operator"), grantedChannels("app"));
  assert.equal(canWrite("overlay", "control.mode"), false);
  assert.equal(canWrite("tool", "control.mode"), false);
  assert.equal(channelOf("world.delta"), "world");
  assert.equal(channelOf("donation.event"), "donation");
  assert.equal(channelOf("donation.text"), "donation");
  assert.deepEqual(grantedChannels("moderator"), ["mode", "donation"], "модератор видит только донаты и режим");
  for (const t of ["control.chaos", "control.director", "control.bot", "control.mode"]) assert.equal(canWrite("moderator", t), false, t);
  assert.equal(channelOf("welcome"), null);
  assert.equal(channelOf("batch"), null);
  for (const r of Object.values(ROLES)) for (const ch of r.read) assert.ok(typeof ch === "string");
});

/** Случайный мир: сущности появляются, двигаются, получают урон и исчезают. */
function randomWorld(rng, ticks, maxEntities = 60) {
  const alive = new Map();
  let nextId = 1;
  const frames = [];
  for (let t = 0; t < ticks; t++) {
    if (alive.size < maxEntities && rng.float() < 0.3) {
      const id = nextId++;
      alive.set(id, { id, type: ["zombie", "skeleton", "warden", "player"][rng.int(0, 3)], x: rng.range(-50, 50), y: 64, z: rng.range(-50, 50), yaw: rng.range(-180, 180), hp: 20, maxHp: 20, flags: 0 });
    }
    for (const e of alive.values()) {
      if (rng.float() < 0.5) {
        e.x += rng.range(-0.3, 0.3);
        e.z += rng.range(-0.3, 0.3);
        e.yaw = rng.range(-180, 180);
      }
      if (rng.float() < 0.02) e.hp = Math.max(0, e.hp - rng.int(1, 6));
      if (rng.float() < 0.03) e.flags ^= 1 << rng.int(0, 3);
    }
    for (const [id, e] of alive) if (e.hp <= 0 || rng.float() < 0.01) alive.delete(id);
    frames.push([...alive.values()].map((e) => ({ ...e })));
  }
  return frames;
}

test("WorldTracker → keyframe + delta → WorldState: состояние клиента совпадает с сервером каждый тик", () => {
  const rng = new Rng(7);
  const frames = randomWorld(rng, 400);
  const server = new WorldTracker();
  const client = new WorldState();
  let deltas = 0;
  let sentBytes = 0;
  let fullBytes = 0;
  for (let t = 0; t < frames.length; t++) {
    const delta = server.update(frames[t]);
    if (t === 0 || t % 100 === 0) {
      for (const part of splitKeyframe(server.list(), t, 4096)) client.applyKeyframe(JSON.parse(JSON.stringify(part)), t);
    } else if (delta) {
      client.applyDelta(JSON.parse(JSON.stringify(delta)), t);
      deltas++;
      sentBytes += JSON.stringify(delta).length;
    }
    fullBytes += JSON.stringify(server.list()).length;
    const want = new Map(frames[t].map((e) => [e.id, quantizeEntity(e)]));
    assert.equal(client.entities.size, want.size, `тик ${t}`);
    for (const [id, e] of want) assert.deepEqual(client.entities.get(id), e, `тик ${t}, сущность ${id}`);
  }
  assert.ok(deltas > 300);
  // delta несёт только изменившиеся поля: заметно меньше полного списка
  assert.ok(sentBytes < fullBytes * 0.6, `${sentBytes} против ${fullBytes}`);
});

test("delta идемпотентна: повторное применение того же delta не меняет мир", () => {
  const rng = new Rng(11);
  const frames = randomWorld(rng, 60);
  const server = new WorldTracker();
  const a = new WorldState();
  const b = new WorldState();
  for (let t = 0; t < frames.length; t++) {
    const delta = server.update(frames[t]);
    if (t === 0) {
      for (const part of splitKeyframe(server.list(), 1)) {
        a.applyKeyframe(part);
        b.applyKeyframe(part);
      }
    } else if (delta) {
      a.applyDelta(structuredClone(delta));
      b.applyDelta(structuredClone(delta));
      b.applyDelta(structuredClone(delta));
    }
  }
  assert.deepEqual([...b.entities.entries()], [...a.entities.entries()]);
});

test("splitKeyframe: каждая часть в конверте ≤ 64 KiB, сборка даёт исходный список; потерянная часть не портит мир", () => {
  const ents = [];
  for (let i = 0; i < 3000; i++) ents.push(quantizeEntity({ id: i, type: "zombie_villager", x: i * 1.23456, y: 64.5, z: -i, yaw: 12.34, hp: 20, maxHp: 20, flags: i & 15 }));
  const parts = splitKeyframe(ents, 9);
  assert.ok(parts.length >= 3, `частей ${parts.length}`);
  for (const p of parts) {
    const text = encode(envelope("world.keyframe", p, 123456789, 987654, 1796600000123));
    assert.ok(utf8Length(text) <= LIMITS.maxFrameBytes, `${utf8Length(text)}`);
    assert.equal(p.parts, parts.length);
  }
  const ws = new WorldState();
  parts.forEach((p, i) => assert.equal(ws.applyKeyframe(p, 5), i === parts.length - 1));
  assert.deepEqual(ws.list(), ents);
  // часть 1 потерялась: мир остаётся прежним, следующий keyframe собирается заново
  const ws2 = new WorldState();
  assert.equal(ws2.applyKeyframe(parts[0]), false);
  assert.equal(ws2.applyKeyframe(parts[2]), false);
  assert.equal(ws2.ready, false);
  assert.equal(ws2.applyDelta({ entities: [{ id: 1, x: 0 }] }), false, "delta до первого keyframe не применяется");
  for (const p of parts) ws2.applyKeyframe(p);
  assert.equal(ws2.entities.size, 3000);
  assert.throws(() => splitKeyframe([{ id: 1, type: "x".repeat(70000) }], 1), (e) => e.code === "entity_too_big");
});
