import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeText, isSafeText, sanitizeName, clip, MAX_TEXT } from "../src/text.js";
import * as index from "../src/index.js";

test("Фильтр стрима: чистит разметку и управляющие символы, отвергает ссылки, мат и выход из роли", () => {
  assert.equal(sanitizeText('  «**Стой**,\n\tигрок!»  '), "Стой, игрок!");
  assert.equal(sanitizeText(`— Тихо${String.fromCharCode(0x200b)}…`), "Тихо…");
  assert.equal(sanitizeText("а".repeat(300)).length, MAX_TEXT);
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

test("Обрезка по слову: короткое — как есть, длинное — по пробелу, если он не слишком рано, иначе посреди слова", () => {
  assert.equal(clip("коротко", 10), "коротко");
  assert.equal(clip("один два три четыре", 12), "один два…");
  assert.equal(clip("оченьдлинноеслово", 8), "оченьдл…");
  assert.equal(index.sanitizeText, sanitizeText, "фильтр доступен и из modules/core/src/index.js");
});
