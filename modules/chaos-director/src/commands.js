/**
 * Команды зрителей в тексте доната или чата.
 *
 * Команда — первое слово, начинающееся с «!», в любом месте сообщения (донат часто начинается с приветствия):
 *   «!немезида агрессия Гриша» — немезида с чертой «агрессия» по имени «Гриша» (имя необязательно);
 *   «!угроза» — всплеск угрозы Директора;
 *   «!приманка» — акустическая приманка для Вардена;
 *   «!проклятие еда» / «!проклятие хотбар» — проклятие инвентаря (вариант необязателен);
 *   «!мутация берсерк | сталкер | охотник» — временная мутация характера ближайшего босса;
 *   «!голосование» — голосование чата «выбери пытку»;
 *   «!насмешка текст» — моб передаёт боту насмешку зрителя;
 *   «!1» … «!9» — голос в идущем голосовании.
 * Регистр и «ё» не важны, у каждой команды есть английские синонимы. Аргументы — до следующей команды.
 */

import { head } from "../../core/src/text.js";

const norm = (s) => String(s).toLowerCase().replace(/ё/g, "е");
const bare = (w) => norm(w).replace(/[^\p{L}\p{N}_-]/gu, "");

export const EFFECT_WORDS = Object.freeze({
  nemesis: ["немезида", "немезис", "nemesis"],
  menace_surge: ["угроза", "страх", "паника", "menace", "panic", "fear"],
  warden_lure: ["приманка", "варден", "lure", "warden"],
  inventory_curse: ["проклятие", "подмена", "curse"],
  boss_mutation: ["мутация", "mutation", "mutate"],
  vote_torture: ["голосование", "пытка", "vote", "torture"],
  taunt: ["насмешка", "дразнилка", "taunt"],
});

/** Черта немезиды — ключ TRAITS Системы A. */
export const TRAIT_WORDS = Object.freeze({
  aggression: ["агрессия", "агрессивный", "агрессивная", "злой", "злая", "aggression", "aggressive"],
  cunning: ["хитрость", "хитрый", "хитрая", "cunning", "sly"],
  sadism: ["садизм", "садист", "садистка", "sadism", "sadist"],
  vengefulness: ["месть", "мстительность", "мститель", "мстительный", "revenge", "vengeful"],
  cowardice: ["трусость", "трус", "трусиха", "coward", "cowardice"],
  thrill: ["азарт", "азартный", "thrill", "reckless"],
  teamwork: ["стая", "командность", "вожак", "pack", "teamwork"],
  curiosity: ["любопытство", "любопытный", "curious", "curiosity"],
});

/** Мутация — ключ MUTATION_PRESETS Системы A. */
/**
 * Свободный текст зрителя в аргументах команды: его нельзя проверить словарём, и он попадает в мир (имя
 * немезиды над мобом, насмешка) и на оверлей. Остальные аргументы — слова из словарей ниже.
 */
export const FREE_TEXT_ARGS = Object.freeze({ nemesis: Object.freeze(["name"]), taunt: Object.freeze(["text"]) });

/** Есть ли у разобранной команды свободный текст (имя немезиды, текст насмешки). */
export function hasFreeText(cmd) {
  const keys = cmd?.effect ? FREE_TEXT_ARGS[cmd.effect] : null;
  return !!keys && keys.some((k) => typeof cmd.args?.[k] === "string" && cmd.args[k].length > 0);
}

export const MUTATION_WORDS = Object.freeze({
  berserker: ["берсерк", "berserk", "berserker"],
  stalker: ["сталкер", "stalker"],
  food_hunter: ["охотник", "еда", "голод", "food", "hunter", "food_hunter"],
});

export const CURSE_WORDS = Object.freeze({
  rotten_food: ["еда", "гниль", "тухлятина", "food", "rotten"],
  shuffle_hotbar: ["хотбар", "перемешать", "путаница", "hotbar", "shuffle"],
});

function lookup(table, word) {
  for (const [key, words] of Object.entries(table)) if (words.includes(word)) return key;
  return null;
}

const COMMAND = /(?:^|[\s,.;:()])!([\p{L}\p{N}_]+)/u;

/**
 * @param {string} message
 * @returns {{effect: string, args: object}|{vote: number}|null}
 */
export function parseCommand(message) {
  const text = String(message ?? "");
  const m = COMMAND.exec(text);
  if (!m) return null;
  const word = norm(m[1]);
  if (/^[1-9]$/.test(word)) return { vote: Number(word) };
  const effect = lookup(EFFECT_WORDS, word);
  if (!effect) return null;
  const rest = text
    .slice(m.index + m[0].length)
    .split(/\s+/)
    .filter(Boolean);
  const next = rest.findIndex((w) => w.startsWith("!"));
  if (next >= 0) rest.length = next;
  const args = {};
  switch (effect) {
    case "nemesis": {
      const i = rest.findIndex((w) => lookup(TRAIT_WORDS, bare(w)));
      if (i >= 0) {
        args.trait = lookup(TRAIT_WORDS, bare(rest[i]));
        rest.splice(i, 1);
      }
      const name = rest.join(" ").trim();
      if (name) args.name = head(name, 40);
      break;
    }
    case "boss_mutation": {
      const w = rest.find((x) => lookup(MUTATION_WORDS, bare(x)));
      if (w) args.archetype = lookup(MUTATION_WORDS, bare(w));
      break;
    }
    case "inventory_curse": {
      const w = rest.find((x) => lookup(CURSE_WORDS, bare(x)));
      if (w) args.variant = lookup(CURSE_WORDS, bare(w));
      break;
    }
    case "taunt": {
      const t = rest.join(" ").trim();
      if (t) args.text = head(t, 200);
      break;
    }
    default:
      break;
  }
  return { effect, args };
}
