#!/usr/bin/env node
/**
 * Хвосты журналов провалившегося задания CI — аннотациями `::error`, по одной на журнал, свежие первыми. Аннотации
 * видно в API check-runs и на странице проверки, а журнал задания и артефакты лежат в хранилище, куда облачная сессия
 * не дотягивается: без этого причина провала шага установки — только «Process completed with exit code 1».
 * Код выхода 0 и при пустом списке журналов: шаг диагностики не меняет итог задания (2 — неверные параметры).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { logTailAnnotation } from "../server-pack/scripts/checks.mjs";
import { cliArgs } from "./lib/cli.mjs";

const USAGE = `node scripts/ci-log-tail.mjs [--lines N] [--max N] ПУТЬ...

Пути — файлы журналов и каталоги: в каталогах берутся *.log (вглубь до трёх уровней).
  --lines N   последних строк журнала в аннотации (40)
  --max N     журналов, не больше (6; GitHub показывает до 10 аннотаций-ошибок шага)
  -h, --help  эта справка`;

const args = cliArgs(process.argv.slice(2), { lines: { type: "string", default: "40" }, max: { type: "string", default: "6" } }, USAGE, { positionals: true });
const lines = Math.max(1, Math.min(400, Number.parseInt(String(args.lines), 10) || 40));
const max = Math.max(1, Math.min(10, Number.parseInt(String(args.max), 10) || 6));

/** @type {{ path: string, title: string, mtime: number }[]} */
const logs = [];
function walk(dir, base, depth) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth < 3) walk(p, base, depth + 1);
    else if (e.isFile() && e.name.endsWith(".log")) add(p, relative(base, p));
  }
}
function add(path, title) {
  try {
    const st = statSync(path);
    if (st.isFile()) logs.push({ path, title, mtime: st.mtimeMs });
  } catch {
    // журнала нет — пропустить: диагностика не должна падать
  }
}
for (const p of args._ ?? []) {
  let st = null;
  try {
    st = statSync(p);
  } catch {
    continue;
  }
  if (st.isDirectory()) walk(p, p, 0);
  else add(p, basename(p));
}
logs.sort((a, b) => b.mtime - a.mtime);
for (const l of logs.slice(0, max)) {
  let text = "";
  try {
    text = readFileSync(l.path, "utf8");
  } catch (e) {
    text = `не прочитать: ${e.message}`;
  }
  console.log(logTailAnnotation(`${l.title}: последние строки`, text, { lines }));
}
