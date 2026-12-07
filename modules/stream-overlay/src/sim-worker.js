/**
 * Web Worker симуляции для оверлея: 20 Гц, снапшоты сущностей уходят transferable Float32Array
 * (без JSON и копирования), события тика — маленьким массивом объектов.
 * Буферы возвращаются главным потоком (recycle), поэтому в установившемся режиме аллокаций нет.
 */
import { StressSim } from "./stress-sim.js";
import { encodeSnapshot } from "../../telemetry/src/pipeline.js";

let sim = null;
let timer = null;
const spare = [];

self.onmessage = ({ data }) => {
  if (data.start) {
    sim = new StressSim(data.start);
    clearInterval(timer);
    timer = setInterval(step, 50);
  }
  if (data.recycle) spare.push(data.recycle);
  if (data.stop) clearInterval(timer);
};

function step() {
  const t0 = performance.now();
  const events = sim.step();
  const buf = encodeSnapshot(sim.tick, sim.entities(), spare.pop());
  const simMs = performance.now() - t0;
  self.postMessage({ snapshot: buf, events, tick: sim.tick, simMs }, [buf.buffer]);
}
