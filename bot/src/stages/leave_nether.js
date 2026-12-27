/** Back through the known portal. In: the Nether, c.memory.netherPortal. Out: the overworld. */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
const { Vec3 } = vec3;

export default {
  name: "leave_nether",
  budget: 24000,
  done: (c) => c.dimension !== "nether",
  ready: (c) => (c.memory.netherPortal ? true : "no_portal_known"),
  async run(c) {
    const p = c.memory.netherPortal;
    await c.nav.go(goal.near(p, 2), { timeout: 18000, stall: 2400 });
    const b = c.sight.look(["nether_portal"], { radius: 12, limit: 1 })[0];
    if (!b) throw new Fail("portal_gone");
    let y = b.y;
    while (c.cells.name(b.x, y - 1, b.z) === "nether_portal") y--;
    // the portal is not a cell for the navigator: stand in front, then step in
    const { bot } = c;
    c.survive.enabled = false;
    try {
      for (let t = 0; t < 400 && c.dimension === "nether"; t++) {
        const q = bot.entity.position;
        const dx = b.x + 0.5 - q.x, dz = b.z + 0.5 - q.z;
        const far = Math.hypot(dx, dz) > 0.35;
        if (far) await bot.look(Math.atan2(-dx, -dz), 0, true);
        bot.setControlState("forward", far);
        bot.setControlState("jump", far && !!bot.entity.isCollidedHorizontally);
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally { c.survive.enabled = true; c.nav.halt(); }
    if (c.dimension === "nether") throw new Fail("portal_step", new Vec3(b.x, y, b.z).toString());
    await c.chunksLoaded();
  },
};
