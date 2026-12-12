/**
 * HardcoreGovernor — Система B: оценка риска смерти, вето и спасения чистой математикой (без LLM, без сети, без
 * часов в решениях). Песочница опасностей и сценарии — ../sim; адаптер Mineflayer и его мок-бот — отдельные точки
 * входа: ../adapter/mineflayer.js и ../adapter/simbot.js.
 */
export { GOV, THREATS, LEVELS, assess, levelOf, afterArmor, scaleHard, explosionDamage, fallBudget, predictLanding } from "./risk.js";
export { LocalMap, dropBelow, supported, nearestCell, bodyIn, clearLine, walkLine, fallDamage, bucketAim, SOURCE_HEIGHT, PASSABLE, HAZARD_CELLS } from "./terrain.js";
export { probeMove, safeDirection, turnOrder, knockSources, knockMargin, KNOCK, BOUNCE, digVeto, attackVeto, underFeet } from "./veto.js";
export {
  predictFall,
  bestFood,
  meleeThreats,
  archers,
  awayFrom,
  headroom,
  blockLineStep,
  placeable,
  eyeOf,
  columnFree,
  canPillar,
  pillarExposed,
  pillarPlan,
  stepPillar,
  siege,
  besieged,
  bunkerSite,
  bunkerNeed,
  meleeEta,
  bunkerInTime,
  stepBunker,
  stepUnbunker,
  perched,
  PILLAR,
  BUNKER,
  FOODS,
} from "./rescue.js";
export { HardcoreGovernor, OVERRIDES, MERGES } from "./governor.js";
