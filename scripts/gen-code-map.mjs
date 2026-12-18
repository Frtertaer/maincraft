#!/usr/bin/env node
/**
 * Read-only генератор карты кода: функции, диапазоны строк, граф вызовов.
 *
 * Исходники только читаются. Пишется один файл (по умолчанию docs/CODE_MAP.md) или stdout.
 * Парсер лёгкий: токенайзер маскирует строки, комментарии, шаблонные строки и регулярные
 * выражения, после чего объявления и вызовы ищутся регулярками, а тела — сопоставлением скобок.
 *
 *   node scripts/gen-code-map.mjs                 → docs/CODE_MAP.md
 *   node scripts/gen-code-map.mjs --stdout        → в stdout
 *   node scripts/gen-code-map.mjs --json          → JSON (в stdout)
 *   node scripts/gen-code-map.mjs --check         → код 1, если docs/CODE_MAP.md устарел
 *   node scripts/gen-code-map.mjs agent/src app/src   → только эти каталоги
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname, resolve, dirname, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIRS = ["agent/src", "app/src", "modules", "scripts", "server-pack"];
const EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"]);
const SKIP_DIRS = new Set(["node_modules", "out", "dist", "build", ".git", "vendor", "multica", "coverage", "weights"]);
const MAX_CALLS_SHOWN = 10;

const KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "function", "await", "yield", "new", "delete",
  "void", "throw", "case", "do", "else", "in", "of", "instanceof", "with", "super", "import", "export",
  "class", "const", "let", "var", "constructor", "try", "finally", "default", "this", "extends", "static",
  "get", "set", "async", "public", "private", "protected", "readonly", "override", "declare", "abstract",
]);
const REGEX_AFTER_WORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof"]);
const REGEX_AFTER_CHARS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", ">", "~", "^"]);

/** Заменяет содержимое строк, комментариев, шаблонов и регулярок пробелами (переводы строк сохраняются). */
export function maskSource(src, { jsx = false } = {}) {
  const out = src.split("");
  const n = src.length;
  const blank = (a, b) => {
    for (let k = a; k < b && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const modes = ["code"];
  const exprDepth = [];
  let depth = 0;
  let i = 0;
  let prev = "";
  let prevWord = "";
  while (i < n) {
    const mode = modes[modes.length - 1];
    const c = src[i];
    const d = src[i + 1];
    if (mode === "tpl") {
      if (c === "\\") { blank(i, i + 2); i += 2; continue; }
      if (c === "`") { modes.pop(); i++; prev = "`"; continue; }
      if (c === "$" && d === "{") { modes.push("code"); exprDepth.push(depth); depth++; i += 2; prev = "{"; continue; }
      blank(i, i + 1);
      i++;
      continue;
    }
    if (c === "/" && d === "/") {
      const e = src.indexOf("\n", i);
      const end = e < 0 ? n : e;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && d === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      if (j < n && src[j] === c) {
        blank(i + 1, j);
        i = j + 1;
        prev = c;
        continue;
      }
      // Незакрытая на этой строке кавычка: апостроф в JSX-тексте, считаем обычным символом.
      i++;
      continue;
    }
    if (c === "`") { modes.push("tpl"); i++; continue; }
    if (c === "/" && !(jsx && prev === "<")) {
      const allowed = /[\w$]/.test(prev) ? REGEX_AFTER_WORDS.has(prevWord) : REGEX_AFTER_CHARS.has(prev);
      if (allowed) {
        const end = scanRegex(src, i);
        if (end > 0) {
          blank(i + 1, end);
          i = end;
          prev = "/";
          continue;
        }
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j])) j++;
      prevWord = src.slice(i, j);
      prev = src[j - 1];
      i = j;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (exprDepth.length && modes.length > 1 && depth === exprDepth[exprDepth.length - 1]) {
        exprDepth.pop();
        modes.pop();
        i++;
        continue;
      }
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join("");
}

function scanRegex(src, start) {
  let j = start + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === "\n") return -1;
    if (c === "\\") { j += 2; continue; }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j++;
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function matchClose(masked, openIdx, open, close) {
  let depth = 0;
  for (let i = openIdx; i < masked.length; i++) {
    const c = masked[i];
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Конец выражения стрелочной функции без фигурных скобок: первый перевод строки или ; на нулевой глубине. */
function expressionEnd(masked, from) {
  let depth = 0;
  for (let i = from; i < masked.length; i++) {
    const c = masked[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if ((c === "\n" || c === ";" || c === ",") && depth === 0) return i;
  }
  return masked.length - 1;
}

function skipSpaces(masked, i) {
  while (i < masked.length && /\s/.test(masked[i])) i++;
  return i;
}

/** После закрывающей ")" параметров: пропускает тип возврата TS и возвращает индекс "{" или "=>" (или -1). */
function bodyAfterParams(masked, closeParen, { arrow }) {
  let i = skipSpaces(masked, closeParen + 1);
  if (masked[i] === ":") {
    // Тип возврата: идём до "{" или "=>" на нулевой глубине <>, (), [].
    let depth = 0;
    i++;
    for (; i < masked.length; i++) {
      const c = masked[i];
      if (c === "<" || c === "(" || c === "[") depth++;
      else if ((c === ">" && masked[i - 1] !== "=") || c === ")" || c === "]") depth--;
      else if (depth <= 0 && arrow && c === "=" && masked[i + 1] === ">") break;
      else if (depth <= 0 && !arrow && c === "{") break;
      else if (depth <= 0 && (c === ";" || c === "\n")) return -1;
    }
  }
  if (arrow) {
    if (masked[i] === "=" && masked[i + 1] === ">") return i;
    return -1;
  }
  return masked[i] === "{" ? i : -1;
}

function parseImports(masked, src) {
  const map = new Map();
  const re = /\bimport\s+([^;]*?)\s+from\s+/g;
  let m;
  while ((m = re.exec(masked))) {
    // Путь модуля стоит в строке (замаскирована), берём его из исходника.
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 300);
    const pm = after.match(/^["']([^"']+)["']/);
    if (!pm) continue;
    const spec = pm[1];
    const clause = src.slice(m.index + 6, m.index + m[0].length - 5).trim();
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const p = part.trim().replace(/^type\s+/, "");
        if (!p) continue;
        const [orig, local] = p.split(/\s+as\s+/).map((x) => x.trim());
        map.set(local || orig, { spec, name: orig });
      }
    }
    const def = clause.replace(/\{[^}]*\}/, "").replace(/,/g, " ").trim();
    if (def && !def.startsWith("*") && /^[A-Za-z_$][\w$]*$/.test(def)) map.set(def, { spec, name: "default" });
  }
  return map;
}

/** Разбирает один файл: функции (с диапазонами строк) и сырые вызовы. */
export function analyzeFile(src, { jsx = false } = {}) {
  const masked = maskSource(src, { jsx });
  const starts = lineStarts(masked);
  const fns = [];
  const classes = [];
  const seen = new Set();
  const add = (name, kind, declIdx, bodyOpen, bodyEnd, owner = null) => {
    const key = `${declIdx}:${name}`;
    if (seen.has(key) || bodyEnd < 0) return;
    seen.add(key);
    fns.push({
      name: owner ? `${owner}.${name}` : name,
      short: name,
      kind,
      start: lineOf(starts, declIdx),
      end: lineOf(starts, bodyEnd),
      from: bodyOpen,
      to: bodyEnd,
      calls: new Map(),
    });
  };

  // Классы: тело нужно, чтобы назвать методы Class.method.
  for (const m of masked.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)[^{]*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(masked, open, "{", "}");
    if (close > 0) classes.push({ name: m[1], from: open, to: close, start: lineOf(starts, m.index), end: lineOf(starts, close) });
  }
  const ownerAt = (idx) => {
    let best = null;
    for (const c of classes) if (idx > c.from && idx < c.to && (!best || c.from > best.from)) best = c;
    return best;
  };

  // function name(...) {
  for (const m of masked.matchAll(/\b(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>{]*>)?\s*\(/g)) {
    const openParen = m.index + m[0].length - 1;
    const closeParen = matchClose(masked, openParen, "(", ")");
    if (closeParen < 0) continue;
    const open = bodyAfterParams(masked, closeParen, { arrow: false });
    if (open < 0) continue;
    add(m[1], "function", m.index, open, matchClose(masked, open, "{", "}"));
  }

  // const name = (...) => { ... }   |   const name = async x => ...   |   const name = function (...) {
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(async\s+)?(function\b[^(]*\(|\(|[A-Za-z_$][\w$]*\s*=>)/g)) {
    const name = m[1];
    const tail = m[3];
    let arrowIdx;
    if (tail.startsWith("function")) {
      const openParen = m.index + m[0].length - 1;
      const closeParen = matchClose(masked, openParen, "(", ")");
      if (closeParen < 0) continue;
      const open = bodyAfterParams(masked, closeParen, { arrow: false });
      if (open < 0) continue;
      add(name, "function", m.index, open, matchClose(masked, open, "{", "}"));
      continue;
    }
    if (tail === "(") {
      const openParen = m.index + m[0].length - 1;
      const closeParen = matchClose(masked, openParen, "(", ")");
      if (closeParen < 0) continue;
      arrowIdx = bodyAfterParams(masked, closeParen, { arrow: true });
    } else {
      arrowIdx = m.index + m[0].length - 2;
    }
    if (arrowIdx < 0) continue;
    const bodyStart = skipSpaces(masked, arrowIdx + 2);
    if (masked[bodyStart] === "{") add(name, "arrow", m.index, bodyStart, matchClose(masked, bodyStart, "{", "}"));
    else add(name, "arrow", m.index, bodyStart, expressionEnd(masked, bodyStart));
  }

  // Методы классов и объектов: name(...) {   (в начале строки, с модификаторами)
  const methodRe = /^[ \t]*(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>{\n]*>)?\s*\(/gm;
  for (const m of masked.matchAll(methodRe)) {
    const name = m[1].replace(/^#/, "");
    if (KEYWORDS.has(name) && name !== "constructor" && name !== "get" && name !== "set") continue;
    const openParen = m.index + m[0].length - 1;
    const closeParen = matchClose(masked, openParen, "(", ")");
    if (closeParen < 0) continue;
    const open = bodyAfterParams(masked, closeParen, { arrow: false });
    if (open < 0) continue;
    const owner = ownerAt(m.index);
    add(name, owner ? "method" : "object-method", m.index, open, matchClose(masked, open, "{", "}"), owner?.name ?? null);
  }

  fns.sort((a, b) => a.from - b.from || b.to - a.to);

  // Вызовы: идентификатор + "(" ; приписываем самой внутренней функции.
  for (const m of masked.matchAll(/(\.?)\s*\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[2];
    if (KEYWORDS.has(name)) continue;
    const idx = m.index + m[0].length - 1;
    let inner = null;
    for (const f of fns) {
      if (f.from <= idx && idx <= f.to && (!inner || f.from >= inner.from)) inner = f;
    }
    if (!inner) continue;
    // Объявление самой функции не считается вызовом.
    if (inner.short === name && Math.abs(inner.from - idx) < 3) continue;
    const key = (m[1] === "." ? "." : "") + name;
    inner.calls.set(key, (inner.calls.get(key) || 0) + 1);
  }

  return { fns, classes, imports: parseImports(masked, src), lines: starts.length };
}

/**
 * Файлы карты в git-репозитории — только из индекса (git ls-files): то, что уйдёт в коммит и что увидит CI.
 * Неотслеживаемые черновики в рабочей копии карту не меняют. Вне git (архив исходников) — обход каталогов.
 */
function gitFiles(dirs, root) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--", ...dirs], { cwd: root, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).toString("utf8");
  } catch {
    return null;
  }
  const files = [];
  for (const rel of out.split("\0")) {
    if (!rel) continue;
    const parts = rel.split("/");
    if (parts.some((p) => SKIP_DIRS.has(p) || p.startsWith("."))) continue;
    const name = parts.at(-1);
    if (!EXTS.has(extname(name)) || name.endsWith(".d.ts")) continue;
    const full = resolve(root, rel);
    if (existsSync(full)) files.push(full);
  }
  return files;
}

function walk(dir, files) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, files);
    else if (EXTS.has(extname(entry)) && !entry.endsWith(".d.ts")) files.push(full);
  }
}

function resolveSpec(fromFile, spec, known) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base, ...[...EXTS].map((e) => base + e), ...[...EXTS].map((e) => join(base, "index" + e))];
  if (/\.js$/.test(base)) candidates.push(base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"));
  return candidates.find((c) => known.has(c)) ?? null;
}

export function buildMap(dirs = DEFAULT_DIRS, root = ROOT) {
  let files = existsSync(join(root, ".git")) ? gitFiles(dirs, root) : null;
  if (!files) {
    files = [];
    for (const d of dirs) walk(resolve(root, d), files);
  }
  files.sort();
  const known = new Set(files);
  const parsed = new Map();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    parsed.set(f, analyzeFile(src, { jsx: /\.(tsx|jsx)$/.test(f) }));
  }
  // Индекс имён: короткое имя → определения.
  const byName = new Map();
  for (const [file, p] of parsed) {
    for (const fn of p.fns) {
      const list = byName.get(fn.short) || [];
      list.push({ file, fn });
      byName.set(fn.short, list);
    }
  }
  const rel = (f) => relative(root, f).split(sep).join("/");
  const result = [];
  let edges = 0;
  const incoming = new Map();
  for (const [file, p] of parsed) {
    const entries = [];
    for (const fn of p.fns) {
      const targets = new Set();
      for (const [raw] of fn.calls) {
        const isMethod = raw.startsWith(".");
        const name = raw.replace(/^\./, "");
        // Вызов через точку (obj.name()) сопоставляем только с методами, а не с локальными функциями.
        const local = p.fns.filter((g) => g.short === name && (!isMethod || g.kind === "method" || g.kind === "object-method"));
        let target = null;
        if (local.length) target = local.length === 1 ? local[0].name : name;
        else if (!isMethod && p.imports.has(name)) {
          const imp = p.imports.get(name);
          const tf = resolveSpec(file, imp.spec, known);
          if (tf) {
            const defs = parsed.get(tf).fns.filter((g) => g.short === imp.name);
            if (defs.length) target = `${basename(tf)}:${defs[0].name}`;
          }
        } else if (!isMethod) {
          const defs = byName.get(name) || [];
          if (defs.length === 1) target = `${basename(defs[0].file)}:${defs[0].fn.name}`;
        }
        if (target && target !== fn.name) targets.add(target);
      }
      const calls = [...targets].sort();
      edges += calls.length;
      for (const t of calls) {
        const key = t.includes(":") ? t : `${basename(file)}:${t}`;
        incoming.set(key, (incoming.get(key) || 0) + 1);
      }
      entries.push({ name: fn.name, kind: fn.kind, start: fn.start, end: fn.end, calls });
    }
    result.push({ file: rel(file), lines: p.lines, functions: entries });
  }
  for (const r of result) {
    for (const e of r.functions) e.callers = incoming.get(`${basename(r.file)}:${e.name}`) || 0;
  }
  return { files: result, totals: { files: result.length, functions: result.reduce((s, r) => s + r.functions.length, 0), edges } };
}

export function renderMarkdown(map, dirs) {
  const out = [];
  out.push("# CODE_MAP");
  out.push("");
  out.push("> Сгенерировано `node scripts/gen-code-map.mjs` (read-only: исходники не меняются). Не редактировать вручную.");
  out.push(`> Каталоги: ${dirs.map((d) => "`" + d + "`").join(", ")}. Обновить: \`node scripts/gen-code-map.mjs\`; проверить актуальность: \`--check\`.`);
  out.push("");
  out.push(`Файлов: ${map.totals.files} · функций: ${map.totals.functions} · рёбер вызова: ${map.totals.edges}`);
  out.push("");
  out.push("Столбцы: строки определения, число входящих вызовов (←), исходящие вызовы известных функций");
  out.push("(`файл:функция` — из другого файла).");
  for (const f of map.files) {
    out.push("");
    out.push(`## ${f.file} · ${f.lines} строк`);
    if (!f.functions.length) {
      out.push("");
      out.push("_нет функций_");
      continue;
    }
    out.push("");
    out.push("| Функция | Строки | ← | Вызывает |");
    out.push("|---|---|---|---|");
    for (const fn of f.functions) {
      const shown = fn.calls.slice(0, MAX_CALLS_SHOWN).map((c) => "`" + c + "`").join(", ");
      const more = fn.calls.length > MAX_CALLS_SHOWN ? ` +${fn.calls.length - MAX_CALLS_SHOWN}` : "";
      out.push(`| \`${fn.name}\` | ${fn.start}–${fn.end} | ${fn.callers || ""} | ${shown}${more} |`);
    }
  }
  out.push("");
  return out.join("\n");
}

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const outIdx = argv.indexOf("--out");
  const outFile = outIdx >= 0 ? resolve(argv[outIdx + 1]) : join(ROOT, "docs", "CODE_MAP.md");
  const dirs = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--out");
  const useDirs = dirs.length ? dirs : DEFAULT_DIRS;
  const map = buildMap(useDirs);
  if (flags.has("--json")) {
    process.stdout.write(JSON.stringify(map, null, 2) + "\n");
    return 0;
  }
  const md = renderMarkdown(map, useDirs);
  if (flags.has("--stdout")) {
    process.stdout.write(md);
    return 0;
  }
  if (flags.has("--check")) {
    const current = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
    if (current !== md) {
      console.error(`${relative(ROOT, outFile)} устарел: запустите node scripts/gen-code-map.mjs`);
      return 1;
    }
    console.log(`${relative(ROOT, outFile)} актуален (${map.totals.functions} функций)`);
    return 0;
  }
  writeFileSync(outFile, md);
  console.log(`${relative(ROOT, outFile)}: файлов ${map.totals.files}, функций ${map.totals.functions}, рёбер ${map.totals.edges}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
