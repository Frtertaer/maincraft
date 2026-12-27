// m2b20 independent adversarial QA for commit 404ec35 (multi-point verified pour face aim + safe pour-stance pool).
// Strictly additive: real engine source, synthetic prismarine world (1.21.1), no src edits, no real timers.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isLavaSource } from "../src/actions.js";
import { createMoldState, executeLavaMoldStep, moldGeometry, moldCellAt, safeSurfaceScoutCell, MOLD_REACH, MOLD_INTERIOR_UV, MOLD_RING_UV } from "../src/stages/overworld/lava-mold.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = fs.readFileSync(new URL("../src/stages/overworld/lava-mold.js", import.meta.url), "utf8");
const I = new Function("Vec3", "liveExecuteAction", "isLavaSource", SRC.replace(/^import .*$/gm, "").replace(/\bexport\s+/g, "") +
  `\nreturn { moldFacePoints, moldAimBackFace, moldVerifyStanceFace, moldPickStance, moldBanPour, moldPourBanned, moldPourBanKey, moldRotateBlockedFace, moldPourLava, moldCoolAndScoop, moldStanceCandidates, moldLocalFootingSafe, moldLavaEdgeUnsafe, moldProtectedAuxCell, moldWorkStandBanned, moldBanWorkStand, moldStandKey, moldWorldRaycast, moldOwnerCell, moldCenter, moldFrameUV, moldStopLavaGoal, MOLD_EYE_HEIGHT, POUR_SET, INTERIOR_SET, WATER_CHANNEL };`
)(Vec3, async () => ({ ok: false }), isLavaSource);
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const tel = { placements: [], fluidVisits: 0, ironWear: 0, digs: [], maxGotos: 0 };

function makeWorld() {
  const aw = new World(null, null);
  for (let cx = -1; cx <= 1; cx += 1) for (let cz = -1; cz <= 1; cz += 1) aw.setLoadedColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  return aw.sync;
}
function setB(w, x, y, z, v) { w.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), v == null ? 0 : typeof v === "number" ? v : ST(v)); }
function cellAt(w, geom, u, v, ww, val) { const c = moldCellAt(geom, u, v, ww); setB(w, c.x, c.y, c.z, val); return c; }
function bname(bot, x, y, z) { return bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))?.name || "air"; }
function notePos(bot, p) { if (/water|lava/.test(["0", "1", "-1"].map((d) => bname(bot, p.x, Math.floor(p.y) + Number(d), p.z)).join(" "))) tel.fluidVisits += 1; }
function makeBot(world, pos, { kit = {}, health = 20, inLava = false } = {}) {
  const counts = new Map(Object.entries({ lava_bucket: 1, water_bucket: 1, bucket: 1, cobblestone: 64, stone_pickaxe: 1, ...kit }));
  const controls = { forward: false, jump: false, sprint: false };
  const ev = { goals: [], gotos: [], equips: [], digs: [], placements: [], activates: 0, sleeps: 0, controls };
  const bot = {
    entity: { position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 3, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true, isInLava: inLava },
    world, registry, health, food: 20, oxygenLevel: 20, held: null, controls,
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000, age: 1 }, entities: {}, players: {},
    pathfinder: { goal: null, calls: ev.goals, setGoal(g) { ev.goals.push(g); this.goal = g; } },
    blockAt: (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
    setControlState(k, v) { controls[k] = !!v; }, clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; },
    lookAt: async (pt) => { bot._lookAt = pt; },
    equip: async (it) => { const nm = it?.name || it; ev.equips.push(nm); if (nm === "iron_pickaxe") tel.ironWear += 1; bot.held = nm; return true; },
    dig: async (b) => { ev.digs.push(b?.name || null); tel.digs.push(b?.name || null); if (bot.held === "iron_pickaxe") tel.ironWear += 1; return true; },
    placeBlock: async (ref, fv) => { const t = ref.position.plus(fv); ev.placements.push({ x: t.x, y: t.y, z: t.z, held: bot.held }); tel.placements.push({ x: t.x, y: t.y, z: t.z }); setB(world, t.x, t.y, t.z, bot.held || "cobblestone"); counts.set(bot.held, (counts.get(bot.held) || 0) - 1); if ((counts.get(bot.held) || 0) <= 0) bot.held = null; return true; },
    activateItem: async () => { ev.activates += 1; },
    inventory: { items() { return [...counts.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, type: registry.itemsByName[name]?.id ?? 0, slot: 40, metadata: 0, nbt: null, durabilityUsed: 0 })); } },
  };
  Object.defineProperty(bot, "heldItem", { get() { return bot.held && (counts.get(bot.held) || 0) > 0 ? { name: bot.held, count: counts.get(bot.held), type: registry.itemsByName[bot.held]?.id ?? 0, slot: 40 } : null; } });
  bot.__ev = ev;
  return { bot, ev, controls };
}
function makeCtx(bot, state = {}, { action = null, teleport = true, max = 2 } = {}) {
  const ev = bot.__ev, budget = { count: 0, max };
  const ctx = {
    state, log: () => {}, gotoBudget: budget,
    moldSleep: async () => { ev.sleeps += 1; if (teleport && bot.controls.forward && bot._lookAt) { bot.entity.position.set(bot._lookAt.x, bot.entity.position.y, bot._lookAt.z); notePos(bot, bot.entity.position); } },
    executeAction: async (b, a) => { ev.gotos.push({ x: a.x, y: a.y, z: a.z }); if (action) return action(b, a); if (teleport) { b.entity.position.set(a.x, a.y, a.z); notePos(b, b.entity.position); } return { ok: true }; },
  };
  bot.__ctx = ctx;
  return ctx;
}
function budgetCk(ctx, label) { assert.ok(ctx.gotoBudget.count <= 2, `${label}: gotoBudget ${ctx.gotoBudget.count} <= 2`); tel.maxGotos = Math.max(tel.maxGotos, ctx.gotoBudget.count); }
const GZ = { ox: 0, oy: 64, oz: 0, axis: "z", front: 1 };
const moldAtZ = () => ({ ...moldGeometry(GZ), pool: { key: "qa", sources: [] }, steps: [], pourBans: {}, sub: 0, wet: 0, pit: 0, scooped: [], placed: [], fireTries: 0, lit: false });
const stanceAt = (x, y, z, kind = "wallstair") => ({ cell: { x, y, z }, x: x + 0.5, y, z: z + 0.5, eye: new Vec3(x + 0.5, y + I.MOLD_EYE_HEIGHT, z + 0.5), kind });
const samePt = (a, b) => !!a && !!b && Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9 && Math.abs(a.z - b.z) < 1e-9;
const ptOut = (p) => p && [p.x, p.y, p.z];
async function rayHit(bot, eye, point, extra = 0.5) {
  const d = point.clone().subtract(eye), len = d.norm();
  const hit = await I.moldWorldRaycast(bot, eye, d.scale(1 / len), len + extra);
  return hit ? { hit, pos: I.moldOwnerCell(hit), face: Number(hit.face) } : null;
}
function assertNoInteriorPour(bot) {
  for (const [u, vv] of MOLD_INTERIOR_UV) {
    const c = moldCellAt(GZ, u, vv, 0);
    assert.equal(/lava|water|obsidian/.test(bname(bot, c.x, c.y, c.z)), false, "0 pours into INTERIOR_SET");
  }
}

describe("m2b20-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] multi-point face aim (#19U), partial/full occlusion, wrong normal and >4.2m rejection", async () => {
  const info = I.moldFacePoints(GZ, 1, 0);
  assert.deepEqual(info.back, { x: -1, y: 64, z: 1 });
  assert.equal(info.points.length, 5, "five face points");
  assert.ok(samePt(info.point, { x: 0, y: 64.5, z: 1.5 }), "face point on back-cell face plane");
  for (const p of info.points) {
    assert.equal(p.x, 0, "point sits on the shared face plane");
    assert.ok(p.y > 64 && p.y < 65 && p.z > 1 && p.z < 2, "point strictly inside back-cell face");
    assert.ok(Math.abs(Math.abs(p.y - 64.5) - 0.2) < 1e-9 || Math.abs(p.y - 64.5) < 1e-9, "y offset 0.3/0.5/0.7");
    assert.ok(Math.abs(Math.abs(p.z - 1.5) - 0.2) < 1e-9 || Math.abs(p.z - 1.5) < 1e-9, "z offset 0.3/0.5/0.7");
  }
  for (const p of I.moldFacePoints({ ox: 0, oy: 64, oz: 0, axis: "x", front: 1 }, 1, 0).points) assert.ok(p.z === 0 && p.x > 1 && p.x < 2 && p.y > 64 && p.y < 65, "axis=x face points strictly inside face");
  { // 1A: exact #19U geometry: elevated stance dy=+2 (w=2,u=1), center 0.5 ray misses into v+1 block.
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone"); cellAt(w, GZ, 1, 1, -1, "stone");
    const { bot, ev } = makeBot(w, [2.5, 66, 1.5]), mold = moldAtZ(), st = stanceAt(2, 66, 1), center = I.moldCenter(info.back);
    assert.ok(Math.abs(st.eye.y - (64 + 2 + 1.62)) < 1e-9, "elevated dy=+2 eye height");
    const hc = await rayHit(bot, st.eye, center, 1.5);
    assert.ok(hc && hc.hit.name === "stone" && hc.pos.x === -1 && hc.pos.y === 65, "center 0.5 ray hits upper cell v+1");
    const ver = await I.moldVerifyStanceFace(bot, mold, st, 1, 0);
    assert.equal(ver.ok, true, `verify ok: ${ver.why}`);
    assert.ok(info.points.some((p) => samePt(p, ver.point)), "verified point is one of the five inner points");
    assert.ok(samePt(ver.point, { x: 0, y: 64.5, z: 1.5 }), "verify chooses the reachable face center");
    assert.ok(ver.distance <= MOLD_REACH + 0.001 && ver.distance > 0.01, "verified distance inside 4.2m");
    assert.ok(!samePt(ver.point, center), "verified point is not the block center 0.5 behind the face");
    const aim = await I.moldAimBackFace(bot, mold, 1, 0, { reach: MOLD_REACH, point: ver.point });
    assert.equal(aim.ok, true, `aim ok: ${aim.why}`);
    assert.ok(samePt(aim.aimPoint, ver.point), "actual aim point is verified.point");
    assert.ok(samePt(bot._lookAt, ver.point), "actual lookAt targets verified.point");
    assert.ok(!samePt(bot._lookAt, center), "lookAt does not target the old block center");
    assert.ok(aim.distance <= MOLD_REACH + 0.001 && aim.distance > 0.01, "aim distance inside 4.2m");
    assert.deepEqual(I.moldOwnerCell(aim.hit), info.back, "aim ray hits the target back cell");
    assert.equal(Number(aim.hit.face), 5, "aim ray hits the expected EAST face");
    for (const p of info.points) assert.ok(p.distanceTo(st.eye) <= MOLD_REACH + 0.001, "all 5 points within 4.2m");
    assert.equal(ev.activates, 0);
  }
  { // 1B-1: partial occlusion of the face center still selects an open inner inset.
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone"); setB(w, 0, 65, 1, "stone"); setB(w, 1, 64, -1, "stone");
    const { bot } = makeBot(w, [1.5, 65, -0.5]), mold = moldAtZ(), st = stanceAt(1, 65, -1, "wallcorridor"), center = info.points[0];
    assert.equal(I.moldLocalFootingSafe(bot, st.cell), true, "partial-occlusion stance footing dry");
    const hc = await rayHit(bot, st.eye, center);
    assert.ok(hc && hc.pos.x === 0 && hc.pos.y === 65, "center ray blocked by front obstacle");
    const ver = await I.moldVerifyStanceFace(bot, mold, st, 1, 0);
    assert.equal(ver.ok, true, `partial occlusion verify uses inset: ${ver.why}`);
    assert.ok(!samePt(ver.point, center), "center blocked so an inset point is chosen");
    assert.ok(info.points.slice(1).some((p) => samePt(p, ver.point)), "chosen point is one of 0.3/0.7 insets");
    const aim = await I.moldAimBackFace(bot, mold, 1, 0, { reach: MOLD_REACH, point: ver.point });
    assert.equal(aim.ok, true, `partial occlusion aim uses inset: ${aim.why}`);
    assert.ok(samePt(aim.aimPoint, ver.point) && samePt(bot._lookAt, ver.point), "lookAt targets the open inset");
    assert.deepEqual(I.moldOwnerCell(aim.hit), info.back, "inset ray hits target back cell");
    assert.equal(Number(aim.hit.face), 5, "inset ray hits EAST face");
  }
  for (const obs of ["stone", "obsidian"]) { // 1B-2: full occlusion rejects verify+aim; no activation.
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone"); cellAt(w, GZ, 1, 1, -1, "stone"); cellAt(w, GZ, 1, 0, 0, obs);
    const { bot, ev } = makeBot(w, [2.5, 66, 1.5]), mold = moldAtZ(), st = stanceAt(2, 66, 1);
    const ver = await I.moldVerifyStanceFace(bot, mold, st, 1, 0), aim = await I.moldAimBackFace(bot, mold, 1, 0, { reach: MOLD_REACH });
    assert.equal(ver.ok, false, `${obs} full occlusion verify rejects`);
    assert.equal(aim.ok, false, `${obs} full occlusion aim rejects`);
    assert.equal(ev.activates, 0, `${obs}: no activation`);
    assertNoInteriorPour(bot);
  }
  for (const [label, id, kind] of [["lava", ST("lava"), "source"], ["flowing_lava", ST("lava") + 1, "flow"]]) { // lava in pour cell never fires.
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone"); cellAt(w, GZ, 1, 0, 0, id);
    const { bot, ev } = makeBot(w, [2.5, 64, 1.5]), ctx = makeCtx(bot, {}), mold = moldAtZ();
    const r = await I.moldPourLava(bot, ctx, mold, { u: 1, v: 0, cool: { u: 1, v: 1 } }, { sleep: async () => {}, bucketSettleMs: 0 }, { moved: false });
    assert.equal(ev.activates, 0, `${label} in front: no activation`);
    if (kind === "source") { assert.equal(r.ok, true); assert.equal(r.done, false); assert.equal(mold.sub, 1); }
    else { assert.equal(r.ok, false); assert.match(String(r.fail || ""), /holds/); }
    assertNoInteriorPour(bot); budgetCk(ctx, `QA1 ${label}`);
  }
  { // wrong normal: ray hits the right back cell through the wrong face
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone");
    const { bot } = makeBot(w, [-2.5, 66, 1.5]), mold = moldAtZ(), st = stanceAt(-3, 66, 1), rh = await rayHit(bot, stanceAt(-3, 66, 1).eye, info.points[0]);
    assert.ok(rh && rh.pos.x === info.back.x && rh.pos.y === info.back.y && rh.pos.z === info.back.z, "behind ray hits the same back cell");
    assert.notEqual(rh.face, 5, "behind ray enters the wrong face");
    assert.equal((await I.moldVerifyStanceFace(bot, mold, st, 1, 0)).ok, false, "wrong face verify rejects");
    assert.equal((await I.moldAimBackFace(bot, mold, 1, 0, { reach: MOLD_REACH })).ok, false, "wrong face aim rejects");
  }
  { // > 4.2m reach rejects both verify and aim
    const w = makeWorld(); cellAt(w, GZ, 1, 0, -1, "stone");
    const { bot } = makeBot(w, [8.5, 64, 1.5]), mold = moldAtZ(), st = stanceAt(8, 64, 1);
    const ver = await I.moldVerifyStanceFace(bot, mold, st, 1, 0), aim = await I.moldAimBackFace(bot, mold, 1, 0, { reach: MOLD_REACH });
    assert.equal(ver.ok, false); assert.match(String(ver.why), /reach/);
    assert.equal(aim.ok, false); assert.match(String(aim.why), /out of reach/);
  }
});

test("[QA-2] expanded pour stance pool 10/10 coverage, hostile filters and cooling-face scoring", async () => {
  const mold = moldAtZ(), botAt = (w, p) => makeBot(w, p).bot;
  { // 2A: ban all six base stair/ground stances; every ring cell (including 0,1 and v=4) gets a verified dry expanded stance.
    const w = makeWorld();
    for (let x = -3; x <= 6; x += 1) for (let z = -3; z <= 8; z += 1) setB(w, x, 63, z, "stone");
    for (let u = -2; u <= 5; u += 1) for (let v = 0; v <= 4; v += 1) cellAt(w, GZ, u, v, -1, "stone");
    const bot = botAt(w, [2.5, 64, 1.5]), state = {}, base = I.moldStanceCandidates(mold, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground");
    assert.equal(base.length, 6, "six base stair/ground stances");
    for (const s of base) I.moldBanWorkStand(state, s, 600000);
    state._lavaScoopBan[`workblock:${I.moldStandKey(base[0])}`] = Date.now() + 600000;
    for (const s of base) assert.equal(I.moldWorkStandBanned(state, s), true, "base stance banned via workstand/workblock");
    for (const [u, v] of MOLD_RING_UV) {
      const key = `${u},${v}`, pick = I.moldPickStance(bot, mold, u, v, { planned: false, lineOfSight: true, state, pour: true, cool: null });
      assert.ok(pick, `ring ${key}: expanded dry stance exists after base ban`);
      assert.ok(/^wall(stair|corridor|terrace)$/.test(pick.kind), `ring ${key}: expanded kind ${pick.kind}`);
      const uv = I.moldFrameUV(GZ, pick.cell), ring = moldCellAt(GZ, u, v, 0);
      assert.ok(uv && uv.w >= 1 && uv.w <= 3 && uv.u >= -2 && uv.u <= 5 && uv.v >= -1 && uv.v <= 4, `ring ${key}: pool bounds w=1..3 u=-2..5 feetV=-1..4`);
      assert.equal(I.moldLocalFootingSafe(bot, pick.cell), true, `ring ${key}: dry footing`);
      assert.equal(I.moldLavaEdgeUnsafe(bot, pick.cell.x, pick.cell.y, pick.cell.z), false, `ring ${key}: not lava edge`);
      assert.equal(I.moldProtectedAuxCell(GZ, pick.cell), false, `ring ${key}: not protected aux`);
      assert.ok(Math.max(Math.abs(pick.cell.x - ring.x), Math.abs(pick.cell.y - ring.y), Math.abs(pick.cell.z - ring.z)) > 1, `ring ${key}: Chebyshev > 1 from ring`);
      assert.equal(I.moldWorkStandBanned(state, pick), false, `ring ${key}: not banned`);
      assert.ok(pick.distance > 0.01 && pick.distance <= MOLD_REACH + 0.001, `ring ${key}: reach <= 4.2m`);
      const ver = await I.moldVerifyStanceFace(bot, mold, pick, u, v);
      assert.equal(ver.ok, true, `ring ${key}: verified face point ${ver.why}`);
      bot.entity.position.set(pick.x, pick.y, pick.z);
      const aim = await I.moldAimBackFace(bot, mold, u, v, { reach: MOLD_REACH, point: ver.point });
      assert.equal(aim.ok, true, `ring ${key}: aim ok ${aim.why}`);
      assert.ok(samePt(aim.aimPoint, ver.point) && samePt(bot._lookAt, ver.point), `ring ${key}: lookAt verified.point`);
    }
  }
  { // 2B: Chebyshev <= 1 rejected; only Chebyshev 2 cell picked.
    const w = makeWorld(); setB(w, 1, 63, 1, "stone"); // cell (1,64,1) is w=1 ring(1,0) Chebyshev 1
    assert.equal(I.moldLocalFootingSafe(botAt(w, [2.5, 64, 1.5]), { x: 1, y: 64, z: 1 }), true);
    assert.equal(I.moldPickStance(botAt(w, [2.5, 64, 1.5]), mold, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true }), null, "Chebyshev 1 cell rejected");
    setB(w, 2, 63, 1, "stone"); // cell (2,64,1) Chebyshev 2
    const p = I.moldPickStance(botAt(w, [2.5, 64, 1.5]), mold, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true });
    assert.ok(p && p.cell.x === 2 && p.cell.y === 64 && p.cell.z === 1, "only the Chebyshev 2 cell is picked");
  }
  for (const [label, hazard] of [["lava dy=0", (w) => setB(w, 2, 64, 2, "lava")], ["flowing_lava dy=+1", (w) => setB(w, 2, 65, 2, ST("lava") + 1)], ["cliff over lava", (w) => setB(w, 3, 62, 1, "lava")]]) {
    const w = makeWorld(); setB(w, 2, 63, 1, "stone"); hazard(w);
    const bot = botAt(w, [2.5, 64, 1.5]);
    assert.equal(I.moldLavaEdgeUnsafe(bot, 2, 64, 1), true, `${label}: hazard flagged`);
    assert.equal(I.moldPickStance(bot, mold, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true }), null, `${label}: candidate rejected`);
  }
  for (const mode of ["floor", "feet"]) {
    const w = makeWorld();
    if (mode === "floor") setB(w, 2, 63, 1, "water"); else { setB(w, 2, 63, 1, "stone"); setB(w, 2, 64, 1, "water"); }
    const bot = botAt(w, [2.5, 64, 1.5]);
    assert.equal(I.moldLocalFootingSafe(bot, { x: 2, y: 64, z: 1 }), false, `water under ${mode} rejected`);
    assert.equal(I.moldPickStance(bot, mold, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true }), null, `water under ${mode}: no stance`);
  }
  { // protected w=0 aux cell never a pour stance + set invariants
    const w = makeWorld(); setB(w, 0, 63, 1, "stone"); // standable w=0 protected frame cell (0,64,1)
    const bot = botAt(w, [2.5, 64, 1.5]);
    assert.equal(I.moldProtectedAuxCell(GZ, { x: 0, y: 64, z: 1 }), true);
    assert.equal(I.moldPickStance(bot, mold, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true }), null, "protected w=0 aux cell never a pour stance");
    assert.equal(I.WATER_CHANNEL.size, 16); assert.equal(I.POUR_SET.size, 10); assert.equal(I.INTERIOR_SET.size, 6);
    for (const [u, v] of [...MOLD_RING_UV, ...MOLD_INTERIOR_UV]) {
      const key = `${u},${v}`, inRing = MOLD_RING_UV.some(([ru, rv]) => ru === u && rv === v);
      assert.equal(I.POUR_SET.has(key), inRing); assert.equal(I.INTERIOR_SET.has(key), !inRing); assert.equal(I.WATER_CHANNEL.has(key), true);
      assert.equal(I.moldProtectedAuxCell(GZ, moldCellAt(GZ, u, v, 0)), true, `w=0 uv ${key} protected`);
      assert.equal(I.moldProtectedAuxCell(GZ, moldCellAt(GZ, u, v, 1)), false, `w=1 uv ${key} not protected`);
    }
  }
  { // work-bans skip first stance; workblock ban rejects second
    const w = makeWorld(); setB(w, 2, 63, 1, "stone"); setB(w, 2, 63, 0, "stone");
    const bot = botAt(w, [2.5, 64, 1.5]), state = {};
    I.moldBanWorkStand(state, { cell: { x: 2, y: 64, z: 1 } });
    assert.equal(I.moldWorkStandBanned(state, { cell: { x: 2, y: 64, z: 1 } }), true);
    const p1 = I.moldPickStance(bot, mold, 1, 0, { planned: false, lineOfSight: true, state, pour: true });
    assert.ok(p1 && p1.cell.z === 0 && p1.cell.x === 2, "work-banned stance skipped for alternative");
    state._lavaScoopBan[`workblock:2,64,0`] = Date.now() + 600000;
    assert.equal(I.moldPickStance(bot, mold, 1, 0, { planned: false, lineOfSight: true, state, pour: true }), null, "workblock ban rejects second stance");
  }
  { // pour-ban key isolation by (u,v)
    const w = makeWorld(); setB(w, 2, 63, 1, "stone"); setB(w, 2, 63, 0, "stone");
    const bot = botAt(w, [2.5, 64, 1.5]), m = moldAtZ(), banned = { cell: { x: 2, y: 64, z: 1 } };
    I.moldBanPour(m, 1, 0, banned);
    assert.equal(I.moldPourBanned(m, 1, 0, banned), true);
    assert.equal(I.moldPourBanKey(1, 0, banned), "1,0:2,64,1");
    const p1 = I.moldPickStance(bot, m, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true });
    assert.ok(p1 && p1.cell.z === 0, "pour-banned stance skipped for (1,0)");
    const p2 = I.moldPickStance(bot, m, 2, 0, { planned: false, lineOfSight: true, state: {}, pour: true });
    assert.ok(p2 && p2.cell.x === 2 && p2.cell.y === 64 && p2.cell.z === 1, "same stance still available for (2,0): key isolation");
    assert.equal(I.moldPourBanned(m, 2, 0, banned), false, "ban key isolated by (u,v)");
  }
  { // cooling-face reach bonus flips winner from closer B to cooling-visible A
    const w = makeWorld(); setB(w, 3, 65, 0, "stone"); setB(w, 1, 63, 3, "stone"); cellAt(w, GZ, 1, 4, -1, "stone"); cellAt(w, GZ, 0, 4, -1, "stone");
    const bot = botAt(w, [2.5, 64, 1.5]);
    const noCool = I.moldPickStance(bot, mold, 1, 4, { planned: false, lineOfSight: true, state: {}, pour: true, cool: null });
    const withCool = I.moldPickStance(bot, mold, 1, 4, { planned: false, lineOfSight: true, state: {}, pour: true, cool: { u: 0, v: 4 } });
    assert.ok(noCool && noCool.cell.x === 1 && noCool.cell.y === 64 && noCool.cell.z === 3, "without cooling bonus closer stance B wins");
    assert.ok(withCool && withCool.cell.x === 3 && withCool.cell.y === 66 && withCool.cell.z === 0, "cooling-face reachable stance A wins with cooling bonus");
    assert.ok(withCool.score < noCool.score, "cooling bonus lowers chosen score");
    const cInfo = I.moldFacePoints(GZ, 0, 4);
    const dA = Math.min(...cInfo.points.map((p) => p.distanceTo(withCool.eye))), dB = Math.min(...cInfo.points.map((p) => p.distanceTo(noCool.eye)));
    assert.ok(dA <= MOLD_REACH + 0.001 && dB > MOLD_REACH + 0.001, `cool face reach A=${dA.toFixed(3)} B=${dB.toFixed(3)}`);
    assert.equal((await I.moldVerifyStanceFace(bot, mold, withCool, 1, 4)).ok, true, "A verified pour face");
    assert.equal((await I.moldVerifyStanceFace(bot, mold, noCool, 1, 4)).ok, true, "B verified pour face");
  }
});

test("[QA-3] pour ban TTL/key isolation, all four rotation failures, stopLavaGoal and deterministic escalation", async () => {
  const pour = { t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 } };
  const castWorld = ({ back = true, back1 = false } = {}) => {
    const w = makeWorld();
    setB(w, 2, 63, 1, "stone"); setB(w, 2, 63, 0, "stone");
    for (let u = 0; u <= 3; u += 1) setB(w, 0, 63, u, "stone");
    if (back) cellAt(w, GZ, 1, 0, -1, "stone"); if (back1) cellAt(w, GZ, 1, 1, -1, "stone");
    return w;
  };
  const opts = { sleep: async () => {}, bucketSettleMs: 0, aimSettleMs: 0, capConvertMs: 0 };
  const runPour = async (w, setup, label) => {
    const { bot, ev } = makeBot(w, [2.5, 64, 1.5]);
    if (setup) setup(bot, ev);
    const mold = moldAtZ(), ctx = makeCtx(bot, {}), before = Date.now();
    const r = await I.moldPourLava(bot, ctx, mold, pour, opts, { moved: false }), after = Date.now();
    budgetCk(ctx, label);
    assert.equal(r.deferred, true, `${label}: deferred`);
    assert.match(String(r.message || r.why || ""), /rotated to an alternative dry stance/, `${label}: rotated: ${r.message || r.why}`);
    const key = `1,0:2,64,1`, until = Number(mold.pourBans[key]);
    assert.ok(until >= before + 89000 && until <= after + 91000, `${label}: ~90s ban (${until - before})`);
    assert.equal(I.moldPourBanned(mold, 1, 0, { cell: { x: 2, y: 64, z: 1 } }), true, `${label}: banned current`);
    assert.equal(I.moldPourBanned(mold, 2, 0, { cell: { x: 2, y: 64, z: 1 } }), false, `${label}: adjacent cell not banned`);
    assert.equal(bot.entity.position.x, 2.5); assert.equal(bot.entity.position.z, 0.5, `${label}: rotated to alternative stance (2,64,0)`); assert.equal(bot.entity.position.y, 64);
    return { r, mold, bot, ev, ctx };
  };
  { // verify failure (back wall missing) rotates, bans, no activation
    const { ev, mold } = await runPour(castWorld({ back: false }), null, "verify-fail");
    assert.equal(ev.activates, 0, "verify failure: no activate");
    assert.match(String(Object.keys(mold.pourBans).join(",")), /^1,0:2,64,1$/);
  }
  { // aim failure (lookAt throws) rotates and bans
    const { ev, mold } = await runPour(castWorld(), (bot) => { bot.lookAt = async () => { throw new Error("aim failed"); }; }, "aim-fail");
    assert.equal(ev.activates, 0, "aim failure: no activate"); assert.ok(mold.pourBans["1,0:2,64,1"], "aim failure: ban set");
  }
  { // lava did not land: activation once, ring untouched, rotate + ban, TTL expiry
    const { ev, mold, bot } = await runPour(castWorld(), null, "lava-miss");
    assert.equal(ev.activates, 1, "lava did not land: one activation");
    assert.equal(bname(bot, 0, 64, 1), "air", "lava did not land: pour cell stayed air");
    const lp = ptOut(bot._lookAt);
    assert.ok(lp && lp[0] === 0 && lp[1] > 64 && lp[1] < 65 && lp[2] > 1 && lp[2] < 2, `lava pour looked at inner face point ${JSON.stringify(lp)}`);
    assert.ok(mold.pourBans["1,0:2,64,1"], "lava did not land: ban set");
    const until = Number(mold.pourBans["1,0:2,64,1"]), realNow = Date.now;
    try { Date.now = () => until + 1; assert.equal(I.moldPourBanned(mold, 1, 0, { cell: { x: 2, y: 64, z: 1 } }), false, "ban expires after 90s"); }
    finally { Date.now = realNow; }
    assert.equal(mold.pourBans["1,0:2,64,1"], undefined, "expired ban key deleted");
  }
  { // water did not land: cooling rotation + ban keyed by cool (u,v)
    const w = castWorld({ back1: true }); setB(w, 0, 64, 1, "lava");
    const { bot, ev } = makeBot(w, [2.5, 64, 1.5]), mold = moldAtZ(), ctx = makeCtx(bot, {}), before = Date.now();
    const r = await I.moldCoolAndScoop(bot, ctx, mold, pour, opts, { moved: false }), after = Date.now();
    budgetCk(ctx, "water-miss");
    assert.equal(r.deferred, true);
    assert.match(String(r.message || r.why || ""), /water did not land in the cooling cell/);
    assert.match(String(r.message || ""), /rotated to an alternative dry stance/);
    const key = `1,1:2,64,1`, until = Number(mold.pourBans[key]);
    assert.ok(until >= before + 89000 && until <= after + 91000, `water ban ~90s (${until - before})`);
    assert.equal(I.moldPourBanned(mold, 1, 1, { cell: { x: 2, y: 64, z: 1 } }), true);
    assert.equal(I.moldPourBanned(mold, 1, 0, { cell: { x: 2, y: 64, z: 1 } }), false, "cooling ban keyed by cool (u,v)");
    assert.equal(ev.activates, 1, "water did not land: one activation");
    assert.equal(bname(bot, 0, 65, 1), "air", "cooling cell still air");
    assert.equal(bot.entity.position.x, 2.5); assert.equal(bot.entity.position.z, 0.5, "water fail rotated to alternative stance");
  }
  { // motion failure/timeout calls moldStopLavaGoal and still bans failing stance
    const w = makeWorld(); setB(w, 1, 63, -1, "stone"); setB(w, 3, 63, 3, "stone");
    for (let u = 0; u <= 3; u += 1) setB(w, 0, 63, u, "stone"); cellAt(w, GZ, 1, 0, -1, "stone");
    const { bot, ev, controls } = makeBot(w, [1.5, 64, -0.5]);
    controls.forward = true; controls.jump = true; bot.pathfinder.goal = { active: true };
    const mold = moldAtZ(), ctx = makeCtx(bot, {}, { action: async () => ({ ok: false, message: "blocked route" }) }), before = Date.now();
    const r = await I.moldPourLava(bot, ctx, mold, pour, opts, { moved: false }), after = Date.now();
    budgetCk(ctx, "motion-fail");
    assert.equal(r.ok, false); assert.equal(r.deferred, true); assert.equal(r.reason, "pour-stance");
    assert.match(String(r.why), /alternative stance blocked/);
    assert.ok(ev.goals.includes(null), "moldStopLavaGoal calls setGoal(null)");
    assert.equal(bot.pathfinder.goal, null, "pathfinder goal cleared");
    assert.equal(controls.forward, false, "forward reset"); assert.equal(controls.jump, false, "jump reset");
    assert.equal(bot.entity.position.x, 1.5, "bot did not move on blocked goto"); assert.equal(bot.entity.position.z, -0.5);
    const until = Number(mold.pourBans["1,0:1,64,-1"]);
    assert.ok(until >= before + 89000 && until <= after + 91000, `failed-motion ban ~90s (${until - before})`);
  }
  { // 3B: all pour stances exhausted -> finite m2b14 escalation (site ban), no endless retry loop
    const w = castWorld(), { bot } = makeBot(w, [2.5, 64, 1.5]);
    const base = createMoldState({ ox: 0, oy: 64, oz: 0, axis: "z", front: 1 }, { key: "qa", sources: [] });
    base.steps = [pour]; base.i = 0; base.sub = 0; base.pourBans = {};
    for (const s of I.moldStanceCandidates(base, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground")) I.moldBanPour(base, 1, 0, s);
    for (let ww = 1; ww <= 3; ww += 1) for (let du = -2; du <= 5; du += 1) for (let fv = -1; fv <= 4; fv += 1) I.moldBanPour(base, 1, 0, { cell: moldCellAt(GZ, du, fv, ww) });
    assert.equal(I.moldPickStance(bot, base, 1, 0, { planned: false, lineOfSight: true, state: {}, pour: true }), null, "all pour stances banned => null");
    const state = { _lavaMold: base }, ctx = makeCtx(bot, state);
    for (let beat = 1; beat <= 3; beat += 1) {
      const r = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
      budgetCk(ctx, `3B beat ${beat}`);
      assert.equal(r.ok, true, `3B beat ${beat} ok: ${r.message}`);
      if (beat < 3) {
        assert.match(String(r.message), /no verified pour stance for 1,0/);
        assert.equal(state._lavaMoldIdle?.n, beat, `3B beat ${beat}: idle strike ${beat}`);
        assert.ok(state._lavaMold, `3B beat ${beat}: site preserved before escalation`);
      } else {
        assert.match(String(r.message), /site banned/);
        assert.equal(r.escalated, true, "3B: deterministic escalation");
        assert.equal(state._lavaMold, undefined, "3B: mold dropped after site ban");
        assert.ok(Number(state._moldSiteBans?.["0,64,0"]) > Date.now(), "3B: site banned in state");
        assert.equal(state._moldStanceChurn, undefined, "3B: no churn latch re-arm");
      }
    }
  }
});

test("[QA-4] m2b10 evacuation priority, dry safety, protected aux 0, iron wear 0 and goto budget", async () => {
  const castMold = () => { const m = createMoldState({ ox: 0, oy: 64, oz: 0, axis: "z", front: 1 }, { key: "qa", sources: [] }); m.steps = [{ t: "cast", u: 1, v: 0, cool: { u: 1, v: 1 } }]; m.i = 0; m.sub = 0; return m; };
  const platform = (lavaAt = null) => {
    const w = makeWorld();
    for (let x = -2; x <= 9; x += 1) for (let z = -2; z <= 9; z += 1) setB(w, x, 63, z, "stone");
    if (lavaAt) setB(w, lavaAt[0], lavaAt[1], lavaAt[2], "lava");
    return w;
  };
  const cases = [
    { name: "lava-contact", pos: [5.5, 64, 5.5], kit: { health: 20, inLava: false }, lava: [5, 64, 5], state: () => ({}) },
    { name: "hp<=14", pos: [2.5, 64, 2.5], kit: { health: 14 }, state: () => ({}) },
    { name: "drop>=4", pos: [6.5, 64, 6.5], kit: { health: 16 }, state: () => ({ _lavaMoldHpStart: 20 }) },
  ];
  for (const c of cases) {
    const w = platform(c.lava), { bot, ev } = makeBot(w, c.pos, c.kit);
    const state = { ...c.state(), _lavaMold: castMold() }, ctx = makeCtx(bot, state);
    const res = await executeLavaMoldStep(bot, ctx, { sleep: async () => {} });
    assert.equal(res.ok, true, `${c.name}: ${res.message}`);
    assert.equal(res.deferred, true, `${c.name}: deferred evacuation`);
    assert.match(String(res.message), /evacuated/i, `${c.name}: evacuation priority over cast`);
    assert.equal(ev.activates, 0, `${c.name}: no pour/cap activation before evac`);
    assert.equal(ev.placements.length, 0, `${c.name}: 0 aux placements`);
    assert.equal(ev.digs.length, 0, `${c.name}: 0 digs`);
    assert.equal(tel.ironWear, 0, `${c.name}: iron_pickaxe wear 0`);
    assert.equal(ev.equips.filter((n) => n === "iron_pickaxe").length, 0, `${c.name}: iron_pickaxe never equipped`);
    budgetCk(ctx, `QA4 ${c.name}`);
    assert.ok(state._lavaMold && state._lavaMold.i === 0, `${c.name}: cast step untouched`);
    const p = bot.entity.position, fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z);
    assert.equal(bname(bot, fx, fy, fz), "air", `${c.name}: feet dry`);
    assert.equal(/water|lava/.test(bname(bot, fx, fy + 1, fz)), false, `${c.name}: head dry`);
    assert.equal(/water|lava/.test(bname(bot, fx, fy - 1, fz)), false, `${c.name}: floor dry`);
    assert.equal(safeSurfaceScoutCell(bot, fx, fy, fz), true, `${c.name}: safe surface destination`);
    assert.equal(I.moldLavaEdgeUnsafe(bot, fx, fy, fz), false, `${c.name}: destination not lava edge`);
    assert.equal(bot.health, c.kit.health, `${c.name}: health preserved`);
  }
  for (const [u, v] of [...MOLD_RING_UV, ...MOLD_INTERIOR_UV]) {
    assert.equal(I.moldProtectedAuxCell(GZ, moldCellAt(GZ, u, v, 0)), true);
    assert.equal(I.moldProtectedAuxCell(GZ, moldCellAt(GZ, u, v, 1)), false);
  }
  const placementsProtected = tel.placements.filter((p) => { const uv = I.moldFrameUV(GZ, p); return !!uv && uv.w === 0 && I.WATER_CHANNEL.has(`${uv.u},${uv.v}`); });
  assert.equal(placementsProtected.length, 0, "0 aux blocks placed in POUR_SET/INTERIOR_SET/WATER_CHANNEL");
  assert.equal(tel.fluidVisits, 0, "0 entries into water/lava");
  assert.ok(tel.maxGotos <= 2, `gotoBudget <= 2 per beat (${tel.maxGotos})`);
});

test("[QA-5] immutable git audit b020b09..404ec35, frozen files, coord literals and hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "b020b09", "404ec35", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  assert.equal(rows.length, 1, "only lava-mold.js changed in b020b09..404ec35");
  assert.equal(rows[0][2], "agent/src/stages/overworld/lava-mold.js");
  const add = Number(rows[0][0]), del = Number(rows[0][1]);
  assert.ok(add > 0 && add - del <= 55, `lava-mold net <= +55 (${add}/-${del})`);
  assert.equal(git("diff", "--name-only", "b020b09", "404ec35", "--", "agent/test/").trim(), "", "agent/test/ untouched in commit range");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "404ec35", "--", ...frozen).trim(), "", "frozen 875ed33..404ec35 = 0");
  assert.equal(git("diff", "b020b09", "404ec35", "--", ...frozen).trim(), "", "frozen b020b09..404ec35 = 0");
  const commitFiles = git("show", "--name-only", "--format=", "404ec35").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/overworld/lava-mold.js"]);
  const diff = git("diff", "b020b09", "404ec35", "--", "agent/src/");
  const added = diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added x/y/z coordinate assignments");
  assert.equal(git("diff", "--check", "b020b09", "404ec35").trim(), "", "git diff --check clean for immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  const tok = "HE" + "AD";
  assert.equal(self.includes(tok), false, "no floating head reference");
  assert.equal(/git\(\s*["']diff["']\s*,\s*["']404ec35["']/.test(self), false, "no one-arg git diff 404ec35");
  assert.equal(/\bsetTimeout\s*\(/.test(self), false, "no real setTimeout");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
  assert.equal(tel.ironWear, 0, "iron_pickaxe wear === 0 telemetry");
  assert.ok(tel.maxGotos <= 2, `gotoBudget <= 2 telemetry (${tel.maxGotos})`);
  assert.equal(tel.fluidVisits, 0, "0 entries into water/lava telemetry");
}); });
