#!/usr/bin/env node
/**
 * Итог серии строкой ::notice:: для GitHub Actions: сводку видно через API проверок, без скачивания архива.
 *   node tools/live/annotate.mjs <папка серии> <имя>
 * Первая заметка: summary.md. Дальше по одной на прогон: чем кончился и последние строки журнала бота (не больше 8 штук).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir = "out", name = "live"] = process.argv.slice(2);
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
const prop = (s) => esc(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
const say = (title, text) => console.log(`::notice title=${prop(title)}::${esc(text.slice(0, 12000))}`);

if (!existsSync(join(dir, "summary.md"))) {
  console.log(`::error title=${prop(name)}::сводки нет, стенд не дошёл до конца`);
  process.exit(0);
}
say(`${name}: сводка`, readFileSync(join(dir, "summary.md"), "utf8"));
const runs = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "bot.log")));
for (const d of runs.slice(0, 8)) {
  const lines = readFileSync(join(dir, d.name, "bot.log"), "utf8").trimEnd().split("\n");
  // повторы одной строки подряд сворачиваем: у зацикленного бота иначе виден только цикл
  const key = (l) => l.replace(/[-\d.]+/g, "#");
  const out = [];
  for (const l of lines) {
    const last = out[out.length - 1];
    if (last && last.k === key(l)) last.n += 1;
    else out.push({ k: key(l), l: l.slice(0, 220), n: 1 });
  }
  say(`${name}: ${d.name}`, out.slice(-60).map((o) => (o.n > 1 ? `${o.l}  ×${o.n}` : o.l)).join("\n"));
}
