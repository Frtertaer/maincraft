/**
 * Числа словами (M15, раунд 1 критика): телефон, продиктованный словами, обходил правила личных данных — те ищут
 * цифры. «восемь девять один шесть пять пять пять…», «восемь девятьсот шестнадцать сто двадцать три сорок пять
 * шестьдесят семь», «eight nine one six…», «double five» → цифры. Система B: чистая функция над словами фразы
 * (normalize.phrase: свёрнутые слова, ё → е, й → и; слова из одних цифр — как есть).
 *
 * Слова-числа подряд собираются в группы, как их произносят: сотни, затем десятки или «-надцать», затем единицы
 * («девятьсот шестнадцать» → 916, «сорок пять» → 45); что не продолжает группу, начинает следующую («восемь
 * девять» → 89). Слова из цифр («8 916 сто двадцать три…») продолжают ту же цепочку. Счёт и обратный отсчёт
 * («один два три четыре…», «десять девять восемь…», «сто двести триста…») — арифметическая прогрессия частей —
 * помечается counting: это не телефон.
 */

const RU = {
  ноль: 0, нуль: 0,
  один: 1, одна: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16,
  семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600, семьсот: 700, восемьсот: 800,
  девятьсот: 900,
};
const EN = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
/** Слово → число. */
const VALUE = new Map([...Object.entries(RU), ...Object.entries(EN)]);
/** «oh» — ноль только внутри цепочки («five five five oh one»): в начале это междометие. */
const ZERO_INSIDE = new Set(["oh", "o"]);
/** «double five» → 55, «triple seven» → 777. */
const REPEAT = new Map([
  ["double", 2],
  ["triple", 3],
]);
const HUNDRED = "hundred";
/** Таблицы чисел словами: их же берёт порт на Rust (scripts/gen-rust-rules.mjs). */
export const NUMBER_TABLES = Object.freeze({ values: { ...RU, ...EN }, zeroInside: [...ZERO_INSIDE], repeat: Object.fromEntries(REPEAT), hundred: HUNDRED });
const DIGITS = /^\d{1,12}$/;

const kindOf = (v) => (v >= 100 ? "hundred" : v >= 20 ? "ten" : v >= 10 ? "teen" : "unit");

/** Три части и больше с постоянным шагом (и нулевым: «ноль ноль ноль…»). */
function progression(parts) {
  if (parts.length < 3) return false;
  const step = parts[1] - parts[0];
  for (let i = 2; i < parts.length; i++) if (parts[i] - parts[i - 1] !== step) return false;
  return true;
}

/**
 * Цепочки чисел в словах фразы.
 * @param {string[]} words слова фразы по порядку
 * @returns {{from: number, to: number, digits: string, spoken: number, counting: boolean}[]} from/to — номера
 *   первого и последнего слова цепочки; spoken — сколько в ней слов-чисел (цепочки из одних цифр сюда не попадают:
 *   их ищут правила по сырому виду); counting — части идут с постоянным шагом (счёт, отсчёт)
 */
export function spokenNumbers(words) {
  const out = [];
  let run = null;
  let group = null; // {v, open: "h" — после сотен можно десятки и единицы, "t" — после десятков единицы, null}
  let repeat = 0;
  const chunk = (str) => {
    run.digits += str;
    run.parts.push(Number(str));
  };
  const flush = () => {
    if (group) chunk(String(group.v));
    group = null;
  };
  const end = () => {
    if (run) {
      flush();
      if (run.spoken >= 2) out.push({ from: run.from, to: run.to, digits: run.digits, spoken: run.spoken, counting: progression(run.parts) });
    }
    run = null;
    repeat = 0;
  };
  const start = (i) => (run ??= { from: i, to: i, digits: "", spoken: 0, parts: [] });
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (DIGITS.test(w)) {
      start(i);
      flush();
      chunk(w);
      run.to = i;
      repeat = 0;
      continue;
    }
    if (REPEAT.has(w)) {
      // «double» без числа следом — обычное слово: решит следующее слово
      if (i + 1 < words.length && (VALUE.get(words[i + 1]) ?? 99) < 10) {
        start(i);
        flush();
        repeat = REPEAT.get(w);
        run.to = i;
        continue;
      }
      end();
      continue;
    }
    if (w === HUNDRED && group && group.open === null && group.v >= 1 && group.v <= 9) {
      group = { v: group.v * 100, open: "h" };
      run.spoken++;
      run.to = i;
      continue;
    }
    let v = VALUE.get(w);
    if (v === undefined && run && ZERO_INSIDE.has(w)) v = 0;
    if (v === undefined) {
      end();
      continue;
    }
    start(i);
    run.spoken++;
    run.to = i;
    if (repeat) {
      chunk(String(v).repeat(repeat));
      repeat = 0;
      continue;
    }
    const kind = kindOf(v);
    if (group?.open === "h" && kind !== "hundred") {
      group = { v: group.v + v, open: kind === "ten" ? "t" : null };
    } else if (group?.open === "t" && kind === "unit" && v > 0) {
      group = { v: group.v + v, open: null };
    } else {
      flush();
      group = { v, open: kind === "hundred" ? "h" : kind === "ten" ? "t" : null };
    }
  }
  end();
  return out;
}
