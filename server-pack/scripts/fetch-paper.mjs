#!/usr/bin/env node
/**
 * Скачивает сборку Paper через API PaperMC (fill.papermc.io), проверяет SHA-256 и размер, раскладывает
 * библиотеки сервера (режим paperclip.patchonly: скачивается jar Mojang, применяются патчи, сервер не стартует).
 *
 * Нужна для двух вещей:
 *   - сборки плагина без доступа к repo.papermc.io: API-классы берутся из библиотек этой же сборки
 *     (gradle -PpaperLibs=<libraries>);
 *   - интеграционного теста с настоящим сервером (server-pack/scripts/paper-it.mjs).
 *
 *   node server-pack/scripts/fetch-paper.mjs [--version 1.21.1] [--build 133] [--dir server-pack/.cache]
 *
 * По умолчанию — та же сборка, что на сервере владельца (server/version_history.json: 1.21.1-133).
 * Печатает JSON: {version, build, sha256, jar, dir, libraries}.
 */
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const UA = "maincraft-server-pack/1.0 (build and integration test)";

export async function fetchPaper({ version = "1.21.1", build = 133, dir = join(ROOT, "server-pack/.cache"), java = "java" } = {}) {
  const res = await fetch(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(version)}/builds`, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`fill.papermc.io: ${res.status}`);
  const builds = await res.json();
  const b = builds.find((x) => x.id === Number(build));
  if (!b) throw new Error(`нет сборки ${version}-${build}`);
  const asset = b.downloads?.["server:default"];
  const sha256 = String(asset?.checksums?.sha256 ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256) || !(asset.size > 0)) throw new Error("API вернул сборку без контрольной суммы");
  const url = new URL(asset.url);
  if (url.protocol !== "https:") throw new Error(`не HTTPS: ${url}`);

  const home = join(dir, `paper-${version}-${build}`);
  mkdirSync(home, { recursive: true });
  const jar = join(home, asset.name);
  const digest = (buf) => createHash("sha256").update(buf).digest("hex");
  if (!existsSync(jar) || digest(readFileSync(jar)) !== sha256) {
    const r = await fetch(url, { headers: { "user-agent": UA } });
    if (!r.ok) throw new Error(`скачивание: ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length !== asset.size) throw new Error(`размер ${buf.length}, ожидался ${asset.size}`);
    if (digest(buf) !== sha256) throw new Error("SHA-256 не совпал");
    writeFileSync(`${jar}.part`, buf);
    renameSync(`${jar}.part`, jar);
  }
  const libraries = join(home, "libraries");
  if (!existsSync(join(home, "versions"))) {
    const p = spawnSync(java, ["-Dpaperclip.patchonly=true", "-jar", jar], { cwd: home, encoding: "utf8" });
    if (p.status !== 0) throw new Error(`paperclip: ${p.stderr || p.stdout}`);
  }
  if (!existsSync(libraries)) throw new Error("paperclip не разложил библиотеки");
  return { version, build: Number(build), sha256, jar, dir: home, libraries };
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
