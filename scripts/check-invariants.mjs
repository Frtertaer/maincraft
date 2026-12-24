#!/usr/bin/env node
/**
 * Машинная проверка инвариантов из docs/INVARIANTS.md. Только читает файлы и git.
 *
 *   node scripts/check-invariants.mjs                → все проверки, код 1 при нарушении
 *   INVARIANTS_BASE=<ref> node scripts/check-invariants.mjs   → своя база для I1 (по умолчанию origin/claude/funny-archimedes-bxf7zv)
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, resolve, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.INVARIANTS_BASE || "origin/claude/funny-archimedes-bxf7zv";

export const PROTECTED_FILES = [
  "agent/src/progression.js",
  "agent/src/combat-reflex.js",
  "agent/src/nether-fortress.js",
  "agent/src/selftest.js",
];
/** С M7 весь каталог агента неприкосновенен: `git diff -- agent/` пуст. */
export const PROTECTED_DIRS = ["agent/"];
/**
 * Система B и общие модули тик-контура: без LLM, сети и Math.random. Модерация — Система B, хотя работает по донату,
 * а не в тике: её решение детерминировано, классификатор (LLM) ей передают снаружи. Симулятор охотников — тоже: он
 * гоняет Директора и Character Engine без LLM на сидах. Вне списка по назначению — модули с сетью и вводом-выводом:
 * bridge, show-service, donations, chaos-director/net, character-engine (Система A).
 */
export const SYSTEM_B_DIRS = [
  "modules/core/src",
  "modules/telemetry/src",
  "modules/warden-killer/src",
  "modules/warden-killer/adapter",
  "modules/ai-director/src",
  "modules/ai-director/live",
  "modules/ai-director/sim",
  "modules/hardcore-governor/src",
  "modules/chaos-director/src",
  "modules/moderation/src",
];
/** Кому из Системы B можно брать Character Engine (Систему A) без LLM: симулятору — личности мобов на сидах. */
export const SYSTEM_B_MAY_USE_A = ["modules/ai-director/sim"];
const CRITICAL_DIRS = ["modules", "server-pack", "scripts"];
const ALLOWED_KEY_PLACEHOLDERS = ["sk-proxy-injected-placeholder", "sk-offline-placeholder-not-a-key"];

const rel = (p) => relative(ROOT, p).split(sep).join("/");
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function walk(dir, pred, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const full = join(dir, e);
    if (statSync(full).isDirectory()) walk(full, pred, out);
    else if (pred(full)) out.push(full);
  }
  return out;
}

const isCode = (f) => /\.(m?js|cjs|ts|tsx|java)$/.test(f);

/** Удаляет комментарии (строки остаются): пути импорта живут в строках, а тип в JSDoc — не импорт. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/.*$/gm, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

/** Удаляет комментарии и строковые литералы, чтобы искать конструкции только в коде. */
function stripCommentsAndStrings(src) {
  return stripComments(src).replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, (m) => m[0] + " ".repeat(Math.max(0, m.length - 2)) + m[0]);
}

const checks = [];
const check = (id, title, fn) => checks.push({ id, title, fn });

check("I1", "Каталог agent/ (спидран-бот) не изменён относительно базы", () => {
  const problems = [];
  let mergeBase;
  try {
    mergeBase = git("merge-base", "HEAD", BASE).trim();
  } catch {
    return [`не найдена база ${BASE} (git fetch origin ${BASE.replace(/^origin\//, "")})`];
  }
  const paths = [...PROTECTED_FILES, ...PROTECTED_DIRS];
  const committed = git("diff", "--name-only", `${mergeBase}..HEAD`, "--", ...paths).trim();
  const working = git("status", "--porcelain", "--untracked-files=all", "--", ...paths).trim();
  if (committed) problems.push(`изменены в коммитах: ${committed.split("\n").join(", ")}`);
  if (working) problems.push(`изменены в рабочем дереве: ${working.split("\n").join(", ")}`);
  return problems;
});

check("I2", "Система B не импортирует LLM-слой, Систему A и сеть, не использует Math.random", () => {
  const problems = [];
  // [шаблон, что нарушено, искать в импортах (код без комментариев, со строками) или в коде без строк]
  const banned = [
    [/from\s+["'][^"']*character-engine\/src\/llm[^"']*["']/, "импорт LLM-слоя", true],
    [/import\(\s*["'][^"']*character-engine\/src\/llm/, "динамический импорт LLM-слоя", true],
    [/(from\s+|import\(\s*)["'][^"']*character-engine\//, "импорт Системы A (character-engine)", true, SYSTEM_B_MAY_USE_A],
    [/from\s+["'](node:)?(http|https|net|tls|dgram|child_process)["']/, "сетевой/процессный модуль", true],
    [/from\s+["']ws["']/, "WebSocket-библиотека", true],
    [/\bfetch\s*\(/, "fetch()", false],
    [/\bnew\s+WebSocket\s*\(/, "WebSocket", false],
    [/\bXMLHttpRequest\b/, "XMLHttpRequest", false],
    [/\bMath\.random\s*\(/, "Math.random (нужен seeded Rng)", false],
  ];
  for (const dir of SYSTEM_B_DIRS) {
    for (const f of walk(join(ROOT, dir), isCode)) {
      const src = readFileSync(f, "utf8");
      const imports = stripComments(src);
      const code = stripCommentsAndStrings(src);
      for (const [re, what, inImports, except = []] of banned) {
        if (except.includes(dir)) continue;
        if (re.test(inImports ? imports : code)) problems.push(`${rel(f)}: ${what}`);
      }
    }
  }
  return problems;
});

check("I3", "Нет TODO/FIXME/XXX/HACK в критических путях", () => {
  const problems = [];
  for (const dir of CRITICAL_DIRS) {
    for (const f of walk(join(ROOT, dir), isCode)) {
      if (rel(f) === "scripts/check-invariants.mjs") continue;
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/\b(TODO|FIXME|XXX|HACK)\b/.test(line)) problems.push(`${rel(f)}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
  }
  return problems;
});

check("I4", "modules/ без runtime-зависимостей", () => {
  const pkgPath = join(ROOT, "modules", "package.json");
  if (!existsSync(pkgPath)) return ["нет modules/package.json"];
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const deps = Object.keys(pkg.dependencies || {});
  return deps.length ? [`dependencies: ${deps.join(", ")}`] : [];
});

check("I5", "Нет фиктивных тестов (assert(true), expect(true))", () => {
  const problems = [];
  const trivial = [/assert(?:\.ok)?\(\s*true\s*[,)]/, /expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/, /assert\.equal\(\s*1\s*,\s*1\s*\)/];
  const testFiles = [
    ...walk(join(ROOT, "modules"), (f) => /\.test\.m?[jt]sx?$/.test(f)),
    ...walk(join(ROOT, "scripts"), (f) => /\.test\.m?[jt]sx?$/.test(f)),
    ...walk(join(ROOT, "app", "test"), (f) => /\.test\.m?[jt]sx?$/.test(f)),
  ];
  for (const f of testFiles) {
    const src = readFileSync(f, "utf8");
    for (const re of trivial) if (re.test(src)) problems.push(`${rel(f)}: ${re}`);
    if (!/assert|expect\(/.test(src)) problems.push(`${rel(f)}: нет ни одной проверки`);
  }
  return problems;
});

check("I6", "Нет секретов в изменениях ветки", () => {
  const problems = [];
  let diff = "";
  try {
    const mergeBase = git("merge-base", "HEAD", BASE).trim();
    diff = git("diff", `${mergeBase}`, "--", ".", ":(exclude)*.lock", ":(exclude)*package-lock.json");
  } catch {
    return [];
  }
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+")) continue;
    for (const m of line.matchAll(/sk-[A-Za-z0-9._-]{20,}/g)) {
      if (!ALLOWED_KEY_PLACEHOLDERS.includes(m[0])) problems.push(`похоже на ключ API: ${m[0].slice(0, 8)}…`);
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) problems.push("приватный ключ в изменениях");
  }
  return problems;
});

check("I7", "У каждого модуля есть тесты", () => {
  const problems = [];
  const modDir = join(ROOT, "modules");
  if (!existsSync(modDir)) return [];
  for (const m of readdirSync(modDir)) {
    const src = join(modDir, m, "src");
    if (!existsSync(src)) continue;
    const tests = walk(join(modDir, m, "test"), (f) => /\.test\.mjs$/.test(f));
    if (!tests.length) problems.push(`modules/${m}: нет test/*.test.mjs`);
  }
  return problems;
});

check("I8", "docs/CODE_MAP.md актуален", () => {
  try {
    execFileSync(process.execPath, [join(ROOT, "scripts", "gen-code-map.mjs"), "--check"], { cwd: ROOT, stdio: "pipe" });
    return [];
  } catch (err) {
    return [String(err.stderr || err.message).trim()];
  }
});

export function runChecks() {
  let failed = 0;
  const results = [];
  for (const c of checks) {
    let problems;
    try {
      problems = c.fn();
    } catch (err) {
      problems = [`ошибка проверки: ${err.message}`];
    }
    results.push({ id: c.id, title: c.title, problems });
    if (problems.length) failed++;
  }
  return { failed, results };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failed, results } = runChecks();
  for (const r of results) {
    console.log(`${r.problems.length ? "FAIL" : " ok "} ${r.id} ${r.title}`);
    for (const p of r.problems.slice(0, 20)) console.log(`       - ${p}`);
  }
  console.log(failed ? `\nНарушено инвариантов: ${failed}` : "\nВсе инварианты соблюдены");
  process.exitCode = failed ? 1 : 0;
}
