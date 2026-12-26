/**
 * Тактика Вардена для агента — переносимый вход модуля warden-killer (Система B: без LLM, без часов в решениях).
 *
 * Статически тянет только рантайм боя: контроллер, планировщик, движение, стрельбу, воксели, механику, веса и
 * адаптер Mineflayer. Симулятор не нужен: прогрев JIT грузит src/warmup.js лениво (prepare), а мок Mineflayer
 * для офлайн-тестов агента — отдельный вход ./testing.js. Без зависимостей npm; Node ≥ 22.
 * Самодостаточная копия для другого репозитория: node scripts/pack-warden-tactic.mjs --out <каталог>.
 * Подключение к агенту — docs/WARDEN_AGENT_INTEGRATION.md. На 1.21.1 до createBot нужен patchMinecraftData (зелья);
 * fixDigTime(bot) чинит копание зачарованным инструментом (адаптер ставит его сам на время боя).
 */
export { WardenTactic, TACTIC_OUTCOME, TACTIC_VERSION, checkLoadout, findWarden, prepareTactic, isPrepared } from "./tactic.js";
export { WardenAdapter, readLoadout, countInventory, blockType, simItem, poseOf, META, ENTITY_EVENT, POTION_IDS } from "../adapter/mineflayer.js";
export { patchMinecraftData, potionWireCheck, POTION_FIX_PROTOCOL } from "../adapter/protocol-fix.js";
export { fixDigTime, isDigTimeFixed, enchantList } from "../adapter/dig-fix.js";
export { WardenController, PARAM_SPACE, DEFAULT_PARAMS, ANALYSIS_BUDGET, clampParams } from "../src/controller.js";
export { ENGINE_NAMES } from "../src/engines.js";
export { WasmWardenController, loadWasmTactic } from "../wasm/controller.js";
export { loadWeights, parseWeights, makeWeights, WEIGHTS_FORMAT, DEFAULT_WEIGHTS_URL } from "../src/weights.js";
export { TPS, WARDEN, SONIC_BOOM, PLAYER, ARROW, BOW } from "../src/mechanics.js";
