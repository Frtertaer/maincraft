/**
 * Warden Killer — Система B: бой с Варденом 1.21.1 чистой математикой (без LLM, без часов в решениях).
 * Симулятор, тактический контроллер, обучение весов, пул оценки. Адаптер Mineflayer и его мок —
 * отдельные точки входа: ../adapter/mineflayer.js и ../adapter/simbot.js.
 */
export { Episode, runEpisode, summarize, OUTCOME, PLACEABLE } from "./sim.js";
export { WardenController, controllerFactory, PARAM_SPACE, DEFAULT_PARAMS, ANALYSIS_BUDGET } from "./controller.js";
export { ENGINE_NAMES, engineOf } from "./engines.js";
export { SiteAnalysis } from "./planner.js";
export { generateArena } from "./arena.js";
export { makeLoadout, TIERS } from "./loadout.js";
export { CEM, ReplayPool, train, episodeScore, clampParams, TRAIN_PREFIX, VALIDATION_PREFIX } from "./learn.js";
export { loadWeights, parseWeights, makeWeights, WEIGHTS_FORMAT, DEFAULT_WEIGHTS_URL } from "./weights.js";
export { EvalPool, TIMING_PHASES } from "./evalpool.js";
export { warmup } from "./warmup.js";
export { TPS, WARDEN, SONIC_BOOM, PLAYER, ARROW, SNOWBALL, BOW } from "./mechanics.js";
export { World, AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER } from "./voxel.js";
