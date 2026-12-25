// scripts/ci-flake-rate.mjs (R1.h): повторы из ответа GitHub API, доля провалов, «мигает» и «сломано», страницы и код выхода.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { attempts, flakeRate, markdown } from "../ci-flake-rate.mjs";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../ci-flake-rate.mjs");
const LINUX = process.platform === "linux";

/** Задание, как его отдаёт API; seconds — сколько шло. */
const job = (attempt, name, conclusion = "success", { sha = "a1", seconds = 60 } = {}) => ({
  name: `Attempt ${attempt} / ${name}`,
  conclusion,
  head_sha: sha,
  started_at: "2026-12-25T04:00:00Z",
  completed_at: new Date(Date.parse("2026-12-25T04:00:00Z") + seconds * 1000).toISOString(),
  html_url: `https://github.com/o/r/actions/runs/1/job/${attempt}`,
});

test("flakeRate: упало и прошло на одном коммите — мигает; упало во всех повторах — сломано; первыми — упавшие", () => {
  const sum = flakeRate(
    attempts([
      ...[1, 2, 3].map((n) => job(n, "paper-it", "success", { seconds: 200 + n })),
      job(1, "hunters"),
      job(2, "hunters", "failure"),
      job(3, "hunters"),
      ...[1, 2, 3].map((n) => job(n, "stress", "timed_out")),
      { name: "Flake rate per job", conclusion: null, head_sha: "a1", started_at: "2026-12-25T04:00:00Z", completed_at: null }, // не повтор
    ]),
  );
  assert.deepEqual(sum.jobs.map((j) => [j.job, j.runs, j.failed, j.rate, j.flaky]), [["stress", 3, 3, 1, false], ["hunters", 3, 1, 0.333, true], ["paper-it", 3, 0, 0, false]]);
  assert.deepEqual({ ok: sum.ok, runs: sum.runs, failed: sum.failed, rate: sum.rate }, { ok: false, runs: 9, failed: 4, rate: 0.444 });
  const md = markdown(sum);
  assert.match(md, /\| hunters \| 3 \| 1: \[2\]\(https:\/\/github\.com\/\S+\/job\/2\) \| 33\.3 % \| мигает \| 60–60 \|/);
  assert.match(md, /\| stress \| 3 \| 3: .* \| 100 % \| упало во всех повторах коммита \|/);
  assert.match(md, /\| paper-it \| 3 \| 0 \| 0 % \| стабильно \| 201–203 \|/);
});

test("flakeRate: провал на одном коммите и успех на другом — не мигание; недошедший повтор — не «всё прошло»", () => {
  const night = (sha, conclusion) => [1, 2].map((n) => job(n, "hunters", conclusion, { sha }));
  const two = flakeRate(attempts([...night("old", "failure"), ...night("new", "success")]));
  assert.deepEqual([two.jobs[0].runs, two.jobs[0].failed, two.jobs[0].flaky], [4, 2, false]);
  // плагин не собрался — живые задания пропущены: повтор не прошёл и не упал
  const skipped = flakeRate(attempts([job(1, "paper-it"), job(2, "paper-it", "skipped"), job(3, "paper-it", "cancelled")]));
  assert.deepEqual([skipped.runs, skipped.failed, skipped.unfinished, skipped.ok], [1, 0, 2, false]);
  assert.match(markdown(skipped), /\| paper-it \| 1 \(не дошло 2\) \| 0 \| 0 % \| не дошло до конца \|/);
  assert.equal(flakeRate([]).ok, false, "повторов нет — не зелёный");
});

test("запуск: страницы по 100, --last собирает ночные прогоны, код выхода 0/1/2, сводка в шаг и в JSON", { skip: !LINUX && "только Linux: поддельный gh — скрипт sh" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // поддельный gh: «gh api <путь>» → файл по номеру запуска и странице; всё, что спросили, — в asked
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh\necho "$2" >> "${dir}/asked"\npage=\${2##*page=}\ncase "$2" in\n*/workflows/nightly.yml/runs*) cat "${dir}/runs-$page" ;;\n*) id=\${2#*/runs/}; cat "${dir}/\${id%%/*}-$page" ;;\nesac\n`,
    { mode: 0o755 },
  );
  const page = (name, body) => writeFileSync(join(dir, name), JSON.stringify(body));
  page("7-1", { jobs: Array.from({ length: 100 }, (_, i) => job((i % 3) + 1, `job ${i}`)) });
  page("7-2", { jobs: [job(1, "last")] });
  page("8-1", { jobs: [job(1, "last", "failure"), job(2, "last")] });
  page("runs-1", { workflow_runs: [{ id: 8 }, { id: 7 }, { id: 6 }] });
  const run = (...args) => {
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: join(dir, "summary.md"), GITHUB_REPOSITORY: "o/r" };
    return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env });
  };
  let r = run("--run", "7", "--json", join(dir, "sum.json"));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Повторов 101, упало 0 \(0 %\)/, "обе страницы");
  assert.match(readFileSync(join(dir, "summary.md"), "utf8"), /### Мигание заданий CI/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "sum.json"), "utf8")).runIds, [7]);
  r = run("--last", "2");
  assert.equal(r.status, 1, "в запуске 8 — провал");
  assert.match(r.stdout, /\| last \| 3 \| 1: .* \| 33\.3 % \| мигает \|/, "повторы двух запусков вместе");
  const asked = readFileSync(join(dir, "asked"), "utf8");
  assert.match(asked, /repos\/o\/r\/actions\/workflows\/nightly\.yml\/runs\?status=completed&per_page=100&page=1/);
  assert.doesNotMatch(asked, /runs\/6\//, "лишний запуск не читается");
  for (const bad of [[], ["--run", "7", "--last", "2"], ["--run", "x"], ["--last", "0"], ["--run", "7", "--repo", "o"]]) assert.equal(run(...bad).status, 2, bad.join(" "));
  assert.equal(run("--help").status, 0);
});
