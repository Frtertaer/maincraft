import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked } from "../../planner/stage.js";
import { normalizeName } from "../../planner/snapshot.js";
const JUNK_RE = /^(granite|diorite|andesite|tuff|dirt|gravel|sand|clay_ball|cobbled_deepslate|raw_copper|wheat_seeds|rotten_flesh)$/;
const COBBLE_KEEP = 128, FLINT_KEEP = 2, TRIGGER_FREE = 2, TARGET_FREE = 6, COOLDOWN_MS = 30000, FULL_RETRY_MS = 5000;
const DIRS = [{ name: "N", dx: 0, dz: -1 }, { name: "E", dx: 1, dz: 0 }, { name: "S", dx: 0, dz: 1 }, { name: "W", dx: -1, dz: 0 }];
const FLUID_HOT_RE = /^(water|flowing_water|lava|flowing_lava|fire|soul_fire|magma_block|bubble_column)$/;
const AIR_RE = /^(air|cave_air|void_air)$/;
const FURNACE_RE = /^(furnace|blast_furnace|smoker)$/, IRON_ORE_RE = /^(iron_ore|deepslate_iron_ore)$/;
const COBBLE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
const TURBO_MIN_RAW = 6, TURBO_MIN_COBBLE = 24, TURBO_MAX_RAW = 24, FURNACE_COST = 8;
const IRON_RADIUS = 22, IRON_SCAN_CAP_MS = 45000, IRON_SAMPLE_MS = 800;
function items(bot) { try { return bot?.inventory?.items?.() || []; } catch { return []; } }
const slotCount = (bot, wantFree) => { const slots = bot?.inventory?.slots || []; let n = 0; for (let i = 9; i < 45; i += 1) if (wantFree ? !slots[i] : !!slots[i]) n += 1; return n; };
const freeSlots = (bot) => slotCount(bot, true);
const nowOf = (ctx) => { const n = Number(ctx?.now); return Number.isFinite(n) && n > 0 ? n : Date.now(); };
function memoryOf(ctx) {
  const s = ctx?.state && typeof ctx.state === "object" ? ctx.state : (ctx.state = {}), m = s.memory && typeof s.memory === "object" ? s.memory : (s.memory = {});
  return m.ironTunnel && typeof m.ironTunnel === "object" ? m.ironTunnel : (m.ironTunnel = {});
}
function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; } }
const nameOf = (block) => normalizeName(block?.name);
function posOf(bot) {
  const p = bot?.entity?.position, v = p && [Math.floor(Number(p.x)), Math.floor(Number(p.y)), Math.floor(Number(p.z))];
  return v?.every(Number.isFinite) ? { x: v[0], y: v[1], z: v[2] } : null;
}
const countName = (bot, re) => items(bot).reduce((s, it) => s + (re.test(normalizeName(it?.name)) ? Number(it.count) || 0 : 0), 0);
function runAction(bot, ctx, action) {
  const exec = ctx?.executeAction || executeAction;
  return controlled(ctx?.control, ctx?.token, async () => { try { return await exec(bot, action, ctx?.mcData); } catch (err) { return { ok: false, message: err?.message || String(err) }; } });
}
async function withoutDigging(bot, run) {
  const m = bot?.pathfinder?.movements, prev = m?.canDig; if (m) m.canDig = false;
  try { return await run(); } finally { if (m && prev !== undefined) m.canDig = prev; }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function junkDropPlan(bot) {
  const list = items(bot), free = freeSlots(bot), junkStacks = list.filter((it) => it?.name && JUNK_RE.test(normalizeName(it.name))).length;
  if (free > TRIGGER_FREE && !(free >= 7 && slotCount(bot, false) >= 26 && junkStacks >= 8)) return [];
  const plan = [], groups = new Map();
  for (const it of list) {
    const name = normalizeName(it?.name), count = Math.max(0, Number(it?.count) || 0);
    if (!count || !JUNK_RE.test(name)) continue;
    const entry = groups.get(name) || { type: "drop", item: name, count: 0, itemType: null, stacks: [], excessOnly: false };
    groups.set(name, entry); entry.count += count; entry.itemType = entry.itemType ?? it.type; entry.stacks.push(it);
  } plan.push(...groups.values());
  const excessEntry = (name, keep) => {
    const stacks = list.filter((it) => normalizeName(it?.name) === name && (Number(it?.count) || 0) > 0);
    const total = stacks.reduce((sum, it) => sum + (Number(it?.count) || 0), 0);
    return total - keep > 0 && stacks.length
      ? { type: "drop", item: name, count: total - keep, itemType: stacks[0]?.type, stacks, excessOnly: true } : null;
  };
  for (const e of [excessEntry("cobblestone", COBBLE_KEEP), excessEntry("flint", FLINT_KEEP)]) if (e) plan.push(e);
  if (plan.length && freeSlots(bot) < TARGET_FREE && !plan.some((e) => e.item === "cobblestone")) {
    const extra = excessEntry("cobblestone", COBBLE_KEEP - 64); if (extra) plan.push(extra);
  }
  return plan;
}
function dropCooldown(bot, memory, now) {
  const last = memory?.junkDrop; if (!last || !Number.isFinite(Number(last.at))) return false;
  const me = posOf(bot), moved = me ? Math.hypot(me.x - Number(last.x), me.y - Number(last.y), me.z - Number(last.z)) : 0; if (last.legacy !== false && moved >= 4) return false;
  const elapsed = now - Number(last.at);
  return freeSlots(bot) <= 0 ? elapsed < FULL_RETRY_MS : elapsed < COOLDOWN_MS;
}
export function junkDropDue(bot, ctx) { return junkDropPlan(bot).length > 0 && !dropCooldown(bot, memoryOf(ctx), nowOf(ctx)); }
function throwCellOpen(bot, me, dir) {
  const foot = blockAt(bot, me.x + dir.dx, me.y, me.z + dir.dz), head = blockAt(bot, me.x + dir.dx, me.y + 1, me.z + dir.dz);
  if (!foot || !head || FLUID_HOT_RE.test(nameOf(foot)) || FLUID_HOT_RE.test(nameOf(head))) return false;
  return AIR_RE.test(nameOf(foot)) && AIR_RE.test(nameOf(head));
}
function junkThrowVector(bot, memory, me) {
  let fwd = Number.isFinite(Number(memory?.dirIndex)) ? Math.abs(Math.floor(Number(memory.dirIndex))) % 4 : 0;
  const vel = bot?.entity?.velocity;
  if (vel && Math.hypot(Number(vel.x) || 0, Number(vel.z) || 0) > 0.05) {
    const match = DIRS.findIndex((d) => d.dx * Number(vel.x) + d.dz * Number(vel.z) > 0); if (match >= 0) fwd = match;
  } else if (Array.isArray(memory?.trail) && memory.trail.length >= 2) {
    const a = memory.trail.at(-1), b = memory.trail.at(-2), match = DIRS.findIndex((d) => d.dx === Math.sign(Number(a?.x) - Number(b?.x)) && d.dz === Math.sign(Number(a?.z) - Number(b?.z)));
    if (match >= 0) fwd = match;
  }
  const back = (fwd + 2) % 4;
  for (const index of [back, (fwd + 1) % 4, (fwd + 3) % 4, fwd]) if (throwCellOpen(bot, me, DIRS[index])) return { ...DIRS[index], index };
  return { ...DIRS[back], index: back };
}
async function aimJunkBackward(bot, ctx, memory, me) {
  const vec = junkThrowVector(bot, memory, me), yaw = Math.atan2(-vec.dx, -vec.dz), pitch = 0.15;
  await controlled(ctx?.control, ctx?.token, async () => {
    if (typeof bot.look === "function") return void (await bot.look(yaw, pitch, false));
    if (typeof bot.lookAt === "function") {
      const pos = bot.entity?.position, eye = Number(bot.entity?.eyeHeight) || 1.62;
      await bot.lookAt(new Vec3((Number(pos?.x) || me.x) + vec.dx * 3, (Number(pos?.y) || me.y) + eye + Math.tan(pitch) * 3, (Number(pos?.z) || me.z) + vec.dz * 3), false);
    }
  });
  return vec;
}
export async function tossJunkEntry(bot, ctx, entry) {
  const errors = [];
  if (!entry.excessOnly && typeof bot.tossStack === "function" && entry.stacks.length) {
    let tossed = 0;
    for (const stack of entry.stacks) {
      try { await controlled(ctx?.control, ctx?.token, async () => { await bot.tossStack(stack); }); tossed += Math.max(0, Number(stack?.count) || 0); } catch (err) { errors.push(err?.message || String(err)); }
    }
    if (tossed >= entry.count) return { ok: true };
  }
  if (typeof bot.toss === "function") {
    try { await controlled(ctx?.control, ctx?.token, async () => { await bot.toss(entry.itemType, null, entry.count); }); return { ok: true }; } catch (err) { errors.push(err?.message || String(err)); }
  }
  const fallback = await runAction(bot, ctx, { type: "drop", item: entry.item, count: entry.count });
  if (fallback?.ok) return { ok: true };
  errors.push(fallback?.message || "drop failed");
  return { ok: false, message: errors.filter(Boolean).join("; ") || "drop failed" };
}
async function stepAwayFromDrop(bot, ctx, thrown) {
  const me = posOf(bot); if (!me || !thrown) return false;
  const fx = -Number(thrown.dx || 0), fz = -Number(thrown.dz || 0);
  const foot = blockAt(bot, me.x + fx * 2, me.y, me.z + fz * 2), head = blockAt(bot, me.x + fx * 2, me.y + 1, me.z + fz * 2);
  if (!foot || !head || !AIR_RE.test(nameOf(foot)) || !AIR_RE.test(nameOf(head))) return false;
  const moved = await withoutDigging(bot, () => runAction(bot, ctx, { type: "goto", x: me.x + fx * 2.2, y: me.y, z: me.z + fz * 2.2, range: 0.6, timeoutMs: 2500 }));
  return !!moved?.ok;
}
async function dropJunkCore(bot, ctx, inline) {
  const plan = junkDropPlan(bot);
  if (!plan.length) return inline ? false : null;
  const memory = memoryOf(ctx), now = nowOf(ctx);
  if (dropCooldown(bot, memory, now)) return inline ? false : null;
  const me = posOf(bot), legacy = freeSlots(bot) > TRIGGER_FREE;
  if (!me) return inline ? false : blocked("junk drop failed: no position", { reason: "drop-junk-failed" });
  const thrown = await aimJunkBackward(bot, ctx, memory, me).catch((err) => ({ error: err?.message || String(err) }));
  if (thrown?.error) return inline ? false : blocked(`junk drop aim failed: ${thrown.error}`, { reason: "drop-junk-failed" });
  const dropped = [], failed = [];
  for (const entry of plan) {
    const result = await tossJunkEntry(bot, ctx, entry);
    if (result?.ok) dropped.push(`${entry.item}x${entry.count}`); else failed.push(`${entry.item}:${result?.message || "drop failed"}`);
  }
  if (!dropped.length) return inline ? false : blocked(`junk drop failed: ${failed.join("; ") || "no result"}`, { reason: "drop-junk-failed" });
  memory.junkDrop = { at: now, x: me.x, y: me.y, z: me.z, occupiedAfter: slotCount(bot, false), freeAfter: freeSlots(bot), legacy, dropped: plan.map((e) => e.item), pickupExcludedUntil: now + 15000 };
  memory.junkDrop.stepped = await stepAwayFromDrop(bot, ctx, thrown).catch(() => false);
  if (inline) { ctx.log?.(`[junk] inline drop groups=${dropped.length} toward=${thrown.name} free=${freeSlots(bot)} stepped=${memory.junkDrop.stepped}`); return true; }
  return acted(`dropped tunnel junk ${dropped.join("+")} toward ${thrown.name}${failed.length ? `; failed ${failed.join(";")}` : ""}`, { phase: "nether_prep", reason: "drop-junk" });
}
export async function dropJunkIfNeeded(bot, ctx) { return await dropJunkCore(bot, ctx, false); }
export async function dropJunkInline(bot, ctx) { return await dropJunkCore(bot, ctx, true); }
const isFurnace = (block) => FURNACE_RE.test(nameOf(block));
const overlapsBody = (bot, x, y, z) => { const p = bot?.entity?.position; return !!p && Number(p.x) + 0.3 > x && Number(p.x) - 0.3 < x + 1 && Number(p.y) + 1.8 > y && Number(p.y) < y + 1 && Number(p.z) + 0.3 > z && Number(p.z) - 0.3 < z + 1; };
function dryPlaceSpot(bot, x, y, z) {
  const target = blockAt(bot, x, y, z), above = blockAt(bot, x, y + 1, z), below = blockAt(bot, x, y - 1, z);
  if (!target || !above || !below || !AIR_RE.test(nameOf(target)) || !AIR_RE.test(nameOf(above))) return false;
  if (below.boundingBox !== "block" || FLUID_HOT_RE.test(nameOf(below))) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = blockAt(bot, x + dx, y, z + dz); if (!side || FLUID_HOT_RE.test(nameOf(side))) return false;
  }
  return !overlapsBody(bot, x, y, z);
}
function nearbyFurnaces(bot, base, radius = 4) {
  const out = [], seen = new Set();
  for (let dx = -radius; dx <= radius; dx += 1) for (let dz = -radius; dz <= radius; dz += 1) for (let dy = -1; dy <= 1; dy += 1) {
    const x = base.x + dx, y = base.y + dy, z = base.z + dz, key = `${x},${y},${z}`;
    if (seen.has(key) || !isFurnace(blockAt(bot, x, y, z))) continue;
    seen.add(key); out.push({ x, y, z });
  }
  return out;
}
function placementSpots(bot, base, wanted, taken) {
  const spots = [], used = new Set([...taken.map((f) => `${f.x},${f.y},${f.z}`), `${base.x},${base.y},${base.z}`]);
  for (let r = 1; r <= 3 && spots.length < wanted; r += 1) {
    const ring = [];
    for (let dx = -r; dx <= r; dx += 1) for (let dz = -r; dz <= r; dz += 1) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) === r) for (const dy of [0, -1, 1]) ring.push({ x: base.x + dx, y: base.y + dy, z: base.z + dz });
    }
    ring.sort((a, b) => Math.hypot(a.x - base.x, a.z - base.z) + Math.abs(a.y - base.y) * 0.5 - Math.hypot(b.x - base.x, b.z - base.z) - Math.abs(b.y - base.y) * 0.5);
    for (const cell of ring) {
      if (spots.length >= wanted) break;
      const key = `${cell.x},${cell.y},${cell.z}`;
      if (!used.has(key) && dryPlaceSpot(bot, cell.x, cell.y, cell.z)) { used.add(key); spots.push(cell); }
    }
  }
  return spots;
}
export function turboSmeltTarget(bot, rawAvailable, rawNeeded) {
  const want = Math.min(Number(rawAvailable) || 0, Number(rawNeeded) || 0, TURBO_MAX_RAW);
  return want >= TURBO_MIN_RAW && countName(bot, COBBLE_RE) >= TURBO_MIN_COBBLE ? want : 0;
}
const splitBatches = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0)).filter((p) => p > 0);
const fuelNeedFor = (batch, cap) => Math.max(1, Math.ceil(batch / Math.max(Number(cap) || 1, 0.25) - 1e-9));
function planSmeltBatches(rawCount, furnaces, fuel) {
  const cap = Number(fuel?.cap) || 1, stock = Math.max(0, Number(fuel?.count) || 0);
  for (let n = Math.min(3, furnaces); n >= 1; n -= 1) for (let total = rawCount; total >= 1; total -= 1) {
    const parts = splitBatches(total, n);
    if (parts.length < n) continue;
    const fuelNeeds = parts.map((part) => fuelNeedFor(part, cap)), need = fuelNeeds.reduce((a, b) => a + b, 0);
    if (need <= stock) return { parts, fuelNeeds, total, need };
  }
  return null;
}
async function withFurnaceWindow(bot, ctx, pos, fn) {
  const block = blockAt(bot, pos.x, pos.y, pos.z);
  if (!block) return { err: `furnace missing at ${pos.x},${pos.y},${pos.z}` };
  let win = null;
  try { await controlled(ctx?.control, ctx?.token, async () => { win = await bot.openFurnace(block); await fn(win); }); return {}; }
  catch (err) { return { err: err?.message || String(err) }; }
  finally { if (win) { try { bot.closeWindow(win); } catch { /* ignore */ } } }
}
async function smeltViaRealFurnaces(bot, ctx, { input, fuel, plan, furnaces }) {
  const inp = items(bot).find((it) => normalizeName(it?.name) === input), fl = items(bot).find((it) => normalizeName(it?.name) === fuel.name);
  if (!inp || !fl) return [{ ok: false, message: "missing input/fuel stack" }];
  const live = [];
  for (let i = 0; i < furnaces.length; i += 1) {
    const res = await withFurnaceWindow(bot, ctx, furnaces[i], async (win) => {
      await win.putFuel(fl.type, fl.metadata, plan.fuelNeeds[i]); await win.putInput(inp.type, inp.metadata, plan.parts[i]);
    });
    if (res.err) return [{ ok: false, message: res.err }];
    live.push({ f: furnaces[i], i, taken: 0, done: false });
  }
  const deadline = Date.now() + Math.max(...plan.parts) * 11000 + 15000;
  while (Date.now() < deadline && live.some((e) => !e.done)) {
    await sleep(800);
    for (const e of live) {
      if (e.done) continue;
      await withFurnaceWindow(bot, ctx, e.f, async (win) => {
        const out = win.outputItem?.();
        if (out && normalizeName(out.name) === "iron_ingot") {
          const taken = await win.takeOutput();
          e.taken += Math.max(1, Number(taken?.count) || Number(out.count) || 1);
        }
      });
      if (e.taken >= plan.parts[e.i]) e.done = true;
    }
  }
  const missing = live.some((e) => e.taken < plan.parts[e.i]);
  return [{ ok: !missing, message: missing ? "parallel smelt timed out" : `smelted ${input} -> iron_ingot x${plan.total}` }];
}
async function smeltViaActions(bot, ctx, { input, fuel, plan, furnaces }) {
  return await Promise.all(plan.parts.map((count, i) => {
    const action = { type: "smelt", input, output: "iron_ingot", fuel: fuel.name, count, timeoutMs: count * 11000 + 15000 };
    const f = furnaces[i];
    if (f) Object.assign(action, { x: f.x, y: f.y, z: f.z });
    return runAction(bot, ctx, action);
  }));
}
async function digFurnaces(bot, ctx, positions) {
  let dug = 0;
  for (const pos of positions) {
    const block = blockAt(bot, pos.x, pos.y, pos.z);
    if (!block || !isFurnace(block)) { dug += 1; continue; }
    if ((await runAction(bot, ctx, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 9000 }))?.ok) dug += 1;
  }
  return dug;
}
export async function smeltIronTurbo(bot, ctx, opts = {}) {
  const input = opts.input || "raw_iron", fuel = opts.fuel, base = opts.baseFurnace?.position || opts.baseFurnace;
  const rawCount = Math.min(Number(opts.rawCount) || 0, TURBO_MAX_RAW);
  if (input !== "raw_iron" || !fuel || !base || rawCount < TURBO_MIN_RAW || countName(bot, COBBLE_RE) < TURBO_MIN_COBBLE) return { handled: false };
  const desired = rawCount >= 12 ? 3 : 2;
  const around = { x: Math.floor(Number(base.x)), y: Math.floor(Number(base.y)), z: Math.floor(Number(base.z)) };
  let furnaces = nearbyFurnaces(bot, around, 4).filter((f) => Math.hypot(f.x - around.x, f.z - around.z) <= 3.5 && Math.abs(f.y - around.y) <= 1);
  if (!furnaces.some((f) => f.x === around.x && f.y === around.y && f.z === around.z)) furnaces.unshift({ ...around });
  const needMore = Math.max(0, desired - furnaces.length);
  const spots = needMore > 0 ? placementSpots(bot, around, needMore, furnaces) : [];
  const extra = Math.min(needMore, spots.length), placed = [], carried = countName(bot, FURNACE_RE), cobble = countName(bot, COBBLE_RE);
  const toCraft = Math.max(0, extra - Math.min(extra, carried));
  if ((needMore > 0 && extra < 1) || toCraft * FURNACE_COST > cobble) return { handled: false, message: "tight site fallback" };
  try {
    if (toCraft > 0 && typeof opts.craftFurnace === "function") {
      const before = countName(bot, FURNACE_RE); await opts.craftFurnace(toCraft);
      if (countName(bot, FURNACE_RE) - before < toCraft) return { handled: false, message: "furnace craft shortfall" };
    }
    for (let i = 0; i < extra && furnaces.length < desired; i += 1) {
      if (countName(bot, FURNACE_RE) <= 0) break;
      const spot = spots[i];
      if (overlapsBody(bot, spot.x, spot.y, spot.z)) continue;
      const ok = await runAction(bot, ctx, { type: "place", item: "furnace", x: spot.x, y: spot.y, z: spot.z, face: "top" });
      const confirmed = ok?.ok ? blockAt(bot, spot.x, spot.y, spot.z) : null;
      if (!confirmed || !isFurnace(confirmed)) break;
      furnaces.push({ ...spot }); placed.push({ ...spot });
    }
    if (furnaces.length < 2) { await digFurnaces(bot, ctx, placed); return { handled: false, message: "fewer than two furnaces" }; }
    const plan = planSmeltBatches(rawCount, furnaces.length, fuel);
    if (!plan) { await digFurnaces(bot, ctx, placed); return { handled: false, message: "fuel cannot split" }; }
    const active = furnaces.slice(0, plan.parts.length);
    const results = typeof bot.openFurnace === "function"
      ? await smeltViaRealFurnaces(bot, ctx, { input, fuel, plan, furnaces: active })
      : await smeltViaActions(bot, ctx, { input, fuel, plan, furnaces: active });
    const ok = Array.isArray(results) && results.length > 0 && results.every((r) => r?.ok);
    const reclaim = [...placed];
    if (opts.reclaimBase) reclaim.unshift({ ...around });
    const dug = await digFurnaces(bot, ctx, reclaim);
    ctx.log?.(`[smelt] parallel furnaces=${active.length} batches=${plan.parts.join("+")} fuel=${fuel.name}x${plan.need} ok=${ok}`);
    return {
      handled: true, ok, total: plan.total, parts: plan.parts, furnaces: active, fuel: fuel.name, fuelUsed: plan.need,
      reclaimed: dug >= reclaim.length, placed,
      message: ok ? `smelted ${input} -> iron_ingot x${plan.total} on ${active.length} furnaces (${plan.parts.join("+")})`
        : `parallel iron smelt failed: ${results?.find((r) => !r?.ok)?.message || "no result"}`,
    };
  } catch (err) {
    if (placed.length) await digFurnaces(bot, ctx, placed).catch(() => {});
    return { handled: false, message: err?.message || String(err) };
  }
}
function dryStandNear(bot, x, y, z) {
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) {
    const cx = x + dx, cy = y + dy, cz = z + dz;
    const foot = blockAt(bot, cx, cy, cz), head = blockAt(bot, cx, cy + 1, cz), floor = blockAt(bot, cx, cy - 1, cz);
    if (!foot || !head || !floor || !AIR_RE.test(nameOf(foot)) || !AIR_RE.test(nameOf(head))) continue;
    if (floor.boundingBox !== "block" || FLUID_HOT_RE.test(nameOf(floor))) continue;
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].every(([sx, sz]) => { const side = blockAt(bot, cx + sx, cy, cz + sz); return side && !FLUID_HOT_RE.test(nameOf(side)); })) return true;
  }
  return false;
}
function openDryIron(bot, block) {
  const p = block?.position;
  if (!p || !IRON_ORE_RE.test(nameOf(block))) return false;
  let airFaces = 0;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    const neighbor = blockAt(bot, p.x + dx, p.y + dy, p.z + dz);
    if (!neighbor || FLUID_HOT_RE.test(nameOf(neighbor))) return false;
    if (AIR_RE.test(nameOf(neighbor))) airFaces += 1;
  }
  return airFaces >= 1 && dryStandNear(bot, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
}
export function findOpenSurfaceIron(bot, ctx, opts = {}) {
  const me = bot?.entity?.position; if (!me) return null;
  const memory = memoryOf(ctx), now = nowOf(ctx);
  const scan = memory.openIronScan && typeof memory.openIronScan === "object" ? memory.openIronScan : (memory.openIronScan = { spentMs: 0, lastAt: 0 });
  if (scan.spentMs >= IRON_SCAN_CAP_MS || now - Number(scan.lastAt || 0) < 1000) return null; scan.lastAt = now;
  const started = performance.now(), radius = Math.min(IRON_RADIUS, Number(opts.maxDistance) || IRON_RADIUS), deadline = started + IRON_SAMPLE_MS;
  let best = null;
  if (typeof bot?.findBlocks === "function") {
    let hits = [];
    try { hits = bot.findBlocks({ matching: (b) => IRON_ORE_RE.test(nameOf(b)), maxDistance: radius, count: 32 }) || []; } catch { hits = []; }
    for (const hit of hits) {
      const p = hit?.position || hit, block = p ? blockAt(bot, p.x, p.y, p.z) || hit : null;
      if (!block || !openDryIron(bot, block)) continue;
      const d = Math.hypot(Number(p.x) - Number(me.x), Number(p.z) - Number(me.z));
      if (!best || d < best.d) best = { d, block };
    }
  } else {
    const ox = Math.floor(me.x), oy = Math.floor(me.y), oz = Math.floor(me.z);
    outer: for (let dx = -radius; dx <= radius; dx += 1) for (let dz = -radius; dz <= radius; dz += 1) {
      if (Math.hypot(dx, dz) > radius) continue;
      for (let dy = 8; dy >= -12; dy -= 1) {
        if (performance.now() > deadline) break outer;
        const block = blockAt(bot, ox + dx, oy + dy, oz + dz);
        if (!block || !openDryIron(bot, block)) continue;
        const d = Math.hypot(dx, dy, dz); if (!best || d < best.d) best = { d, block }; break;
      }
    }
  }
  memory.openIronScan.spentMs += Math.max(0, performance.now() - started); return best?.block || null;
}
