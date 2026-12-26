#!/usr/bin/env node
/**
 * Доля мигания заданий CI. Ночной прогон (.github/workflows/nightly.yml) гонит весь Linux CI несколько раз на одном
 * коммите; здесь — таблица по заданиям: сколько повторов, сколько упало. Упало в одном повторе и прошло в другом на
 * том же коммите — задание мигает, упало во всех — сломано.
 *
 *   node scripts/ci-flake-rate.mjs --run <id запуска>      один ночной прогон
 *   node scripts/ci-flake-rate.mjs --last 14               последние 14 завершённых: оценка точнее, чем по трём повторам
 *
 * Результаты заданий — из GitHub API (`gh api`, только чтение). Таблица — в stdout и в $GITHUB_STEP_SUMMARY.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cliArgs } from "./lib/cli.mjs";

const WORKFLOW = "nightly.yml";
/** Повтор вызванного workflow GitHub называет «<имя вызова> / <имя задания>». */
const ATTEMPT = /^Attempt (\d+) \/ (.+)$/;

/** Задания запуска (GitHub API) → повторы [{job, attempt, sha, ok, seconds, url}]; ok: null — повтор не дошёл до конца. */
export function attempts(jobs) {
  const out = [];
  for (const j of jobs) {
    const m = ATTEMPT.exec(j.name);
    if (!m) continue;
    const ok = j.conclusion === "success" ? true : j.conclusion === "failure" || j.conclusion === "timed_out" ? false : null;
    const seconds = j.started_at && j.completed_at ? (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000 : null;
    out.push({ job: m[2], attempt: Number(m[1]), sha: j.head_sha, ok, seconds: ok === null ? null : seconds, url: j.html_url });
  }
  return out;
}

const share = (part, all) => (all ? Math.round((part / all) * 1000) / 1000 : null);

/** Сводка по заданиям; первыми — упавшие. flaky — на одном коммите были и провал, и успех. */
export function flakeRate(list) {
  const by = new Map();
  for (const a of list) {
    if (!by.has(a.job)) by.set(a.job, []);
    by.get(a.job).push(a);
  }
  const jobs = [...by].map(([job, xs]) => {
    const failed = xs.filter((a) => a.ok === false);
    const passedOn = new Set(xs.filter((a) => a.ok).map((a) => a.sha));
    const seconds = xs.map((a) => a.seconds).filter(Number.isFinite);
    const runs = xs.filter((a) => a.ok !== null).length;
    return {
      job,
      runs,
      failed: failed.length,
      unfinished: xs.length - runs,
      rate: share(failed.length, runs),
      flaky: failed.some((a) => passedOn.has(a.sha)),
      seconds: seconds.length ? { min: Math.min(...seconds), max: Math.max(...seconds) } : null,
      failures: failed.map((a) => ({ attempt: a.attempt, sha: a.sha, url: a.url })),
    };
  });
  jobs.sort((a, b) => b.failed - a.failed || b.unfinished - a.unfinished || a.job.localeCompare(b.job));
  const sum = (k) => jobs.reduce((n, j) => n + j[k], 0);
  const [runs, failed, unfinished] = [sum("runs"), sum("failed"), sum("unfinished")];
  return { ok: runs > 0 && failed === 0 && unfinished === 0, runs, failed, unfinished, rate: share(failed, runs), jobs };
}

const percent = (v) => (v == null ? "—" : `${Math.round(v * 1000) / 10} %`);

export function markdown(sum) {
  const verdict = (j) => (j.flaky ? "мигает" : j.failed ? "упало во всех повторах коммита" : j.unfinished ? "не дошло до конца" : "стабильно");
  const lines = ["| Задание | Повторов | Упало | Доля провалов | Итог | Время, с |", "|---|---|---|---|---|---|"];
  for (const j of sum.jobs) {
    const links = j.failures.map((f) => `[${f.attempt}](${f.url})`).join(", ");
    lines.push(`| ${j.job} | ${j.runs}${j.unfinished ? ` (не дошло ${j.unfinished})` : ""} | ${j.failed}${links ? `: ${links}` : ""} | ${percent(j.rate)} | ${verdict(j)} | ${j.seconds ? `${Math.round(j.seconds.min)}–${Math.round(j.seconds.max)}` : "—"} |`);
  }
  const total = sum.runs || sum.unfinished ? `Повторов ${sum.runs}, упало ${sum.failed} (${percent(sum.rate)}), не дошло до конца ${sum.unfinished}.` : "Повторов нет.";
  return `### Мигание заданий CI\n\n${lines.join("\n")}\n\n${total}\n`;
}

/** Все страницы списка GitHub API: key — поле с элементами. */
function apiList(path, key, limit = Infinity) {
  const out = [];
  for (let page = 1; out.length < limit; page++) {
    const r = JSON.parse(execFileSync("gh", ["api", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`], { encoding: "utf8", maxBuffer: 64 * 2 ** 20 }));
    out.push(...r[key]);
    if (r[key].length < 100) break;
  }
  return out.slice(0, limit);
}

const USAGE = `Доля мигания заданий CI по повторам на одном коммите (${WORKFLOW}).

  node scripts/ci-flake-rate.mjs --run <id> [--repo owner/name] [--json <файл>]
  node scripts/ci-flake-rate.mjs --last <N> [--repo owner/name] [--json <файл>]

  --run ID       один ночной прогон (id запуска в GitHub Actions)
  --last N       последние N завершённых ночных прогонов вместе
  --repo NAME    репозиторий, по умолчанию $GITHUB_REPOSITORY
  --json FILE    сводка в JSON
  -h, --help     эта справка

Нужен gh с доступом на чтение. Код выхода: 0 — все повторы прошли; 1 — что-то упало, не дошло до конца или повторов
нет; 2 — неверные параметры.`;

function main() {
  const o = cliArgs(process.argv.slice(2), { run: { type: "string" }, last: { type: "string" }, repo: { type: "string" }, json: { type: "string" } }, USAGE);
  const repo = o.repo ?? process.env.GITHUB_REPOSITORY;
  const number = o.run ?? o.last;
  if ((o.run == null) === (o.last == null) || !/^[1-9]\d*$/.test(number) || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) {
    process.stderr.write("нужны --run <id> или --last <N> и --repo owner/name (--help — справка)\n");
    process.exit(2);
  }
  const runs = o.run ? [o.run] : apiList(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?status=completed`, "workflow_runs", Number(o.last)).map((r) => r.id);
  const sum = { repo, runIds: runs.map(Number), ...flakeRate(runs.flatMap((id) => attempts(apiList(`repos/${repo}/actions/runs/${id}/jobs`, "jobs")))) };
  const md = markdown(sum);
  process.stdout.write(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  if (o.json) writeFileSync(resolve(o.json), `${JSON.stringify(sum, null, 2)}\n`);
  process.exit(sum.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
