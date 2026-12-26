/**
 * Первые 200 шагов показа в свежем процессе: холодном или после прогрева (warmup.test.mjs запускает его дочерним).
 *
 *   node first-steps.mjs <шагов прогрева>   → {"p50", "p99", "max"} шага, мс
 *
 * Сцена — не та, что в прогреве: степь с редкими деревьями, стример стоит, 24 моба подходят. Между шагами пауза, как у
 * сервиса между тиками: V8 собирает быстрый код в фоне, кеши процессора остывают.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { percentile } from "../../../core/src/stats.js";
import { Rng } from "../../../core/src/rng.js";
import { LiveDirector } from "../../live/live-director.js";
import { StandInPaper, encodeSlice } from "../../live/stand-in.js";
import { CELL } from "../../live/terrain.js";
import { WarmUp } from "../../live/warmup.js";

const STEPS = 200;
const warm = Number(process.argv[2] ?? 0);
if (warm > 0) {
  const w = new WarmUp({ steps: warm });
  while (!w.slice()) await sleep(0);
}

const rng = new Rng("first-steps");
const trees = new Set(Array.from({ length: 90 }, () => `${rng.int(-60, 60)},${rng.int(-60, 60)}`));
const wall = (x, z) => Math.abs(x) + Math.abs(z) > 3 && trees.has(`${x},${z}`);
let ms = 0;
const live = new LiveDirector({ seed: "first-steps", stressMobs: 24, now: () => ms });
const paper = new StandInPaper({ wall, senses: { sneaking: false, sprinting: false, invisible: false, light: 12, inWater: false } });
const took = [];
while (took.length < STEPS) {
  ms += 50;
  paper.step();
  if (paper.tick % 13 === 0) paper.strike(5);
  live.observe({ entities: paper.entities(), streamerId: 1, tick: paper.tick });
  const t0 = performance.now();
  const r = live.step();
  const t = performance.now() - t0;
  if (r.work) took.push(t); // первый вызов только просит срез
  if (r.terrain) live.setTerrain(encodeSlice({ ...r.terrain, cls: (x, z) => (wall(x, z) ? CELL.wall : CELL.floor) }));
  if (r.frame) live.applyAck(paper.frame(r.frame));
  await sleep(5);
}
console.log(JSON.stringify({ p50: percentile(took, 50), p99: percentile(took, 99), max: Math.max(...took) }));
