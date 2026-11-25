// W2 smoke test: cavernWallStep routing + descentLockReturn + lock clears
import { Vec3 } from "vec3";
import { EventEmitter } from "events";

const src = await import("/workspace/maincraft/agent/src/nether-roof.js");
const { descendToFortress, descentLockReturn } = src;

const NKey = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
const NBlock = (name, p) => ({
  name,
  position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
  boundingBox: /^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|fire|soul_fire)$/.test(name) ? "empty" : "block",
  diggable: true,
  canHarvest: () => true,
  type: 1,
});
const mkBot = (blocks, { pos, items = [], fallback = null } = {}) => {
  const world = new Map(Object.entries(blocks));
  const slots = new Array(46).fill(null);
  const hist = [];
  const controls = {};
  const inner = {
    username: "smoke",
    entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [0], eyeHeight: 1.62 },
    entities: {},
    health: 20, food: 20, oxygenLevel: 20,
    game: { dimension: "the_nether" },
    inventory: { items: () => items.slice(), slots },
    heldItem: null,
    blockAt(p) {
      const n = world.has(NKey(p.x, p.y, p.z)) ? world.get(NKey(p.x, p.y, p.z)) : fallback ? fallback(p) : "air";
      return NBlock(n, p);
    },
    findBlock: () => null,
    findBlocks: () => [],
    pathfinder: { goal: null, setGoal() {}, setMovements() {}, isBuilding: () => false },
    setControlState(k, v) { controls[k] = v; hist.push(`${k}=${v}`); },
    clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; hist.push("clear"); },
    activateItem() {},
    deactivateItem() {},
    lookAt: async (p) => { inner._look = { x: p.x, y: p.y, z: p.z }; },
    look: async () => {},
    attack: async () => {},
    chat() {},
    _world: world, _hist: hist, _controls: controls,
  };
  const b = Object.assign(new EventEmitter(), inner);
  const rawAt = b.blockAt.bind(b);
  b.blockAt = (p) => {
    const blk = rawAt(p);
    if (blk) blk.type = /^(air|cave_air|void_air)$/.test(blk.name) ? 0 : 1;
    return blk;
  };
  b.equip = async (it) => { b.heldItem = it; b._hist.push(`equip:${it?.name}`); return it; };
  b.dig = async (blk) => { b._hist.push(`dig:${blk?.name}`); b._world.set(NKey(blk.position.x, blk.position.y, blk.position.z), "air"); };
  b.placeBlock = async (ref, face) => { b._hist.push("place"); b._world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), b.heldItem?.name || "netherrack"); };
  b._goals = [];
  b.pathfinder.setGoal = (g) => {
    b.pathfinder.goal = g;
    if (g) {
      b._goals.push(g);
      b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
      setImmediate(() => b.emit("goal_reached", g));
    }
  };
  return b;
};
const patchWalk = (b) => {
  const realSet = b.setControlState.bind(b);
  b.setControlState = (k, v) => {
    realSet(k, v);
    if (k === "forward" && v === true && b._look) {
      b.entity.position = new Vec3(b._look.x, Math.floor(b._look.y), b._look.z);
    } else if (k === "jump" && v === true) {
      const p = b.entity.position;
      b.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
    }
  };
};
const patchFall = (b) => {
  const settle = () => {
    for (let i = 0; i < 90; i++) {
      const p = b.entity.position;
      const under = b.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
      if (under && under.boundingBox === "block" && under.name !== "air") break;
      b.entity.position = new Vec3(p.x, p.y - 1, p.z);
    }
  };
  const rawDig = b.dig.bind(b);
  b.dig = async (blk) => { const r = await rawDig(blk); settle(); return r; };
  b._settle = settle;
};

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};

// ── T1: thick floor -> feet-shaft digs (cavernWallStep must NOT preempt) ──
{
  const b = mkBot({}, { pos: new Vec3(0.5, 107, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }], fallback: (p) => (p.y <= 112 ? "netherrack" : "air") });
  patchWalk(b); patchFall(b);
  const st = { _fortressSite: { x: 10, y: 62, z: 0 }, _colMiss: 0 };
  const r = await descendToFortress(b, null, st, () => {}, Date.now() + 60000).catch((e) => ({ message: `err ${e}` }));
  check("T1 thick floor digs the shaft (no wall preempt)",
    /roof shaft y=/.test(r?.message || "") && Math.floor(b.entity.position.y) < 107 && !!st._descentLock,
    `msg=${r?.message} y=${b.entity.position.y} lock=${JSON.stringify(st._descentLock)}`);
}

// ── T2: thin crust over the hall + reaching wall inside the apron ─────
// crust strip y=94 x[0..7], void below; wall x=8 solid 62..94 within 24m of site(12,62,0);
// deck bricks at y=62 x[8..14] so the bore latches contact.
{
  const w = {};
  for (let x = 0; x <= 7; x++) w[NKey(x, 94, 0)] = "netherrack";      // 1-thick crust
  for (let y = 62; y <= 94; y++) { w[NKey(8, y, 0)] = "netherrack"; w[NKey(9, y, 0)] = "netherrack"; } // 2-thick wall face
  for (let x = 8; x <= 14; x++) w[NKey(x, 62, 0)] = "nether_bricks"; // the deck
  const b = mkBot(w, { pos: new Vec3(0.5, 95, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }] });
  patchWalk(b); patchFall(b);
  const st = { _fortressSite: { x: 12, y: 62, z: 0 }, _roofMode: true };
  const msgs = [];
  let sawWallwalk = false, sawWall = false;
  for (let i = 0; i < 60 && Math.floor(b.entity.position.y) > 62; i++) {
    const r = await descendToFortress(b, null, st, () => {}, Date.now() + 60000).catch((e) => ({ message: `err ${e}` }));
    msgs.push(r?.message || String(r));
    if (/wallwalk/.test(msgs.at(-1))) sawWallwalk = true;
    if (/wall/.test(msgs.at(-1))) sawWall = true;
    if (st.fortressContact) break;
  }
  const p = b.entity.position;
  check("T2 thin crust walks to the wall, rides it down, latches contact",
    sawWall && Math.floor(p.y) <= 63 && !!st.fortressContact && st._descentLock == null,
    `msgs=${msgs.slice(0, 8).join("|")}... y=${p.y} x=${p.x} contact=${JSON.stringify(st.fortressContact)} lock=${JSON.stringify(st._descentLock)} wallwalk=${sawWallwalk}`);
}

// ── T3: descentLockReturn walks the drifted bot back toward the pin ────
{
  const w = {};
  for (let x = -4; x <= 42; x++) w[NKey(x, 94, 0)] = "netherrack"; // cavern floor strip
  const b = mkBot(w, { pos: new Vec3(40.5, 95, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }] });
  patchWalk(b);
  const st = { _descentLock: { x: 0, z: 0, fy: 62 } };
  const x0 = b.entity.position.x;
  const r = await descentLockReturn(b, null, st, () => {}, Date.now() + 30000).catch((e) => ({ message: `err ${e}` }));
  check("T3 descentLockReturn closes on the lock", !!r && b.entity.position.x < x0,
    `r=${r?.message} x=${b.entity.position.x}`);
}

// ── T4: cavern crust but NO wall anywhere -> existing probe path keeps it ─
{
  const w = {};
  for (let x = -3; x <= 3; x++) w[NKey(x, 94, 0)] = "netherrack"; // thin crust, void below
  const b = mkBot(w, { pos: new Vec3(0.5, 95, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }] });
  patchWalk(b); patchFall(b);
  const st = { _fortressSite: { x: 0, y: 62, z: 0 } };
  const r = await descendToFortress(b, null, st, () => {}, Date.now() + 30000).catch((e) => ({ message: `err ${e}` }));
  check("T4 no wall -> falls back to probes/wall, non-null",
    r != null && /column|wall|shaft|descend|repark|drop|wait/.test(r?.message || ""),
    `msg=${r?.message} y=${b.entity.position.y}`);
}

// ── T5: drifted 65m out on pure void — return refuses, never teleports ──
{
  const b = mkBot({}, { pos: new Vec3(65.5, 95, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }], fallback: (p) => (p.y === 94 ? "netherrack" : "air") });
  patchWalk(b);
  const st = { _descentLock: { x: 0, z: 0, fy: 62 } };
  const r = await descentLockReturn(b, null, st, () => {}, Date.now() + 20000).catch((e) => ({ message: `err ${e}` }));
  const p = b.entity.position;
  check("T5 lockreturn on broken floor moves toward lock or refuses null",
    (r == null || Math.hypot(p.x, p.z) < Math.hypot(65.5, 0.5)),
    `r=${r?.message} d=${Math.hypot(p.x, p.z)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
