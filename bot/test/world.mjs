/** A little world for navigator tests: every cell comes from block(x, y, z) -> name. No server, no chunks. */
import { createRequire } from "node:module";
import vec3 from "vec3";
const require = createRequire(import.meta.url);
const registry = require("prismarine-registry")("1.21.1");
const Item = require("prismarine-item")(registry);

/** The id of the state of a block with these properties. */
export function stateOf(name, props) {
  const Block = require("prismarine-block")(registry), b = registry.blocksByName[name];
  for (let s = b.minStateId; s <= b.maxStateId; s++) { const q = Block.fromStateId(s, 0).getProperties(); if (Object.entries(props).every(([k, v]) => String(q[k]) === String(v))) return s; }
  throw new Error(`no such state of ${name}`);
}

export function fakeBot(block, { items = {}, at = [0, 0, 0] } = {}) {
  // a number is the id of a state, for what the default state does not say (a plant that stands in water)
  const id = (x, y, z) => { const b = block(x, y, z); return typeof b === "number" ? b : registry.blocksByName[b].defaultState ?? registry.blocksByName[b].minStateId; };
  const column = (cx, cz) => ({ sections: Array.from({ length: 24 }, (_, s) => ({ data: { get: (i) => id(cx * 16 + (i & 15), s * 16 - 64 + (i >> 8), cz * 16 + ((i >> 4) & 15)) } })) });
  const cols = new Map();
  return {
    registry, game: { dimension: "overworld", minY: -64, height: 384 },
    world: { getColumn: (x, z) => { const k = `${x},${z}`; if (!cols.has(k)) cols.set(k, column(x, z)); return cols.get(k); } },
    inventory: { items: () => Object.entries(items).map(([n, c]) => new Item(registry.itemsByName[n].id, c)) },
    entity: { position: new vec3.Vec3(at[0] + 0.5, at[1], at[2] + 0.5), onGround: true, velocity: new vec3.Vec3(0, 0, 0), effects: {} },
    entities: {}, food: 20, health: 20,
  };
}
