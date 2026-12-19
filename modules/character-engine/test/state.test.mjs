import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../core/src/rng.js";
import { TRAITS } from "../src/persona.js";
import { EMOTIONS } from "../src/emotion.js";
import { INTENTS, chooseIntent, HYSTERESIS } from "../src/intent.js";
import { personaState, NEUTRAL_STATE, BRAIN_ACTIONS, WEIGHT_RANGE, PERSONA_STATE_RANGES } from "../src/modulate.js";

const avgTraits = () => Object.fromEntries(TRAITS.map((t) => [t, 0.5]));
const calmEmotions = () => ({ calm: 0.55, interest: 0.15, irritation: 0.05, rage: 0.02, fear: 0.05, triumph: 0.02, paranoia: 0.05 });

test("PersonaState: только числа в диапазонах при любых чертах и эмоциях (10 000 случайных)", () => {
  const rng = new Rng("persona-state-fuzz");
  for (let i = 0; i < 10_000; i++) {
    const t = Object.fromEntries(TRAITS.map((k) => [k, rng.float()]));
    const e = Object.fromEntries(EMOTIONS.map((k) => [k, rng.float()]));
    const s = personaState(t, e, { intent: rng.pick(INTENTS), grudge: rng.range(-0.5, 1.5) });
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.weights) && Object.isFrozen(s.traits) && Object.isFrozen(s.emotions));
    assert.deepEqual(Object.keys(s.weights), BRAIN_ACTIONS);
    for (const v of Object.values(s.weights)) assert.ok(v >= WEIGHT_RANGE[0] && v <= WEIGHT_RANGE[1], `${v}`);
    for (const [k, [lo, hi]] of Object.entries(PERSONA_STATE_RANGES)) assert.ok(s[k] >= lo && s[k] <= hi, `${k}=${s[k]}`);
    assert.ok(Number.isInteger(s.intent) && s.intent >= 0 && s.intent < INTENTS.length);
    const walk = (o) => {
      for (const v of Object.values(o)) {
        if (v && typeof v === "object") walk(v);
        else assert.equal(typeof v, "number");
      }
    };
    walk(s);
  }
});

test("PersonaState: нейтральная сущность не меняет веса, черты наклоняют их в нужную сторону", () => {
  for (const k of BRAIN_ACTIONS) assert.equal(NEUTRAL_STATE.weights[k], 1);
  const e = calmEmotions();
  const at = (patch) => personaState({ ...avgTraits(), ...patch }, e);
  assert.ok(at({ cowardice: 0.9 }).weights.retreat > at({ cowardice: 0.1 }).weights.retreat);
  assert.ok(at({ cowardice: 0.9 }).retreatHp > at({ cowardice: 0.1 }).retreatHp);
  assert.ok(at({ aggression: 0.9 }).weights.attack > at({ aggression: 0.1 }).weights.attack);
  assert.ok(at({ cunning: 0.9 }).weights.flank > at({ cunning: 0.1 }).weights.flank);
  assert.ok(at({ cunning: 0.9 }).weights.ambush > at({ cunning: 0.1 }).weights.ambush);
  assert.ok(at({ teamwork: 0.9 }).weights.call > at({ teamwork: 0.1 }).weights.call);
  assert.ok(at({ sadism: 0.9 }).weights.harass > at({ sadism: 0.1 }).weights.harass);
  assert.ok(at({ curiosity: 0.9 }).weights.investigate > at({ curiosity: 0.1 }).weights.investigate);
  assert.ok(at({ thrill: 0.9 }).risk > at({ thrill: 0.1 }).risk);
  const scared = personaState(avgTraits(), { ...e, fear: 0.9 });
  assert.ok(scared.weights.retreat > 1.3 && scared.weights.attack < 1, "страх тянет к отступлению");
  const angry = personaState(avgTraits(), { ...e, rage: 0.9 });
  assert.ok(angry.weights.attack > 1.3 && angry.weights.retreat < 1, "ярость тянет в атаку");
  assert.ok(personaState(avgTraits(), e, { intent: "flee" }).weights.retreat > personaState(avgTraits(), e).weights.retreat);
});

test("Намерения: бегство при страхе и ранах, месть при обиде, без союзников стаю не зовут", () => {
  const t = avgTraits();
  const e = calmEmotions();
  assert.equal(chooseIntent(t, e, { targetKnown: false }), "none");
  assert.equal(chooseIntent({ ...t, aggression: 0.9 }, { ...e, rage: 0.5 }, { targetKnown: true, targetVisible: true }), "hunt");
  assert.equal(chooseIntent({ ...t, cowardice: 0.8 }, { ...e, fear: 0.9 }, { targetKnown: true, hpFrac: 0.2 }), "flee");
  assert.equal(chooseIntent({ ...t, vengefulness: 0.95 }, { ...e, rage: 0.5 }, { targetKnown: true, grudge: 0.9 }), "revenge");
  assert.equal(chooseIntent({ ...t, teamwork: 0.95 }, { ...e, fear: 0.4 }, { targetKnown: true, allies: 3 }), "call_pack");
  assert.notEqual(chooseIntent({ ...t, teamwork: 0.95 }, { ...e, fear: 0.4 }, { targetKnown: true, allies: 0 }), "call_pack");
  assert.equal(chooseIntent(t, e, { targetKnown: true, archetype: "food_hunter", playerEating: true }), "feast");
});

test("Намерения: гистерезис держит текущее, подсказка LLM ограничена", () => {
  const t = { ...avgTraits(), aggression: 0.7, cunning: 0.62 };
  const e = calmEmotions();
  const ctx = { targetKnown: true, targetVisible: true };
  const fresh = chooseIntent(t, e, ctx, "none");
  assert.equal(fresh, "hunt");
  // hunt ≈ 0.4+0.35+0.006+0.03 = 0.786; stalk ≈ 0.2+0.31+0+0.01 = 0.52; с подсказкой stalk 0.82 —
  // без гистерезиса подсказка перевесила бы, но текущему hunt засчитывается +HYSTERESIS
  assert.equal(chooseIntent(t, e, ctx, "none", "stalk"), "stalk");
  assert.equal(chooseIntent(t, e, ctx, "hunt", "stalk"), "hunt");
  // близкий выбор: ambush чуть хуже stalk, подсказка его перевешивает
  const close = { ...avgTraits(), aggression: 0.3, cunning: 0.7 };
  const ctxHidden = { targetKnown: true, targetVisible: false };
  const plain = chooseIntent(close, e, ctxHidden, "none");
  assert.equal(plain, "stalk");
  assert.equal(chooseIntent(close, e, ctxHidden, "none", "ambush"), "ambush");
  // гистерезис: hunt ≈ 0.711 лучше stalk ≈ 0.66 меньше чем на HYSTERESIS — текущее stalk остаётся
  const near = { ...avgTraits(), aggression: 0.55, cunning: 0.6 };
  assert.equal(HYSTERESIS, 0.1);
  assert.equal(chooseIntent(near, e, ctxHidden, "none"), "hunt");
  assert.equal(chooseIntent(near, e, ctxHidden, "stalk"), "stalk");
  // а ambush (0.51 против stalk 0.71) гистерезис не удержит
  assert.equal(chooseIntent(close, e, ctxHidden, "ambush"), "stalk");
});
