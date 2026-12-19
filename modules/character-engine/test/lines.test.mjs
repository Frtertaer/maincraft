import { test } from "node:test";
import assert from "node:assert/strict";
import { makePersona, ARCHETYPES } from "../src/persona.js";
import { EMOTIONS } from "../src/emotion.js";
import { INTENTS } from "../src/intent.js";
import { TACTICS } from "../src/memory.js";
import { fallbackLine, sanitizeText, isSafeText, sanitizeName, baseOfLine, SITUATIONS, MAX_LINE } from "../src/lines.js";
import { buildUserPrompt, parseReply, SYSTEM_PROMPT } from "../src/prompt.js";

/** Личности всех архетипов (первые попавшиеся среди сидов). */
function personasByArchetype() {
  const out = {};
  for (let i = 0; Object.keys(out).length < Object.keys(ARCHETYPES).length && i < 5000; i++) {
    const p = makePersona({ seed: "lines", entityId: i, kind: ["zombie", "skeleton", "creeper", "spider", "enderman"][i % 5] });
    out[p.archetype] ??= p;
  }
  return Object.values(out);
}

test("Фолбэк-реплики: все ситуации × приёмы × намерения × эмоции × архетипы — без пропусков, короткие, безопасные", () => {
  const personas = personasByArchetype();
  assert.equal(personas.length, Object.keys(ARCHETYPES).length);
  let count = 0;
  for (const persona of personas) {
    for (const situation of SITUATIONS) {
      for (const tactic of [null, ...TACTICS]) {
        for (const intent of INTENTS) {
          for (const emotion of EMOTIONS) {
            for (const n of [1, 2]) {
              const { line, thought } = fallbackLine({ persona, situation, tactic, intent, emotion, player: "Steve", n });
              for (const s of [line, thought]) {
                assert.ok(s.length > 1 && s.length <= MAX_LINE, `${situation}/${intent}: «${s}»`);
                assert.ok(!/[{}]/.test(s), `подстановка не заполнена: «${s}»`);
                assert.ok(isSafeText(s), `фильтр стрима отверг свою же реплику: «${s}»`);
                assert.equal(s, sanitizeText(s), `реплика не нормализована: «${s}»`);
              }
              count++;
            }
          }
        }
      }
    }
  }
  assert.ok(count > 10_000);
});

test("Фолбэк-реплики детерминированы, разнообразны и не повторяются подряд", () => {
  const persona = makePersona({ seed: "dev", entityId: 3, kind: "zombie" });
  const args = { persona, situation: "cheese_detected", tactic: "pillar", intent: "hunt", emotion: "irritation", player: "Steve" };
  assert.deepEqual(fallbackLine({ ...args, n: 7 }), fallbackLine({ ...args, n: 7 }));
  const seen = new Set();
  for (let n = 0; n < 30; n++) seen.add(fallbackLine({ ...args, n }).line);
  assert.ok(seen.size >= 4, `разных реплик ${seen.size}`);
  let last = null;
  for (let n = 0; n < 200; n++) {
    const { line } = fallbackLine({ ...args, n, lastLine: last });
    assert.notEqual(baseOfLine(line), baseOfLine(last), "та же реплика, пусть и с другим возгласом");
    last = line;
  }
  const byTactic = (tactic) => new Set(Array.from({ length: 40 }, (_, n) => baseOfLine(fallbackLine({ ...args, tactic, n }).line)));
  const pillar = byTactic("pillar");
  for (const tactic of ["moat", "doorway", "kite", "shield"]) {
    for (const s of byTactic(tactic)) assert.ok(!pillar.has(s), `реплика «${s}» про ${tactic} совпала с репликой про столб`);
  }
});

test("Фильтр стрима: чистит разметку и управляющие символы, отвергает ссылки, мат и выход из роли", () => {
  assert.equal(sanitizeText('  «**Стой**,\n\tигрок!»  '), "Стой, игрок!");
  assert.equal(sanitizeText(`— Тихо${String.fromCharCode(0x200b)}…`), "Тихо…");
  assert.equal(sanitizeText("а".repeat(300)).length, MAX_LINE);
  assert.ok(sanitizeText("слово ".repeat(40)).endsWith("…"));
  assert.equal(sanitizeText(42), "");

  for (const ok of ["Ребята, небо падает!", "Убежище не спасёт.", "Сукно, хутор и команда.", "Себя береги, Стив."]) assert.ok(isSafeText(ok), ok);
  for (const bad of [
    "Заходи на https://example.com",
    "Смотри www.example.org",
    "Пиши @streamer",
    "Как языковая модель, я не могу",
    "Я всего лишь ИИ",
    "I am an AI model",
    "Ты " + "су" + "ка",
    "Ну ты и " + "му" + "дак",
    "What the " + "fu" + "ck",
  ]) {
    assert.ok(!isSafeText(bad), bad);
  }

  assert.equal(sanitizeName("  Вася_2000!!! "), "Вася_2000");
  assert.equal(sanitizeName("Очень-очень длинное имя донатера"), "Очень-очень длинное имя");
  assert.equal(sanitizeName("   "), null);
  assert.equal(sanitizeName("су" + "ка"), null);
  assert.equal(sanitizeName(null), null);
  assert.equal(sanitizeName("vk.com/spam"), null, "ссылка не становится именем после чистки точек");
  assert.equal(sanitizeName("@streamer"), null, "упоминание — тоже");
});

test("Промпт: карточка моба, ситуация и приём; без ключей и пустых значений", () => {
  const persona = makePersona({ seed: "dev", entityId: 9, kind: "skeleton" });
  const user = buildUserPrompt({
    persona,
    traits: { ...persona.traits, sadism: 0.9 },
    archetype: "sadist",
    emotions: { calm: 0.2, interest: 0.1, irritation: 0.6, rage: 0.4, fear: 0.05, triumph: 0.3, paranoia: 0.1 },
    intent: "taunt",
    situation: "cheese_detected",
    tactic: "pillar",
    player: "Steve",
    grudge: { level: 0.7, tactic: "pillar" },
    recent: ["ранен", "игрок хитрит"],
    lastLine: "Спускайся!",
  });
  for (const s of [persona.name, "Садист", "садизм очень высокая", ...persona.likes, ...persona.hates, ...persona.fears, "раздражение 60%", "издёвка", "Steve", "Обида на игрока: 70%", "столб", "Спускайся!"]) {
    assert.ok(user.includes(s), `нет «${s}» в промпте:\n${user}`);
  }
  assert.ok(!/undefined|null|NaN/.test(user));
  assert.match(SYSTEM_PROMPT, /JSON/);
  for (const i of INTENTS.filter((x) => x !== "none")) assert.ok(SYSTEM_PROMPT.includes(i));
});

test("Разбор ответа LLM: JSON внутри текста, проверка фильтром, повтор, неизвестное намерение", () => {
  assert.deepEqual(parseReply('{"line": "Спускайся со столба!", "thought": "Он устанет.", "intent": "ambush"}'), {
    line: "Спускайся со столба!",
    thought: "Он устанет.",
    intent: "ambush",
  });
  assert.deepEqual(parseReply('Вот ответ: {"line": "Хм.", "intent": "dance"} конец'), { line: "Хм.", thought: null, intent: null });
  assert.equal(parseReply("просто текст"), null);
  assert.equal(parseReply('{"line": "'), null);
  assert.equal(parseReply('{"thought": "нет реплики"}'), null);
  assert.equal(parseReply('{"line": "Заходи на www.example.org"}'), null);
  assert.equal(parseReply('{"line": "Опять ты!"}', { lastLine: "Опять ты!" }), null);
  const long = parseReply(JSON.stringify({ line: "очень ".repeat(50), thought: "ok" }));
  assert.ok(long.line.length <= MAX_LINE && long.line.endsWith("…"));
  assert.equal(parseReply('{"line": "Стой!", "thought": "Я — ИИ"}').thought, null, "небезопасная мысль отбрасывается");
});
