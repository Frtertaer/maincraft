/**
 * Прогон сценария: тик за тиком снимок → политика → (Governor) → шаг мира, до смерти, цели или конца времени.
 * Время review меряется здесь (вне Системы B), чтобы сам Governor оставался детерминированным.
 */
import { buildScenario } from "./scenarios.js";
import { HardcoreGovernor } from "../src/governor.js";

/**
 * @param {string} family
 * @param {string} seed
 * @param {object} [o]
 * @param {boolean} [o.governed]
 * @param {string[]} [o.disabled] отключённые правила Governor
 * @param {boolean} [o.trace] писать покадровый след (для отладки)
 * @param {boolean} [o.keepTimes] вернуть время review каждого тика (times, мс) — для сводных квантилей бенчмарка
 */
export function runScenario(family, seed, { governed = true, disabled = [], trace = false, keepTimes = false } = {}) {
  const sc = buildScenario(family, seed);
  const w = sc.world;
  const gov = governed ? new HardcoreGovernor({ disabled }) : null;
  const waves = [...sc.waves];
  const times = [];
  const log = [];
  let fb = null;
  let minHp = w.player.ps.health;
  let maxRisk = 0;
  for (let i = 0; i < sc.ticks; i++) {
    while (waves.length && waves[0].tick <= w.tick) {
      const m = waves.shift();
      w.addMob(m.kind, m.x, m.y, m.z);
    }
    const snap = w.snapshot();
    let action = sc.policy.act(snap, fb);
    if (gov) {
      const t0 = performance.now();
      const r = gov.review(action, snap);
      times.push(performance.now() - t0);
      action = r.action;
      fb = r;
      if (r.assessment.risk > maxRisk) maxRisk = r.assessment.risk;
      if (trace && (r.override || r.vetoes.length || r.merged.length)) log.push({ t: w.tick, hp: +w.player.ps.health.toFixed(1), risk: r.assessment.risk, rescue: r.rescue, merged: r.merged, vetoes: r.vetoes });
    }
    w.step(action);
    minHp = Math.min(minHp, w.player.ps.health);
    if (w.player.ps.dead || sc.policy.done) break;
  }
  const p = w.player;
  const raw = keepTimes ? Float64Array.from(times) : undefined;
  times.sort((a, b) => a - b);
  const q = (f) => (times.length ? times[Math.min(times.length - 1, Math.floor(f * times.length))] : 0);
  return {
    family,
    seed,
    governed,
    died: p.ps.dead,
    cause: p.deathCause,
    done: sc.policy.done,
    ticks: w.tick,
    hp: +p.ps.health.toFixed(2),
    minHp: +minHp.toFixed(2),
    maxRisk,
    totems: p.stats.totemsUsed,
    damage: p.stats.damage,
    stats: { ...p.stats, damage: undefined },
    gov: gov ? { rescues: gov.stats.rescues, vetoes: gov.stats.vetoes, overrides: gov.stats.overrides, levels: gov.stats.levels } : null,
    reviewMs: gov ? { mean: times.reduce((a, b) => a + b, 0) / Math.max(1, times.length), p50: q(0.5), p99: q(0.99), max: times[times.length - 1] ?? 0 } : null,
    events: w.events.filter((e) => e.type === "death" || e.type === "totem" || e.type === "explosion" || e.type === "water_placed").slice(0, 40),
    log: trace ? log : undefined,
    times: raw,
  };
}
