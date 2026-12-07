import { test } from "node:test";
import assert from "node:assert/strict";
import { CEM, ReplayPool, clampParams, episodeScore, train, TRAIN_PREFIX, VALIDATION_PREFIX } from "../src/learn.js";
import { PARAM_SPACE, DEFAULT_PARAMS } from "../src/controller.js";

const SPACE = { a: [0, 10, 2], b: [-5, 5, 0], c: [100, 300, 150] };

test("CEM сходится к максимуму гладкой функции и детерминирован по seed", () => {
  const target = { a: 7.5, b: -3, c: 260 };
  const f = (p) => -(((p.a - target.a) / 10) ** 2 + ((p.b - target.b) / 10) ** 2 + ((p.c - target.c) / 200) ** 2);
  const run = () => {
    const cem = new CEM({ space: SPACE, init: { a: 2, b: 0, c: 150 }, seed: "t", popSize: 16 });
    for (let i = 0; i < 25; i++) {
      const pop = cem.ask();
      cem.tell(pop, pop.map(f));
    }
    return cem.params();
  };
  const p = run();
  assert.ok(Math.abs(p.a - target.a) < 0.6, `a ${p.a}`);
  assert.ok(Math.abs(p.b - target.b) < 0.6, `b ${p.b}`);
  assert.ok(Math.abs(p.c - target.c) < 12, `c ${p.c}`);
  assert.deepEqual(run(), p);
});

test("Популяция CEM: первый — среднее, все в диапазонах PARAM_SPACE, целые параметры целые", () => {
  const cem = new CEM({ seed: "range", popSize: 30, sigma0: 0.6 });
  const pop = cem.ask();
  assert.deepEqual(pop[0], clampParams(DEFAULT_PARAMS));
  for (const p of pop) {
    for (const [k, [lo, hi]] of Object.entries(PARAM_SPACE)) assert.ok(p[k] >= lo && p[k] <= hi, `${k}=${p[k]}`);
    for (const k of ["deadline", "distractGap", "lureDelay", "callGap", "drawTicks", "minRobust"]) assert.equal(p[k], Math.round(p[k]), k);
  }
});

test("Оценка эпизода: любая победа выше любого поражения; быстрее и без урона — выше", () => {
  const win = (killTick, dmg = 0, totems = 0) => episodeScore({ outcome: "win", killTick, damageTaken: dmg, totemsUsed: totems, itemsUsed: { arrow: 40, snowball: 4 }, blocksPlaced: 30 });
  const worstWin = win(12000, 60, 3);
  for (const o of ["death", "dug", "timeout"]) assert.ok(worstWin > episodeScore({ outcome: o, wardenHp: 0 }), o);
  assert.ok(win(900) > win(2000));
  assert.ok(win(900) > win(900, 10));
  assert.ok(win(900) > win(900, 0, 1));
  assert.ok(episodeScore({ outcome: "death", wardenHp: 100 }) > episodeScore({ outcome: "death", wardenHp: 400 }));
  assert.ok(episodeScore({ outcome: "crash" }) < episodeScore({ outcome: "timeout", wardenHp: 500 }));
});

test("Пул повтора поражений: сид уходит после двух побед подряд, поражение сбрасывает счёт", () => {
  const r = new ReplayPool();
  r.add("s1");
  r.add("s2");
  r.record("s1", true);
  r.record("s1", false);
  r.record("s1", true);
  assert.deepEqual(r.take(10), ["s1", "s2"]);
  r.record("s1", true);
  assert.deepEqual(r.take(10), ["s2"]);
  assert.equal(r.size, 1);
});

test("train(): общие сиды на итерации, повтор поражений, обучающие сиды не валидационные, политика улучшается", async () => {
  const seen = [];
  // модельная среда: сид n проигрывается при lureDelay < 40 + 10·(n mod 7) (ступени до 100); победа тем
  // быстрее, чем ближе aimLead к 1.2. По умолчанию lureDelay = 40: выигрывается 1/7 сидов
  const evaluate = async (jobs) => {
    seen.push(jobs);
    return jobs.map(({ seed, params }) => {
      const n = Number(seed.slice(TRAIN_PREFIX.length));
      if (params.lureDelay < 40 + (n % 7) * 10) return { outcome: "dug", wardenHp: 300 };
      return { outcome: "win", killTick: 1000 + 2000 * Math.abs(params.aimLead - 1.2), damageTaken: 0, totemsUsed: 0, itemsUsed: {}, blocksPlaced: 0 };
    });
  };
  const res = await train({ evaluate, iterations: 8, popSize: 10, seedsPerIter: 10, maxReplay: 4, seed: "t" });
  assert.equal(res.history.length, 8);
  for (const jobs of seen) {
    const seeds = jobs.map((j) => j.seed);
    assert.ok(seeds.every((s) => s.startsWith(TRAIN_PREFIX) && !s.startsWith(VALIDATION_PREFIX)));
    const perCand = seeds.length / 10;
    for (let c = 1; c < 10; c++) assert.deepEqual(seeds.slice(c * perCand, (c + 1) * perCand), seeds.slice(0, perCand), "общие сиды");
  }
  assert.ok(seen.slice(1).some((jobs) => jobs.length > 10 * 10), "проигранные сиды переигрываются");
  assert.ok(res.params.lureDelay > 80, `lureDelay ${res.params.lureDelay}`);
  assert.ok(res.history[0].meanWinrate < 0.5 && res.history[7].meanWinrate >= 0.85, JSON.stringify(res.history.map((h) => h.meanWinrate)));
});
