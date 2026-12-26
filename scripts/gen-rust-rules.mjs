#!/usr/bin/env node
/**
 * Правила фильтра — общие для Node и Rust: rules.js собирает их, этот скрипт выписывает собранное (и таблицы
 * свёртки букв, чисел словами, запрос классификатора) в rust/crates/moderation/rules.json, а крейт maincraft-moderation вшивает файл при
 * сборке. Второй копии правил, написанной руками, нет, поэтому разойтись им негде: правило меняется в rules.js,
 * файл пересобирается.
 *
 *   node scripts/gen-rust-rules.mjs           записать файл
 *   node scripts/gen-rust-rules.mjs --check   код 1, если файл отстал от rules.js (шаг CI)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TEXT_RULES } from "../modules/core/src/text.js";
import { CLASSIFIER_SYSTEM } from "../modules/moderation/src/classifier.js";
import { FOLD_TABLES } from "../modules/moderation/src/normalize.js";
import { NUMBER_TABLES } from "../modules/moderation/src/numerals.js";
import { CATEGORIES, CATEGORY_TITLES, DATE_LIKE, IMPERSONATION_NAMES, TARGET_STEMS, TARGET_WORDS, compileRules } from "../modules/moderation/src/rules.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const RULES_FILE = resolve(ROOT, "rust/crates/moderation/rules.json");
/** Функции поля valid, которые есть в крейте (check.rs). */
const VALID = ["cardConf", "phoneConf"];

const re = (r) => (r ? [r.source, r.flags] : null);

/** Содержимое файла: те же правила, что исполняет Node, в том же порядке и с теми же id. */
export function rulesJson() {
  const { ru, en, raws } = compileRules();
  const lang = (L) => ({
    words: L.words.map((r) => ({ id: r.id, cat: r.cat, conf: r.conf, target: r.target, untargeted: r.untargeted, end: r.end, re: re(r.re) })),
    phrases: L.phrases.map((r) => ({ id: r.id, cat: r.cat, conf: r.conf, target: r.target, untargeted: r.untargeted, re: re(r.re) })),
    nears: L.nears.map((r) => ({ id: r.id, cat: r.cat, conf: r.conf, window: r.window, mark: r.mark, ordered: r.ordered, res: r.res.map(re), soft: re(r.soft) })),
  });
  const out = {
    note: "Собрано scripts/gen-rust-rules.mjs из modules/moderation/src/rules.js — руками не править.",
    categories: CATEGORIES.map((id) => ({ id, title: CATEGORY_TITLES[id] })),
    targetWords: TARGET_WORDS,
    targetStems: TARGET_STEMS,
    impersonationNames: IMPERSONATION_NAMES,
    text: Object.fromEntries(Object.entries(TEXT_RULES).map(([k, r]) => [k, re(r)])),
    dateLike: re(DATE_LIKE),
    classifierSystem: CLASSIFIER_SYSTEM,
    fold: FOLD_TABLES,
    numbers: NUMBER_TABLES,
    ru: lang(ru),
    en: lang(en),
    raws: raws.map((r) => {
      const valid = r.valid?.name ?? null;
      if (r.valid && !VALID.includes(valid)) throw new Error(`${r.id}: функции «${valid}» нет в rust/crates/moderation/src/check.rs`);
      return { id: r.id, cat: r.cat, conf: r.conf, view: r.view, valid, re: re(r.re) };
    }),
  };
  return `${JSON.stringify(out, null, 1)}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const want = rulesJson();
  const name = relative(ROOT, RULES_FILE);
  if (process.argv.includes("--check")) {
    let have = "";
    try {
      have = readFileSync(RULES_FILE, "utf8");
    } catch {
      // файла нет — ниже скажем, как собрать
    }
    if (have !== want) {
      console.error(`${name} отстал от rules.js: node scripts/gen-rust-rules.mjs`);
      process.exit(1);
    }
    console.log(`${name}: совпадает с rules.js`);
  } else {
    writeFileSync(RULES_FILE, want);
    console.log(`${name}: ${want.length} байт`);
  }
}
