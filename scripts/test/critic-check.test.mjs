import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateReport, summarize } from "../critic/check-scores.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/critic/check-scores.mjs");
const rubric = JSON.parse(readFileSync(join(ROOT, "scripts/critic/rubric.json"), "utf8"));

function report(score = 9, patch = {}) {
  return {
    round: 1,
    commit: "abcdef1",
    date: "2026-12-12",
    critic: "тест",
    summary: "",
    scores: rubric.criteria.map((c) => ({
      id: c.id,
      score: typeof score === "function" ? score(c.id) : score,
      evidence: [`проверено: ${c.id}`],
      defects: [{ severity: "nit", where: "x.js:1", what: "мелочь", fix: "поправить" }],
      toReach9: "",
    })),
    ...patch,
  };
}

test("шкала: восемь критериев, цель 9, у каждого якоря 1–10 и доказательства", () => {
  assert.deepEqual(rubric.scale, { min: 1, max: 10, target: 9 });
  assert.equal(rubric.criteria.length, 8);
  assert.equal(new Set(rubric.criteria.map((c) => c.id)).size, 8);
  for (const c of rubric.criteria) {
    assert.ok(c.name && c.question, c.id);
    for (const k of ["1", "3", "5", "7", "9", "10"]) assert.ok(c.anchors[k], `${c.id}: якорь ${k}`);
    assert.ok(c.evidence.length > 0, c.id);
  }
});

test("форма отчёта: верный отчёт проходит, все 9 — успех", () => {
  const r = report(9);
  assert.deepEqual(validateReport(r, rubric), []);
  const s = summarize(r, rubric);
  assert.equal(s.pass, true);
  assert.equal(s.min, 9);
});

test("форма отчёта: ошибки названы", () => {
  const missing = report(9);
  missing.scores.pop();
  assert.match(validateReport(missing, rubric).join("\n"), /нет оценки критерия requirements/);

  const dup = report(9);
  dup.scores.push({ ...dup.scores[0] });
  assert.match(validateReport(dup, rubric).join("\n"), /повторяется/);

  const range = report((id) => (id === "performance" ? 11 : 9));
  assert.match(validateReport(range, rubric).join("\n"), /performance.*целое 1–10/);

  const low = report((id) => (id === "mob_aliveness" ? 6 : 9));
  assert.match(validateReport(low, rubric).join("\n"), /mob_aliveness.*нужен toReach9/);
  low.scores.find((s) => s.id === "mob_aliveness").toReach9 = "сделать органы чувств";
  assert.deepEqual(validateReport(low, rubric), []);
  const s = summarize(low, rubric);
  assert.equal(s.pass, false);
  assert.deepEqual(s.below, ["mob_aliveness"]);
  assert.equal(s.min, 6);

  const noEvidence = report(9);
  noEvidence.scores[0].evidence = [" "];
  assert.match(validateReport(noEvidence, rubric).join("\n"), /нужны доказательства/);

  const badDefect = report(9);
  badDefect.scores[1].defects = [{ severity: "huge", what: "", fix: "" }];
  const e = validateReport(badDefect, rubric).join("\n");
  assert.match(e, /severity/);
  assert.match(e, /what/);
  assert.match(e, /fix/);

  const bare = report(9);
  bare.scores[2].defects = [];
  assert.match(validateReport(bare, rubric).join("\n"), /нужны дефекты или toReach9/);

  assert.match(validateReport({ ...report(9), commit: "main" }, rubric).join("\n"), /commit/);
});

test("CLI: код 0 — все ≥ 9, 1 — есть ниже, 2 — не по форме", () => {
  const dir = mkdtempSync(join(tmpdir(), "critic-check-"));
  try {
    const run = (obj) => {
      const f = join(dir, `r${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj));
      return spawnSync(process.execPath, [SCRIPT, f], { encoding: "utf8" });
    };
    const ok = run(report(10, {}));
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /все критерии ≥ 9/);
    const low = report((id) => (id === "turnkey" ? 8 : 9));
    low.scores.find((s) => s.id === "turnkey").toReach9 = "проверить на чистой машине";
    const r1 = run(low);
    assert.equal(r1.status, 1);
    assert.match(r1.stdout, /ниже 9: turnkey \(минимум 8\)/);
    assert.equal(run("{").status, 2);
    assert.equal(run({ round: 1 }).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
