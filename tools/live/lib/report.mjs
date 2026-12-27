import fs from "node:fs";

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

// Итог и конец журнала каждого прогона — заметкой к машине GitHub: читается на странице проверки
// и через API, без скачивания артефакта. Раннер режет заметку на 4096 знаках и берёт 10 на шаг.
export function annotate(results, file, skip = null) {
  const esc = (t) => t.replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
  for (const r of results.filter(Boolean)) {
    let tail = [];
    try {
      tail = fs.readFileSync(file(r), "utf8").trim().split("\n");
    } catch {
      // прогон мог не начаться
    }
    if (skip) tail = tail.filter((l) => !skip.test(l));
    const head = `${r.id} ${r.mode} ${r.pass ? "ПРОШЁЛ" : r.stop} ${Math.round(r.seconds || 0)}с смерти: ${(r.deaths || []).map((d) => `${d.t}с ${d.text}`).join("; ") || "нет"}`;
    // предел считается в байтах, а кириллица занимает по два
    const size = (t) => Buffer.byteLength(t);
    const parts = [];
    for (let k = 0; k < (r.pass ? 1 : 4); k += 1) {
      const part = [];
      let left = 3900 - size(head);
      while (tail.length) {
        const line = tail.at(-1).slice(0, 400);
        if ((left -= size(line) + 1) < 0) break;
        tail.pop();
        part.unshift(line);
      }
      if (part.length) parts.unshift(part);
    }
    parts.forEach((p, k) => console.log(`::notice title=${r.id} ${k + 1}/${parts.length}::${esc([head, ...p].join("\n"))}`));
    if (!parts.length) console.log(`::notice title=${r.id}::${esc(head)}`);
  }
}

const mmss = (s) => (s == null ? "—" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)] : null);

export function renderSummary({ opt, results, LADDER, stageSpec }) {
  const rs = results.filter(Boolean);
  const ok = rs.filter((r) => !String(r.stop).startsWith("STAND_ERROR"));
  const goalTitle = LADDER.find((l) => l.id === opt.goal)?.title || opt.goal;
  const out = [`## Стенд: этап \`${opt.stage}\`${opt.label ? `, ${opt.label}` : ""}`, ""];
  out.push(`${stageSpec.assisted || opt.checkpoint ? "**Старт с выданным набором, это не прохождение.** " : "Честный старт: новый мир, пустые руки, бот без прав оператора. "}Цель: ${goalTitle}. Дошли **${ok.filter((r) => r.pass).length} из ${ok.length}**, сложность ${opt.mode}, лимит ${opt.minutes} мин, бот \`${opt.cmd || opt.entry || opt.bot}\`.`, "");
  out.push("| Веха (по событиям сервера) | Дошли | Медиана времени |", "|---|---|---|");
  const from = LADDER.findIndex((l) => l.id === stageSpec.from);
  for (const l of LADDER.slice(Math.max(0, from))) {
    const hit = ok.filter((r) => r.milestones[l.id] != null);
    if (!hit.length && !ok.some((r) => LADDER.findIndex((x) => x.id === l.id) <= LADDER.findIndex((x) => x.id === opt.goal))) continue;
    out.push(`| ${l.title} | ${hit.length}/${ok.length} | ${mmss(median(hit.map((r) => r.milestones[l.id])))} |`);
  }
  out.push("", "| Прогон | Итог | Дальше всего | Мин | Смерти | Где встал |", "|---|---|---|---|---|---|");
  for (const r of rs) {
    const best = [...LADDER].reverse().find((l) => r.milestones?.[l.id] != null);
    const dead = (r.deaths || []).map((d) => `${mmss(d.t)} ${d.text.replace(/^OpusBot /, "")}`).join("; ") || "0";
    const why = r.pass ? "" : (r.why || []).slice(0, 2).map((w) => `${w.n}× ${w.line}`).join(" / ").replace(/\|/g, "¦");
    out.push(`| ${r.seed} | ${r.pass ? "прошёл" : r.stop} | ${best?.title || "—"} | ${Math.round((r.seconds || 0) / 60)} | ${dead.slice(0, 240)} | ${why.slice(0, 300)} |`);
  }
  const cheats = rs.filter((r) => r.cheats?.length);
  out.push("", cheats.length ? `**Нарушения честности: ${cheats.map((r) => `${r.seed}: ${r.cheats[0]}`).join("; ")}. Такие прогоны не засчитаны.**` : "Честность: прав оператора у бота не было, режим игры всё время survival, команд сервер от него не выполнял.");
  if (opt.control) out.push("", "Сиды контрольные, отладка на них не велась.");
  out.push("");
  return out.join("\n");
}
