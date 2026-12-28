/** Hands: dig, place, use, craft, smelt, pick up. Every action checks its own result in the world and returns true/false. */
import vec3 from "vec3";
import { Fail } from "./errors.js";
import { goal } from "./nav.js";
import { F } from "./cells.js";
import { ascend, land, openSky } from "./camp.js";
import { leg } from "./outlook.js";
import { getSpeed } from "./warp.js";
import { craftOnServer, openWindow, Clicks } from "./craft.js";

const { Vec3 } = vec3;
const SIDES = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];
const REACH = 4.5;
/** Wooden parts of recipes, and what fits the 2x2 grid of the inventory. */
const PARTS = { stick: { planks: 2 }, crafting_table: { planks: 4 }, shield: { planks: 6 }, torch: { stick: 1 }, chest: { planks: 8 }, bow: { stick: 3 }, arrow: { stick: 1 }, ladder: { stick: 7 } };
const SMALL = new Set(["stick", "crafting_table", "torch", "flint_and_steel", "ender_eye", "blaze_powder"]);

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

  /** The block the bot stands on with a deep hole or lava below it: digging it out is a fall. */
  support(pos) {
    const p = this.bot.entity.position;
    if (pos.y !== Math.floor(p.y - 0.01) || Math.abs(p.x - pos.x - 0.5) > 0.8 || Math.abs(p.z - pos.z - 0.5) > 0.8 || this.bot.entity.isInWater) return false;
    const C = this.ctx.cells;
    let d = 1;
    const hangs = (f) => f & F.FALL && !(f & F.STAND); // a stalactite is no floor, it comes down too
    while (d <= 3 && (C.at(pos.x, pos.y - d, pos.z) & F.PASS || hangs(C.at(pos.x, pos.y - d, pos.z))) && !(C.at(pos.x, pos.y - d, pos.z) & F.WATER)) d++;
    const under = C.at(pos.x, pos.y - d, pos.z);
    return !!(under & F.LAVA) || (d > 3 && !(under & F.WATER));
  }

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
  /** No block between two points (voxel walk). `skip` is the target block itself. */
  clearLine(a, b, skip = null, C = this.ctx.cells) {
    let x = Math.floor(a.x), y = Math.floor(a.y), z = Math.floor(a.z);
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
    const tx = dx ? Math.abs(1 / dx) : Infinity, ty = dy ? Math.abs(1 / dy) : Infinity, tz = dz ? Math.abs(1 / dz) : Infinity;
    let mx = dx ? (dx > 0 ? x + 1 - a.x : a.x - x) * tx : Infinity;
    let my = dy ? (dy > 0 ? y + 1 - a.y : a.y - y) * ty : Infinity;
    let mz = dz ? (dz > 0 ? z + 1 - a.z : a.z - z) * tz : Infinity;
    for (let n = 0; n < 400; n++) {
      if (mx <= my && mx <= mz) { if (mx >= 0.9999) return true; x += sx; mx += tx; }
      else if (my <= mz) { if (my >= 0.9999) return true; y += sy; my += ty; }
      else { if (mz >= 0.9999) return true; z += sz; mz += tz; }
      if (skip && x === skip.x && y === skip.y && z === skip.z) return true;
      if (!(C.at(x, y, z) & F.PASS)) return false;
    }
    return false;
  }

  eyeWet() { const e = this.eye(); return !!(this.ctx.cells.at(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)) & F.WATER); }
  /** Afloat with air right over the water: held up, the head stays in it. */
  buoyant() {
    const b = this.bot.entity, C = this.ctx.cells;
    if (!b.isInWater || b.onGround) return false;
    const x = Math.floor(b.position.x), z = Math.floor(b.position.z);
    for (let y = Math.floor(b.position.y), n = 0; n < 4; y++, n++) { const f = C.at(x, y, z); if (f & F.WATER) continue; return !!(f & F.PASS); }
    return false;
  }
  /** Dig one block (and whatever falls into its place). True when the cell is passable afterwards. */
  dig(pos, opt) { return this.ctx.spend("dig", () => this._dig(pos, opt)); }
  async _dig(pos, { mustHarvest = false, tool } = {}) {
    if (this.ctx.dimension === "nether") await this.douse(); // one dug down with bare hands for ten seconds and stood in the fire all the while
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
      if (this.support(pos)) return false;
      if (this.eye().distanceTo(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) > REACH + 0.9) return false;
      const it = tool ?? ctx.inv.toolFor(s, { mustHarvest });
      if (it === undefined) throw new Fail("no_tool", C.name(pos.x, pos.y, pos.z));
      if (it) await this.hold(it);
      else if (bot.heldItem && /_(sword|pickaxe|axe|shovel)$/.test(bot.heldItem.name)) { /* bare hand is not worth a swap */ }
      const face = this.visibleFace(pos) ?? { face: new Vec3(0, 1, 0), point: new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5) };
      await bot.lookAt(face.point, true);
      let ticks = C.digTicks(s, bot.heldItem);
      if (!Number.isFinite(ticks)) return false;
      const lift = ticks > 0 && this.buoyant();
      if (lift) { bot.setControlState("jump", true); for (let t = 0; t < 25 && this.eyeWet(); t++) await ctx.tick(); }
      if (ticks > 0) {
        if (!bot.entity.onGround) ticks *= 5;
        const eye = this.eye();
        if (C.at(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z)) & F.WATER) ticks *= 5;
      }
      if (this.wallClock) ticks = Math.ceil(ticks * getSpeed());
      const dir = dirOf(face.face);
      const seq = () => bot._nextSequence();
      bot._client.write("block_dig", { status: 0, location: pos, face: dir, sequence: seq() });
      bot.swingArm();
      if (ticks > 0) {
        const hp = bot.health;
        try {
          for (const t0 = ctx.ticks; ctx.ticks - t0 < ticks; ) {
            // whoever works afloat and keeps still sinks, and with the head under water the block takes five times longer than the breath
            if (lift) bot.setControlState("jump", true);
            await ctx.tick();
            if ((bot.oxygenLevel ?? 20) < 5 && ctx.survive.step !== "surface" && ticks - (ctx.ticks - t0) > 20 && this.eyeWet()) { bot._client.write("block_dig", { status: 1, location: pos, face: 0, sequence: 0 }); return false; }
            // a long dig behind the wall while somebody bites from the back: let go and turn round
            if (bot.health < hp - 1 && ctx.survive.step === "retreat" && ticks - (ctx.ticks - t0) > 8) { bot._client.write("block_dig", { status: 1, location: pos, face: 0, sequence: 0 }); return false; }
            if ((ctx.ticks - t0) % 6 === 5) bot.swingArm();
          }
        } catch (e) {
          bot._client.write("block_dig", { status: 1, location: pos, face: 0, sequence: 0 });
          throw e;
        } finally { if (lift) bot.setControlState("jump", false); }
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
      if (gone) this.late = 0;
      if (!gone) {
        // An accelerated Paper without bench/fast-paper.py times digging by the clock on the wall, 20 per second: found out by blocks that do not break
        if (getSpeed() > 1.2 && process.env.DIG_CLOCK !== "ticks" && (this.late = (this.late ?? 0) + 1) >= 2) this.wallClock = true;
        ctx.journal.log("dig.miss", { block: C.name(pos.x, pos.y, pos.z), at: [pos.x, pos.y, pos.z], ticks, held: bot.heldItem?.name ?? null, water: !!bot.entity.isInWater, ground: !!bot.entity.onGround });
        if (round >= 3) return false;
        continue;
      }
      ctx.stats.dug++;
      ctx.track(`dig ${pos.x},${pos.y},${pos.z}`);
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

  /** Cells with fire in them that the body touches. */
  flames() {
    const { ctx, bot } = this, C = ctx.cells.refresh(), p = bot.entity.position, out = new Map();
    for (const dy of [0.05, 1, 1.7]) for (const [ox, oz] of [[0, 0], [0.29, 0.29], [-0.29, 0.29], [0.29, -0.29], [-0.29, -0.29]]) {
      const x = Math.floor(p.x + ox), y = Math.floor(p.y + dy), z = Math.floor(p.z + oz), k = `${x},${y},${z}`;
      if (!out.has(k) && /^(soul_)?fire$/.test(C.name(x, y, z) ?? "")) out.set(k, new Vec3(x, y, z));
    }
    return [...out.values()];
  }
  /** Fire that burns in the bot's own cells is struck out by hand. On netherrack it never goes out by itself. True when there was one. */
  async douse() {
    const { ctx, bot } = this, list = this.flames();
    for (const at of list) {
      await bot.lookAt(at.offset(0.5, 0.3, 0.5), true);
      bot._client.write("block_dig", { status: 0, location: at, face: 1, sequence: bot._nextSequence() });
      bot.swingArm();
      await ctx.tick();
    }
    return list.length > 0;
  }

  /** Put a block on top of the one below `pos`, which is above the eyes: clicked at the top of a jump, as a player does. */
  async placeInJump(pos, { item = null } = {}) {
    const { ctx, bot } = this;
    const C = ctx.cells.refresh();
    const below = pos.offset(0, -1, 0);
    if (!(C.at(pos.x, pos.y, pos.z) & F.REPL) || C.at(below.x, below.y, below.z) & (F.PASS | F.LAVA | F.REPL)) return false;
    const it = item ? ctx.inv.find(item) : ctx.inv.fill();
    if (!it || !(await this.hold(it))) return false;
    const top = new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5);
    for (let k = 0; k < 3; k++) {
      for (let t = 0; t < 10 && !bot.entity.onGround; t++) await ctx.tick();
      try {
        bot.setControlState("jump", true);
        for (let t = 0; t < 12 && this.eye().y < pos.y + 0.25; t++) await ctx.tick();
        bot.setControlState("jump", false);
        if (this.eye().y > pos.y) { await bot.lookAt(top, true); this.clickFace(below, new Vec3(0, 1, 0)); }
        for (let t = 0; t < 12; t++) { await ctx.tick(); if (!(C.refresh().at(pos.x, pos.y, pos.z) & F.REPL)) { ctx.stats.placed++; return true; } }
      } finally { bot.setControlState("jump", false); }
    }
    return false;
  }

  /** Put a block (filler by default) into a cell. */
  place(pos, opt) { return this.ctx.spend("place", () => this._place(pos, opt)); }
  async _place(pos, { item = null, sneak = false, tries = 3 } = {}) {
    const { ctx, bot } = this;
    const C = ctx.cells;
    // a body leaning over the edge of its cell keeps the server from putting a block there
    const me = bot.entity.position;
    const beside = Math.floor(me.x) !== pos.x || Math.floor(me.z) !== pos.z;
    if (beside && bot.entity.onGround && Math.abs(me.x - pos.x - 0.5) < 0.81 && Math.abs(me.z - pos.z - 0.5) < 0.81 && me.y < pos.y + 1 && me.y + 1.8 > pos.y) await ctx.nav.center();
    for (let k = 0; k < tries; k++) {
      C.refresh();
      const f = C.at(pos.x, pos.y, pos.z);
      if (!(f & (F.REPL | F.LAVA))) { if (f & F.PASS) { if (!(await this.dig(pos, { mustHarvest: true }))) return false; continue; } return true; }
      const it = item ? ctx.inv.find(item) : ctx.inv.fill();
      if (!it) return false;
      // the server puts no block into a body: asking for it with a zombie in the cell costs two seconds of standing still
      for (let t = 0; t < (k ? 0 : 3) && this.occupied(pos); t++) await ctx.tick();
      if (this.occupied(pos)) { this.why = "occupied"; return false; }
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

  /** Somebody (a mob, a boat, not a dropped thing) stands in this cell. */
  occupied(pos) {
    const { bot } = this;
    return Object.values(bot.entities).some((e) => {
      if (e === bot.entity || !e.isValid || /^(item|experience_orb|arrow|spectral_arrow|snowball|egg|ender_pearl|fireball|small_fireball|text_display|item_display|block_display|interaction|marker|area_effect_cloud|item_frame|glow_item_frame|painting|lightning_bolt|falling_block)$/.test(e.name ?? "")) return false;
      const w = (e.width ?? 0.6) / 2, p = e.position;
      return Math.abs(p.x - pos.x - 0.5) < 0.5 + w && Math.abs(p.z - pos.z - 0.5) < 0.5 + w && p.y < pos.y + 1 && p.y + (e.height ?? 1.8) > pos.y;
    });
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
  collect(at, opt) { return this.ctx.spend("collect", () => this._collect(at, opt)); }
  async _collect(at, { radius = 5, names = null, timeout = 200, mode = "walk" } = {}) {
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
  async station(name, busy = []) {
    let spot = await this._station(name, busy);
    if (!spot && this.ctx.inv.has(name)) {
      // standing in a river or on a ledge: find a proper place first
      await this.ctx.nav.go(goal.workplace(this.ctx), { timeout: 800, stall: 400, soft: true, plan: { maxNodes: 8000 } });
      spot = await this._station(name, busy);
      // no such place around: this is a sea or a swamp
      if (!spot && this.ctx.survive.enabled && (await land(this.ctx))) spot = await this._station(name, busy);
      // a pit in wet sand, a crack between two lakes: somewhere else altogether
      for (let k = 1; k <= 3 && !spot && this.ctx.survive.enabled; k++) {
        const c = this.ctx, f = c.nav.feet();
        if (!openSky(c) && f.y > 50) await ascend(c);
        else if (openSky(c)) await leg(c, "land", 20 * k, { timeout: 900 });
        else await c.nav.go(goal.near(f.offset(k % 2 ? 10 : 0, 0, k % 2 ? 0 : 10), 2), { mode: "mole", timeout: 900, soft: true });
        await c.nav.go(goal.workplace(c), { timeout: 800, stall: 400, soft: true, plan: { maxNodes: 8000 } });
        spot = await this._station(name, busy);
      }
    }
    if (!spot) this.why = `no_place:${name}`;
    return spot;
  }
  async _station(name, busy) {
    const { ctx, bot } = this;
    const C = ctx.cells;
    const near = C.find(name, { radius: 5, limit: 5, minY: Math.floor(bot.entity.position.y) - 3, maxY: Math.floor(bot.entity.position.y) + 4 }).find((p) => this.visibleFace(p) && !busy.some((b) => b.x === p.x && b.y === p.y && b.z === p.z));
    if (near) return new Vec3(near.x, near.y, near.z);
    if (!ctx.inv.has(name)) return null;
    await ctx.nav.settle();
    await ctx.nav.center(); // a body leaning over the edge of its cell blocks the neighbour cell
    const f = ctx.nav.feet();
    const spots = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1]) spots.push(new Vec3(f.x + dx, f.y + dy, f.z + dz));
    C.refresh();
    // never dig out a neighbour station: a second furnace in its niche would throw the first one's load on the floor
    spots.splice(0, spots.length, ...spots.filter((s) => !busy.some((b) => b.x === s.x && b.y === s.y && b.z === s.z) && !/^(crafting_table|furnace|chest|.*_furnace)$/.test(C.name(s.x, s.y, s.z) ?? "")));
    // free cell with something to lean on, else a niche in the wall
    const free = (s) => C.at(s.x, s.y, s.z) & F.REPL && !(C.at(s.x, s.y, s.z) & (F.WATER | F.LAVA)) && C.at(s.x, s.y - 1, s.z) & F.STAND;
    // what is taken back there hops off the edge and is gone: such a place comes last
    const rim = (s) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => { const x = s.x + dx, z = s.z + dz; if (x === f.x && z === f.z) return false; for (let d = 0; d <= 2; d++) if (!(C.at(x, s.y - d, z) & F.PASS)) return !!(C.at(x, s.y - d, z) & F.LAVA); return true; });
    for (const s of spots) if (free(s) && !rim(s) && (await this.place(s, { item: name }))) return s;
    for (const s of spots) {
      if (!(C.at(s.x, s.y, s.z) & F.DIG) || SIDES.some((d) => C.at(s.x + d.x, s.y + d.y, s.z + d.z) & (F.WATER | F.LAVA))) continue;
      if (rim(s)) continue;
      if ((await this.dig(s)) && (await this.place(s, { item: name }))) return s;
    }
    C.refresh();
    for (const s of spots) if (free(s) && (await this.place(s, { item: name }))) return s;
    for (const s of spots) if (C.at(s.x, s.y, s.z) & F.DIG && !SIDES.some((d) => C.at(s.x + d.x, s.y + d.y, s.z + d.z) & (F.WATER | F.LAVA)) && (await this.dig(s)) && (await this.place(s, { item: name }))) return s;
    return null;
  }
  async takeBack(pos) {
    const name = this.ctx.cells.nameAt(pos);
    // out of a full bag the table went and the new thing took its slot: room for it, and for all that lies in reach, which comes first
    const pile = () => { const me = this.bot.entity.position; return Object.values(this.bot.entities).filter((e) => e.name === "item" && Math.abs(e.position.y - me.y) < 2 && Math.hypot(e.position.x - me.x, e.position.z - me.z) < 1.8).length; };
    if (this.ctx.inv.freeSlots() < 1) await this.ctx.inv.room(1);
    const had = this.ctx.inv.count(name);
    const seen = [], t0 = this.ctx.ticks, far = (e) => `${this.ctx.ticks - t0}:${e.position.minus(this.bot.entity.position).toArray().map((v) => v.toFixed(1)).join("/")}`;
    const born = (e) => { if (e.name === "item" && seen.length < 12) seen.push(`+${far(e)}`); }, taken = (who, e) => { if (seen.length < 12) seen.push(`${who === this.bot.entity ? "me" : who?.name}${far(e)}`); }, gone = (e) => { if (e.name === "item" && seen.length < 12) seen.push(`-${far(e)}`); };
    this.bot.on("entitySpawn", born); this.bot.on("playerCollect", taken); this.bot.on("entityGone", gone);
    try {
      const dug = await this.dig(pos, { mustHarvest: false });
      const got = () => this.ctx.inv.count(name) > had;
      for (let t = 0; dug && t < 14 && !got(); t++) await this.ctx.tick();
      for (let k = 0; k < 3 && dug && !got() && this.ctx.inv.freeSlots() < 1; k++) {
        await this.ctx.inv.room(Math.min(9, pile() + 1));
        for (let t = 0; t < 8 && !got(); t++) await this.ctx.tick();
      }
      if (dug && !got()) await this.ctx.inv.sync();
      if (dug && !got()) {
        // out of a niche one block high it does not come by itself, and nobody can walk in: lean against its edge, that is half a block nearer
        try {
          await this.bot.lookAt(pos.offset(0.5, 0.2, 0.5), true);
          this.bot.setControlState("sneak", true);
          this.bot.setControlState("forward", true);
          // not farther than the rim of the own cell: behind the place of the table there may be a drop
          const f = this.ctx.nav.feet(), X = f.x + 0.5, Z = f.z + 0.5;
          for (let t = 0; t < 26 && !got(); t++) { const q = this.bot.entity.position; if (Math.max(Math.abs(q.x - X), Math.abs(q.z - Z)) > 0.55) this.bot.setControlState("forward", false); await this.ctx.tick(); }
        } finally { this.bot.setControlState("forward", false); this.bot.setControlState("sneak", false); }
      }
      if (dug && this.ctx.inv.count(name) <= had) await this.collect(pos, { radius: 3, names: name, timeout: 80 });
      const ok = this.ctx.inv.count(name) > had;
      if (!ok) {
        const p = this.bot.entity.position, drop = Object.values(this.bot.entities).filter((e) => e.name === "item" && e.position.distanceTo(p) < 5).map((e) => `${e.position.minus(p).toArray().map((v) => v.toFixed(1)).join("/")}`);
        this.ctx.journal.log("lost", { name, dug, at: [pos.x, pos.y, pos.z], from: [p.x, p.y, p.z].map((v) => +v.toFixed(2)), was: this.ctx.cells.nameAt(pos), free: this.ctx.inv.freeSlots(), had, pile: pile(), drop: drop.join(" "), seen: seen.join(" "), bag: this.ctx.inv.items.map((i) => `${i.name}*${i.count}`).join(" ") });
      }
      return ok;
    } finally { this.bot.removeListener("entitySpawn", born); this.bot.removeListener("playerCollect", taken); this.bot.removeListener("entityGone", gone); }
  }

  recipe(name, table) {
    const item = this.ctx.cells.mc.itemsByName[name];
    if (!item) throw new Fail("unknown_item", name);
    return this.bot.recipesFor(item.id, null, 1, table ? this.bot.blockAt(table) : null)[0] ?? null;
  }

  /** At least n planks of ONE wood type (recipe data does not mix types). */
  async planks(n) {
    const { inv } = this.ctx;
    const kinds = {};
    for (const i of inv.items) {
      const m = i.name.match(/^(?:stripped_)?(.+?)_(log|wood|stem|hyphae|planks)$/);
      if (m) kinds[m[1]] = (kinds[m[1]] ?? 0) + (m[2] === "planks" ? i.count : i.count * 4);
    }
    const have = Object.keys(kinds).filter((k) => inv.count(`${k}_planks`) >= n);
    if (have.length) return `${have[0]}_planks`;
    const kind = Object.entries(kinds).filter(([, v]) => v >= n).sort((x, y) => inv.count(`${y[0]}_planks`) - inv.count(`${x[0]}_planks`))[0]?.[0];
    if (!kind) return null;
    return (await this.craft(`${kind}_planks`, n)) ? `${kind}_planks` : null;
  }

  /** Craft with the wooden parts made on the way: make("stone_pickaxe") needs only logs and cobblestone. */
  async make(name, want = 1, opt = {}) {
    const { inv } = this.ctx;
    const lack = want - inv.count(name);
    if (lack <= 0) return true;
    const part = PARTS[name] ?? (/_(pickaxe|axe)$/.test(name) ? { stick: 2 } : /_(shovel|hoe)$/.test(name) ? { stick: 2 } : /_sword$/.test(name) ? { stick: 1 } : {});
    const wooden = /^wooden_/.test(name) ? { pickaxe: 3, axe: 3, sword: 2, shovel: 1, hoe: 2 }[name.split("_")[1]] ?? 0 : 0;
    const table = !SMALL.has(name) && !inv.has("crafting_table") && !this.ctx.cells.find("crafting_table", { radius: 4, limit: 1 }).length;
    if (table && !(await this.make("crafting_table"))) return false;
    if (part.stick && inv.count("stick") < part.stick * lack && !(await this.make("stick", part.stick * lack))) return false;
    const planks = (part.planks ?? 0) * (name === "stick" ? Math.ceil(lack / 4) : lack) + wooden * lack;
    if (planks && !(await this.planks(planks))) { this.why = "no_wood"; return false; }
    this.why = "no_materials";
    return this.craft(name, want, opt);
  }

  /** Craft until the inventory holds `want` of `name`. Returns true on success, false when materials are missing. */
  craft(name, want, opt) { return this.ctx.spend("craft", () => this._craft(name, want, opt)); }
  async _craft(name, want = 1, { keepTable = false } = {}) {
    const { ctx } = this;
    const lack = want - ctx.inv.count(name);
    if (lack <= 0) return true;
    let table = null;
    let r = this.recipe(name, null);
    if (!r) {
      await ctx.inv.room(2); // the thing itself, and the table on its way back
      want = ctx.inv.count(name) + lack; // a worn one may have been thrown out for it: that is no reason to make two, there are sticks for one
      table = await this.station("crafting_table");
      if (!table) return false;
      r = this.recipe(name, table);
    } else if (ctx.inv.freeSlots() < 1) await ctx.inv.room(1); // a stick that finds no slot is not made either
    try {
      for (let k = 0, idle = 0; k < 12 && idle < 4 && ctx.inv.count(name) < want; k++) {
        r = this.recipe(name, table);
        if (!r) return false;
        // what was thrown out for the slot is back in the bag after two seconds, and a full bag takes no stick: the server makes nothing and says nothing
        if (idle && ctx.inv.freeSlots() < 1) await ctx.inv.room(1);
        const before = ctx.inv.count(name);
        const times = Math.max(1, Math.min(8, Math.ceil((want - before) / r.result.count)));
        await ctx.quietly(`craft ${name}`, () => craftOnServer(ctx, r, k < 3 ? times : 1, table), 300);
        for (let t = 0; t < 10 && ctx.inv.count(name) <= before; t++) await ctx.tick();
        idle = ctx.inv.count(name) > before ? 0 : idle + 1;
      }
      if (ctx.inv.count(name) < want) ctx.journal.log("uncrafted", { name, have: ctx.inv.count(name), want, free: ctx.inv.freeSlots(), bag: ctx.inv.items.map((i) => `${i.name}*${i.count}`).join(" ") });
    } finally { if (table && !keepTable && !ctx.dead) { if (this.bench) this.bench.pos = table; else await this.takeBack(table); } }
    return ctx.inv.count(name) >= want;
  }
  /** Several crafts at one table: it is put down once and taken back at the end. */
  async atBench(fn) {
    if (this.bench) return fn();
    this.bench = { pos: null };
    try { return await fn(); } finally {
      const { pos } = this.bench;
      this.bench = null;
      if (pos && !this.ctx.dead) await this.takeBack(pos);
    }
  }

  /** Smelt n of `input`. Returns true when all of it came out. */
  async smelt(input, output, n, opt) {
    const { inv } = this.ctx;
    n = Math.min(n, inv.count(input));
    const before = inv.count(output);
    if (!n || !(await this.smeltAll([[input, n]], opt))) return false;
    return inv.count(output) >= before + n;
  }
  /**
   * Smelt several things side by side: jobs = [[name, count], ...]. Waiting is the most expensive part of the iron age,
   * a furnace is 8 cobblestone. The bot stands behind its own walls meanwhile.
   */
  smeltAll(jobs, opt) { return this.ctx.spend("smelt", () => this._smeltAll(jobs, opt)); }
  async _smeltAll(jobs, { fuel = ["coal", "charcoal"], furnaces = 3 } = {}) {
    const { ctx } = this;
    const fuelItem = ctx.inv.find(fuel);
    if (!fuelItem || !jobs.length) return false;
    const per = /coal$/.test(fuelItem.name) ? 8 : /planks|_log|_wood|_stem/.test(fuelItem.name) ? 1.5 : 0.5;
    // one furnace per kind, the spare ones go to the kind that would take the longest; loads of one kind are even
    const kinds = jobs.map(([name, n]) => ({ name, n, k: 1 })).sort((x, y) => y.n - x.n).slice(0, furnaces);
    for (let left = furnaces - kinds.length; left > 0; left--) {
      const big = kinds.reduce((x, y) => (y.n / y.k > x.n / x.k ? y : x));
      if (big.n / big.k < 3) break;
      big.k++;
    }
    const parts = kinds.flatMap(({ name, n, k }) => Array.from({ length: k }, (_, i) => ({ name, n: Math.min(64, Math.floor((n + i) / k)) }))).sort((x, y) => y.n - x.n);
    const load = [];
    try {
      for (const { name, n } of parts) {
        if (!ctx.inv.has(fuelItem.name)) break;
        const spot = await this.station("furnace", load.map((l) => l.spot));
        if (!spot) break;
        const loaded = await this.window(spot, async (win, w) => {
          this.moveIn(win, w, name, 0, n);
          if (!win.slots[1]) this.moveIn(win, w, fuelItem.name, 1, Math.ceil(n / per));
          await w.settle();
          return win.slots[0]?.count ?? 0;
        });
        load.push({ spot, loaded: loaded ?? 0 });
      }
      const most = Math.max(0, ...load.map((l) => l.loaded));
      if (!most) return false;
      await ctx.tick(most * 200 + 20);
      for (const { spot, loaded } of load) await this.window(spot, async (win, w) => {
        for (let t = 0; t < 600 && win.slots[0] && win.slots[2]?.count !== loaded; t += 20) { await ctx.tick(20); await w.settle(); }
        for (const s of [2, 0, 1]) if (win.slots[s]) w.shift(s);
        await w.settle();
      });
      return true;
    } finally { if (!ctx.dead) for (const { spot } of load) await this.takeBack(spot); }
  }

  /** Open the window of a block, run fn(win, clicks), close it. Returns null when it did not open. */
  async window(pos, fn) {
    const win = await openWindow(this.ctx, pos);
    if (!win) return null;
    const k = new Clicks(this.ctx, win);
    try { await k.settle(); return await fn(win, k); } finally { k.end(); if (!this.ctx.dead) { this.bot.closeWindow(win); await this.ctx.tick(2); } }
  }
  /** Clicks that move n items of a name from the bag into one slot. */
  moveIn(win, k, name, slot, n) {
    for (let s = win.inventoryStart; s < win.inventoryEnd && n > 0; s++) {
      const it = win.slots[s];
      if (it?.name !== name) continue;
      const take = Math.min(n, it.count);
      k.left(s);
      if (take === it.count) k.left(slot);
      else { for (let i = 0; i < take; i++) k.right(slot); k.left(s); }
      n -= take;
    }
    return n === 0;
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
