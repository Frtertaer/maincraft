import fs from "node:fs";
import { LADDER, best, title } from "./ladder.mjs";

// Почему прогон встал: самые частые строки бота за последние пять минут, без чисел и координат.
export function whyStuck(file, windowMs = 5 * 60000) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const rows = [];
  for (const line of text.split("\n")) {
    const m = /^\[(\d{4}-[^\]]+)\] (.*)$/.exec(line);
    if (m) rows.push([Date.parse(m[1]), m[2]]);
  }
  if (!rows.length) return text.trim().split("\n").slice(-5).map((l) => ({ n: 1, line: l.slice(0, 200) }));
  const end = rows.at(-1)[0];
  const seen = new Map();
  for (const [t, s] of rows) {
    if (end - t > windowMs) continue;
    const key = s.replace(/-?\d+(?:\.\d+)?/g, "#").replace(/\{.*\}/, "{…}").slice(0, 150);
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([line, n]) => ({ n, line }));
}

const mmss = (s) => (s == null ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)] : null);

export function renderSummary({ opt, version, results }) {
  const rs = results.filter(Boolean);
  const ok = rs.filter((r) => !String(r.stop).startsWith("STAND_ERROR"));
  const saved = ok.some((r) => !r.continuous);
  const out = [`## Стенд${opt.label ? `: ${opt.label}` : ""}`, ""];
  out.push(`${saved ? `**Старт с честных сохранений после этапа ${[...new Set(ok.map((r) => r.startStage))].join(", ")}: проверка куска, а не прохождение.** До этого места бот дошёл сам от пустых рук. ` : "Один непрерывный проход: новый мир, пустые руки. "}Цель: ${title(opt.goal)}. Дошли **${ok.filter((r) => r.pass).length} из ${ok.length}**, сложность ${opt.mode}, лимит ${opt.minutes} мин, бот \`${ok[0]?.bot || "—"}\` ${version.commit.slice(0, 7)}${version.dirty ? " с незаписанными правками" : ""}.`, "");
  out.push("| Веха (по событиям сервера) | Дошли | Медиана времени |", "|---|---|---|");
  const first = saved ? LADDER.findIndex((l) => ok.some((r) => r.milestones[l.id] != null)) : 0;
  const goal = LADDER.findIndex((l) => l.id === opt.goal);
  LADDER.forEach((l, i) => {
    if (i < first) return;
    const hit = ok.filter((r) => r.milestones[l.id] != null);
    if (hit.length || i <= goal) out.push(`| ${l.title} | ${hit.length}/${ok.length} | ${mmss(median(hit.map((r) => r.milestones[l.id])))} |`);
  });
  out.push("", "| Прогон | Итог | Дальше всего | Мин | Смерти | TPS (худшая минута) | Где встал |", "|---|---|---|---|---|---|---|");
  for (const r of rs) {
    const dead = (r.deaths || []).map((d) => `${mmss(d.t)} ${d.text.replace(/^OpusBot /, "")}`).join("; ") || "0";
    const why = r.pass ? "" : (r.why || []).slice(0, 2).map((w) => `${w.n}× ${w.line}`).join(" / ").replace(/\|/g, "¦");
    out.push(`| ${r.continuous ? r.seed : r.start} | ${r.honest === false ? "НЕЧЕСТНО" : r.rules?.diff.length ? "НЕЗАЧЁТ" : r.pass ? "прошёл" : r.stop} | ${best(r.milestones)?.title || "—"} | ${Math.round((r.seconds || 0) / 60)} | ${dead.slice(0, 240)} | ${r.tps ? `${r.tps.mean} (${r.tps.worst})` : "—"} | ${why.slice(0, 300)} |`);
  }
  const cheats = rs.filter((r) => r.cheats?.length);
  out.push("", cheats.length ? `**Нарушения честности: ${cheats.map((r) => `${r.seed}: ${r.cheats[0]}`).join("; ")}. Такие прогоны не засчитаны.**` : "Честность проверена стендом: вещей, телепортов и команд не было ни от бота, ни от стенда, прав оператора нет, режим игры всё время survival.");
  const odd = rs.filter((r) => r.rules?.diff.length);
  const seen = rs.find((r) => r.rules)?.rules.seen || {};
  out.push("", odd.length ? `**Настройки не как в обычной игре, прогоны незачётные: ${odd.map((r) => `${r.seed}: ${r.rules.diff.slice(0, 6).join(", ")}`).join("; ")}.**` : `Настройки сервера сверены с обычной игрой: дальность ${seen.view}, симуляция ${seen.sim}, лимит монстров ${seen.monsters}, сложность ${seen.difficulty}${seen.hardcore ? ", хардкор" : ""}, гейм-правила по умолчанию.`);
  if (opt.rate !== 20) out.push("", `**Время ускорено до ${opt.rate} тактов в секунду: отладочная серия, в зачёт не идёт.** Правила игры те же, боту так труднее: на ход остаётся меньше времени.`);
  const slow = rs.filter((r) => r.tps && r.tps.mean < opt.rate * 0.95);
  if (slow.length) out.push("", `**Сервер не держал заданную скорость: ${slow.map((r) => `${r.seed}: ${r.tps.mean}`).join(", ")}.**`);
  if (opt.control) out.push("", "Сиды контрольные, отладка на них не велась.");
  out.push("");
  return out.join("\n");
}
