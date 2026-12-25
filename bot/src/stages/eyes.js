/** Pearls + blaze powder -> eyes of ender. In: blaze rods or powder, pearls. Out: enough eyes for the frame. */
import { Fail } from "../core/errors.js";

/** Frames are filled by the world with a chance of 1/10 each; two spare eyes pay for the throws. */
export const EYES = 12;
/** What is still needed: all of it, or only the empty frames once they were seen. */
export const eyesNeeded = (c) => (c.dimension === "end" ? 0 : c.memory.endPortal?.missing ?? EYES);
export const eyeStock = (c) => c.inv.count("ender_eye");

export default {
  name: "eyes",
  done: (c) => eyeStock(c) >= eyesNeeded(c),
  ready: (c) => (c.inv.count("ender_pearl") + eyeStock(c) < eyesNeeded(c) ? "no_pearls" : c.inv.count("blaze_powder") + 2 * c.inv.count("blaze_rod") + eyeStock(c) < eyesNeeded(c) ? "no_blaze_powder" : true),
  async run(c) {
    // all pearls become eyes while there is powder: spares are worth more than pearls
    const want = Math.min(16, eyeStock(c) + Math.min(c.inv.count("ender_pearl"), c.inv.count("blaze_powder") + 2 * c.inv.count("blaze_rod")));
    const powder = want - eyeStock(c);
    if (c.inv.count("blaze_powder") < powder) await c.act.craft("blaze_powder", powder);
    if (!(await c.act.craft("ender_eye", want)) && !this.done(c)) throw new Fail("eye_craft");
    if (this.done(c)) c.remember({ eyesPlaced: true }); // the Nether is behind us: rods are not asked for again when an eye breaks
  },
};
