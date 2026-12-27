/** Back through the known portal. In: the Nether, c.memory.netherPortal. Out: the overworld. */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { hot, install, leg, price } from "../nether/roam.js";
import { room } from "../end/kit.js";
import { route } from "../nether/trace.js";
const { Vec3 } = vec3;

/** On foot or as a mole; `sea` is the price of a step over the lava sea. */
const way = (c, sea, plan) => ({ mode: hot(c) ? "mole" : "walk", plan: { ...plan, extra: price(c, [sea, sea / 4]) } });

export default {
  name: "leave_nether",
  budget: 24000,
  done: (c) => c.dimension !== "nether",
  ready: (c) => (c.memory.netherPortal ? true : "no_portal_known"),
  async run(c) {
    const p = c.memory.netherPortal;
    install(c);
    // on foot while nobody hunts us, through the rock after a threat; every leg decides anew
    const left = () => { const f = c.nav.feet(); return Math.hypot(f.x - p.x, f.y - p.y, f.z - p.z); };
    const dense = { weight: 2, maxNodes: 150000 };
    for (let k = 0, bad = 0; left() > 4; k++) {
      const was = left();
      // where the bot walked before there is ground, whatever lies between here and there
      const known = route(c.memory.trace, c.nav.feet(), p);
      if (known.length > 1 && bad < 2) {
        for (const q of known) if (!(await leg(c, goal.near(q, 1.5), { timeout: 500, ...way(c, 200, {}) }))) break;
        c.journal.log("leave", { what: "trace", nodes: known.length, left: Math.round(left()), pos: c.where(), hp: +c.bot.health.toFixed(1) });
        if (left() < was - 6) continue;
      }
      await leg(c, goal.near(p, 2), { timeout: 1600, ...way(c, 500, dense) });
      c.journal.log("leave", { left: Math.round(left()), pos: c.where(), hp: +c.bot.health.toFixed(1) });
      bad = was - left() < 6 ? bad + 1 : 0;
      if (bad >= 4 || k > 30) throw new Fail("no_way_home", `left ${Math.round(left())}`);
      if (bad) await c.nav.go(goal.away([c.nav.feet()], 16), { mode: "mole", timeout: 500, stall: 200, soft: true, plan: { minY: 34, maxY: 118 } });
    }
    c.tube = false;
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
    await room(c, 14, 2); // the overworld fills the bag anew: logs, meat, string
  },
};
