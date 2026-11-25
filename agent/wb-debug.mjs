import { EventEmitter } from "events";
import { Vec3 } from "vec3";
import path from "path";
const fort = await import("/workspace/maincraft/agent/src/nether-fortress.js");
const { poleUp, nearestWallFace, hasExposedCliff, cliffWallBurrow } = fort;

const NKey = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
const NBlock = (name, p) => ({
  name, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
  boundingBox: /^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|fire|soul_fire)$/.test(name) ? "empty" : "block",
  diggable: true, canHarvest: () => true, type: /^(air|cave_air|void_air)$/.test(name) ? 0 : 1,
});
const mkInner = (blocks, { pos, items = [], fallback = null }) => {
  const world = new Map(Object.entries(blocks));
  const hist = [], controls = {};
  const bot = {
    entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [0], eyeHeight: 1.62 },
    entities: {}, health: 20, food: 20, oxygenLevel: 20,
    game: { dimension: "the_nether" },
    inventory: { items: () => items.slice(), slots: new Array(46).fill(null) },
    heldItem: null,
    blockAt(p) {
      const n = world.has(NKey(p.x, p.y, p.z)) ? world.get(NKey(p.x, p.y, p.z)) : fallback ? fallback(p) : "air";
      return NBlock(n, p);
    },
    findBlock: () => null, findBlocks: () => [],
    pathfinder: { goal: null, setGoal() {}, setMovements() {}, isBuilding: () => false },
    setControlState(k, v) {
      controls[k] = v; hist.push(`${k}=${v}`);
      if (k === "forward" && v === true && bot._look) bot.entity.position = new Vec3(bot._look.x, Math.floor(bot._look.y), bot._look.z);
      else if (k === "jump" && v === true) { const p = bot.entity.position; bot.entity.position = new Vec3(p.x, p.y + 1.25, p.z); }
    },
    clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; },
    activateItem() {}, deactivateItem() {},
    equip: async (it) => { hist.push(`equip:${it?.name}`); bot.heldItem = it; return it; },
    placeBlock: async (ref, face) => { hist.push(`place@${ref.position.x},${ref.position.y},${ref.position.z}+${face.x},${face.y},${face.z}`); world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), bot.heldItem?.name || "netherrack"); },
    lookAt: async (p) => { bot._look = { x: p.x, y: p.y, z: p.z }; },
    look: async () => {}, consume: async () => {},
    dig: async (b) => { hist.push(`dig:${b?.name}@${b.position.x},${b.position.y},${b.position.z}`); world.set(NKey(b.position.x, b.position.y, b.position.z), "air"); },
    digTime: () => 100, attack: async () => {}, waitForTicks: async () => {}, chat() {},
    _world: world, _hist: hist, _controls: controls,
  };
  return bot;
};
const mkBot = (blocks, opts) => {
  const inner = mkInner(blocks, opts);
  const b = Object.assign(new EventEmitter(), inner);
  Object.defineProperty(b, "heldItem", {
    get: () => inner.heldItem,
    set: (v) => { inner.heldItem = v; },
    enumerable: true,
    configurable: true,
  });
  b.pathfinder.setGoal = (g) => {
    b.pathfinder.goal = g;
    if (g) {
      b._hist.push(`goal@${g.x},${g.y},${g.z}`);
      const p = b.entity.position;
      const reachable = Math.abs(g.y - p.y) <= 1.5 && Math.hypot(g.x - p.x, g.z - p.z) <= 8;
      if (reachable) b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
      setImmediate(() => b.emit("goal_reached", g));
    }
  };
  return b;
};

const w2 = { [NKey(0, 65, 0)]: "netherrack", [NKey(0, 65, 1)]: "netherrack" };
for (let dz = 2; dz <= 5; dz++) for (let dy = 64; dy <= 72; dy++) w2[NKey(0, dy, dz)] = "netherrack";
const b2 = mkBot(w2, {
  pos: new Vec3(0.5, 66, 0.5),
  items: [{ name: "netherrack", count: 64 }],
  fallback: (p) => (p.z >= 2 && p.y >= 64 && p.y <= 76 ? "netherrack" : "air"),
});
// trace positions every 100ms
const trace = setInterval(() => {
  const p = b2.entity.position;
  console.log(`  t pos=${p.x.toFixed(1)},${p.y.toFixed(2)},${p.z.toFixed(1)} exposed=${hasExposedCliff(b2)}`);
}, 120);
const st2 = {};
const origEq = b2.equip.bind(b2);
b2.equip = async (it, d) => {
  const r = await origEq(it, d);
  b2._hist.push(`  equip-done held=${b2.heldItem?.name} want=${it?.name} sameObj=${b2.heldItem === it}`);
  return r;
};
console.log("face:", JSON.stringify(nearestWallFace(b2, 0, 66, 0, 6)));
const rose2 = await poleUp(b2, null, st2, Date.now() + 15000, 74, 10);
clearInterval(trace);
console.log("rose=", rose2, "pos=", JSON.stringify(b2.entity.position));
console.log("hist:", b2._hist.join("\n  "));
