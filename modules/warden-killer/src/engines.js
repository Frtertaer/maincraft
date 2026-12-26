/** Движки тактики: модуль на JS и он же на Rust, собранный в WebAssembly. Решения у них совпадают до бита. */
import { WardenController } from "./controller.js";
import { WasmWardenController } from "../wasm/controller.js";

const ENGINES = {
  js: { Controller: WardenController, warmupEpisodes: 3 },
  // код уже машинный, ждать JIT не надо: одного эпизода хватает, чтобы V8 скомпилировал все функции
  wasm: { Controller: WasmWardenController, warmupEpisodes: 1 },
};

export const ENGINE_NAMES = Object.freeze(Object.keys(ENGINES));

/** @returns {{Controller: typeof WardenController, warmupEpisodes: number}} */
export function engineOf(name) {
  if (!Object.hasOwn(ENGINES, name)) throw new Error(`движок тактики "${name}" — ожидается ${ENGINE_NAMES.join(" или ")}`);
  return ENGINES[name];
}
