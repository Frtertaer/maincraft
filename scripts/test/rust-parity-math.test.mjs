/**
 * Паритет математики Rust ↔ V8 (M17.2): тактика Вардена считает углы, расстояния и траектории, и последний бит
 * результата решает, куда встанет бот. Порт (rust/crates/core/src/math.rs) сверяется с Math того Node, на котором
 * идёт тест: сменится математика в V8 — тест назовёт функцию и аргументы.
 *
 *   cd rust && cargo build -p maincraft-parity && cd .. && node --test scripts/test/rust-parity-math.test.mjs
 *
 * RUST_PARITY_MATH — сколько случайных аргументов на функцию (по умолчанию 20 000).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Rng } from "../../modules/core/src/rng.js";
import { rustJson, skip } from "../rust-parity/binary.mjs";

const COUNT = Number(process.env.RUST_PARITY_MATH || 20_000);
const CHUNK = 2000;

const buf = new DataView(new ArrayBuffer(8));
const hex = (x) => {
  if (Number.isNaN(x)) return "NaN";
  buf.setFloat64(0, x);
  return buf.getBigUint64(0).toString(16).padStart(16, "0");
};
/** Соседнее число: на n единиц последнего разряда дальше от нуля (или ближе к нему). */
const nudge = (x, n) => {
  buf.setFloat64(0, x);
  buf.setBigInt64(0, buf.getBigInt64(0) + BigInt(n));
  return buf.getFloat64(0);
};

const SPECIAL = [0, -0, 1, -1, 0.5, -0.5, 1.5, -1.5, 2.5, 5e-324, -5e-324, 2 ** -27, 2 ** -28, 1e-300, 1e300, 2 ** 53, Infinity, -Infinity, NaN];

/** Углы: игровые, рядом с кратными π/4 (там вычитание съедает разряды), крошечные и до предела порта. */
function angle(rng) {
  const k = rng.int(0, 5);
  if (k === 0) return rng.range(-Math.PI, Math.PI);
  if (k === 1) return rng.range(-100, 100);
  if (k === 2) return nudge((rng.int(1, 200) * Math.PI) / 4, rng.int(-3, 3)) * rng.pick([1, -1]);
  if (k === 3) return rng.range(-1, 1) * 10 ** rng.int(-12, 0);
  if (k === 4) return nudge(rng.int(1, 500_000) * (Math.PI / 2), rng.int(-2, 2));
  return rng.range(-823_000, 823_000);
}
/** Координата, скорость или разность координат. */
function length(rng) {
  const k = rng.int(0, 5);
  if (k === 0) return rng.int(-64, 64);
  if (k === 1) return rng.int(-2048, 2048) / 16;
  if (k === 2) return rng.range(-1, 1) * 10 ** rng.int(-20, 6);
  if (k === 3) return rng.pick(SPECIAL);
  return rng.range(-64, 64);
}
const times = (n, f) => (rng) => Array.from({ length: n }, () => f(rng));

const FUNCTIONS = {
  sin: [Math.sin, times(1, angle)],
  cos: [Math.cos, times(1, angle)],
  atan: [Math.atan, times(1, length)],
  atan2: [Math.atan2, times(2, length)],
  exp: [Math.exp, times(1, (rng) => rng.range(-1, 1) * 10 ** rng.int(-8, 3))],
  // в Rust квадрат — произведение: V8 обязан считать x ** 2 так же
  square: [(x) => x ** 2, times(1, length)],
  hypot2: [Math.hypot, times(2, length)],
  hypot3: [Math.hypot, times(3, length)],
  round: [Math.round, times(1, (rng) => rng.pick([length(rng), rng.int(-100, 100) / 2, nudge(rng.int(1, 100) / 2, rng.int(-1, 1))]))],
  min: [Math.min, times(2, length)],
  max: [Math.max, times(2, length)],
};

for (const [name, [js, args]] of Object.entries(FUNCTIONS)) {
  test(`${name}: те же биты, что у Math этого Node`, { skip }, () => {
    const rng = new Rng(`parity:math:${name}`);
    const arity = args(rng).length;
    // особые значения — во всех сочетаниях, затем случайные
    let cases = [[]];
    for (let i = 0; i < arity; i++) cases = cases.flatMap((x) => SPECIAL.map((y) => [...x, y]));
    // угол больше 2^19·π/2 порт не обещает
    if (name === "sin" || name === "cos") cases = cases.filter(([x]) => !(Math.abs(x) > 823_549 && Number.isFinite(x)));
    for (let i = 0; i < COUNT; i++) cases.push(args(rng));
    const chunks = [];
    for (let i = 0; i < cases.length; i += CHUNK) chunks.push(cases.slice(i, i + CHUNK));
    // NaN на вход — любой: биты самого NaN в JS не определены
    const input = (x) => (Number.isNaN(x) ? "7ff8000000000000" : hex(x));
    const out = rustJson("math", chunks.map((list) => [name, list.map((x) => x.map(input))])).flat();
    assert.equal(out.length, cases.length);
    const wrong = [];
    cases.forEach((x, i) => {
      const want = hex(js(...x));
      if (out[i] !== want) wrong.push(`${name}(${x.map((v) => (Object.is(v, -0) ? "-0" : v)).join(", ")}): JS ${want}, Rust ${out[i]}`);
    });
    assert.equal(wrong.length, 0, `расхождений ${wrong.length} из ${cases.length} (Node ${process.version}, V8 ${process.versions.v8})\n${wrong.slice(0, 5).join("\n")}`);
  });
}
