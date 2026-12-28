/**
 * Debug series on accelerated worlds: node bench/series.mjs --seeds 1001-1008 --until iron [--lanes 2] [--minutes 60] [--hardcore 1] [--show 1]
 * --show prints the end of the journal of every world that did not make it (for GitHub Actions, where only logs are kept).
 * Prints one line per world and the reasons of the failures. Official numbers come from tools/live/run.mjs.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const a = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((s) => s.trim().split(/[ =]/)));
const seeds = a.seeds.split(",").flatMap((s) => { const [x, y] = s.split("-").map(Number); return y ? Array.from({ length: y - x + 1 }, (_, i) => x + i) : [x]; });
const until = a.until ?? "iron", lanes = Number(a.lanes ?? 2), minutes = a.minutes ?? "60", root = process.env.RUNS ?? "/home/claude/srv/runs";
const here = new URL(".", import.meta.url).pathname;
const rows = [];
const run = (seed, lane) => new Promise((res) => {
  const p = spawn(`${here}try.sh`, [String(seed), String(Number(a.port ?? 25650) + lane), until, minutes, a.rate ?? "100"], { stdio: "ignore", detached: true, env: { ...process.env, ...(a.hardcore ? { HARDCORE: "1" } : {}) } });
  // a bot whose clock stands still for five minutes hangs: end the run and say so, a machine is not to wait two hours for it
  let last = "", since = Date.now(), frozen = false;
  const watch = setInterval(() => {
    let now = last;
    try { const L = readFileSync(`${root}/${until}-${seed}/journal.jsonl`, "utf8"); now = L.slice(-4000).match(/"tick":(\d+)/g)?.at(-1) ?? last; } catch { /* not started yet */ }
    if (now !== last) { last = now; since = Date.now(); }
    else if (Date.now() - since > 300000 && !frozen) { frozen = true; try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ } }
  }, 30000);
  p.on("exit", () => {
    clearInterval(watch);
    let r = {}, deaths = [], close = [], nether;
    try {
      const log = readFileSync(`${root}/${until}-${seed}/journal.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      r = log.findLast((e) => e.type === "run.end") ?? {};
      deaths = log.filter((e) => e.type === "death").map((e) => `${e.stage}@${e.tick}: ${e.by}`);
      // near misses tell where the next death will be
      let stage = "";
      for (const e of log) { stage = e.stage ?? stage; if (/^(alarm|survive)$/.test(e.type) && e.hp <= 7) { const w = `${stage}: ${e.kind ?? e.what} ${e.name ?? e.mob ?? e.mobs ?? ""}`.trim(); if (!close.some((q) => q.startsWith(w))) close.push(`${w} hp ${e.hp}@${e.tick}`); } }
      // how the fortress was searched and what the farm cost
      const F = log.filter((e) => e.type === "fortress"), W = log.filter((e) => e.type === "cell");
      if (F.length) nether = { seen: F.find((e) => e.what === "seen")?.tick, cage: F.filter((e) => e.what === "spawner").map((e) => e.tick), looks: F.filter((e) => e.what === "look").reduce((o, e) => { const k = `${e.how}${e.cage ? "!" : ""}`; o[k] = (o[k] ?? 0) + 1; return o; }, {}), bastions: F.filter((e) => e.what === "bastion").length, empty: F.filter((e) => e.what === "empty").length, cell: W.filter((e) => !/^(fight|sealed|shell)$/.test(e.what)).slice(-12).map((e) => `${e.what}@${e.tick}`).join(" ") };
    } catch (e) { r = { reason: `no_log ${e.message.slice(0, 60)}` }; }
    if (frozen) r = { ...r, ok: false, reason: `frozen ${last}`, ticks: Number(last.replace(/\D/g, "")) || 0 };
    const at = Object.entries(r.stages ?? {}).map(([k, v]) => `${k} ${v.doneAt ?? "-"}`).join(", ");
    const fails = Object.entries(r.stages ?? {}).flatMap(([k, v]) => Object.entries(v.fails).map(([f, n]) => `${k}:${f}x${n}`)).join(" ");
    const row = { seed, ok: !!r.ok, stage: r.stage, reason: r.reason ?? "", minutes: +((r.ticks ?? 0) / 1200).toFixed(1), at, deaths, fails, close: close.slice(0, 8), nether, error: r.error?.slice(0, 200) };
    rows.push(row);
    console.log(JSON.stringify(row));
    if (process.env.GITHUB_ACTIONS) {
      // a note on the check page: the result and the last events can be read through the API without the archive
      // a note holds four kilobytes and is cut at its end, where the cause is: cut the front instead, and give a lost world three notes
      const short = (list, max) => { const out = []; let n = 0; for (const l of [...list].reverse()) { n += Buffer.byteLength(l) + 1; if (n > max) break; out.unshift(l); } return out.join("\n"); };
      const esc = (t) => t.replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
      const note = (part, text) => console.log(`::notice title=${until} ${seed} ${row.ok ? "ok" : "no"} ${String(row.reason).replace(/[:,]/g, " ")}${part}::${esc(text)}`);
      let L = [];
      try { L = readFileSync(`${root}/${until}-${seed}/bot.log`, "utf8").split("\n").filter((l) => /^\[ *\d+\] (?!stall|lib|chat)/.test(l)); } catch { /* no log */ }
      const say = (l) => l?.replace(/^\[ *\d+\] /, "");
      L = L.filter((l, i) => say(l) !== say(L[i - 1])); // the same word two hundred times
      const d = L.findIndex((l) => l.includes("] death "));
      if (d >= 0) L = L.slice(0, d + 1);
      const head = JSON.stringify(row), room = 3900 - Buffer.byteLength(head);
      const last = L.slice(row.ok ? -12 : -60).map((l) => l.slice(0, l.includes("] death ") ? 700 : 210)), tail = short(last, room);
      note("", `${head}\n${tail}`);
      if (!row.ok) {
        const n = tail ? tail.split("\n").length : 0;
        note(" before", `before ${seed}\n${short(L.slice(0, L.length - n).map((l) => l.slice(0, 170)), 3850)}`);
        const signs = L.filter((l) => /\] (home|lost|uncrafted|death|stage\.fail)|\] note (?!inside|water|lava|frame|pickaxes|blocks|tree)|fortress what=(idle|seen|empty|spawner|bastion|rail|leg)/.test(l)).map((l) => l.slice(0, l.includes("] uncrafted") ? 700 : 190));
        note(" signs", `signs ${seed}\n${short(signs, 3850)}`);
      }
    }
    res();
  });
});
await Promise.all(Array.from({ length: lanes }, async (_, lane) => { while (seeds.length) await run(seeds.shift(), lane); }));
if (a.show) for (const r of rows.filter((x) => !x.ok || x.deaths.length)) {
  console.log(`\n===== ${r.seed} ${r.reason}`);
  try {
    const lines = readFileSync(`${root}/${until}-${r.seed}/journal.jsonl`, "utf8").trim().split("\n");
    const cut = r.deaths.length ? lines.findIndex((l) => l.includes('"type":"death"')) + 1 : lines.length;
    for (const l of lines.slice(Math.max(0, cut - 45), cut)) console.log(l.slice(0, l.includes("\"type\":\"death\"") ? 2600 : 700));
  } catch (e) { console.log(String(e.message)); try { console.log(readFileSync(`${root}/${until}-${r.seed}/bot.log`, "utf8").slice(-3000)); } catch { console.log("no bot.log"); } }
}
const ok = rows.filter((r) => r.ok).length;
console.log(`TOTAL ${ok}/${rows.length} reached ${until}, deaths ${rows.reduce((s, r) => s + r.deaths.length, 0)}`);
writeFileSync(`${root}/series-${until}-${Date.now()}.json`, JSON.stringify(rows, null, 1));
