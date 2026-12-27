import test from "node:test";
import assert from "node:assert/strict";
import vec3 from "vec3";
import { Act } from "../src/core/act.js";
import { Survive, screams } from "../src/core/survive.js";
const { Vec3 } = vec3;

const me = { position: new Vec3(0.5, 64, 0.5), isValid: true };
const mob = (name, x, y, z, more = {}) => ({ name, position: new Vec3(x, y, z), isValid: true, width: 0.6, height: 1.95, metadata: [], ...more });
const registry = { entitiesByName: { enderman: { metadataKeys: ["a", "b", "carry", "creepy", "stared_at"] } } };
const ctxOf = (list, dimension = "overworld") => ({ ticks: 100, dimension, bot: { entity: me, registry, entities: Object.fromEntries([me, ...list].map((e, i) => [i, { ...e, id: i }])) } });

test("a cell with a mob in it is occupied, one with a dropped thing or beside the mob is not", () => {
  const act = new Act(ctxOf([mob("zombie", 1.4, 64, 0.5), mob("item", -0.5, 64, 0.5)]));
  assert.equal(act.occupied(new Vec3(1, 64, 0)), true);
  assert.equal(act.occupied(new Vec3(1, 65, 0)), true);
  assert.equal(act.occupied(new Vec3(1, 66, 0)), false);
  assert.equal(act.occupied(new Vec3(-1, 64, 0)), false);
  assert.equal(act.occupied(new Vec3(0, 64, 1)), false);
});

test("an enderman is a threat only once it is angry, and never in the End", () => {
  const calm = mob("enderman", 5, 64, 0, { metadata: [0, 0, 0, false] }), angry = mob("enderman", 6, 64, 0, { metadata: [0, 0, 0, true] });
  const c = ctxOf([calm, angry]);
  assert.equal(screams(c, calm), false);
  assert.deepEqual(new Survive(c).hostiles(16).map((x) => x.e.position.x), [6]);
  assert.equal(new Survive(ctxOf([angry, calm], "nether")).hostiles(16).length, 1);
  assert.equal(new Survive(ctxOf([angry], "end")).hostiles(16).length, 0);
});

test("fights are counted for two and a half minutes", () => {
  const c = ctxOf([]), s = new Survive(c);
  s.met = [100, 200, 3000];
  c.ticks = 3100;
  assert.equal(s.toll(), 2);
  c.ticks = 9000;
  assert.equal(s.toll(), 0);
});

test("the last pickaxe breaking is an alarm only while a new one can be made", () => {
  const bag = (items) => {
    const inv = { items, count: (w) => items.filter((i) => (w instanceof RegExp ? w.test(i.name) : i.name === w)).reduce((n, i) => n + (i.count ?? 1), 0), has: (w, n = 1) => inv.count(w) >= n, usesLeft: (i) => i.left ?? Infinity };
    return Object.assign(new Survive({ ...ctxOf([]), inv }), {});
  };
  const sword = { name: "stone_sword" }, rock = { name: "cobblestone", count: 30 }, table = { name: "crafting_table" }, log = { name: "oak_log", count: 1 };
  assert.equal(bag([sword, rock, table, log]).toolless(), true);
  assert.equal(bag([sword, rock, table, log, { name: "stone_pickaxe", left: 3 }]).toolless(), true);
  assert.equal(bag([sword, rock, table, log, { name: "stone_pickaxe", left: 60 }]).toolless(), false);
  assert.equal(bag([sword, rock, table]).toolless(), false);
  assert.equal(bag([rock, table, log]).toolless(), false);
});

test("darkness is the cry of a shrieker, any other effect is not", () => {
  const c = ctxOf([]);
  c.bot.registry = { ...registry, effectsByName: { Darkness: { id: 32 } } };
  const s = new Survive(c);
  c.bot.entity = { ...me, effects: { 9: { id: 9 } } };
  assert.equal(s.dark(), false);
  c.bot.entity = { ...me, effects: { 32: { id: 32 } } };
  assert.equal(s.dark(), true);
});

test("a wolf is a threat only while the pack is angry", () => {
  const r = { entitiesByName: { ...registry.entitiesByName, wolf: { metadataKeys: ["flags", "remaining_anger_time"] } } };
  const c = ctxOf([mob("wolf", 3, 64, 0, { metadata: [0, 0] }), mob("wolf", 4, 64, 0, { metadata: [0, 400] })]);
  c.bot.registry = r;
  assert.deepEqual(new Survive(c).hostiles(16).map((x) => x.e.position.x), [4]);
});
