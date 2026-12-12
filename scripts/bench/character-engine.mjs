#!/usr/bin/env node
/**
 * Бенчмарк Character Engine (Система A).
 *
 * Оффлайн (по умолчанию, без сети): --entities сущностей, поток событий --rate в секунду, --seconds игрового
 * времени, update() с частотой 4 Гц (как у хозяина вне тика). Меряет время update(), observe() и чтения снимка,
 * число реплик, ограничения пауз, детерминизм (два прогона с одним seed дают один хеш). Пороги (код выхода 1):
 * update() P99 ≤ 5 мс при 256 сущностях (это не тик Системы B, но хозяин не должен подвисать), observe() и
 * чтение снимка ≤ 2 мкс, хеши прогонов совпадают.
 *
 * Живой (--live): тот же движок с LLM-клиентом (Anthropic-совместимый провайдер), --live-entities сущностей,
 * реальное время. Нужны переменные окружения: OPUS_API_KEY (в облаке — заглушка, ключ подставляет прокси) и
 * NODE_USE_ENV_PROXY=1. Пишет реплики, источники (llm / fallback), задержки и отказы.
 *
 *   node scripts/bench/character-engine.mjs [--entities 256] [--seconds 300] [--rate 60] [--seed bench]
 *       [--json docs/bench/character-engine.json]
 *   NODE_USE_ENV_PROXY=1 OPUS_API_KEY=... node scripts/bench/character-engine.mjs --live [--live-seconds 40]
 *       [--live-entities 3] [--base https://api.cheat-ai.shop] [--model claude-opus-5]
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { CharacterEngine, LlmClient } from "../../modules/character-engine/src/index.js";
import { Rng } from "../../modules/core/src/rng.js";
import { percentile } from "../../modules/core/src/stats.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? def : process.argv[i + 1];
};
const has = (name) => process.argv.includes(`--${name}`);

const KINDS = ["zombie", "skeleton", "spider", "creeper", "enderman", "witch", "pillager", "vindicator", "husk", "drowned"];
const EVENTS = ["hurt", "hit_target", "missed", "target_unreachable", "cheese_detected", "player_low_hp", "player_hidden", "noise", "taunted", "ally_died", "counter_worked", "topic_seen", "player_fled"];
const TACTICS = ["pillar", "moat", "doorway", "kite", "shield"];
const TOPICS = ["тьма", "огонь", "вода", "высота", "шум", "факелы", "стрелы", "щиты", "двери", "мясо"];

function scenario({ engine, entities, seconds, rate, seed, onUpdate }) {
  const rng = new Rng(`${seed}:events`);
  for (let i = 0; i < entities; i++) {
    engine.register({ id: `e${i}`, kind: KINDS[i % KINDS.length] });
    engine.context(`e${i}`, { targetKnown: true, targetVisible: rng.chance(0.6), allies: Math.min(8, entities - 1) });
  }
  const dt = 0.25;
  const perUpdate = rate * dt;
  let carry = 0;
  const steps = Math.round(seconds / dt);
  for (let s = 0; s < steps; s++) {
    carry += perUpdate;
    while (carry >= 1) {
      carry -= 1;
      const id = `e${rng.int(0, entities - 1)}`;
      const type = rng.pick(EVENTS);
      engine.observe(id, type, { by: rng.chance(0.8) ? "steve" : "alex", amount: rng.int(1, 9), hpFrac: rng.float(), tactic: rng.pick(TACTICS), topic: rng.pick(TOPICS) });
    }
    if (s % 40 === 0) for (let i = 0; i < entities; i += 7) engine.context(`e${i}`, { targetVisible: rng.chance(0.5), phase: rng.pick(["scout", "pressure", "peak", "relief"]) });
    onUpdate?.(engine.update(dt), s);
  }
}

function offline() {
  const entities = +arg("entities", 256);
  const seconds = +arg("seconds", 300);
  const rate = +arg("rate", 60);
  const seed = arg("seed", "bench");

  // прогрев JIT на другом seed
  scenario({ engine: new CharacterEngine({ seed: `${seed}-warmup` }), entities: 32, seconds: 60, rate: 30, seed: `${seed}-warmup` });

  const runs = [];
  for (let r = 0; r < 2; r++) {
    const engine = new CharacterEngine({ seed });
    const hash = createHash("sha256");
    const updates = [];
    let lines = 0;
    const t0 = performance.now();
    scenario({
      engine,
      entities,
      seconds,
      rate,
      seed,
      onUpdate: (snap) => {
        const ups = engine.drainUpdates();
        for (const u of ups) {
          hash.update(JSON.stringify(u));
          if (u.line) lines++;
        }
        hash.update(JSON.stringify(snap.states.e0));
        updates.push(...ups.filter((u) => u.line));
      },
    });
    const wall = performance.now() - t0;
    runs.push({ engine, hash: hash.digest("hex"), lines, wall, updates });
  }
  const { engine } = runs[0];
  const st = engine.stats();

  // observe() и чтение снимка: стоимость одного вызова
  const N = 200_000;
  let t = performance.now();
  for (let i = 0; i < N; i++) engine.observe(`e${i % entities}`, "noise", { by: "steve" });
  const observeUs = ((performance.now() - t) * 1000) / N;
  engine.update(0.25);
  engine.drainUpdates();
  t = performance.now();
  let acc = 0;
  for (let i = 0; i < N; i++) acc += engine.snapshot().states[`e${i % entities}`].weights.attack;
  const readUs = ((performance.now() - t) * 1000) / N;

  // паузы реплик: одна сущность ≥ lineCooldownSec, любые две ≥ globalLineGapSec
  let gapViolations = 0;
  const last = {};
  let prev = -Infinity;
  for (const u of runs[0].updates) {
    if (u.t - prev < engine.globalLineGapSec - 1e-9) gapViolations++;
    if (last[u.entityId] != null && u.t - last[u.entityId] < engine.lineCooldownSec - 1e-9) gapViolations++;
    prev = u.t;
    last[u.entityId] = u.t;
  }
  const distinct = new Set(runs[0].updates.map((u) => u.line)).size;

  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    params: { entities, seconds, rate, seed, updateHz: 4 },
    updateMs: st.updateMs,
    observeUs: +observeUs.toFixed(3),
    snapshotReadUs: +readUs.toFixed(3),
    lines: runs[0].lines,
    distinctLines: distinct,
    linesPerMinute: +((runs[0].lines / seconds) * 60).toFixed(1),
    cards: st.cards,
    gapViolations,
    deterministic: runs[0].hash === runs[1].hash,
    hash: runs[0].hash.slice(0, 16),
    wallMs: Math.round(runs[0].wall),
    heapMb: +(process.memoryUsage().heapUsed / 2 ** 20).toFixed(1),
    sample: runs[0].updates.slice(0, 12).map((u) => `${u.name} (${u.archetypeTitle}, ${u.emotionTitle}): ${u.line}`),
    checksum: acc > 0,
  };
  const checks = [
    ["update() P99 ≤ 5 мс", report.updateMs.p99 <= 5],
    ["observe() ≤ 2 мкс", report.observeUs <= 2],
    ["чтение снимка ≤ 2 мкс", report.snapshotReadUs <= 2],
    ["паузы реплик соблюдены", gapViolations === 0],
    ["детерминизм (2 прогона)", report.deterministic],
  ];
  report.checks = Object.fromEntries(checks);
  console.log(`Сущностей ${entities}, ${seconds} с игрового времени, ${rate} событий/с, update 4 Гц`);
  console.log(`  update(): p50 ${report.updateMs.p50} мс, p99 ${report.updateMs.p99} мс, max ${report.updateMs.max} мс (${report.updateMs.n} вызовов)`);
  console.log(`  observe(): ${report.observeUs} мкс; чтение снимка: ${report.snapshotReadUs} мкс`);
  console.log(`  реплик ${report.lines} (${report.linesPerMinute}/мин, разных ${distinct}), карточек ${report.cards}, нарушений пауз ${gapViolations}`);
  console.log(`  детерминизм: ${report.deterministic ? "хеши совпали" : "ХЕШИ РАЗНЫЕ"} (${report.hash}); память ${report.heapMb} МБ`);
  for (const s of report.sample.slice(0, 6)) console.log(`  · ${s}`);
  for (const [name, ok] of checks) console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`);
  return report;
}

async function live() {
  const seconds = +arg("live-seconds", 40);
  const entities = +arg("live-entities", 3);
  const baseUrl = arg("base", "https://api.cheat-ai.shop");
  const model = arg("model", "claude-opus-5");
  const apiKey = process.env.OPUS_API_KEY;
  if (!apiKey) throw new Error("нужен OPUS_API_KEY (в облаке — заглушка, ключ подставляет прокси)");
  const llm = new LlmClient({ provider: "anthropic", baseUrl, model, apiKey, timeoutMs: 15_000, maxPerMinute: 12 });
  const engine = new CharacterEngine({ seed: "live", llm, player: "Steve", lineCooldownSec: 4, globalLineGapSec: 1 });
  const rng = new Rng("live-events");
  for (let i = 0; i < entities; i++) {
    engine.register({ id: `l${i}`, kind: KINDS[i % KINDS.length] });
    engine.context(`l${i}`, { targetKnown: true, targetVisible: true, allies: entities - 1 });
  }
  const said = [];
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    if (rng.chance(0.25)) {
      const id = `l${rng.int(0, entities - 1)}`;
      engine.observe(id, rng.pick(["cheese_detected", "hurt", "taunted", "player_low_hp", "counter_worked"]), { by: "steve", amount: 5, hpFrac: 0.5, tactic: rng.pick(TACTICS) });
    }
    engine.update(0.25);
    for (const u of engine.drainUpdates()) if (u.line) said.push(u);
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 1000));
  for (const u of engine.drainUpdates()) if (u.line) said.push(u);
  const st = engine.stats();
  console.log(`Живой прогон: ${seconds} с, ${entities} сущности, ${model} @ ${new URL(baseUrl).host}`);
  for (const u of said) console.log(`  [${u.source}] ${u.name} (${u.archetypeTitle}, ${u.emotionTitle}): ${u.line}`);
  console.log(`  запросов ${st.llmRequests}, реплик LLM ${st.llmLines}, фолбэк ${st.fallback}, опоздали ${st.llmLate}, мыслей от LLM ${st.llmThoughts}, отвергнуто ${st.llmInvalid}`);
  console.log(`  клиент: ${JSON.stringify({ ok: st.llm.ok, failed: st.llm.failed, timeouts: st.llm.timeouts, latencyMs: st.llm.latencyMs, reasons: st.llm.reasons, rejected: st.llm.rejected })}`);
  return {
    generatedAt: new Date().toISOString(),
    provider: "anthropic",
    host: new URL(baseUrl).host,
    model,
    seconds,
    entities,
    requests: st.llmRequests,
    llmLines: st.llmLines,
    fallbackLines: st.fallback,
    late: st.llmLate,
    llmThoughts: st.llmThoughts,
    invalid: st.llmInvalid,
    client: { ok: st.llm.ok, failed: st.llm.failed, timeouts: st.llm.timeouts, latencyMs: st.llm.latencyMs, reasons: st.llm.reasons },
    sample: said.map((u) => `[${u.source}] ${u.name}: ${u.line}`),
  };
}

const jsonPath = resolve(ROOT, arg("json", "docs/bench/character-engine.json"));
const prev = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, "utf8")) : {};
if (has("live")) {
  const report = await live();
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, JSON.stringify({ ...prev, live: report }, null, 2) + "\n");
  console.log(`Отчёт: ${relative(ROOT, jsonPath)} (раздел live)`);
} else {
  const report = offline();
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, JSON.stringify({ offline: report, ...(prev.live ? { live: prev.live } : {}) }, null, 2) + "\n");
  console.log(`Отчёт: ${relative(ROOT, jsonPath)}`);
  const failed = Object.values(report.checks).some((ok) => !ok);
  console.log(failed ? "FAIL" : "PASS");
  process.exitCode = failed ? 1 : 0;
}
