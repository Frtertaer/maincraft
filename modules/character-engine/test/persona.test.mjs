import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRAITS,
  TOPICS,
  ARCHETYPES,
  MUTATION_PRESETS,
  makePersona,
  archetypeOf,
  mutateTraits,
  toAppCharacterFields,
  fromAppTraits,
} from "../src/persona.js";
import { EmotionState, baseline, EMOTIONS, TAU } from "../src/emotion.js";
import { GrudgeMemory } from "../src/memory.js";

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

test("Личность детерминирована от (seed, entityId, kind) и различается между сидами", () => {
  const a = makePersona({ seed: "dev", entityId: 42, kind: "zombie" });
  const b = makePersona({ seed: "dev", entityId: 42, kind: "zombie" });
  const c = makePersona({ seed: "dx", entityId: 42, kind: "zombie" });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.traits, c.traits);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.traits));
  assert.deepEqual(Object.keys(a.traits), TRAITS);
  for (const t of TRAITS) assert.ok(a.traits[t] >= 0 && a.traits[t] <= 1);
  const topics = [...a.likes, ...a.hates, ...a.fears];
  assert.equal(new Set(topics).size, 5, "любит, ненавидит и боится — разные темы");
  for (const x of topics) assert.ok(TOPICS.includes(x));
  assert.match(a.name, /^\p{Lu}\p{Ll}+$/u);
});

test("Склонности видов сдвигают средние черты (3000 личностей на вид)", () => {
  const sample = (kind) => Array.from({ length: 3000 }, (_, i) => makePersona({ seed: "dev", entityId: i, kind }).traits);
  const zombie = sample("zombie");
  const creeper = sample("creeper");
  const avg = (xs, t) => mean(xs.map((x) => x[t]));
  // KIND_BIAS: aggression +0.15 / −0.1, thrill 0 / +0.2; σ среднего ≈ 0.18/√3000 ≈ 0.0033 (обрезка по [0,1] немного сжимает)
  assert.ok(Math.abs(avg(zombie, "aggression") - avg(creeper, "aggression") - 0.25) < 0.03);
  assert.ok(avg(creeper, "thrill") - avg(zombie, "thrill") > 0.17);
  assert.ok(Math.abs(avg(zombie, "curiosity") - 0.5) < 0.02, "черта без склонности остаётся около 0.5");
});

test("Архетип — ближайший профиль; на 5000 личностях встречаются все девять", () => {
  const base = Object.fromEntries(TRAITS.map((t) => [t, 0.5]));
  assert.equal(archetypeOf({ ...base, aggression: 0.95, cowardice: 0.05 }), "berserker");
  assert.equal(archetypeOf({ ...base, teamwork: 0.95 }), "packleader");
  assert.equal(archetypeOf({ ...base, cowardice: 0.95, aggression: 0.2 }), "coward");
  assert.equal(archetypeOf({ ...base, vengefulness: 0.95 }), "avenger");
  const counts = {};
  for (let i = 0; i < 5000; i++) {
    const p = makePersona({ seed: "dy", entityId: i, kind: ["zombie", "skeleton", "spider", "creeper", "enderman"][i % 5] });
    counts[p.archetype] = (counts[p.archetype] ?? 0) + 1;
  }
  for (const a of Object.keys(ARCHETYPES)) assert.ok((counts[a] ?? 0) >= 50, `${a}: ${counts[a] ?? 0}`);
});

test("Мутация характера тянет черты к пресету и не трогает остальные", () => {
  const p = makePersona({ seed: "dev", entityId: 5, kind: "warden" });
  const full = mutateTraits(p.traits, "berserker", 1);
  for (const [t, v] of Object.entries(MUTATION_PRESETS.berserker)) assert.equal(full[t], v);
  assert.equal(full.teamwork, p.traits.teamwork);
  const half = mutateTraits(p.traits, "stalker", 0.5);
  assert.ok(Math.abs(half.cunning - (p.traits.cunning + 0.9) / 2) < 1e-4);
  assert.deepEqual({ ...mutateTraits(p.traits, "food_hunter", 0) }, { ...p.traits });
  assert.throws(() => mutateTraits(p.traits, "nope"));
});

test("Совместимость с персонажами приложения: Traits 0..100, dislikes, fears", () => {
  for (let i = 0; i < 200; i++) {
    const p = makePersona({ seed: "dev", entityId: i, kind: "skeleton" });
    const app = toAppCharacterFields(p);
    assert.deepEqual(Object.keys(app.traits), ["friendliness", "humor", "courage", "talkativeness", "curiosity"]);
    for (const v of Object.values(app.traits)) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100);
    assert.equal(app.traits.courage, Math.round((1 - p.traits.cowardice) * 100));
    assert.deepEqual(app.dislikes, [...p.hates]);
    assert.deepEqual(app.fears, [...p.fears]);
  }
  const brave = fromAppTraits({ friendliness: 90, humor: 50, courage: 100, talkativeness: 80, curiosity: 30 });
  const coward = fromAppTraits({ friendliness: 10, humor: 50, courage: 0, talkativeness: 20, curiosity: 30 });
  assert.equal(brave.cowardice, 0);
  assert.equal(coward.cowardice, 1);
  assert.ok(brave.teamwork > coward.teamwork && coward.aggression > 0.3 && coward.sadism > brave.sadism);
  for (const v of Object.values(brave)) assert.ok(v >= 0 && v <= 1);
});

test("Эмоции: базовый уровень от черт, импульсы с учётом черт, релаксация по экспоненте", () => {
  const avg = Object.fromEntries(TRAITS.map((t) => [t, 0.5]));
  const coward = { ...avg, cowardice: 0.9 };
  const brave = { ...avg, cowardice: 0.1 };
  assert.ok(baseline(coward).fear > baseline(brave).fear);
  assert.ok(baseline(coward).paranoia > baseline(brave).paranoia);

  const c = new EmotionState(coward);
  const b = new EmotionState(brave);
  const f0c = c.fear;
  const f0b = b.fear;
  c.apply("hurt", { hpFrac: 0.3 });
  b.apply("hurt", { hpFrac: 0.3 });
  assert.ok(c.fear - f0c > b.fear - f0b, "трусливого рана пугает сильнее");
  const mild = new EmotionState(coward);
  mild.apply("hurt", { hpFrac: 0.9 });
  assert.ok(c.fear > mild.fear, "чем меньше здоровья, тем сильнее страх");

  // ровно одна постоянная времени: отклонение умножается на e⁻¹
  const e = new EmotionState(avg);
  e.apply("taunted", {});
  const dev0 = e.rage - e.base.rage;
  e.decay(TAU.rage);
  assert.ok(Math.abs(e.rage - e.base.rage - dev0 / Math.E) < 1e-12);
  e.decay(1000);
  for (const k of EMOTIONS) assert.ok(Math.abs(e[k] - e.base[k]) < 1e-6, k);

  const s = new EmotionState(coward);
  for (let i = 0; i < 50; i++) s.apply("hurt", { hpFrac: 0 });
  assert.equal(s.fear, 1);
  assert.equal(s.calm, 0);
});

test("Эмоции: ненавистный приём злит сильнее, страшная тема пугает, ведущая эмоция", () => {
  const avg = Object.fromEntries(TRAITS.map((t) => [t, 0.5]));
  const hater = { likes: ["золото", "ночь"], hates: ["высота", "мясо"], fears: ["огонь"] };
  const neutral = { likes: ["золото", "ночь"], hates: ["хлеб", "мясо"], fears: ["огонь"] };
  const h = new EmotionState(avg, hater);
  const n = new EmotionState(avg, neutral);
  h.apply("cheese_detected", { tactic: "pillar" });
  n.apply("cheese_detected", { tactic: "pillar" });
  assert.ok(h.irritation > n.irritation + 0.1 && h.rage > n.rage);
  const f = new EmotionState(avg, hater);
  const f0 = f.fear;
  f.apply("topic_seen", { topic: "огонь" });
  assert.ok(f.fear >= f0 + 0.2 - 1e-12);

  const d = new EmotionState(avg, hater);
  assert.equal(d.dominant(), "calm");
  d.apply("player_died", {});
  assert.equal(d.dominant(), "triumph");
  const q = new EmotionState({ ...avg, cowardice: 0.9 }, hater);
  q.apply("hurt", { hpFrac: 0.1 });
  assert.equal(q.dominant(), "fear");
});

test("Память обид: растёт с уроном, гаснет со временем, мстительный помнит дольше", () => {
  const m = new GrudgeMemory();
  m.record("hurt", { by: "steve", amount: 4 }, 0);
  const l1 = m.level("steve", 0, 0.5);
  m.record("hurt", { by: "steve", amount: 8 }, 1);
  const l2 = m.level("steve", 1, 0.5);
  assert.ok(l2 > l1 && l1 > 0);
  assert.equal(m.level("alex", 1, 0.5), 0);
  assert.ok(m.level("steve", 601, 0.9) > m.level("steve", 601, 0.1) * 1.5, "мстительный помнит дольше");
  assert.ok(m.level("steve", 3601, 0.5) < 0.01);

  m.record("cheese_detected", { by: "steve", tactic: "pillar" }, 2);
  m.record("cheese_detected", { by: "steve", tactic: "pillar" }, 3);
  m.record("cheese_detected", { by: "steve", tactic: "kite" }, 4);
  assert.equal(m.favoriteTactic("steve"), "pillar");
  m.record("taunted", { by: "alex" }, 5);
  assert.equal(m.top(5, 0.5).id, "steve");

  const r = GrudgeMemory.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  assert.equal(r.level("steve", 10, 0.5), m.level("steve", 10, 0.5));
  assert.equal(r.favoriteTactic("steve"), "pillar");

  const small = new GrudgeMemory({ maxOffenders: 2 });
  small.record("hurt", { by: "a", amount: 1 }, 0);
  small.record("hurt", { by: "b", amount: 1 }, 1);
  small.record("hurt", { by: "c", amount: 1 }, 2);
  assert.deepEqual([...small.offenders.keys()].sort(), ["b", "c"], "самый давний обидчик забыт");
});
