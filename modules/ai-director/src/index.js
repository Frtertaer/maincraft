/**
 * ИИ-Директор (Система B): двухуровневый директор боя, матрица анти-сыра, отряды, немезиды, шкала угрозы;
 * с M16 — охотники в духе Alien: Isolation (район вместо точки, уход в тень, поиск, привычки, профиль).
 * Чистая математика без LLM; личности мобов и профиль охотников приходят от Системы A только числами.
 */
export { AIDirector, DIRECTOR } from "./director.js";
export { MobBrain, BRAIN_ACTIONS, NEUTRAL_PERSONA, STRIKE, profileOf } from "./brain.js";
export { AlienLayer, ALIEN } from "./alien.js";
export { SEARCH, radiusFor, hideScore } from "./search.js";
export { HabitTracker, HABITS, HABIT } from "./habits.js";
export { PROFILE_BOUNDS, PROFILE_KEYS, BRANCHES, DEFAULT_PROFILE, clampProfile, parseProfileResponse, profilePrompt, ruleProfile } from "./profile.js";
export { AntiCheeseMatrix, CheeseDetector, TACTICS, COUNTERS, TACTIC_COUNTERS, counterCost, enclosure, sampleBeta, sampleGamma } from "./cheese.js";
export { NemesisMemory, NEMESIS } from "./nemesis.js";
export { MenaceGauge, PHASES, PHASE_TITLES, PHASE_BUDGET, MENACE } from "./menace.js";
export { SquadManager, Squad, SQUAD } from "./squad.js";
export { SensoryMemory, MemoryMap, sense, visibility, audibility, coneHalf, SENSE } from "./memory.js";
export { UtilityReasoner, utilityAction, consideration, scoreAction, CURVES } from "./utility.js";
export { SUCCESS, FAILURE, RUNNING, Sequence, Selector, Condition, Action, Inverter, Switch } from "./bt.js";
export { Grid, flowField, FlowCache, LazyField, MAX_EDGE, stepAlong, moveCost, PROFILES, SOLID, WATER, LAVA, UNREACHABLE } from "./grid.js";
export * from "./mobs.js";
