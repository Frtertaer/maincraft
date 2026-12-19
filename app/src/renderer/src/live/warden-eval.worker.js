/**
 * Пул оценки тренера Вардена: один эпизод на сообщение, чтобы планировщик раздавал работу освободившимся
 * воркерам (эпизоды длятся по-разному). {job: {run, i, seed, params}} → {result: {run, i, r}}.
 */
import { evaluateJob } from "./warden-core.js";

self.onmessage = ({ data }) => {
  const j = data?.job;
  if (!j) return;
  let r;
  try {
    r = evaluateJob(j);
  } catch (e) {
    // падение симуляции — оценка −1000 (episodeScore), обучение его не выберет
    r = { seed: j.seed, outcome: "crash", error: String(e?.message ?? e), ticks: 0, killTick: null, damageTaken: 0, totemsUsed: 0, wardenHp: 500, itemsUsed: {}, blocksPlaced: 0 };
  }
  self.postMessage({ result: { run: j.run, i: j.i, r } });
};
