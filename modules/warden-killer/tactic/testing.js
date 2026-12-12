/**
 * Офлайн-проверка интеграции без сервера: SimBot — бот с интерфейсом Mineflayer поверх детерминированного
 * эпизода симулятора (тот же бой, что в бенчмарках). Агент проверяет свою обвязку WardenTactic на нём:
 *
 *   const bot = new SimBot({ seed: "val0" });
 *   const tactic = new WardenTactic(bot, { warmup: "none" });
 *   const fight = tactic.engage();
 *   while (await bot.tick());          // тики симулятора вместо сервера
 *   const r = await fight;             // r.outcome === "win"
 */
export { SimBot, runAdapterEpisode, Vec3, WARDEN_ENTITY_ID, EQUIP_TICKS } from "../adapter/simbot.js";
export { Episode, runEpisode, summarize, OUTCOME, PLACEABLE } from "../src/sim.js";
export { generateArena } from "../src/arena.js";
export { makeLoadout, TIERS } from "../src/loadout.js";
export { warmup } from "../src/warmup.js";
