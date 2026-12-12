/**
 * ИИ-Директор (Система B): двухуровневый директор боя, матрица анти-сыра, отряды, немезиды, шкала угрозы.
 * Чистая математика без LLM; личности мобов приходят от Системы A только числами (PersonaState).
 */
export { AIDirector, DIRECTOR } from "./director.js";
export { MobBrain, BRAIN_ACTIONS, NEUTRAL_PERSONA, profileOf } from "./brain.js";
export { AntiCheeseMatrix, CheeseDetector, TACTICS, COUNTERS, TACTIC_COUNTERS, counterCost, enclosure, sampleBeta, sampleGamma } from "./cheese.js";
export { NemesisMemory, NEMESIS } from "./nemesis.js";
export { MenaceGauge, PHASES, PHASE_TITLES, PHASE_BUDGET, MENACE } from "./menace.js";
export { SquadManager, Squad, SQUAD } from "./squad.js";
export { SensoryMemory, MemoryMap, sense, SENSE } from "./memory.js";
export { UtilityReasoner, utilityAction, consideration, scoreAction, CURVES } from "./utility.js";
export { SUCCESS, FAILURE, RUNNING, Sequence, Selector, Condition, Action, Inverter, Switch } from "./bt.js";
export { Grid, flowField, FlowCache, stepAlong, moveCost, PROFILES, SOLID, WATER, LAVA, UNREACHABLE } from "./grid.js";
export * from "./mobs.js";
