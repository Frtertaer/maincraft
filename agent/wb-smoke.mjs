// W-B smoke test for iter25 changes in nether-fortress.js
import { EventEmitter } from "events";
import { Vec3 } from "vec3";
import path from "path";

const srcDir = "/workspace/maincraft/agent/src";
const fort = await import(path.join(srcDir, "nether-fortress.js"));
const { netherHorizonStep, hasExposedCliff, nearestWallFace, poleUp, sweepBeamTurn, cliffWallBurrow } = fort;

const NKey = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
const NBlock = (name, p) => ({
  name,
  position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
  boundingBox: /^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|fire|soul_fire)$/.test(name) ? "empty" : "block",
  diggable: true,
  canHarvest: () => true,
  type: /^(air|cave_air|void_air)$/.test(name) ? 0 : 1,
});
const mkInner = (blocks, { pos = new Vec3(0.5, 48, 0.5), items = [], health = 20, food = 20, dimension = "the_nether", fallback = null } = {}) => {
  const world = new Map(Object.entries(blocks));
  const slots = new Array(46).fill(null);
  const hist = [];
  const controls = {};
  const bot = {
    username: "smoke",
    entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [0], eyeHeight: 1.62 },
    entities: {},
    health, food, oxygenLevel: 20,
    game: { dimension },
    inventory: { items: () => items.slice(), slots },
    heldItem: null,
    blockAt(p) {
      const n = world.has(NKey(p.x, p.y, p.z)) ? world.get(NKey(p.x, p.y, p.z)) : fallback ? fallback(p) : "air";
      return NBlock(n, p);
    },
    findBlock: () => null,
    findBlocks: () => [],
    pathfinder: { goal: null, setGoal() {}, setMovements() {}, isBuilding: () => false },
    setControlState(k, v) {
      controls[k] = v; hist.push(`${k}=${v}`);
      if (k === "forward" && v === true && bot._look) {
        bot.entity.position = new Vec3(bot._look.x, Math.floor(bot._look.y), bot._look.z);
      } else if (k === "jump" && v === true) {
        const p = bot.entity.position;
        bot.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
      }
    },
    clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; },
    activateItem() {}, deactivateItem() {},
    equip: async (it) => { bot.heldItem = it; return it; },
    placeBlock: async (ref, face) => { hist.push("place"); world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), bot.heldItem?.name || "netherrack"); },
    lookAt: async (p) => { bot._look = { x: p.x, y: p.y, z: p.z }; },
    look: async () => {},
    consume: async () => {},
    dig: async (b) => { hist.push(`dig:${b?.name}`); world.set(NKey(b.position.x, b.position.y, b.position.z), "air"); },
    digTime: () => 100,
    attack: async () => {},
    waitForTicks: async () => {},
    chat() {},
    _world: world, _hist: hist, _controls: controls,
  };
  return bot;
};
// mkRoof equivalent: a REAL EventEmitter wrapping the mock so goto()'s
// goal_reached listener actually fires.
const mkBot = (blocks, opts) => {
  const inner = mkInner(blocks, opts);
  const b = Object.assign(new EventEmitter(), inner);
  // mkInner's arrow mocks close over `inner`, not the emitter copy — equip
  // writes inner.heldItem while executeAction reads b.heldItem. Forward the
  // property or every place dies on the "equip desync" check.
  Object.defineProperty(b, "heldItem", {
    get: () => inner.heldItem,
    set: (v) => { inner.heldItem = v; },
    enumerable: true,
    configurable: true,
  });
  b.pathfinder.setGoal = (g) => {
    b.pathfinder.goal = g;
    if (g) {
      // Only "walk" to goals within step reach — the drop-vacuum goto to a
      // dug head/ceiling cell is unreachable in the real world (its goto
      // just fails); teleporting there is a mock artifact that skews y.
      const p = b.entity.position;
      const reachable = Math.abs(g.y - p.y) <= 1.5 && Math.hypot(g.x - p.x, g.z - p.z) <= 8;
      if (reachable) b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
      setImmediate(() => b.emit("goal_reached", g));
    }
  };
  return b;
};

let pass = 0, fail = 0;
const check = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} :: ${detail}`); }
};

// ── 1. hasExposedCliff ──────────────────────────────────────────────
{
  // ledge: floor under the bot and the 3 safe neighbors; +x column falls away
  const w = {};
  for (const [dx, dz] of [[0,0],[-1,0],[0,1],[0,-1]]) w[NKey(dx, 65, dz)] = "netherrack";
  const b = mkBot(w, { pos: new Vec3(0.5, 66, 0.5), fallback: () => "air" });
  check("hasExposedCliff: open +x column = exposed", hasExposedCliff(b) === true);

  // interior: solid all around
  const w2 = {};
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = 63; dy <= 67; dy++) w2[NKey(dx, dy, dz)] = "netherrack";
  const b2 = mkBot(w2, { pos: new Vec3(0.5, 66, 0.5), fallback: () => "air" });
  check("hasExposedCliff: sealed rock = not exposed", hasExposedCliff(b2) === false);

  // shallow 3-drop at +x, floor under bot + the 3 safe neighbors: (>3 req)
  const w3 = {};
  for (const [dx, dz] of [[0,0],[-1,0],[0,1],[0,-1]]) w3[NKey(dx, 65, dz)] = "netherrack";
  w3[NKey(1, 62, 0)] = "netherrack"; // catches the +x column at 3 deep
  const b3 = mkBot(w3, { pos: new Vec3(0.5, 66, 0.5), fallback: () => "air" });
  check("hasExposedCliff: 3-deep drop = not exposed", hasExposedCliff(b3) === false);
}

// ── 2. poleUp refuses open ledge / burrows to wall ──────────────────
{
  // open ledge with NO wall: pole must refuse (rose=0)
  const w = { [NKey(0, 65, 0)]: "netherrack" };
  const b = mkBot(w, { pos: new Vec3(0.5, 66, 0.5), items: [{ name: "netherrack", count: 64 }], fallback: () => "air" });
  const st = {};
  const rose = await poleUp(b, null, st, Date.now() + 8000, 72, 8);
  check("poleUp on open ledge refuses the jump", rose === 0 && b.entity.position.y === 66, `rose=${rose} y=${b.entity.position.y}`);

  // ledge with a wall 2 cells to +z: burrow walks into rock, then poles inside shaft
  const w2 = { [NKey(0, 65, 0)]: "netherrack", [NKey(0, 65, 1)]: "netherrack" };
  for (let dz = 2; dz <= 5; dz++) for (let dy = 64; dy <= 72; dy++) w2[NKey(0, dy, dz)] = "netherrack";
  const b2 = mkBot(w2, {
    pos: new Vec3(0.5, 66, 0.5),
    items: [{ name: "netherrack", count: 64 }],
    fallback: (p) => (p.z >= 2 && p.y >= 64 && p.y <= 76 ? "netherrack" : "air"),
  });
  const st2 = {};
  const face = nearestWallFace(b2, 0, 66, 0, 6);
  check("nearestWallFace finds +z wall at dist 2", face && face.dz === 1 && face.dist === 2, JSON.stringify(face));
  const rose2 = await poleUp(b2, null, st2, Date.now() + 15000, 74, 10);
  const p2 = b2.entity.position;
  check(
    "poleUp burrows into wall then rises inside shaft",
    rose2 > 0 && p2.y > 66 && Math.floor(p2.z) >= 2,
    `rose=${rose2} pos=${JSON.stringify(p2)} hist=${b2._hist.slice(-8).join(",")}`
  );
}

// ── 3. sweepBeamTurn: primary-axis turn at 220m, survives detours ───
{
  // (a) seeded legacy fields: _sweepDist=230, _sweepFrom w/o axis -> turn
  const w = {};
  for (let sx = -2; sx <= 8; sx++) for (let sz = -2; sz <= 2; sz++) w[NKey(220 + sx, 65, sz)] = "netherrack";
  const b = mkBot(w, { pos: new Vec3(220.5, 66, 40.5), items: [{ name: "netherrack", count: 64 }], fallback: (p) => (p.y <= 65 ? "netherrack" : "air") });
  const st = { _fortressBeam: { axis: "x", sign: 1, since: Date.now() }, _fortressAxis: "x", _fortressSign: 1 };
  st._sweepDist = 230; st._sweepLegIdx = 0; st._sweepFrom = { x: 0, z: 40 };
  sweepBeamTurn(b, st, () => {}, null);
  const bm = st._fortressBeam;
  check("sweep: seeded 230m leg turns 90 toward -z", bm && bm.axis === "z" && bm.sign === -1, JSON.stringify(bm));

  // (b) detour survival: leg start x=20, beam churned twice, bot at x=243
  const st2 = { _fortressBeam: { axis: "x", sign: 1, since: Date.now() }, _sweepFrom: { axis: "x", sign: 1, x: 20, z: 40 }, _sweepDist: 20, _sweepLegIdx: 0 };
  const b2 = mkBot(w, { pos: new Vec3(243.5, 66, 40.5), fallback: (p) => (p.y <= 65 ? "netherrack" : "air") });
  sweepBeamTurn(b2, st2, () => {}, null);
  check("sweep: leg start x=20 still turns at x=243 (223m)", st2._fortressBeam.axis === "z", JSON.stringify(st2._fortressBeam));

  // (c) transient detour pauses but doesn't restart: beam on z with <30 walked
  const st3 = { _fortressBeam: { axis: "z", sign: 1, since: Date.now() }, _sweepFrom: { axis: "x", sign: 1, x: 20, z: 40 }, _sweepDist: 12, _sweepLegIdx: 0 };
  const b3 = mkBot(w, { pos: new Vec3(150.5, 66, 52.5), fallback: (p) => (p.y <= 65 ? "netherrack" : "air") });
  sweepBeamTurn(b3, st3, () => {}, null);
  check("sweep: short z-detour pauses leg (no turn)", st3._fortressBeam.axis === "z" && st3._fortressBeam.sign === 1 && st3._sweepOff === 1, JSON.stringify(st3._fortressBeam));

  // (d) under 220m: no turn
  const st4 = { _fortressBeam: { axis: "x", sign: 1, since: Date.now() }, _sweepFrom: { axis: "x", sign: 1, x: 0, z: 40 }, _sweepDist: 100, _sweepLegIdx: 0 };
  const b4 = mkBot(w, { pos: new Vec3(100.5, 66, 40.5), fallback: (p) => (p.y <= 65 ? "netherrack" : "air") });
  sweepBeamTurn(b4, st4, () => {}, null);
  check("sweep: 100m leg does not turn", st4._fortressBeam.axis === "x", JSON.stringify(st4._fortressBeam));

  // (e) real course change re-bases: beam z held 40m -> leg re-bases on z
  const st5 = { _fortressBeam: { axis: "z", sign: 1, since: Date.now() }, _sweepFrom: { axis: "x", sign: 1, x: 20, z: 40 }, _sweepDist: 40, _sweepLegIdx: 0 };
  const b5 = mkBot(w, { pos: new Vec3(220.5, 66, 80.5), fallback: (p) => (p.y <= 65 ? "netherrack" : "air") });
  sweepBeamTurn(b5, st5, () => {}, null);
  check("sweep: 40m z-heading adopted as new leg base", st5._sweepFrom && st5._sweepFrom.axis === "z" && st5._sweepFrom.z === 40.5 && st5._fortressBeam.axis === "z", JSON.stringify(st5._sweepFrom));
}

// ── 4. horizonClimb on exposed ledge burrows instead of poling ──────
{
  const w = { [NKey(0, 47, 0)]: "netherrack", [NKey(0, 47, 1)]: "netherrack" };
  for (let dz = 2; dz <= 6; dz++) for (let dy = 45; dy <= 56; dy++) w[NKey(0, dy, dz)] = "netherrack";
  const b = mkBot(w, {
    pos: new Vec3(0.5, 48, 0.5),
    items: [{ name: "netherrack", count: 64 }, { name: "diamond_pickaxe", count: 1 }],
    fallback: (p) => (p.z >= 2 && p.y >= 45 && p.y <= 60 ? "netherrack" : "air"),
  });
  const st = { _fortressAxis: "x", _fortressSign: 1, _climbMiss: 6 };
  const logs = [];
  const r = await netherHorizonStep(b, null, st, (m) => logs.push(m));
  const p = b.entity.position;
  check(
    "exposed ledge step burrows toward wall, never open-poles",
    r && /burrow|clifflen|ledge|tunnel|rise/.test(r.message || "") && !(p.y > 48 && Math.floor(p.z) === 0),
    `r=${JSON.stringify(r)} pos=${JSON.stringify(p)} logs=${logs.join("|")}`
  );
  console.log(`   detail: msg=${r?.message} pos=${JSON.stringify(p)}`);
}

// ── 5. fortressTunnel floor-lock: dug cell over thin gap ────────────
{
  // shallow 1-deep floor gap at i>=2 (solid at y=64): cellHazard passes,
  // the floor-lock places one tread and the bore keeps going.
  const w = {};
  for (let i = 0; i <= 8; i++) {
    for (let dy = 66; dy <= 67; dy++) w[NKey(i, dy, 0)] = "netherrack";
    w[NKey(i, 65, 0)] = i >= 2 ? "air" : "netherrack";
    w[NKey(i, 64, 0)] = "netherrack"; // shallow — passes cellHazard
  }
  const b = mkBot(w, {
    pos: new Vec3(0.5, 66, 0.5),
    items: [{ name: "netherrack", count: 64 }, { name: "diamond_pickaxe", count: 1 }],
    fallback: () => "air",
  });
  const st = { _fortressAxis: "x", _fortressSign: 1 };
  const r = await netherHorizonStep(b, null, st, () => {});
  const px = Math.floor(b.entity.position.x);
  const under = b.blockAt(new Vec3(Math.floor(b.entity.position.x), Math.floor(b.entity.position.y) - 1, Math.floor(b.entity.position.z)));
  check(
    "fortressTunnel floor-lock: treads laid over the gap, bore continues",
    px >= 3 && under && under.boundingBox === "block" && under.name !== "air",
    `msg=${r?.message} x=${b.entity.position.x} under=${under?.name}`
  );
  console.log(`   detail: msg=${r?.message} x=${b.entity.position.x} under=${under?.name}`);

  // no items: the tread can't land — the leg refuses under sneak, never
  // steps into the floorless cell
  const b2 = mkBot(w, {
    pos: new Vec3(0.5, 66, 0.5),
    items: [{ name: "diamond_pickaxe", count: 1 }],
    fallback: () => "air",
  });
  const st2 = { _fortressAxis: "x", _fortressSign: 1 };
  const r2 = await netherHorizonStep(b2, null, st2, () => {});
  const px2 = Math.floor(b2.entity.position.x);
  const under2 = b2.blockAt(new Vec3(Math.floor(b2.entity.position.x), Math.floor(b2.entity.position.y) - 1, Math.floor(b2.entity.position.z)));
  const stood = under2 && under2.boundingBox === "block" && under2.name !== "air";
  check(
    "fortressTunnel floor-lock: no stock -> sneak held, void exit owns the leg",
    stood && b2._hist.includes("sneak=true") && /ledge|stair|burrow|wall|beamdead/.test(r2?.message || ""),
    `msg=${r2?.message} x=${b2.entity.position.x} under=${under2?.name}`
  );
  console.log(`   detail: msg=${r2?.message} x=${b2.entity.position.x} sneak=${b2._controls.sneak}`);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
