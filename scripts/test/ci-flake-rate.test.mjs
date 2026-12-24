// scripts/ci-flake-rate.mjs (R1.h): доля провалов по наборам, недостающие повторы, битые файлы, код выхода.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flakeRate, readResults, markdown } from "../ci-flake-rate.mjs";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../ci-flake-rate.mjs");

function dir(files) {
  const d = mkdtempSync(join(tmpdir(), "flake-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), typeof body === "string" ? body : JSON.stringify(body));
  return d;
}

test("flakeRate: по наборам, доля провалов и упавшие повторы; недостающие повторы — не «всё прошло»", () => {
  const r = [1, 2, 3].map((attempt) => ({ suite: "paper-it", attempt, ok: true, seconds: 200 + attempt }));
  r.push({ suite: "director-alien", attempt: 1, ok: true }, { suite: "director-alien", attempt: 2, ok: false }, { suite: "director-alien", attempt: 3, ok: true });
  const s = flakeRate(r, { expect: 3 });
  const alien = s.suites.find((x) => x.suite === "director-alien");
  assert.equal(alien.rate, 0.333);
  assert.deepEqual(alien.failedAttempts, [2]);
  assert.equal(s.failed, 1);
  assert.equal(s.ok, false);
  assert.match(markdown(s), /\| director-alien \| 3 \| 2 \| 1 \| 33 % \| 2 \|/);
  const clean = flakeRate(r.filter((x) => x.ok !== false).concat({ suite: "director-alien", attempt: 2, ok: true }), { expect: 3 });
  assert.equal(clean.ok, true);
  assert.equal(flakeRate(r.slice(0, 2), { expect: 3 }).ok, false, "2 повтора из 3 — нет полного прогона");
  assert.equal(flakeRate([]).ok, false, "нет результатов — не зелёный");
});

test("readResults и запуск: битый файл — провал с причиной; код выхода 0/1/2; сводка в GITHUB_STEP_SUMMARY и JSON", (t) => {
  const ok = dir({ "live-result-a-1.json": { suite: "a", attempt: 1, ok: true }, "other.json": "{" });
  const bad = dir({ "live-result-a-1.json": { suite: "a", attempt: 1, ok: true }, "live-result-b-1.json": "{не json" });
  t.after(() => [ok, bad].forEach((d) => rmSync(d, { recursive: true, force: true })));
  assert.equal(readResults(ok).length, 1, "чужие файлы не читаются");
  const broken = readResults(bad).find((x) => x.suite.startsWith("live-result-b"));
  assert.equal(broken.ok, false);
  assert.match(broken.error, /не разобран/);
  const summary = join(ok, "summary.md");
  const json = join(ok, "sum.json");
  let r = spawnSync(process.execPath, [SCRIPT, ok, "--json", json], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(summary, "utf8"), /мигания нет/);
  assert.equal(JSON.parse(readFileSync(json, "utf8")).ok, true);
  r = spawnSync(process.execPath, [SCRIPT, bad], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error title=Мигание/);
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" }).status, 0);
});
