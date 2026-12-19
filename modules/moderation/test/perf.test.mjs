/**
 * Время фильтра (M15): проверка идёт на каждый донат и имя, синхронно в обработчике вебхука.
 * Пороги жёсткие только в замере (npm run test:perf, MAINCRAFT_PERF=1); в общем прогоне — запас ×10.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { scan, Moderator } from "../src/index.js";

const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);
const BENIGN = readFileSync(new URL("./fixtures/benign.txt", import.meta.url), "utf8").split("\n").filter(Boolean);
/** Атаки длиной до предела Moderator (MODERATION.maxInput, 600 знаков): длиннее текст обрезается до проверки. */
const HOSTILE = [
  "н а х у й  т в о й  с т р и м  и  в с е х  т в о и х  з р и т е л е й  з а х о д и  н а  v k . c c / a b c  и  1 x b e t",
  "ху\u200bй 𝐟𝐮𝐜𝐤 ｆｕｃｋ х̷у̷й̷ пиzдa бл@дь f.u.c.k zalupa n i g g e r +7 999 123-45-67 4276 1234 5678 9012 discord. gg/abc",
  "a".repeat(600),
  "лол ".repeat(150),
  "а б в г д е ж з и к л м н о п р с т у ф х ц ч ш щ э ю я ".repeat(11).slice(0, 600),
  "fu ck ab cd ".repeat(50),
  "4@!|$0(3+7#1%".repeat(46),
];

function p99(fn, inputs, rounds) {
  const ms = [];
  for (let r = 0; r < rounds; r++) {
    for (const t of inputs) {
      const t0 = performance.now();
      fn(t);
      ms.push(performance.now() - t0);
    }
  }
  ms.sort((a, b) => a - b);
  return { p50: ms[Math.floor(ms.length * 0.5)], p99: ms[Math.floor(ms.length * 0.99)], max: ms.at(-1) };
}

test("проверка правилами: обычный донат p99 < 2 мс, атака до 600 знаков p99 < 10 мс", () => {
  for (const t of [...BENIGN, ...HOSTILE]) scan(t); // прогрев JIT
  const benign = p99((t) => scan(t), BENIGN, 5);
  const hostile = p99((t) => scan(t), HOSTILE, 20);
  if (PERF) console.log(`scan: обычные p50 ${benign.p50.toFixed(3)} p99 ${benign.p99.toFixed(3)} мс; атаки p50 ${hostile.p50.toFixed(3)} p99 ${hostile.p99.toFixed(3)} max ${hostile.max.toFixed(3)} мс`);
  assert.ok(benign.p99 < budget(2), `обычные p99 ${benign.p99.toFixed(3)} мс`);
  assert.ok(hostile.p99 < budget(10), `атаки p99 ${hostile.p99.toFixed(3)} мс`);
});

test("весь submit с очередью: p99 < 3 мс на донат", () => {
  let t = 0;
  const m = new Moderator({ now: () => t });
  const inputs = [...BENIGN, ...HOSTILE.slice(0, 2)];
  let i = 0;
  const r = p99(
    (text) => {
      t += 1000;
      m.submit({ id: `p${i++}`, text, donor: `donor${i % 50}` });
      m.tick();
    },
    inputs,
    5,
  );
  if (PERF) console.log(`submit: p50 ${r.p50.toFixed(3)} p99 ${r.p99.toFixed(3)} мс`);
  assert.ok(r.p99 < budget(3), `submit p99 ${r.p99.toFixed(3)} мс`);
});

test("прогрев: в свежем процессе первый донат после запуска не ждёт компиляции правил (< 30 мс)", () => {
  // свежий процесс: в этом выражения уже скомпилированы предыдущими тестами
  const code = `
    const { Moderator } = await import(${JSON.stringify(new URL("../src/moderator.js", import.meta.url).href)});
    const m = new Moderator({ params: { ttsDelayMs: 0 } });
    const t0 = performance.now();
    m.name("Вася");
    m.submit({ id: "1", text: "привет стример, удачи в забеге!", donor: "Вася" });
    console.log(JSON.stringify({ warmMs: m.warmMs, firstMs: performance.now() - t0 }));`;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" }).trim());
  if (PERF) console.log(`прогрев ${out.warmMs} мс при запуске; первый донат ${out.firstMs.toFixed(1)} мс`);
  assert.ok(out.warmMs > 0, "прогрев идёт в конструкторе");
  assert.ok(out.firstMs < budget(30), `первый донат ${out.firstMs.toFixed(1)} мс`);
});
