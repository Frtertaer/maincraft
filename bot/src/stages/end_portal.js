/**
 * Fill the frame and step in.
 * In: c.memory.endPortal, eyes. Out: the End. Fails: need_eyes, not_open, nav_*.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { hasEye, killSpawner, missing, onRing, reach, ring } from "../end/frames.js";
import { ensurePick } from "../end/kit.js";
const { Vec3 } = vec3;

export default {
  name: "end_portal",
  budget: 12000,
  attempts: 10,
  done: (c) => c.dimension === "end",
  ready: (c) => (c.dimension === "end" || c.memory.endPortal ? true : "no_portal_known"),

  async run(c) {
    const p = c.memory.endPortal;
    let r = ring(c);
    if (!r) {
      await c.nav.go(goal.near({ x: p.x, y: p.y + 2, z: p.z }, 7), { timeout: 6000, until: () => c.ticks % 20 === 0 && !!ring(c) });
      c.sight.scan();
      r = ring(c);
      if (!r) { c.remember({ endPortal: null }); throw new Fail("ring_lost"); }
    }
    await ensurePick(c, 5);
    await c.inv.wear(); // a fresh shield into the hand: there is no quiet minute on the other side
    await killSpawner(c, r);
    if (missing(c, r).length) await fill(c, r);
    await stepIn(c, r);
  },
};

async function fill(c, r) {
  await c.nav.go(onRing(r), { timeout: 2400 });
  c.bot.setControlState("sneak", true); // the lava pool is right under the middle
  try {
    for (const p of missing(c, r).sort((a, b) => reach(c, a) - reach(c, b))) {
      if (!c.inv.has("ender_eye")) break;
      if (reach(c, p) > 4.5) continue;
      for (let k = 0; k < 3 && !hasEye(c, p); k++) {
        await c.act.useOn(p, { item: "ender_eye", face: new Vec3(0, 1, 0) });
        for (let t = 0; t < 10 && !hasEye(c, p); t++) await c.tick();
      }
    }
  } finally { c.bot.setControlState("sneak", false); }
  const left = missing(c, r).length;
  c.remember({ endPortal: { ...c.memory.endPortal, missing: left } });
  c.journal.log("end", { what: "frames", left, eyes: c.inv.count("ender_eye") });
  if (left && !c.inv.has("ender_eye")) c.remember({ netherDone: false }); // back for more, the frame remembers how many
  if (left) throw new Fail(c.inv.has("ender_eye") ? "frame_reach" : "need_eyes", `left ${left}`);
}

async function stepIn(c, r) {
  const { bot } = c;
  const mid = new Vec3(r.cx, r.y, r.cz);
  for (let t = 0; t < 40 && c.cells.nameAt(mid) !== "end_portal"; t++) await c.tick();
  if (c.dimension === "end") return;
  if (c.cells.nameAt(mid) !== "end_portal") throw new Fail("not_open");
  c.journal.log("end", { what: "open" });
  c.remember({ endPortal: { ...c.memory.endPortal, missing: 0 } });
  const f = c.nav.feet();
  if (!onRing(r).done(f.x, f.y, f.z)) await c.nav.go(onRing(r), { timeout: 1200, soft: true });
  // walls put up against the silverfish may stand between the frame and the middle
  const at = c.nav.feet(), C = c.cells.refresh();
  const sx = Math.sign(r.cx - at.x), sz = Math.sign(r.cz - at.z);
  for (let k = 1; k <= 2; k++) for (const h of [1, 0]) {
    const q = new Vec3(at.x + (at.x === r.cx ? 0 : sx * k), at.y + h, at.z + (at.x === r.cx ? sz * k : 0));
    if (q.y > r.y && !(C.at(q.x, q.y, q.z) & F.PASS)) c.journal.log("end", { what: "clear", at: [q.x, q.y, q.z], block: C.name(q.x, q.y, q.z), ok: await c.act.dig(q) });
  }
  c.survive.enabled = false;
  try {
    for (let t = 0; t < 160 && c.dimension !== "end"; t++) {
      const p = bot.entity.position;
      const dx = r.cx + 0.5 - p.x, dz = r.cz + 0.5 - p.z;
      const far = Math.hypot(dx, dz) > 0.3;
      if (far) await bot.look(Math.atan2(-dx, -dz), -0.5, true);
      bot.setControlState("forward", far);
      await new Promise((res) => setTimeout(res, 50)); // the clock of the bot stops while the world changes
    }
  } finally { c.survive.enabled = true; c.nav.halt(); }
  if (c.dimension !== "end") throw new Fail("portal_step");
  await c.chunksLoaded();
}
