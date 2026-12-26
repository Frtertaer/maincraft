import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { plate } from "../src/nether/hatch.js";
import { clearRay } from "../src/nether/rays.js";
import { F } from "../src/nav/blocks.js";
const require = createRequire(import.meta.url);
const registry = require("prismarine-registry")("1.21.1");
const Block = require("prismarine-block")(registry);

test("plates of doors and trapdoors stand where the game puts them, in every state", () => {
  let n = 0;
  for (const name of ["oak_door", "crimson_door", "oak_trapdoor", "warped_trapdoor"]) {
    const b = registry.blocksByName[name];
    for (let s = b.minStateId; s <= b.maxStateId; s++) {
      const q = Block.fromStateId(s, 0);
      assert.deepEqual(plate(name, q.getProperties()), q.shapes[0], `${name} ${JSON.stringify(q.getProperties())}`);
      n++;
    }
  }
  assert.ok(n > 100);
});

test("a shut door on the near side hides from every side, an open one lets the sword out", () => {
  const door = (open) => plate("oak_door", { facing: "east", hinge: "left", open: false }, open);
  const grid = (open) => ({ f: () => F.PASS, plates: new Map([["1,64,0", door(open)], ["1,65,0", door(open)]]) });
  const eye = { x: 0.5, y: 64.62, z: 0.5 };
  for (const to of [{ x: 2.5, y: 64.6, z: 0.5 }, { x: 1.5, y: 64.6, z: 0.9 }, { x: 1.8, y: 65.4, z: 1.2 }]) {
    assert.equal(clearRay(grid(false), eye, to), false);
    assert.equal(clearRay(grid(true), eye, to), true);
  }
});
