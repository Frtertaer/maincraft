import { test } from "node:test";
import assert from "node:assert/strict";
import { CharacterEngine } from "../src/engine.js";
import { TRAITS, MUTATION_PRESETS, makePersona, withTraits, cleanTraits, archetypeOf } from "../src/persona.js";
import { GrudgeMemory } from "../src/memory.js";

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test("cleanTraits: только известные черты, числа в [0, 1] с 4 знаками; ничего не осталось — null", () => {
  const c = cleanTraits({ vengefulness: 1.7, cunning: -0.2, aggression: 0.123456, sadism: "0.5", luck: 0.9, thrill: null, teamwork: Number.NaN, curiosity: "много" });
  assert.deepEqual({ ...c }, { aggression: 0.1235, cunning: 0, vengefulness: 1, sadism: 0.5 });
  assert.ok(Object.isFrozen(c));
  assert.equal(cleanTraits({ luck: 1 }), null);
  assert.equal(cleanTraits({}), null);
  assert.equal(cleanTraits(null), null);
  assert.equal(cleanTraits("vengefulness"), null);
});

test("withTraits: черты заменяются, архетип пересчитывается, имя и вкусы остаются; без переопределений — та же личность", () => {
  const p = makePersona({ seed: "s", entityId: "e1", kind: "zombie" });
  assert.equal(withTraits(p, null), p);
  assert.equal(withTraits(p, { luck: 1 }), p);
  const q = withTraits(p, { vengefulness: 0.9, cowardice: 0 });
  assert.equal(q.traits.vengefulness, 0.9);
  assert.equal(q.traits.cowardice, 0);
  for (const t of TRAITS) if (t !== "vengefulness" && t !== "cowardice") assert.equal(q.traits[t], p.traits[t]);
  assert.equal(q.name, p.name);
  assert.deepEqual(q.likes, p.likes);
  assert.deepEqual(q.hates, p.hates);
  assert.equal(q.archetype, archetypeOf(q.traits));
  assert.ok(Object.isFrozen(q) && Object.isFrozen(q.traits));
  assert.equal(p.traits.vengefulness === 0.9 && p.traits.cowardice === 0, false, "исходная личность не тронута");
});

test("GrudgeMemory.seed: обида с рождения ровно заданного уровня, меньшая не понижает, уровень 1 конечен", () => {
  const v = 0.5;
  const m = new GrudgeMemory();
  m.seed("player", 0.6, 10, v);
  assert.ok(near(m.level("player", 10, v), 0.6));
  m.seed("player", 0.3, 10, v);
  assert.ok(near(m.level("player", 10, v), 0.6), "меньшая обида не понижает");
  m.seed("player", 0.8, 10, v);
  assert.ok(near(m.level("player", 10, v), 0.8));
  // обида со временем остывает, как любая другая
  assert.ok(m.level("player", 10 + 300, v) < 0.8);
  m.seed(null, 0.9, 10, v);
  m.seed("x", 0, 10, v);
  m.seed("y", -1, 10, v);
  assert.equal(m.level("x", 10, v), 0);
  assert.equal(m.level("y", 10, v), 0);
  m.seed("z", 1, 10, v);
  const l = m.level("z", 10, v);
  assert.ok(Number.isFinite(l) && near(l, 0.999, 1e-9), `уровень ${l}`);
  assert.equal(m.top(10, v).id, "z");
});

test("Немезида зрителя в Системе A: черта и обида с рождения, имя от доната; экспорт и импорт их сохраняют", () => {
  const plain = new CharacterEngine({ seed: "nem", llm: null }).register({ id: "m1", kind: "zombie" });
  const e = new CharacterEngine({ seed: "nem", llm: null });
  const p = e.register({ id: "m1", kind: "zombie", name: "Вася", traits: { vengefulness: 0.9, luck: 3 }, grudge: { by: "player", level: 0.6 } });
  assert.equal(p.traits.vengefulness, 0.9);
  for (const t of TRAITS) if (t !== "vengefulness") assert.equal(p.traits[t], plain.traits[t], `черта ${t} как у обычной личности`);
  assert.equal(e.card("m1").name, "Вася");
  const ent = e.entities.get("m1");
  assert.deepEqual({ ...ent.overrides }, { vengefulness: 0.9 });
  assert.ok(near(ent.memory.level("player", e.t, p.traits.vengefulness), 0.6));
  const rec = e.exportEntity("m1");
  assert.deepEqual(rec.traits, { vengefulness: 0.9 });
  const e2 = new CharacterEngine({ seed: "nem", llm: null });
  const p2 = e2.importEntity(JSON.parse(JSON.stringify(rec)));
  assert.deepEqual(p2.traits, p.traits);
  assert.equal(p2.archetype, p.archetype);
  assert.equal(e2.card("m1").name, "Вася");
  assert.deepEqual(e2.exportEntity("m1"), rec);
  // обычная сущность: без поля traits в записи
  e.register({ id: "m2", kind: "zombie" });
  assert.ok(!("traits" in e.exportEntity("m2")));
  // мутация идёт от переопределённых черт и переживает экспорт
  const arch = Object.keys(MUTATION_PRESETS)[0];
  assert.ok(e.mutate("m1", arch, { durationSec: 30 }));
  const rec2 = e.exportEntity("m1");
  assert.equal(rec2.mutation.archetype, arch);
  assert.deepEqual(rec2.traits, { vengefulness: 0.9 });
  // повторная регистрация не меняет уже живую сущность
  assert.equal(e.register({ id: "m1", kind: "zombie", traits: { vengefulness: 0.1 } }), p);
});
