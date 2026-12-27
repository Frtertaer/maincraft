/** Back through the known portal. In: the Nether, c.memory.netherPortal. Out: the overworld. */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { back } from "../nether/crumbs.js";
const { Vec3 } = vec3;

export default {
  name: "leave_nether",
  budget: 24000,
  done: (c) => c.dimension !== "nether",
  ready: (c) => (c.memory.netherPortal ? true : "no_portal_known"),
  async run(c) {
    const p = c.memory.netherPortal;
    // the own tunnel first (nether/crumbs.js): a straight walk over the caves is a bridge under ghasts
    if (!c.lostWay && (c.memory.crumbs?.length ?? 0) > 1 && c.nav.feet().distanceTo(new Vec3(p.x, p.y, p.z)) > 8) { await back(c); c.lostWay = true; return true; }
    await c.nav.go(goal.near(p, 2), { timeout: 18000, stall: 2400 });
    const C = c.cells.refresh();
    // the bot's own hut may stand in front of it, so what is not in sight is looked for where it was left
    const b = c.sight.look(["nether_portal"], { radius: 12, limit: 1 })[0] ?? C.find(["nether_portal"], { from: p, radius: 6, limit: 1 })[0];
    if (!b) throw new Fail("portal_gone");
    let y = b.y;
    while (C.name(b.x, y - 1, b.z) === "nether_portal") y--;
    const alongX = [1, -1].some((d) => /^(nether_portal|obsidian)$/.test(C.name(b.x + d, y, b.z)));
    const front = [];
    for (let d = -1; d <= 1; d++) {
      const x = b.x + (alongX ? d : 0), z = b.z + (alongX ? 0 : d);
      if (C.name(x, y, z) === "nether_portal") for (const s of [1, -1]) front.push({ b: { x, z }, at: new Vec3(x + (alongX ? 0 : s), y, z + (alongX ? s : 0)) });
    }
    const here = () => { const f = c.nav.feet(); return front.find((q) => q.at.x === f.x && q.at.z === f.z && Math.abs(q.at.y - f.y) <= 1); };
    if (!here()) await c.nav.go(goal.any(front.map((q) => goal.at(q.at))), { mode: "mole", timeout: 900, soft: true });
    if (here()) { b.x = here().b.x; b.z = here().b.z; }
    // a frame one step higher than the floor in front of it: the jump needs the cell over the head, and the bot's own roof was there
    const f = c.nav.feet();
    if (y > f.y) for (const q of [f.offset(0, 2, 0), new Vec3(f.x, y + 1, f.z)]) if (!(C.at(q.x, q.y, q.z) & 1)) await c.act.dig(q);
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
