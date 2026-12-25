/**
 * Паритет живого соединения DonationAlerts Rust ↔ JS (M17): оба клиента подключаются к двойнику (FakeDonationAlerts) и
 * проходят одни и те же обрывы, отказы и поломки — с теми же донатами, причинами и порядком событий.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-live.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createServer as createTlsServer } from "node:tls";
import { DonationAlertsLive, FakeDonationAlerts } from "../../modules/donations/src/index.js";
import { BIN, skip } from "../rust-parity/binary.mjs";

const TIMING = { connect: 3000, retryMin: 20, retryMax: 100, ping: 150, pong: 400 };

async function until(fn, ms = 10_000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) return false;
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}

/** Клиент → события: "подписан", причина потери связи или донат. stop() останавливает. */
const CLIENTS = {
  js({ api, socketUrl, token }, timing, events) {
    const log = (line) => events.push(line.endsWith("подписка на донаты есть") ? "подписан" : line.replace(/; повтор через .*$/, ""));
    const params = { connectTimeoutMs: timing.connect, minMs: timing.retryMin, maxMs: timing.retryMax, pingEveryMs: timing.ping, pongWaitMs: timing.pong };
    const live = new DonationAlertsLive({ token, api, socketUrl, params, log, onEvent: (ev) => events.push(ev) });
    live.start();
    return () => live.stop();
  },
  rust({ api, socketUrl, token, env }, timing, events) {
    const child = spawn(BIN, ["live"], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
    child.stdin.write(`${JSON.stringify({ api, socket: socketUrl, token, timing })}\n`);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { t, reason, ev } = JSON.parse(line);
      if (t !== "connecting") events.push(ev ?? reason ?? "подписан");
    });
    return () => child.kill();
  },
};

/** Запустить клиента, пройти шаги, остановить; события — без остальных полей доната, если их не просят. */
async function withClient(start, settings, timing, steps) {
  const events = [];
  const stop = start(settings, { ...TIMING, ...timing }, events);
  try {
    await steps(events);
    return events;
  } finally {
    stop();
  }
}

for (const [name, start] of Object.entries(CLIENTS)) {
  const o = { skip: name === "rust" && skip };

  test(`DonationAlerts (${name}): донаты до, вместе и после подписки; мусор в кадре; обрывы и отказы — та же причина, донаты идут снова`, o, async () => {
    const fake = new FakeDonationAlerts();
    const settings = await fake.start();
    try {
      fake.donateAround([{ id: 1, amount: 10 }], [{ id: 2, amount: 20 }]);
      const events = await withClient(start, settings, {}, async (seen) => {
        const subscribed = async (n) => assert.ok(await until(() => fake.stats.subscriptions === n && fake.subscribers() === 1 && seen.filter((e) => e === "подписан").length === n), JSON.stringify(seen));
        const donated = async (id) => assert.ok(await until(() => seen.some((e) => e.id === String(id))), JSON.stringify(seen));
        await subscribed(1);
        await donated(2);
        fake.donateAll([{ id: 3, amount: 1.5, currency: "USD", username: "Кот Ёж", message: 'два\nслова и "кавычки" 😀', at: Date.UTC(2026, 11, 12, 9) }, { id: 4, amount: 40 }]);
        await donated(4);
        const alien = JSON.stringify({ result: { channel: "$alerts:donation_1", data: { seq: 1, data: fake.donation({ id: 666, amount: 5 }) } } });
        const joined = fake.message({ type: 1, data: { info: { client: "x" } } });
        fake.send(["мусор", "", "null", "5", alien, joined, '{"id":99,"result":{}}', ...fake.publications([fake.donation({ id: 5, amount: 50 })])].join("\n"));
        await donated(5);
        assert.ok(await until(() => fake.stats.pings >= 2), "в тишине клиент спрашивает сервер");
        fake.freeze();
        await subscribed(2);
        fake.refuseSubscribe(103);
        fake.unsubscribeAll();
        await subscribed(3);
        fake.failNext("/user/oauth", 500);
        fake.dropAll();
        await subscribed(4);
        fake.failNext("/centrifuge/subscribe", 429);
        fake.dropAll();
        await subscribed(5);
        fake.donate({ id: 6, amount: 60 });
        await donated(6);
      });
      assert.deepEqual(
        events.map((e) => e.id ?? e),
        [
          ...["1", "подписан", "2", "3", "4", "5"],
          ...["DonationAlerts: сервер не отвечает", "подписан"],
          ...["DonationAlerts: сервер снял подписку", "DonationAlerts: отказ Centrifugo (код 103)", "подписан"],
          ...["DonationAlerts: сокет закрыт (код 1006)", "DonationAlerts /user/oauth: HTTP 500", "подписан"],
          ...["DonationAlerts: сокет закрыт (код 1006)", "DonationAlerts /centrifuge/subscribe: HTTP 429", "подписан"],
          "6",
        ],
      );
      const { ts, value, ...third } = events.find((e) => e.id === "3");
      assert.deepEqual(third, { source: "donationalerts", id: "3", type: "donation", user: "Кот Ёж", amount: 1.5, currency: "USD", message: 'два слова и "кавычки" 😀' });
      assert.deepEqual([ts, value], [Date.UTC(2026, 11, 12, 9), 135]);
    } finally {
      await fake.close();
    }
  });

  test(`DonationAlerts (${name}): почему не подключились — путь API и код, без токена и адреса`, o, async () => {
    const fake = new FakeDonationAlerts();
    const settings = await fake.start();
    let answer = null;
    const strange = createServer((req, res) => {
      if (answer !== null) res.end(answer);
    });
    const closed = createServer().listen(0, "127.0.0.1");
    await Promise.all([once(strange.listen(0, "127.0.0.1"), "listening"), once(closed, "listening")]);
    const nobody = `http://127.0.0.1:${closed.address().port}`;
    await new Promise((r) => closed.close(r));
    const at = (api) => ({ ...settings, api });
    const strangeApi = `http://127.0.0.1:${strange.address().port}`;
    const failed = (s, timing = {}) => withClient(start, s, timing, async (seen) => assert.ok(await until(() => seen.length >= 2), JSON.stringify(seen)));
    const why = async (s, timing) => {
      const events = await failed(s, timing);
      assert.equal(events[0], events[1], "повтор — с той же причиной");
      return events[0];
    };
    try {
      assert.equal(await why({ ...settings, token: "чужой-токен".replace(/\W/g, "x") }), "DonationAlerts /user/oauth: HTTP 401");
      assert.equal(await why(at(nobody)), "DonationAlerts /user/oauth: ECONNREFUSED");
      assert.equal(await why(at(strangeApi), { connect: 150 }), "DonationAlerts: таймаут подключения");
      answer = "<html>";
      assert.equal(await why(at(strangeApi)), "DonationAlerts /user/oauth: ответ не JSON");
      answer = '{"data":{"id":1}}';
      assert.equal(await why(at(strangeApi)), "DonationAlerts /user/oauth: нет id или токена сокета");
      answer = '{"data":{"id":1,"socket_connection_token":"x"}}';
      assert.equal(await why(at(strangeApi)), "DonationAlerts: сокет закрыт до подписки (код 3500)");
      answer = null;
      fake.channel = "$alerts:donation_другой";
      assert.equal(await why(settings), "DonationAlerts: нет токена канала");
      Object.defineProperty(fake, "socketToken", { get: () => randomUUID() });
      assert.equal(await why(settings), "DonationAlerts: сокет закрыт до подписки (код 3500)");
    } finally {
      strange.closeAllConnections();
      await new Promise((r) => strange.close(r));
      await fake.close();
    }
  });
}

/** Свой центр сертификации и сертификат для localhost: в каталоге dir ca.pem, key.pem, cert.pem. */
function issueCertificate(dir) {
  const make = (name, ...rest) => execFileSync("openssl", ["req", "-x509", "-nodes", "-days", "2", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-subj", `/CN=${name}`, ...rest], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  make("maincraft-test-ca", "-keyout", "ca-key.pem", "-out", "ca.pem");
  make("localhost", "-keyout", "key.pem", "-out", "cert.pem", "-CA", "ca.pem", "-CAkey", "ca-key.pem", "-addext", "subjectAltName=DNS:localhost", "-addext", "basicConstraints=critical,CA:FALSE");
}

test("TLS (rust): чужой сертификат и чужое имя — отказ, свой корневой из SSL_CERT_FILE — донаты по https и wss", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "maincraft-tls-"));
  const fake = new FakeDonationAlerts();
  const { api, token } = await fake.start();
  issueCertificate(dir);
  const open = new Set();
  const front = createTlsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (client) => {
    const back = connect(Number(new URL(api).port), "127.0.0.1");
    for (const s of [client, back]) open.add(s.on("error", () => {}));
    client.pipe(back).pipe(client);
  });
  await once(front.listen(0, "127.0.0.1"), "listening");
  const settings = (host, env) => ({ api: `https://${host}:${front.address().port}/api/v1`, socketUrl: `wss://${host}:${front.address().port}/connection/websocket`, token, env });
  const own = { SSL_CERT_FILE: join(dir, "ca.pem") };
  const first = async (s) => (await withClient(CLIENTS.rust, s, {}, async (seen) => assert.ok(await until(() => seen.length >= 1))))[0];
  try {
    assert.match(await first(settings("localhost", { SSL_CERT_FILE: "" })), /^DonationAlerts \/user\/oauth: invalid peer certificate: UnknownIssuer/);
    assert.match(await first(settings("127.0.0.1", own)), /^DonationAlerts \/user\/oauth: invalid peer certificate: .*not valid for name/i);
    assert.equal(fake.stats.oauth, 0, "до проверки сертификата токен не уходит");
    const events = await withClient(CLIENTS.rust, settings("localhost", own), {}, async (seen) => {
      assert.ok(await until(() => seen.includes("подписан")), JSON.stringify(seen));
      fake.donate({ id: 7, amount: 70 });
      assert.ok(await until(() => seen.length >= 2));
    });
    assert.deepEqual(events.map((e) => e.id ?? e), ["подписан", "7"]);
  } finally {
    for (const s of open) s.destroy();
    front.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
