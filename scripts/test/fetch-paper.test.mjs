// server-pack/scripts/fetch-paper.mjs без сети: подставной fetch и поддельная java. Настоящую сборку скачивают
// build-plugin.sh и живые проверки.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PINNED, fetchPaper } from "../../server-pack/scripts/fetch-paper.mjs";

const JAR = Buffer.from("paperclip");
const SHA = createHash("sha256").update(JAR).digest("hex");
const URL_133 = "https://fill-data.papermc.io/v1/objects/x/paper-9.9-7.jar";
const pinned = { "9.9-7": { name: "paper-9.9-7.jar", size: JAR.length, sha256: SHA, url: URL_133 } };

/** Каталог, поддельная java (раскладывает библиотеки, считает запуски) и fetch, отвечающий по списку: статус, тело или обрыв. */
function rig(t, answers) {
  const dir = mkdtempSync(join(tmpdir(), "fetch-paper-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const java = join(dir, "java");
  writeFileSync(java, `#!/bin/sh\necho run >> "${dir}/java.log"\nmkdir -p versions libraries\n`);
  chmodSync(java, 0o755);
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(String(url));
    const a = answers.shift();
    if (a === undefined) throw new Error("лишний запрос");
    if (a === "reset") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    return typeof a === "number" ? new Response("", { status: a }) : new Response(a);
  };
  const run = (o = {}) => fetchPaper({ version: "9.9", build: 7, dir, java, pinned, net: { fetchFn, pauses: [1, 1, 1] }, ...o });
  return { dir, asked, run };
}

test("известная сборка: адрес и SHA-256 — из скрипта, API не спрашивается; второй раз сеть не нужна", { skip: process.platform === "win32" && "поддельная java — скрипт sh" }, async (t) => {
  const { dir, asked, run } = rig(t, [JAR]);
  const r = await run();
  assert.deepEqual(asked, [URL_133]);
  assert.deepEqual([r.sha256, r.jar, r.libraries], [SHA, join(dir, "paper-9.9-7/paper-9.9-7.jar"), join(dir, "paper-9.9-7/libraries")]);
  assert.deepEqual(await run(), r);
  assert.equal(asked.length, 1, "повторный вызов — без сети");
  assert.equal(readFileSync(join(dir, "java.log"), "utf8"), "run\n", "библиотеки раскладываются один раз");
});

test("испорченный jar в кеше скачивается заново; чужой файл вместо сборки — ошибка, в кеш не попадает", { skip: process.platform === "win32" && "поддельная java — скрипт sh" }, async (t) => {
  const { dir, asked, run } = rig(t, [JAR, JAR, Buffer.from("подмена12"), Buffer.from("paperclig")]);
  const { jar } = await run();
  writeFileSync(jar, "обрыв");
  await run();
  assert.equal(asked.length, 2);
  assert.ok(readFileSync(jar).equals(JAR));
  rmSync(jar);
  await assert.rejects(run(), /размер 16, ожидался 9/);
  await assert.rejects(run(), /SHA-256 не совпал/);
  assert.deepEqual(readdirSync(join(dir, "paper-9.9-7")).sort(), ["libraries", "versions"]);
});

test("обрыв, 429 и 5xx — до трёх повторов; 404 — сразу ошибка с адресом", { skip: process.platform === "win32" && "поддельная java — скрипт sh" }, async (t) => {
  t.mock.method(console, "error", () => {});
  const shaky = rig(t, ["reset", 429, 503, JAR]);
  await shaky.run();
  assert.equal(shaky.asked.length, 4);
  const down = rig(t, [503, 503, 503, 503, JAR]);
  await assert.rejects(down.run(), /fill-data\.papermc\.io: HTTP 503/);
  assert.equal(down.asked.length, 4);
  const gone = rig(t, [404, JAR]);
  await assert.rejects(gone.run(), /fill-data\.papermc\.io: HTTP 404/);
  assert.equal(gone.asked.length, 1);
  assert.ok(!existsSync(join(gone.dir, "java.log")), "без jar ничего не раскладывается");
});

test("другая сборка: адрес и сумма — из API PaperMC; нет сборки или суммы — ошибка", { skip: process.platform === "win32" && "поддельная java — скрипт sh" }, async (t) => {
  const build = (checksums) => JSON.stringify([{ id: 8, downloads: { "server:default": { name: "paper-9.9-8.jar", size: JAR.length, checksums, url: "https://fill-data.papermc.io/8.jar" } } }]);
  const { asked, run } = rig(t, [build({ sha256: SHA }), JAR, build({ sha256: SHA }), build({})]);
  const r = await run({ build: 8 });
  assert.equal(r.sha256, SHA);
  assert.deepEqual(asked, ["https://fill.papermc.io/v3/projects/paper/versions/9.9/builds", "https://fill-data.papermc.io/8.jar"]);
  await assert.rejects(run({ build: 9 }), /нет сборки 9\.9-9/);
  await assert.rejects(run({ build: 8 }), /без контрольной суммы/);
});

test("закреплена сборка сервера владельца: 1.21.1-133, адрес содержит её SHA-256", () => {
  assert.deepEqual(Object.keys(PINNED), ["1.21.1-133"]);
  const p = PINNED["1.21.1-133"];
  assert.match(p.sha256, /^[0-9a-f]{64}$/);
  assert.equal(p.url, `https://fill-data.papermc.io/v1/objects/${p.sha256}/${p.name}`);
});
