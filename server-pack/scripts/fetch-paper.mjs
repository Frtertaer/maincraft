#!/usr/bin/env node
/**
 * Скачивает сборку Paper, проверяет SHA-256 и размер, раскладывает библиотеки сервера (режим paperclip.patchonly:
 * скачивается jar Mojang, применяются патчи, сервер не стартует).
 *
 * Нужна для двух вещей:
 *   - сборки плагина без доступа к repo.papermc.io: API-классы берутся из библиотек этой же сборки
 *     (gradle -PpaperLibs=<libraries>);
 *   - интеграционного теста с настоящим сервером (server-pack/scripts/paper-it.mjs).
 *
 *   node server-pack/scripts/fetch-paper.mjs [--version 1.21.1] [--build 133] [--dir server-pack/.cache]
 *
 * По умолчанию — та же сборка, что на сервере владельца (server/version_history.json: 1.21.1-133). Её адрес и SHA-256
 * записаны здесь (PINNED): API PaperMC не нужен, а скачанное второй раз не спрашивает сеть вовсе. Адрес и сумму другой
 * сборки сообщает API (fill.papermc.io). Обрыв, тайм-аут, 408, 429 и 5xx — до трёх повторов.
 * Печатает JSON: {version, build, sha256, jar, dir, libraries}.
 */
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const UA = "maincraft-server-pack/1.0 (build and integration test)";
/** Паузы перед повторами, мс. */
const PAUSES = [2000, 8000, 30_000];
const TIMEOUT_MS = 180_000;

const SHA_133 = "39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9";
export const PINNED = Object.freeze({
  "1.21.1-133": {
    name: "paper-1.21.1-133.jar",
    size: 49_394_394,
    sha256: SHA_133,
    url: `https://fill-data.papermc.io/v1/objects/${SHA_133}/paper-1.21.1-133.jar`,
  },
});

const digest = (buf) => createHash("sha256").update(buf).digest("hex");

/** Повторять run, пока он бросает ошибку с transient: true; других ошибок повтор не исправит. */
async function retry(run, pauses) {
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (!e.transient || i >= pauses.length) throw e;
      console.error(`fetch-paper: ${e.message} — повтор через ${pauses[i] / 1000} с`);
      await sleep(pauses[i]);
    }
  }
}

/** Тело ответа: read — "json" или "arrayBuffer". */
function get(url, read, { fetchFn, pauses }) {
  return retry(async () => {
    let status;
    try {
      const res = await fetchFn(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return await res[read]();
      status = res.status;
    } catch (e) {
      const why = [e.message, e.cause?.code ?? e.cause?.message].filter(Boolean).join(", ");
      throw Object.assign(new Error(`${url.host}: ${why}`), { transient: true });
    }
    throw Object.assign(new Error(`${url.host}: HTTP ${status}`), { transient: status === 408 || status === 429 || status >= 500 });
  }, pauses);
}

/** Сборка в API PaperMC → {name, size, sha256, url}. */
async function fromApi(version, build, net) {
  const builds = await get(new URL(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds`), "json", net);
  const b = builds.find((x) => x.id === build);
  if (!b) throw new Error(`нет сборки ${version}-${build}`);
  const asset = b.downloads?.["server:default"];
  const sha256 = String(asset?.checksums?.sha256 ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256) || !(asset.size > 0)) throw new Error("API вернул сборку без контрольной суммы");
  return { name: asset.name, size: asset.size, sha256, url: asset.url };
}

/** Библиотеки и пропатченный сервер — рядом с jar; jar Mojang paperclip скачивает и сверяет сам. */
async function unpack({ java, jar, home, pauses }) {
  await retry(async () => {
    const p = spawnSync(java, ["-Dpaperclip.patchonly=true", "-jar", jar], { cwd: home, encoding: "utf8" });
    if (p.status === 0) return;
    const out = p.error?.message ?? `${p.stderr}${p.stdout}`;
    throw Object.assign(new Error(`paperclip: ${out.trim()}`), { transient: /download|timed out|Connection|UnknownHost/i.test(out) });
  }, pauses);
}

export async function fetchPaper({ version = "1.21.1", build = 133, dir = join(ROOT, "server-pack/.cache"), java = "java", pinned = PINNED, net = {} } = {}) {
  const { fetchFn = fetch, pauses = PAUSES } = net;
  const asset = pinned[`${version}-${build}`] ?? (await fromApi(version, Number(build), { fetchFn, pauses }));
  const url = new URL(asset.url);
  if (url.protocol !== "https:") throw new Error(`не HTTPS: ${url}`);

  const home = join(dir, `paper-${version}-${build}`);
  mkdirSync(home, { recursive: true });
  const jar = join(home, asset.name);
  if (!existsSync(jar) || digest(readFileSync(jar)) !== asset.sha256) {
    const buf = Buffer.from(await get(url, "arrayBuffer", { fetchFn, pauses }));
    if (buf.length !== asset.size) throw new Error(`размер ${buf.length}, ожидался ${asset.size}`);
    if (digest(buf) !== asset.sha256) throw new Error("SHA-256 не совпал");
    writeFileSync(`${jar}.part`, buf);
    renameSync(`${jar}.part`, jar);
  }
  const libraries = join(home, "libraries");
  if (!existsSync(join(home, "versions"))) await unpack({ java, jar, home, pauses });
  if (!existsSync(libraries)) throw new Error("paperclip не разложил библиотеки");
  return { version, build: Number(build), sha256: asset.sha256, jar, dir: home, libraries };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n, d) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : d;
  };
  const r = await fetchPaper({ version: opt("version", "1.21.1"), build: Number(opt("build", "133")), dir: resolve(opt("dir", join(ROOT, "server-pack/.cache"))) });
  console.log(JSON.stringify(r, null, 2));
}
