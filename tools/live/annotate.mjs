#!/usr/bin/env node
/**
 * Итог серии строкой ::notice:: для GitHub Actions: видно через API проверок, без скачивания архива.
 *   node tools/live/annotate.mjs <папка серии> <имя>
 * Первая заметка: summary.md. Дальше на прогон: ход по этапам, последние секунды перед смертью и конец журнала бота. GitHub режет заметку на 4096 знаках и берёт 10 на шаг.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir = "out", name = "live"] = process.argv.slice(2);
const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
const prop = (s) => esc(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
const say = (title, text) => console.log(`::notice title=${prop(title)}::${esc(text)}`);
// строки снизу вверх, пока влезают: конец важнее начала
const fit = (lines, room = 3900) => { const out = []; for (const l of [...lines].reverse()) { if ((room -= Buffer.byteLength(l) + 1) < 0) break; out.unshift(l); } return out.join("\n"); };
// повторы подряд сворачиваем: у зацикленного бота иначе виден только цикл
const fold = (lines, width) => {
  const out = [];
  for (const l of lines) {
    const k = l.replace(/[-\d.]+/g, "#");
    const last = out[out.length - 1];
    if (last && last.k === k) last.n += 1;
    else out.push({ k, l: l.slice(0, width), n: 1 });
  }
  return out.map((o) => (o.n > 1 ? `${o.l}  ×${o.n}` : o.l));
};

if (!existsSync(join(dir, "summary.md"))) {
  console.log(`::error title=${prop(name)}::сводки нет, стенд не дошёл до конца`);
  process.exit(0);
}
say(`${name}: сводка`, readFileSync(join(dir, "summary.md"), "utf8"));
const runs = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "bot.log")));
for (const d of runs.slice(0, 3)) {
  const lines = readFileSync(join(dir, d.name, "bot.log"), "utf8").trimEnd().split("\n");
  const seen = new Map(); // одинаковый провал этапа показываем один раз, со счётом
  const course = [];
  for (const l of lines) {
    const m = /^\[ *(\d+)\] (stage\.done|stage\.fail|death|run\.end) (.*)$/.exec(l);
    if (!m) continue;
    const text = `${(m[1] / 1200).toFixed(1)}м ${m[2]} ${m[3].slice(0, 200)}`;
    const k = m[2] === "stage.fail" ? m[3].replace(/pos=.*/, "").replace(/[-\d.]+/g, "#") : null;
    if (k && seen.has(k)) { seen.get(k).n += 1; continue; }
    const row = { text, n: 1 };
    if (k) seen.set(k, row);
    course.push(row);
  }
  say(`${name}: ${d.name} ход`, fit(course.map((r) => (r.n > 1 ? `${r.text}  ×${r.n}` : r.text))));
  const tape = lines.filter((l) => /^\[ *\d+\] (tape|death) /.test(l));
  if (tape.length) say(`${name}: ${d.name} смерти`, fit(tape.slice(-82).filter((l, i, a) => i % 2 === a.length % 2 || / death /.test(l)).map((l) => l.replace(/^\[ *\d+\] tape /, "").slice(0, 170))));
  say(`${name}: ${d.name} конец`, fit(fold(lines.filter((l) => !/^\[ *\d+\] (nav|dig|stall|lib|tape)/.test(l)).slice(-400), 220)));
}
