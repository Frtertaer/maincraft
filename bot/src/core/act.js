/** Hands: dig, place, use, craft, smelt, pick up. Every action checks its own result in the world and returns true/false. */
import vec3 from "vec3";
import { Fail } from "./errors.js";
import { goal } from "./nav.js";
import { F } from "./cells.js";
import { getSpeed } from "./warp.js";

const { Vec3 } = vec3;
const SIDES = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];
const REACH = 4.5;

export class Act {
  constructor(ctx) { this.ctx = ctx; }
  get bot() { return this.ctx.bot; }

  eye() { return this.bot.entity.position.offset(0, this.bot.entity.eyeHeight ?? 1.62, 0); }

  async hold(item) {
    if (!item) return false;
    if (this.bot.heldItem?.slot === item.slot && this.bot.heldItem?.name === item.name) return true;
    return this.ctx.quietly("equip", async () => { await this.bot.equip(item, "hand"); return this.bot.heldItem?.name === item.name; });
  }
  async holdBlock() { const it = this.ctx.inv.fill(); return it ? this.hold(it) : false; }

  /** The face of the block that the eyes can see, or null. Digging and placing go through a visible face, as for a player. */
  visibleFace(pos) {
    const e = this.eye();
    const C = this.ctx.cells;
    let best = null;
    for (const f of SIDES) {
      const p = new Vec3(pos.x + 0.5 + f.x * 0.5, pos.y + 0.5 + f.y * 0.5, pos.z + 0.5 + f.z * 0.5);
      const out = (e.x - p.x) * f.x + (e.y - p.y) * f.y + (e.z - p.z) * f.z;
      if (out <= 0.001) continue;
      const d = e.distanceTo(p);
      if (d > REACH + 0.5 || (best && d >= best.d)) continue;
      if (this.clearLine(e, p, pos, C)) best = { face: f, point: p, d };
    }
    return best;
  }
  clearLine(a, b, skip, C = this.ctx.cells) {
    const n = Math.ceil(a.distanceTo(b) / 0.1);
    C.refresh();
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const x = Math.floor(a.x + (b.x - a.x) * t), y = Math.floor(a.y + (b.y - a.y) * t), z = Math.floor(a.z + (b.z - a.z) * t);
      if (skip && x === skip.x && y === skip.y && z === skip.z) continue;
      if (!(C.at(x, y, z) & F.PASS)) return false;
    }
    return true;
  }

  /** Dig one block (and whatever falls into its place). True when the cell is passable afterwards. */
  async dig(pos, { mustHarvest = false, tool } = {}) {
    const { ctx, bot } = this;
    const C = ctx.cells;
    for (let round = 0; round < 16; round++) {
      C.refresh();
      const s = C.state(pos.x, pos.y, pos.z);
      if (s < 0) return false;
      const f = C.at(pos.x, pos.y, pos.z);
      if (f & F.LAVA) return false;
      if (f & F.PASS && (!mustHarvest || round > 0 || /air$|^water$/.test(C.name(pos.x, pos.y, pos.z)))) return true;
      if (!(f & F.DIG) && !mustHarvest) return false;
      if (this.eye().distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) > REACH + 0.9) return false;
      const it = tool ?? ctx.inv.toolFor(s, { mustHarvest });
      if (it === undefined) throw new Fail("no_tool", C.name(pos.x, pos.y, pos.z));
      if (it) await this.hold(it);
      else if (bot.heldItem && /_(sword|pickaxe|axe|shovel)$/.test(bot.heldItem.name)) { /* bare hand is not worth a swap */ }
      const face = this.visibleFace(pos) ?? { face: new Vec3(0, 1, 0), point: new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5) };
      await bot.lookAt(face.point, true);
      let ticks = C.digTicks(s, bot.heldItem);
      if (!Number.isFinite(ticks)) return false;
      if (ticks > 0) {
        if (!bot.entity.onGround) ticks *= 5;
        const eye = this.eye();
        if (C.at(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z)) & F.WATER) ticks *= 5;
      }
      // Paper times digging by the wall clock (20 per second), so in a world sped up with /tick rate it takes more ticks
      if (getSpeed() > 1.2) ticks = Math.ceil(ticks * getSpeed());
      const dir = dirOf(face.face);
      const seq = () => bot._nextSequence();
      bot._client.write("block_dig", { status: 0, location: pos, face: dir, sequence: seq() });
      bot.swingArm();
      if (ticks > 0) {
        try {
          for (let t = 0; t < ticks; t++) {
            await ctx.tick();
            if (t % 6 === 5) bot.swingArm();
          }
        } catch (e) {
          bot._client.write("block_dig", { status: 1, location: pos, face: 0, sequence: 0 });
          throw e;
        }
        bot._client.write("block_dig", { status: 2, location: pos, face: dir, sequence: seq() });
      }
      let gone = false;
      // a lagging server gets our "done" too early, keeps the swing going and breaks the block later on its own:
      // wait that out, or it would break whatever stands in this cell by then
      for (let t = 0; t < 14 + ticks; t++) {
        await ctx.tick();
        C.refresh();
        const now = C.state(pos.x, pos.y, pos.z);
        if (now !== s && now >= 0 && C.at(pos.x, pos.y, pos.z) & (F.PASS | F.LAVA)) { gone = true; break; }
      }
      if (!gone) {
        ctx.journal.log("dig.miss", { block: C.name(pos.x, pos.y, pos.z), at: [pos.x, pos.y, pos.z], ticks, held: bot.heldItem?.name ?? null, water: !!bot.entity.isInWater, ground: !!bot.entity.onGround });
        if (round >= 3) return false;
        continue;
      }
      ctx.stats.dug++;
      ctx.nav.markTunnel(pos.x, pos.y, pos.z);
      // sand and gravel come down after 2+ ticks
      C.refresh();
      if (C.at(pos.x, pos.y + 1, pos.z) & F.FALL) { await ctx.tick(12); continue; }
      return (C.at(pos.x, pos.y, pos.z) & F.LAVA) === 0;
    }
    return false;
  }

  /** Raw right click on a face; no waiting. */
  clickFace(ref, face, cursor = null) {
    const c = cursor ?? { x: 0.5 + face.x * 0.5, y: 0.5 + face.y * 0.5, z: 0.5 + face.z * 0.5 };
    this.bot._client.write("block_place", { location: ref, direction: dirOf(face), hand: 0, heldItem: undefined, cursorX: c.x, cursorY: c.y, cursorZ: c.z, insideBlock: false, sequence: this.bot._nextSequence(), worldBorderHit: false });
    this.bot.swingArm();
  }

  /** Put a block (filler by default) into a cell. */
  async place(pos, { item = null, sneak = false, tries = 3 } = {}) {
    const { ctx, bot } = this;
    const C = ctx.cells;
    for (let k = 0; k < tries; k++) {
      C.refresh();
      const f = C.at(pos.x, pos.y, pos.z);
      if (!(f & (F.REPL | F.LAVA))) { if (f & F.PASS) { if (!(await this.dig(pos, { mustHarvest: true }))) return false; continue; } return true; }
      const it = item ? ctx.inv.find(item) : ctx.inv.fill();
      if (!it) return false;
      if (!(await this.hold(it))) { await ctx.tick(2); continue; }
      const e = this.eye();
      let ref = null;
      for (const s of SIDES) {
        const r = pos.plus(s);
        const g = C.at(r.x, r.y, r.z);
        if (g & (F.PASS | F.LAVA | F.VOID | F.REPL)) continue;
        const face = s.scaled(-1);
        const p = new Vec3(r.x + 0.5 + face.x * 0.5, r.y + 0.5 + face.y * 0.5, r.z + 0.5 + face.z * 0.5);
        const front = (e.x - p.x) * face.x + (e.y - p.y) * face.y + (e.z - p.z) * face.z > 0;
        const d = e.distanceTo(p);
        if (d > REACH + 0.4) continue;
        const score = d + (front ? 0 : 10) + (this.clearLine(e, p, r, C) ? 0 : 5) + (/table|furnace|chest|door|button|lever|anvil|bed$/.test(C.name(r.x, r.y, r.z)) ? 20 : 0);
        if (!ref || score < ref.score) ref = { r, face, p, score };
      }
      if (!ref) return false;
      if (sneak) bot.setControlState("sneak", true);
      try {
        await bot.lookAt(ref.p, true);
        await ctx.tick();
        this.clickFace(ref.r, ref.face);
        for (let t = 0; t < 10; t++) {
          await ctx.tick();
          C.refresh();
          if (!(C.at(pos.x, pos.y, pos.z) & (F.REPL | F.LAVA))) { ctx.stats.placed++; return true; }
        }
      } finally { if (sneak) bot.setControlState("sneak", false); }
      await ctx.tick(3);
    }
    return false;
  }

  /** Right click a block (furnace, bed, frame, lever). */
  async useOn(pos, { item = null, face = null } = {}) {
    if (item && !(await this.hold(this.ctx.inv.find(item)))) return false;
    const v = this.visibleFace(pos);
    const f = face ?? v?.face ?? new Vec3(0, 1, 0);
    const p = new Vec3(pos.x + 0.5 + f.x * 0.5, pos.y + 0.5 + f.y * 0.5, pos.z + 0.5 + f.z * 0.5);
    await this.bot.lookAt(p, true);
    await this.ctx.tick();
    this.clickFace(pos, f);
    await this.ctx.tick(2);
    return true;
  }

  /** Walk over dropped items around a point. */
  async collect(at, { radius = 5, names = null, timeout = 200, mode = "walk" } = {}) {
    const { ctx, bot } = this;
    const m = names ? ctx.inv.match(names) : () => true;
    const t0 = ctx.ticks;
    const seen = new Set();
    while (ctx.ticks - t0 < timeout) {
      const drops = Object.values(bot.entities).filter((e) => e.name === "item" && !seen.has(e.id) && e.position.distanceTo(at) <= radius && m(this.dropName(e)));
      if (!drops.length) return true;
      drops.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
      const d = drops[0];
      if (d.position.distanceTo(bot.entity.position) < 1.2) { await ctx.tick(4); if (bot.entities[d.id]) { await ctx.tick(12); if (bot.entities[d.id]) seen.add(d.id); } continue; }
      const p = new Vec3(Math.floor(d.position.x), Math.floor(d.position.y + 0.1), Math.floor(d.position.z));
      try {
        await ctx.nav.go(goal.near(p, 1), { mode, timeout: 160, stall: 100, plan: { maxNodes: 4000 }, soft: true, until: () => !bot.entities[d.id] });
        await ctx.tick(6);
      } catch (e) { if (!(e instanceof Fail)) throw e; }
      if (bot.entities[d.id]) seen.add(d.id);
    }
    return false;
  }
  dropName(e) {
    try { return e.getDroppedItem?.()?.name ?? ""; } catch { return ""; }
  }

  // ---- stations ---------------------------------------------------------------------------------------------------

  /** A crafting table / furnace within reach, or one placed next to the bot from the inventory. */
  async station(name) {
    const { ctx, bot } = this;
    const C = ctx.cells;
    const near = C.find(name, { radius: 5, limit: 5, minY: Math.floor(bot.entity.position.y) - 3, maxY: Math.floor(bot.entity.position.y) + 4 }).find((p) => this.visibleFace(p));
    if (near) return new Vec3(near.x, near.y, near.z);
    if (!ctx.inv.has(name)) return null;
    await ctx.nav.settle();
    const f = ctx.nav.feet();
    const spots = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1]) spots.push(new Vec3(f.x + dx, f.y + dy, f.z + dz));
    C.refresh();
    // free cell with something to lean on, else a niche in the wall
    for (const s of spots) if (C.at(s.x, s.y, s.z) & F.REPL && !(C.at(s.x, s.y, s.z) & (F.WATER | F.LAVA)) && C.at(s.x, s.y - 1, s.z) & F.STAND && (await this.place(s, { item: name }))) return s;
    for (const s of spots) {
      if (!(C.at(s.x, s.y, s.z) & F.DIG) || SIDES.some((d) => C.at(s.x + d.x, s.y + d.y, s.z + d.z) & (F.WATER | F.LAVA))) continue;
      if ((await this.dig(s)) && (await this.place(s, { item: name }))) return s;
    }
    return null;
  }
  async takeBack(pos) {
    const name = this.ctx.cells.nameAt(pos);
    const had = this.ctx.inv.count(name);
    if (!(await this.dig(pos, { mustHarvest: false }))) return false;
    for (let t = 0; t < 20 && this.ctx.inv.count(name) <= had; t++) await this.ctx.tick();
    if (this.ctx.inv.count(name) <= had) await this.collect(pos, { radius: 3, names: name, timeout: 80 });
    return this.ctx.inv.count(name) > had;
  }

  /** How many of `name` can be crafted right now (table assumed reachable). */
  recipe(name, table) {
    const item = this.ctx.cells.mc.itemsByName[name];
    if (!item) throw new Fail("unknown_item", name);
    return this.bot.recipesFor(item.id, null, 1, table ? this.bot.blockAt(table) : null)[0] ?? null;
  }

  /** Craft until the inventory holds `want` of `name`. Returns true on success, false when materials are missing. */
  async craft(name, want = 1, { keepTable = false } = {}) {
    const { ctx } = this;
    if (ctx.inv.count(name) >= want) return true;
    let table = null;
    let r = this.recipe(name, null);
    if (!r) {
      if (name !== "crafting_table" && !ctx.inv.has("crafting_table") && !ctx.cells.find("crafting_table", { radius: 5, limit: 1 }).length) {
        if (!(await this.craft("crafting_table", 1))) return false;
      }
      table = await this.station("crafting_table");
      if (!table) return false;
      r = this.recipe(name, table);
    }
    try {
      for (let k = 0; k < 12 && ctx.inv.count(name) < want; k++) {
        r = this.recipe(name, table);
        if (!r) return false;
        const before = ctx.inv.count(name);
        const times = Math.max(1, Math.min(8, Math.ceil((want - before) / r.result.count)));
        await ctx.quietly(`craft ${name}`, () => this.bot.craft(r, k < 3 ? times : 1, table ? this.bot.blockAt(table) : null), 200);
        for (let t = 0; t < 30 && ctx.inv.count(name) <= before; t++) await ctx.tick();
      }
    } finally { if (table && !keepTable) await this.takeBack(table); }
    return ctx.inv.count(name) >= want;
  }

  /** Smelt: feeds a furnace, waits next to it, takes the result. */
  async smelt(input, output, n, { fuel = ["coal", "charcoal"] } = {}) {
    const { ctx, bot } = this;
    n = Math.min(n, ctx.inv.count(input));
    if (!n) return false;
    const spot = await this.station("furnace");
    if (!spot) return false;
    const goalCount = ctx.inv.count(output) + n;
    const furnace = await ctx.quietly("open furnace", () => bot.openFurnace(bot.blockAt(spot)), 100);
    if (!furnace) return false;
    try {
      const inItem = ctx.inv.find(input);
      const fuelItem = ctx.inv.find(fuel);
      if (!fuelItem) return false;
      const per = /coal/.test(fuelItem.name) ? 8 : /planks|_log|_wood/.test(fuelItem.name) ? 1.5 : 0.5;
      const need = Math.min(fuelItem.count, Math.ceil(n / per));
      if (!furnace.fuelItem()) await ctx.quietly("fuel", () => furnace.putFuel(fuelItem.type, null, need), 60);
      if (!furnace.inputItem()) await ctx.quietly("input", () => furnace.putInput(inItem.type, null, Math.min(n, 64)), 60);
      const limit = n * 220 + 200;
      for (let t = 0; t < limit; t += 20) {
        await ctx.tick(20);
        const out = furnace.outputItem();
        if ((out?.count ?? 0) >= n || (out && !furnace.inputItem())) break;
        if (!furnace.inputItem() && !out && t > 60) break;
      }
      if (furnace.outputItem()) await ctx.quietly("output", () => furnace.takeOutput(), 60);
      if (furnace.inputItem()) await ctx.quietly("unused", () => furnace.takeInput(), 60);
      if (furnace.fuelItem()) await ctx.quietly("unused fuel", () => furnace.takeFuel(), 60);
    } finally { try { furnace.close(); } catch { /* already closed */ } }
    await ctx.tick(3);
    await this.takeBack(spot);
    return ctx.inv.count(output) >= goalCount;
  }

  /** Eat until the bar is full enough. */
  async eat({ upTo = 20, safe = true } = {}) {
    const { ctx, bot } = this;
    let ate = false;
    while (bot.food < upTo) {
      const it = ctx.inv.food({ safe }) ?? null;
      if (!it) return ate;
      if (bot.food + ctx.inv.foodPoints(it) > 22 && bot.food >= 18 && bot.health >= 18) return true;
      if (!(await this.hold(it))) return ate;
      const n = ctx.inv.count(it.name), f = bot.food;
      bot.activateItem();
      let done = false;
      for (let t = 0; t < 45; t++) { await ctx.tick(); if (ctx.inv.count(it.name) < n || bot.food > f) { done = true; break; } }
      bot.deactivateItem();
      if (!done) return ate;
      ate = true;
    }
    return ate;
  }
}

function dirOf(v) { return v.y < 0 ? 0 : v.y > 0 ? 1 : v.z < 0 ? 2 : v.z > 0 ? 3 : v.x < 0 ? 4 : 5; }
