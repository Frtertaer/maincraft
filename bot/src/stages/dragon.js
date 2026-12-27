/**
 * The End: from the obsidian platform to the dead dragon and home through the exit portal.
 * Needs: the bot in the End, sword, pickaxe, bow + arrows, blocks, food, armour (see READY for the tested minimum).
 * Result: c.memory.dragonDead is written only after the dragon was seen dying, or its exit portal is open.
 * The fight has its own small body (../dragon): hazards there change every tick, so the survival layer is off for it.
 */
import { Dead, Fail } from "../core/errors.js";
import { arm } from "../dragon/arm.js";
import { runEnd } from "../dragon/fight.js";

export const READY = { arrows: 24, blocks: 24, food: 8, armor: 3 };

export default {
  name: "dragon",
  attempts: 3,
  budget: 60000,
  done: (c) => !!c.memory.dragonDead,
  ready(c) {
    if (!/end/.test(c.dimension)) return "not_in_end";
    return true; // there is no way back from the End: with a poor kit it is still better to fight than to stand still
  },
  async run(c) {
    const was = c.survive.enabled;
    c.survive.enabled = false;
    try {
      const r = await runEnd(c.bot, {
        arm: async () => {
          c.survive.enabled = was;
          try { await arm(c); } finally { c.survive.enabled = false; }
        }, log: (m) => c.journal.log("dragon", { text: m }), exit: c.exitEnd !== false });
      c.journal.log("dragon.result", { ok: r.ok, reason: r.reason, stats: r.stats });
      if (r.ok) c.remember({ dragonDead: true });
      if (c.dead) throw new Dead();
      if (!r.ok) throw new Fail("dragon", r.reason);
    } finally {
      c.survive.enabled = was;
    }
  },
};
