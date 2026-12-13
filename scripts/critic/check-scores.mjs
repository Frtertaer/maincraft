#!/usr/bin/env node
/**
 * Проверка отчёта независимого критика (M14) против шкалы scripts/critic/rubric.json.
 *
 *   node scripts/critic/check-scores.mjs docs/critic/round-01.json [--rubric scripts/critic/rubric.json]
 *
 * Отчёт — JSON:
 *   { round, commit, date, critic, summary,
 *     scores: [{ id, score, evidence: [..], defects: [{ severity, where, what, fix }], toReach9 }] }
 * Проверяется форма: каждый критерий шкалы ровно один раз, балл — целое 1–10, доказательства не пустые; ниже 10 —
 * нужны дефекты или toReach9, ниже цели — обязательно toReach9. Печатается таблица.
 * Код выхода: 0 — форма верна и все баллы ≥ цели (9), 1 — есть баллы ниже цели, 2 — отчёт не по форме.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEVERITIES = new Set(["blocker", "major", "minor", "nit"]);

/** Ошибки формы отчёта (пустой список — форма верна). */
export function validateReport(report, rubric) {
  const errors = [];
  if (!report || typeof report !== "object") return ["отчёт не объект"];
  if (!Number.isInteger(report.round) || report.round < 1) errors.push("round: целое ≥ 1");
  if (typeof report.commit !== "string" || !/^[0-9a-f]{7,40}$/.test(report.commit)) errors.push("commit: хеш коммита");
  if (typeof report.critic !== "string" || !report.critic.trim()) errors.push("critic: кто оценивал");
  if (!Array.isArray(report.scores)) return [...errors, "scores: массив"];
  const { min, max, target } = rubric.scale;
  const ids = new Set(rubric.criteria.map((c) => c.id));
  const seen = new Set();
  for (const [i, s] of report.scores.entries()) {
    const at = `scores[${i}]${s?.id ? ` (${s.id})` : ""}`;
    if (!s || typeof s !== "object") {
      errors.push(`${at}: объект`);
      continue;
    }
    if (!ids.has(s.id)) errors.push(`${at}: неизвестный критерий`);
    else if (seen.has(s.id)) errors.push(`${at}: критерий повторяется`);
    seen.add(s.id);
    if (!Number.isInteger(s.score) || s.score < min || s.score > max) errors.push(`${at}: балл — целое ${min}–${max}`);
    if (!Array.isArray(s.evidence) || !s.evidence.some((e) => typeof e === "string" && e.trim())) errors.push(`${at}: нужны доказательства`);
    const defects = Array.isArray(s.defects) ? s.defects : [];
    if (s.defects !== undefined && !Array.isArray(s.defects)) errors.push(`${at}: defects — массив`);
    for (const [j, d] of defects.entries()) {
      if (!d || !SEVERITIES.has(d.severity)) errors.push(`${at}.defects[${j}]: severity из ${[...SEVERITIES].join("/")}`);
      if (!d || typeof d.what !== "string" || !d.what.trim()) errors.push(`${at}.defects[${j}]: what`);
      if (!d || typeof d.fix !== "string" || !d.fix.trim()) errors.push(`${at}.defects[${j}]: fix`);
    }
    const toReach = typeof s.toReach9 === "string" && s.toReach9.trim();
    if (Number.isInteger(s.score) && s.score < target && !toReach) errors.push(`${at}: балл ниже ${target} — нужен toReach9`);
    if (Number.isInteger(s.score) && s.score < max && !defects.length && !toReach) errors.push(`${at}: балл ниже ${max} — нужны дефекты или toReach9`);
  }
  for (const id of ids) if (!seen.has(id)) errors.push(`нет оценки критерия ${id}`);
  return errors;
}

/** Итог: минимальный балл, критерии ниже цели, решение. */
export function summarize(report, rubric) {
  const byId = new Map(report.scores.map((s) => [s.id, s]));
  const rows = rubric.criteria.map((c) => ({ id: c.id, name: c.name, score: byId.get(c.id)?.score ?? null, defects: byId.get(c.id)?.defects?.length ?? 0 }));
  const below = rows.filter((r) => !(r.score >= rubric.scale.target));
  return { rows, min: Math.min(...rows.map((r) => r.score ?? 0)), below: below.map((r) => r.id), pass: below.length === 0 };
}

function main(argv) {
  const opt = (name, def) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : def;
  };
  const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--rubric");
  if (!file) {
    console.error("использование: node scripts/critic/check-scores.mjs <отчёт.json> [--rubric <шкала.json>]");
    return 2;
  }
  const rubric = JSON.parse(readFileSync(opt("rubric", resolve(HERE, "rubric.json")), "utf8"));
  let report;
  try {
    report = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`отчёт не читается: ${e.message}`);
    return 2;
  }
  const errors = validateReport(report, rubric);
  if (errors.length) {
    console.error(`отчёт не по форме (${errors.length}):`);
    for (const e of errors) console.error(`  - ${e}`);
    return 2;
  }
  const s = summarize(report, rubric);
  console.log(`раунд ${report.round}, коммит ${report.commit}, критик: ${report.critic}`);
  for (const r of s.rows) console.log(`  ${String(r.score).padStart(2)}  ${r.score >= rubric.scale.target ? "✓" : "✗"}  ${r.name} (${r.id}), дефектов ${r.defects}`);
  console.log(s.pass ? `все критерии ≥ ${rubric.scale.target}` : `ниже ${rubric.scale.target}: ${s.below.join(", ")} (минимум ${s.min})`);
  return s.pass ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
