/**
 * Арены — формат данных: на сидах train<k> тактика обучена, на val<k> проверена, те же арены строят живые прогоны.
 * Хеш закреплён: любое изменение порядка случайных чисел или формы построек меняет его, и прежние результаты
 * (обучение, 500 валидационных сидов) перестают относиться к тем же аренам.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { generateArena } from "../src/arena.js";

function digest(seeds, opts) {
  const h = createHash("sha256");
  for (const seed of seeds) {
    const a = generateArena(seed, opts);
    const c = a.world.cells;
    h.update(Buffer.from(c.buffer, c.byteOffset, c.byteLength));
    h.update(JSON.stringify([a.world.sx, a.world.sy, a.world.sz, a.seed, a.bot, a.warden, a.shrieker, a.meta]));
  }
  return h.digest("hex");
}

const corpus = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test("Арены по сидам не меняются: блоки, места бота, Вардена и вопилки, сводка", () => {
  assert.equal(digest([...corpus("val", 40), ...corpus("train", 20)]), "436005b62875daa72090ae85b0a5eae951be026857ad3f21830ff4fcd83797ab");
  assert.equal(digest(corpus("val", 10), { innerX: 50, innerZ: 52, ceilMin: 12, ceilMax: 14 }), "f324b63f846cf2ea95e7c1e98586b21eae3b2edbd135470c47dd64b4b2f98c02");
});

test("В корпусе есть все виды построек — хеш проверяет каждый шаг генератора", () => {
  const sum = { houses: 0, lowDoors: 0, towers: 0, walkways: 0, chambers: 0 };
  for (const seed of corpus("val", 40)) for (const k of Object.keys(sum)) sum[k] += generateArena(seed).meta[k];
  for (const [k, n] of Object.entries(sum)) assert.ok(n >= 5, `${k}: ${n}`);
});
