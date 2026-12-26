#!/usr/bin/env node
/**
 * Самодостаточная копия тактики Вардена для другого репозитория (например, агента): пакет без зависимостей npm.
 *
 *   node scripts/pack-warden-tactic.mjs --out <каталог> [--json <файл>]
 *
 * В копию попадает граф импортов от входов modules/warden-killer/tactic/index.js (рантайм боя) и tactic/testing.js
 * (мок Mineflayer для офлайн-тестов агента), включая ленивый import() прогрева, и файлы, на которые код ссылается
 * через new URL("…", import.meta.url) (веса). Раскладка — как в modules/: относительные импорты не переписываются.
 * Пишутся package.json (имя @maincraft/warden-tactic, exports "." и "./testing"), README.md и MANIFEST.json
 * (sha256 каждого файла, коммит источника).
 *
 * Отказ: импорт пакета npm, файл вне modules/, каталог назначения не пуст и не прошлая копия (MANIFEST.json).
 * Подключение — docs/WARDEN_AGENT_INTEGRATION.md.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODULES = join(ROOT, "modules");
export const ENTRIES = ["warden-killer/tactic/index.js", "warden-killer/tactic/testing.js"];
export const PACKAGE_NAME = "@maincraft/warden-tactic";

const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s*["']([^"']+)["']/gm;
const URL_RE = /new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;

const posix = (p) => p.split(sep).join("/");

/**
 * Граф файлов пакета от входов (пути относительно modules/).
 * @returns {{files: string[], assets: string[], builtins: string[]}}
 */
export function packClosure(entries = ENTRIES) {
  const seen = new Set();
  const assets = new Set();
  const builtins = new Set();
  const stack = entries.map((e) => join(MODULES, e));
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    const rel = posix(relative(MODULES, f));
    if (rel.startsWith("..")) throw new Error(`файл вне modules/: ${posix(relative(ROOT, f))}`);
    if (!existsSync(f)) throw new Error(`нет файла ${rel}`);
    seen.add(f);
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith("node:")) builtins.add(spec);
      else if (spec.startsWith(".")) stack.push(resolve(dirname(f), spec));
      else throw new Error(`${rel}: импорт пакета npm "${spec}" — копия должна быть без зависимостей`);
    }
    for (const m of src.matchAll(URL_RE)) {
      const a = resolve(dirname(f), m[1]);
      const ar = posix(relative(MODULES, a));
      if (ar.startsWith("..")) throw new Error(`${rel}: ресурс вне modules/: ${m[1]}`);
      if (existsSync(a)) assets.add(ar);
    }
  }
  return { files: [...seen].map((f) => posix(relative(MODULES, f))).sort(), assets: [...assets].sort(), builtins: [...builtins].sort() };
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sourceCommit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function readme(version, files) {
  return [
    `# ${PACKAGE_NAME} ${version}`,
    "",
    "Тактика боя с Варденом (Minecraft 1.21.1) для бота Mineflayer 4.x — Система B: чистая математика, без LLM,",
    "без часов в решениях. Копия сделана `scripts/pack-warden-tactic.mjs` из репозитория maincraft",
    "(`modules/warden-killer`); зависимостей npm нет, Node ≥ 22.",
    "",
    "```js",
    'import { createRequire } from "node:module";',
    `import { WardenTactic, patchMinecraftData, fixDigTime } from "${PACKAGE_NAME}";`,
    "",
    '// до первого mineflayer.createBot: minecraft-data описывает зелья 1.21.1 полем из 1.21.2 — без правки бот их не видит',
    'patchMinecraftData(createRequire(import.meta.url)("minecraft-data"), "1.21.1");',
    "",
    "// после createBot (необязательно: на время боя адаптер ставит сам) — копание зачарованным инструментом",
    "fixDigTime(bot);",
    "",
    "const tactic = new WardenTactic(bot);   // веса — warden-killer/weights/warden-tactics.json",
    "await tactic.prepare();                 // прогрев JIT при старте бота, не рядом с Варденом",
    "const r = await tactic.engage();        // r.outcome: win | death | dug | lost | timeout | aborted | disconnected | error | refused",
    "```",
    "",
    `Офлайн-проверка обвязки без сервера — \`${PACKAGE_NAME}/testing\` (SimBot: мок Mineflayer поверх симулятора).`,
    "Подробно: docs/WARDEN_AGENT_INTEGRATION.md в репозитории maincraft.",
    "",
    `Файлов: ${files}. Целостность — MANIFEST.json (sha256).`,
    "",
  ].join("\n");
}

/**
 * Собрать копию в out.
 * @returns {{out: string, version: string, files: number, bytes: number, lines: number, commit: string|null}}
 */
export async function pack(out) {
  const dest = resolve(out);
  if (posix(relative(MODULES, dest)) === "" || !posix(relative(MODULES, dest)).startsWith("..")) throw new Error("каталог назначения внутри modules/ — копия перемешалась бы с исходниками");
  if (existsSync(dest)) {
    const items = readdirSync(dest);
    if (items.length && !items.includes("MANIFEST.json")) throw new Error(`${dest} не пуст и не копия тактики (нет MANIFEST.json)`);
    if (items.length) {
      const old = JSON.parse(readFileSync(join(dest, "MANIFEST.json"), "utf8"));
      if (old.name !== PACKAGE_NAME) throw new Error(`${dest}: MANIFEST.json другого пакета (${old.name})`);
      for (const it of items) rmSync(join(dest, it), { recursive: true, force: true });
    }
  }
  const { TACTIC_VERSION } = await import(join(MODULES, "warden-killer/tactic/tactic.js"));
  const { WEIGHTS_FORMAT } = await import(join(MODULES, "warden-killer/src/weights-format.js"));
  const { files, assets, builtins } = packClosure();
  const all = [...files, ...assets];
  const manifest = [];
  let bytes = 0;
  let lines = 0;
  for (const rel of all) {
    const src = join(MODULES, rel);
    const to = join(dest, rel);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(src, to);
    const buf = readFileSync(src);
    bytes += statSync(src).size;
    if (rel.endsWith(".js")) lines += buf.toString("utf8").split("\n").length;
    manifest.push({ path: rel, bytes: buf.length, sha256: sha256(buf) });
  }
  const pkg = {
    name: PACKAGE_NAME,
    version: TACTIC_VERSION,
    description: "Тактика боя с Варденом 1.21.1 для Mineflayer: Система B без LLM, без зависимостей",
    type: "module",
    private: true,
    exports: {
      ".": "./warden-killer/tactic/index.js",
      "./testing": "./warden-killer/tactic/testing.js",
      "./weights.json": "./warden-killer/weights/warden-tactics.json",
    },
    engines: { node: ">=22" },
  };
  const commit = sourceCommit();
  writeFileSync(join(dest, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(join(dest, "README.md"), readme(TACTIC_VERSION, all.length));
  writeFileSync(
    join(dest, "MANIFEST.json"),
    `${JSON.stringify({ name: PACKAGE_NAME, version: TACTIC_VERSION, weightsFormat: WEIGHTS_FORMAT, source: { repo: "maincraft", commit }, entries: ENTRIES, builtins, files: manifest }, null, 2)}\n`,
  );
  return { out: dest, version: TACTIC_VERSION, files: all.length, bytes, lines, commit, builtins };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : null;
  };
  const out = opt("out");
  if (!out || args.includes("--help")) {
    console.error("node scripts/pack-warden-tactic.mjs --out <каталог> [--json <файл>]");
    process.exit(out ? 0 : 2);
  }
  try {
    const r = await pack(out);
    console.log(`${PACKAGE_NAME} ${r.version}: ${r.files} файлов, ${r.lines} строк кода, ${Math.round(r.bytes / 1024)} КБ → ${r.out}`);
    const json = opt("json");
    if (json) writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
  } catch (err) {
    console.error(`упаковка: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
