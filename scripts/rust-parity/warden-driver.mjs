/**
 * Бой с Варденом на модуле JS (modules/warden-killer) — эталон для rust/crates/warden.
 *
 * Действия идут через JSON: обе стороны получают одни и те же числа (−0 JSON не хранит). Состояния сравниваются
 * по SHA-256 от чисел всех тиков; если хеши разошлись, firstDifference находит тик и поле.
 */
import { createHash } from "node:crypto";
import { Rng } from "../../modules/core/src/rng.js";
import { PARAM_SPACE, WardenController, clampParams } from "../../modules/warden-killer/src/controller.js";
import { Episode, summarize } from "../../modules/warden-killer/src/sim.js";
import { loadWeights } from "../../modules/warden-killer/src/weights.js";
import { rustJson } from "./binary.mjs";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Порядок предметов и поз — как в rust/crates/warden/src/{items,warden}.rs. */
const ITEMS = [
  "arrow",
  "snowball",
  "wool",
  "cobbled_deepslate",
  "deepslate_bricks",
  "bread",
  "steak",
  "golden_carrot",
  "golden_apple",
  "enchanted_golden_apple",
  "potion_healing_2",
  "potion_regeneration_2",
  "potion_slow_falling",
];
const POSES = ["standing", "emerging", "digging", "roaring", "sniffing"];
/** Что делают предметом в руке — как Use::ALL там же. */
const USES = ["bow", ...ITEMS.slice(5, 10).map((item) => `eat:${item}`), ...ITEMS.slice(10).map((item) => `drink:${item}`)];
/** Стадии, режимы и места тактики — как в rust/crates/warden/src/{tactic/mod,flat}.rs. */
const PHASES = ["analyze", "verify", "goto", "build", "engage"];
const MODES = ["hold", "lure", "advance", "retreat"];
const KINDS = ["spot", "pillar", "tunnel"];

/** Имена чисел состояния: ими подписано расхождение. */
const FIELDS = [
  ...["x", "y", "z", "vx", "vy", "vz", "onGround", "eyeY", "health", "absorption", "food", "saturation", "totems", "throwDelay"].map((f) => `me.${f}`),
  ...ITEMS.map((item) => `inv.${item}`),
  "using",
  "using.ticks",
  ...["x", "y", "z", "vx", "vy", "vz", "pose", "anger", "health", "chargeTick", "heardTick", "alive"].map((f) => `warden.${f}`),
];

/** Решение тактики: чем занята и действие. */
const DECISION = [
  ...["phase", "mode", "plan"],
  ...["move", "move.x", "move.z", "jump", "sneak", "sprint", "yaw", "yaw°", "pitch", "pitch°", "use", "release", "throwSnowball"].map((f) => `action.${f}`),
  ...["item", "x", "y", "z"].map((f) => `action.place.${f}`),
  ...["", ".x", ".y", ".z"].map((f) => `action.dig${f}`),
];

/** Числа решения; порядок — DECISION. Чего в действии нет, то нули. */
function decisionOf({ phase, mode, plan }, a) {
  const cell = (c) => (c ? [c.x, c.y, c.z] : [0, 0, 0]);
  const inShelter = phase === "engage" && plan && plan.type !== "pillar";
  return [
    PHASES.indexOf(phase),
    MODES.indexOf(inShelter ? (mode ?? "hold") : null), // первый тик в укрытии режим ещё не назван
    KINDS.indexOf(plan?.type),
    ...(a.move ? [1, ...a.move] : [0, 0, 0]),
    ...[a.jump, a.sneak, a.sprint].map(Boolean),
    ...[a.yaw, a.pitch].flatMap((angle) => (angle === undefined ? [0, 0] : [1, angle])),
    USES.indexOf(a.use),
    ...[a.release, a.throwSnowball].map(Boolean),
    a.place ? ITEMS.indexOf(a.place.item) : -1,
    ...cell(a.place),
    Boolean(a.dig),
    ...cell(a.dig),
  ];
}

/** Состояние боя числами; порядок — FIELDS, затем снаряды. */
function stateOf(ep) {
  const { me, warden: w } = ep.observe();
  return [
    ...[me.x, me.y, me.z, me.vx, me.vy, me.vz, me.onGround, me.eyeY, me.health, me.absorption, me.food, me.saturation, me.totems, me.throwDelay],
    ...ITEMS.map((item) => me.inv[item] ?? 0),
    USES.indexOf(me.using?.key),
    me.using?.ticks ?? -1,
    ...[w.x, w.y, w.z, w.vx, w.vy, w.vz, POSES.indexOf(w.pose), w.anger, w.health, w.chargeTick, w.heardTick, w.alive],
    ...ep.projectiles.flatMap((p) => [p.x, p.y, p.z, p.vx, p.vy, p.vz]),
  ];
}

/** Состояния боя по тикам: хеш и, если нужны, они сами. */
export function stateLog(trace) {
  const hash = createHash("sha256");
  const states = [];
  return {
    record(numbers) {
      const state = Float64Array.from(numbers);
      hash.update(new Uint8Array(state.buffer));
      if (trace) states.push(state);
    },
    digest: () => hash.digest("hex"),
    states,
  };
}

/** Итог боя — те же поля, что печатает Rust. */
export function resultOf(ep, log) {
  const s = summarize(ep, null, null);
  const same = ["tier", "difficulty", "outcome", "ticks", "hp", "lowestHp", "damageBySource", "totemsUsed", "wardenHp", "arrowsShot", "arrowsHit", "snowballs", "blocksPlaced", "blocksBroken"];
  return { ...Object.fromEntries(same.map((k) => [k, s[k]])), world: sha256(ep.world.cells), digest: log.digest() };
}

/** Бой по условиям setup: decide(ep) → действие. Возвращает вход для Rust и итог JS. */
export function playJs(setup, decide, { trace = false } = {}) {
  const { triggered, ...options } = setup;
  const ep = new Episode({ ...options, wardenTriggered: triggered });
  const log = stateLog(trace);
  const actions = [];
  while (!ep.outcome) {
    const action = JSON.parse(JSON.stringify(decide(ep) ?? {}));
    ep.step(action);
    actions.push(action);
    log.record(stateOf(ep));
  }
  return { input: { ...setup, actions }, result: resultOf(ep, log), states: log.states };
}

const TRAINED = loadWeights().params;

/** Условия боя тактики номер i: числа тактики — обученные, по умолчанию или случайные. */
export function tacticFight(i) {
  const seed = `бой тактики ${i}`;
  const rng = new Rng(seed);
  const random = () => clampParams(Object.fromEntries(Object.entries(PARAM_SPACE).map(([name, [low, high]]) => [name, rng.range(low, high)])));
  return {
    seed,
    tier: rng.pick(["T0", "T1", "T2"]),
    difficulty: rng.pick(["easy", "normal", "hard"]),
    maxTicks: 12000,
    triggered: rng.chance(0.8),
    params: rng.pick([() => TRAINED, () => ({}), random, random])(),
  };
}

/** Бой, который ведёт тактика с числами params: итог JS вместе со сводкой тактики. */
export function fightJs(setup, { trace = false } = {}) {
  const { params, triggered, ...options } = setup;
  const ep = new Episode({ ...options, wardenTriggered: triggered });
  const controller = new WardenController(ep.observe(), params);
  const log = stateLog(trace);
  while (!ep.outcome) {
    const action = controller.tick(ep.observe());
    ep.step(action);
    log.record([...decisionOf(controller, action), ...stateOf(ep)]);
  }
  return { input: setup, result: { ...resultOf(ep, log), plan: controller.planSummary() }, states: log.states };
}

/** Где бои разошлись: тик, поле и оба значения. jsStates — состояния боя на JS по тикам (с trace). */
export function firstDifference(mode, input, jsStates) {
  const [{ states }] = rustJson(mode, [{ ...input, trace: true }]);
  const names = mode === "fight" ? [...DECISION, ...FIELDS] : FIELDS;
  for (let tick = 0; tick < Math.max(jsStates.length, states.length); tick++) {
    const [js, rust] = [jsStates[tick] ?? [], states[tick] ?? []];
    for (let i = 0; i < Math.max(js.length, rust.length); i++) {
      if (!Object.is(js[i], rust[i])) return `тик ${tick}, ${names[i] ?? `снаряды[${i - names.length}]`}: JS ${js[i]}, Rust ${rust[i]}`;
    }
  }
  return "состояния совпали: расходятся счётчики или блоки мира";
}

/**
 * Случайная, но похожая на бой игра: бег, прыжки, подкрадывание, столбы под себя, копание того, что видно,
 * стрельба и снежки в сторону Вардена, еда и зелья. План меняется раз в 1–60 тиков.
 */
export function randomPlayer(rng) {
  const BLOCKS = ITEMS.slice(2, 5);
  let plan = null;
  let until = 0;

  const newPlan = (ep) => {
    const angle = rng.range(0, 2 * Math.PI);
    const pace = rng.pick([0, 0.5, 1, 1, 1]);
    const eye = [ep.body.x, ep.eyeY(), ep.body.z];
    const ray = [rng.range(-4, 4), rng.range(-3, 3), rng.range(-4, 4)];
    const seen = ep.world.traverse(...eye, ...eye.map((v, i) => v + ray[i]), (x, y, z) => ep.world.solid(x, y, z));
    return {
      move: rng.chance(0.1) ? undefined : [Math.sin(angle) * pace, Math.cos(angle) * pace],
      sprint: rng.chance(0.6),
      sneak: rng.chance(0.25),
      jump: rng.pick([0, 0, 0.1, 1]),
      hands: rng.pick(["bow", "bow", "snowball", "place", "pillar", "dig", "dig", "use", "nothing"]),
      draw: rng.int(1, 30),
      noise: rng.pick([0, 2, 40]),
      item: rng.pick(BLOCKS),
      use: rng.pick(USES.slice(1)),
      dig: seen ? { x: seen.x, y: seen.y, z: seen.z } : undefined,
    };
  };

  /** Взгляд в сторону груди Вардена с ошибкой noise градусов. */
  const aim = (ep, noise) => {
    const [dx, dy, dz] = [ep.warden.x - ep.body.x, ep.warden.y + 1.6 - ep.eyeY(), ep.warden.z - ep.body.z];
    const deg = 180 / Math.PI;
    return {
      yaw: Math.atan2(-dx, dz) * deg + rng.range(-noise, noise),
      pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * deg + rng.range(-noise, noise),
    };
  };

  const hands = {
    bow(ep) {
      const drawn = ep.using?.kind === "bow" ? ep.using.ticks : 0;
      return { use: "bow", release: drawn >= plan.draw, ...aim(ep, plan.noise) };
    },
    snowball: (ep) => ({ throwSnowball: true, ...aim(ep, plan.noise) }),
    place(ep) {
      const at = [ep.body.x, ep.body.y, ep.body.z].map(Math.floor);
      const [x, y, z] = [at[0] + rng.int(-3, 3), at[1] + rng.int(-2, 3), at[2] + rng.int(-3, 3)];
      return { place: { x, y, z, item: plan.item } };
    },
    pillar(ep) {
      const [x, y, z] = [ep.body.x, ep.body.y - 0.01, ep.body.z].map(Math.floor);
      return { move: undefined, jump: true, place: { x, y, z, item: plan.item } };
    },
    dig: () => ({ dig: plan.dig }),
    use: () => ({ use: plan.use }),
    nothing: () => ({}),
  };

  return (ep) => {
    if (ep.tick >= until) {
      plan = newPlan(ep);
      until = ep.tick + rng.int(1, 60);
    }
    return { move: plan.move, sprint: plan.sprint, sneak: plan.sneak, jump: rng.chance(plan.jump), ...hands[plan.hands](ep) };
  };
}
