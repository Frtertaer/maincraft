/**
 * Тактика Вардена на Rust, собранная в WebAssembly (rust/crates/warden-wasm). Лицо — как у WardenController, решения
 * совпадают с ним до бита. Адаптер, симулятор и обучение остаются на JS.
 *
 * tactic.wasm лежит рядом готовым: Rust нужен только тому, кто меняет тактику (scripts/build-warden-wasm.sh).
 */
import { readFileSync } from "node:fs";
import { PICKAXE_SPEED } from "../src/mechanics.js";

const TACTIC_URL = new URL("./tactic.wasm", import.meta.url);
/** Сколько чисел помещается в общую память за один вызов — MOST в rust/crates/warden-wasm/src/lib.rs. */
const MOST = 128;

let loaded = null;

/**
 * Скомпилировать тактику заранее, раз на процесс. Иначе это сделает первый бой.
 * @returns {{module: WebAssembly.Module, ids: Record<string, string[]>}} ids — списки имён: в память они идут номерами
 */
export function loadWasmTactic() {
  if (!loaded) {
    const module = new WebAssembly.Module(readFileSync(TACTIC_URL));
    const tactic = new WebAssembly.Instance(module).exports;
    loaded = { module, ids: JSON.parse(textAt(tactic.memory, tactic.names(), tactic.names_len())) };
  }
  return loaded;
}

function textAt(memory, address, length) {
  return Buffer.from(memory.buffer, address, length).toString("utf8");
}

export class WasmWardenController {
  /** Экземпляр модуля: он ведёт один бой и освобождается вместе с контроллером. */
  #tactic;
  #ids;
  /** Адреса блоков мира и чисел в памяти экземпляра. */
  #blocks;
  #numbers;
  /** Мир, который лежит в памяти, и его версия. */
  #world;
  #version;

  /**
   * @param {object} first первое наблюдение (Episode.observe)
   * @param {object} [params] числа тактики по именам; чего нет — по умолчанию
   */
  constructor(first, params = {}) {
    const { module, ids } = loadWasmTactic();
    this.#ids = ids;
    this.#tactic = new WebAssembly.Instance(module).exports;
    const { sx, sy, sz } = first.world;
    this.#blocks = this.#call("world", sx, sy, sz);
    this.#numbers = this.#call("numbers");
    this.#copyWorld(first.world);
    this.#write([...this.#observation(first), ...ids.params.map((name) => params[name] ?? NaN)]);
    this.#call("start");
    this.#readStatus(this.#memory());
  }

  /** Решение на один тик. */
  tick(observation) {
    this.#copyWorld(observation.world);
    this.#write(this.#observation(observation));
    this.#call("tick");
    const numbers = this.#memory();
    return this.#readAction(this.#readStatus(numbers));
  }

  planSummary() {
    this.#call("summary");
    const [x, y, z, size, candidates, ...counts] = this.#memory();
    const events = Object.fromEntries(this.#ids.events.map((name, i) => [name, counts[i]]));
    return { type: this.plan?.type ?? "none", site: this.plan ? [x, y, z] : null, size, candidates, ...events };
  }

  /** Паника в Rust — ошибка с её текстом. Контроллер после неё мёртв: каждый вызов повторяет ту же ошибку. */
  #call(name, ...args) {
    const { memory, error, error_len, [name]: run } = this.#tactic;
    try {
      return run(...args);
    } catch (cause) {
      throw new Error(`тактика (WASM): ${textAt(memory, error(), error_len()) || cause.message}`, { cause });
    }
  }

  /** Числа в памяти экземпляра. Память растёт и тогда переезжает, поэтому каждый раз заново. */
  #memory() {
    return new Float64Array(this.#tactic.memory.buffer, this.#numbers, MOST);
  }

  #write(numbers) {
    this.#memory().set(numbers);
  }

  #copyWorld(world) {
    if (world === this.#world && world.version === this.#version) return;
    const size = this.#world?.cells.length ?? world.cells.length;
    if (world.cells.length !== size) throw new Error("размер мира сменился посреди боя");
    new Uint8Array(this.#tactic.memory.buffer, this.#blocks, size).set(world.cells);
    this.#world = world;
    this.#version = world.version;
  }

  /** Наблюдение числами; порядок — read_observation в rust/crates/warden/src/flat.rs. */
  #observation({ tick, me, warden, loadout }) {
    const { items, uses, poses } = this.#ids;
    const { pickaxe } = loadout;
    return [
      tick,
      ...[me.x, me.y, me.z, me.vx, me.vy, me.vz],
      ...[me.onGround, me.eyeY, me.health, me.absorption, me.food, me.throwDelay],
      ...[uses.indexOf(me.using?.key), me.using?.ticks ?? 0],
      ...items.map((item) => me.inv[item] ?? 0),
      ...[warden.x, warden.y, warden.z, warden.vx, warden.vy, warden.vz],
      ...[poses.indexOf(warden.pose), warden.anger, warden.chargeTick, warden.heardTick, warden.alive],
      ...(pickaxe ? [PICKAXE_SPEED[pickaxe.tier] ?? 1, pickaxe.efficiency] : [0, 0]),
    ];
  }

  /** Чем занята тактика — первые числа ответа; возвращает остальные. */
  #readStatus([phase, mode, site, ...rest]) {
    const { phases, modes, sites } = this.#ids;
    this.phase = phases[phase];
    this.mode = modes[mode] ?? null;
    this.plan = site < 0 ? null : { type: sites[site] };
    return rest;
  }

  /** Действие; порядок чисел — action в rust/crates/warden/src/flat.rs. */
  #readAction([moves, moveX, moveZ, jump, sneak, sprint, turns, yaw, tilts, pitch, use, release, throwSnowball, item, x, y, z, digs, digX, digY, digZ]) {
    const { items, uses } = this.#ids;
    const action = { jump: jump === 1, sneak: sneak === 1, sprint: sprint === 1, release: release === 1, throwSnowball: throwSnowball === 1 };
    if (moves) action.move = [moveX, moveZ];
    if (turns) action.yaw = yaw;
    if (tilts) action.pitch = pitch;
    if (use >= 0) action.use = uses[use];
    if (item >= 0) action.place = { x, y, z, item: items[item] };
    if (digs) action.dig = { x: digX, y: digY, z: digZ };
    return action;
  }
}
