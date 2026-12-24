#!/usr/bin/env node
/**
 * Доля мигания живых заданий (R1.h): каталог с результатами повторов (live-result-*.json от live-nightly.yml) →
 * таблица по набору: повторов, прошло, упало, доля провалов. Пишет Markdown (в $GITHUB_STEP_SUMMARY, если задан) и
 * JSON. Код выхода 1, если хоть один повтор упал или результатов нет: мигание — повод разобраться, а не шум.
 *
 *   node scripts/ci-flake-rate.mjs <каталог> [--json <файл>] [--expect <повторов на набор>]
 *
 * Файл результата: {"suite": "paper-it", "attempt": 1, "ok": true, "seconds": 210, "sha": "…"}.
 */
import { readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cliArgs } from "./lib/cli.mjs";

/** Читает результаты; битый файл — запись с ok: false и причиной (не молчим). */
export function readResults(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (!/^live-result-.*\.json$/.test(name)) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (typeof r.suite !== "string" || typeof r.ok !== "boolean") throw new Error("нет suite или ok");
      out.push(r);
    } catch (e) {
      out.push({ suite: name, attempt: null, ok: false, error: `не разобран: ${e.message}` });
    }
  }
  return out;
}

/** Сводка по наборам: повторы, прошло, упало, доля провалов, номера упавших повторов. */
export function flakeRate(results, { expect = 0 } = {}) {
  const by = new Map();
  for (const r of results) {
    const s = by.get(r.suite) ?? { suite: r.suite, runs: 0, passed: 0, failed: 0, failedAttempts: [], seconds: [] };
    s.runs++;
    if (r.ok) s.passed++;
    else {
      s.failed++;
      s.failedAttempts.push(r.attempt);
    }
    if (Number.isFinite(r.seconds)) s.seconds.push(r.seconds);
    by.set(r.suite, s);
  }
  const suites = [...by.values()].map((s) => ({ ...s, rate: s.runs ? Math.round((s.failed / s.runs) * 1000) / 1000 : null, missing: expect ? Math.max(0, expect - s.runs) : 0 }));
  const runs = suites.reduce((n, s) => n + s.runs, 0);
  const failed = suites.reduce((n, s) => n + s.failed, 0);
  const missing = suites.reduce((n, s) => n + s.missing, 0);
  return { suites, runs, failed, missing, rate: runs ? Math.round((failed / runs) * 1000) / 1000 : null, ok: runs > 0 && failed === 0 && missing === 0 };
}

export function markdown(sum, { sha = "" } = {}) {
  const lines = [`### Живые задания: повторы и доля мигания${sha ? ` (${sha.slice(0, 7)})` : ""}`, "", "| Набор | Повторов | Прошло | Упало | Доля провалов | Упали повторы | Время, с |", "|---|---|---|---|---|---|---|"];
  for (const s of sum.suites) {
    const t = s.seconds.length ? `${Math.min(...s.seconds)}–${Math.max(...s.seconds)}` : "—";
    lines.push(`| ${s.suite} | ${s.runs}${s.missing ? ` (нет ${s.missing})` : ""} | ${s.passed} | ${s.failed} | ${s.rate == null ? "—" : `${Math.round(s.rate * 100)} %`} | ${s.failedAttempts.join(", ") || "—"} | ${t} |`);
  }
  lines.push("", sum.ok ? `Все ${sum.runs} повторов прошли: мигания нет.` : `Упало ${sum.failed} из ${sum.runs}${sum.missing ? `, нет результатов: ${sum.missing}` : ""}. Доля провалов ${sum.rate == null ? "—" : `${Math.round(sum.rate * 100)} %`}.`);
  return `${lines.join("\n")}\n`;
}

const USAGE = `Доля мигания живых заданий по результатам повторов (live-nightly.yml).

  node scripts/ci-flake-rate.mjs <каталог с live-result-*.json> [--json <файл>] [--expect <повторов на набор>]

  --json FILE    сводка в JSON
  --expect N     сколько повторов ждать на набор: недостающие считаются провалом
  -h, --help     эта справка

Код выхода: 0 — все повторы прошли; 1 — что-то упало или результатов нет; 2 — неверные параметры.`;

async function main() {
  const args = cliArgs(process.argv.slice(2), { json: { type: "string" }, expect: { type: "string" } }, USAGE, { positionals: true });
  if (args._.length !== 1) {
    process.stderr.write("нужен один каталог с результатами (--help — справка)\n");
    process.exit(2);
  }
  const values = args;
  const positionals = args._;
  const sum = flakeRate(readResults(resolve(positionals[0])), { expect: Number(values.expect ?? 0) || 0 });
  const md = markdown(sum, { sha: process.env.GITHUB_SHA ?? "" });
  process.stdout.write(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  if (values.json) writeFileSync(resolve(values.json), `${JSON.stringify(sum, null, 2)}\n`);
  for (const s of sum.suites) if (s.failed || s.missing) console.log(`::error title=Мигание ${s.suite}::упало ${s.failed} из ${s.runs}${s.missing ? `, нет ${s.missing}` : ""}`);
  process.exit(sum.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
