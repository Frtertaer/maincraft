/**
 * Прогрев JIT перед боем. Первые эпизоды в свежем процессе идут на непрогретом V8: та же порция анализа
 * стоит в 2–4 раза дороже (интерпретатор, компиляция, деоптимизации), и бюджет 2 мс на тик не держится.
 * Поэтому при запуске бота (до первого настоящего тика) прогоняются несколько эпизодов симулятора
 * на служебных сидах — горячий код анализа арены и контроллера компилируется заранее.
 * Сиды "warmup*" не пересекаются с обучающими и валидационными.
 */
import { engineOf } from "./engines.js";
import { Episode } from "./sim.js";

/**
 * @param {object} [o]
 * @param {"js"|"wasm"} [o.engine] что прогреть
 * @param {number} [o.episodes] сколько эпизодов прогнать; по умолчанию — сколько хватает движку
 * @param {number} [o.maxTicks] предел тиков на эпизод
 * @param {object} [o.params] параметры контроллера (те же, что в бою)
 * @returns {{episodes:number, ticks:number, ms:number}}
 */
export function warmup({ engine = "js", episodes = engineOf(engine).warmupEpisodes, maxTicks = 1500, params = {} } = {}) {
  const { Controller } = engineOf(engine);
  const t0 = performance.now();
  let ticks = 0;
  for (let i = 0; i < episodes; i++) {
    const ep = new Episode({ seed: `warmup${i}` });
    const ctl = new Controller(ep.observe(), params);
    for (let t = 0; t < maxTicks && !ep.outcome; t++) {
      ep.step(ctl.tick(ep.observe()) ?? {});
      ticks++;
    }
  }
  return { episodes, ticks, ms: performance.now() - t0 };
}
