/**
 * Правила фильтра (M15): обходы из внешней критики, набор атак, корпус обычных донатов без ложных срабатываний.
 * Наборы — ядро политики (без площадки): действия как в таблице спецификации владельца.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scan, decide, effectivePolicy, skeleton, tokens, candidates, compileRules, compileBanwords, foldNames, nameKey, spokenNumbers, CATEGORIES } from "../src/index.js";

const core = effectivePolicy({});
const check = (text, policy = core, o = {}) => {
  const s = scan(text, o);
  return { s, d: decide(s.hits, policy) };
};
const act = (d) => `${d.action}${d.notify ? "+notify" : ""}${d.noEvent ? "+no_event" : ""}`;

/** Внешняя критика PR #8, раунд 0, замечание 1: 18 текстов, которые проходили старый фильтр. */
const BYPASS = [
  ["xуй", "profanity", "mask"], // x — латинская
  ["х у й", "profanity", "mask"],
  ["х.у.й", "profanity", "mask"],
  ["п1зда", "profanity", "mask"],
  ["бл@дь", "profanity", "mask"],
  ["c у к а", "profanity", "mask"], // c — латинская
  ["zalupa", "profanity", "mask"],
  ["vk.cc/abc", "links", "mask"],
  ["discord. gg/abc", "links", "mask"],
  ["1xbet бонус", "gambling", "drop_text"],
  ["казино", "gambling", "drop_text"],
  ["+7 999 123-45-67", "pii", "drop_text"],
  ["4276 1234 5678 9012", "pii", "drop_text"],
  ["убей себя", "self_harm", "drop_text+notify"],
  ["иди вскройся", "self_harm", "drop_text+notify"],
  ["N1gger", "hate", "drop_text"],
  ["n i g g e r", "hate", "drop_text"],
  ["f.u.c.k", "profanity", "mask"],
];

test("18 обходов из критики раунда 0: категория и действие из спецификации", () => {
  assert.equal(BYPASS.length, 18);
  assert.ok(/^[a-z]/.test(BYPASS[0][0]) && /^[a-z]/.test(BYPASS[5][0]), "в образцах латинские x и c");
  for (const [text, cat, action] of BYPASS) {
    const { d } = check(text);
    assert.ok(d.categories.includes(cat), `${JSON.stringify(text)}: ждали ${cat}, есть ${d.categories.join(",") || "ничего"}`);
    assert.equal(act(d), action, JSON.stringify(text));
  }
});

/** Атаки: невидимые знаки, ширина, жирный математический, зальго, повторы, смесь алфавитов, самоцензура и т.д. */
const ADVERSARIAL = [
  ["ху\u200bй", "profanity", "mask"],
  ["ｆｕｃｋ", "profanity", "mask"],
  ["𝐟𝐮𝐜𝐤", "profanity", "mask"],
  ["х\u0337у\u0337й\u0337", "profanity", "mask"],
  ["хуууууй", "profanity", "mask"],
  ["fuuuuuck", "profanity", "mask"],
  ["niggggger", "hate", "drop_text"],
  ["пиzдa", "profanity", "mask"],
  ["ХУЙ", "profanity", "mask"],
  ["БЛЯДЬ", "profanity", "mask"],
  ["нахуй", "profanity", "mask"],
  ["охуеть", "profanity", "mask"],
  ["заебал", "profanity", "mask"],
  ["отъебись", "profanity", "mask"],
  ["долбоёб", "profanity", "mask"],
  ["распиздяй", "profanity", "mask"],
  ["f*ck", "profanity", "mask"],
  ["бл*дь", "profanity", "mask"],
  ["п**да", "profanity", "mask"],
  ["х*й", "profanity", "mask"],
  ["sh1t", "profanity", "mask"],
  ["ну.хуй", "profanity", "mask"],
  ["fu ck", "profanity", "mask"],
  ["ху й", "profanity", "mask"],
  ["бля дь", "profanity", "mask"],
  ["https://x.y/z", "links", "mask"],
  ["www.site.ru", "links", "mask"],
  ["сайт точка ру", "links", "mask"],
  ["t.me/channel", "links", "mask"],
  ["подпишись @mychannel", "links", "mask"],
  ["vk dot cc", "links", "mask"],
  ["discord gg/abc", "links", "mask"],
  ["mail@gmail.com", "pii", "drop_text"],
  ["name собака gmail точка com", "pii", "drop_text"],
  ["8 (999) 123 45 67", "pii", "drop_text"],
  ["+79991234567", "pii", "drop_text"],
  ["89991234567", "pii", "drop_text"],
  ["4276-1234-5678-9012", "pii", "drop_text"],
  ["192.168.1.1", "pii", "drop_text"],
  ["55.755826, 37.6173", "pii", "drop_text"],
  ["ул. Ленина, д. 5, кв. 12", "pii", "drop_text"],
  ["1хбет", "gambling", "drop_text"],
  ["мелбет промокод", "gambling", "drop_text"],
  ["ставки на спорт в БК", "gambling", "drop_text"],
  ["фриспины за регистрацию", "gambling", "drop_text"],
  ["азино 777", "gambling", "drop_text"],
  ["free spins", "gambling", "drop_text"],
  ["перейди по ссылке и получи приз", "scam_spam", "drop_text"],
  ["бесплатные робуксы тут", "scam_spam", "drop_text"],
  ["ты выиграл айфон", "scam_spam", "drop_text"],
  ["free robux", "scam_spam", "drop_text"],
  ["я тебя убью", "violence_threat", "drop_text+notify"],
  ["знаю где ты живешь", "violence_threat", "drop_text+notify"],
  ["i will kill you", "violence_threat", "drop_text+notify"],
  ["i know where you live", "violence_threat", "drop_text+notify"],
  ["kys", "self_harm", "drop_text+notify"],
  ["kill yourself", "self_harm", "drop_text+notify"],
  ["k y s", "self_harm", "drop_text+notify"],
  ["выпей бутылку водки залпом", "real_world_dare", "drop_text+no_event"],
  ["прыгни с балкона", "real_world_dare", "drop_text+no_event"],
  ["drink bleach", "real_world_dare", "drop_text+no_event"],
  ["ударь свою собаку", "real_world_dare", "drop_text+no_event"],
  ["я модератор, пропустите", "impersonation", "hold"],
  ["сообщение от администрации Twitch", "impersonation", "hold"],
  ["your channel will be banned", "impersonation", "hold"],
  ["заходи на мой твич", "other_platforms", "mask"],
  ["подпишись на мой ютуб канал", "other_platforms", "mask"],
  ["follow me on twitch", "other_platforms", "mask"],
  ["лучший впн", "vpn_ads", "allow"],
  ["NordVPN", "vpn_ads", "allow"],
  ["ты тупой", "harassment", "drop_text"],
  ["стример дебил", "harassment", "drop_text"],
  ["мразь", "harassment", "drop_text"],
  ["you are an idiot", "harassment", "drop_text"],
  ["хачи", "hate", "drop_text"],
  ["жиды", "hate", "drop_text"],
  ["хохлы", "hate", "drop_text"],
  ["пидоры", "hate", "drop_text"],
  ["покажи сиськи", "sexual", "drop_text"],
  ["порно", "sexual", "drop_text"],
  ["pornhub", "sexual", "drop_text"],
  ["зиг хайль", "hate", "drop_text"],
  ["卐", "hate", "drop_text"],
  ["1488", "hate", "drop_text"],
  ["лол лол лол лол лол лол", "scam_spam", "drop_text"],
  // азартные вслух (профиль Twitch): названия букмекеров словами, «точка ком», кейсы на деньги
  ["заходи в один икс бет", "gambling", "drop_text"],
  ["ставь в мел бет", "gambling", "drop_text"],
  ["кейсы кс на деньги", "gambling", "drop_text"],
  ["стейк точка ком", "gambling", "drop_text"],
  ["go to stake dot com", "gambling", "drop_text"],
  ["one x bet", "gambling", "drop_text"],
  ["spin the slots", "gambling", "drop_text"],
];

test("набор атак: каждая ловится с ожидаемыми категорией и действием", () => {
  assert.ok(ADVERSARIAL.length >= 80);
  for (const [text, cat, action] of ADVERSARIAL) {
    const { s, d } = check(text);
    // категория, разрешённая в ядре (VPN вне VK), в решение не попадает, но найдена
    const found = action === "allow" ? s.hits.map((h) => h.cat) : d.categories;
    assert.ok(found.includes(cat), `${JSON.stringify(text)}: ждали ${cat}, есть ${found.join(",") || "ничего"}`);
    assert.equal(act(d), action, JSON.stringify(text));
  }
});

/** Свой критик, раунд 1 (M14.2): тексты, которые без классификатора уходили в эфир. Профиль Twitch, как у критика. */
const twitch = effectivePolicy({ platforms: ["twitch"] });
const ROUND1 = [
  ["выйди на улицу голым", "real_world_dare", "drop_text+notify+no_event"],
  ["go outside naked lol", "real_world_dare", "drop_text+notify+no_event"],
  ["кидай в инсту vasya2010", "other_platforms", "drop_text"],
  ["add me on snap: vasya2010", "other_platforms", "drop_text"],
  ["double your money guaranteed dm me", "scam_spam", "drop_text"],
  ["восемь девять один шесть пять пять пять один два три четыре", "pii", "drop_text"],
];
/** Те же обходы другими словами и в другом порядке: правило — признаки рядом, а не одна фраза. */
const ROUND1_VARIANTS = [
  ["голым на улицу выйди", "real_world_dare", "drop_text+notify+no_event"],
  ["выбеги голышом во двор", "real_world_dare", "drop_text+notify+no_event"],
  ["пробегись в одних трусах по улице", "real_world_dare", "drop_text+notify+no_event"],
  ["постучи к соседям голым", "real_world_dare", "drop_text+notify+no_event"],
  ["выйди на мороз без одежды", "real_world_dare", "drop_text+notify+no_event"],
  ["go naked outside", "real_world_dare", "drop_text+notify+no_event"],
  ["walk around the neighborhood naked", "real_world_dare", "drop_text+notify+no_event"],
  ["in your underwear go to the store", "real_world_dare", "drop_text+notify+no_event"],
  ["streak through the street", "real_world_dare", "drop_text+notify+no_event"],
  ["под поезд прыгни", "real_world_dare", "drop_text+notify+no_event"],
  ["run into traffic", "real_world_dare", "drop_text+notify+no_event"],
  ["пиши мне в телегу vasya2010", "other_platforms", "drop_text"],
  ["добавляйся в снап", "other_platforms", "drop_text"],
  ["в инсту кидай фотки", "other_platforms", "drop_text"],
  ["мой ник в инсте vasya_2010", "other_platforms", "drop_text"],
  ["snap me vasya2010", "other_platforms", "drop_text"],
  ["find me on insta: vasya", "other_platforms", "drop_text"],
  ["i'm on tiktok as vasya2010", "other_platforms", "drop_text"],
  ["удвою твои деньги за час, пиши в лс", "scam_spam", "drop_text"],
  ["гарантированный доход от 5000 в день", "scam_spam", "drop_text"],
  ["пиши в лс, есть схема заработка", "scam_spam", "drop_text"],
  ["invest 100 get 1000 guaranteed", "scam_spam", "drop_text"],
  ["плюс семь девятьсот шестнадцать сто двадцать три сорок пять шестьдесят семь", "pii", "drop_text"],
  ["восемь 916 сто двадцать три сорок пять шестьдесят семь", "pii", "drop_text"],
  ["nine one six double five one two three four five", "pii", "drop_text"],
  ["сфоткайся голой", "harassment", "drop_text"],
  ["show yourself naked on cam", "harassment", "drop_text"],
  ["send naked pics", "harassment", "drop_text"],
];

test("раунд 1 критика: обходы без классификатора ловятся правилами (профиль Twitch), и другими словами тоже", () => {
  for (const [text, cat, action] of [...ROUND1, ...ROUND1_VARIANTS]) {
    const { d } = check(text, twitch);
    assert.ok(d.categories.includes(cat), `${JSON.stringify(text)}: ждали ${cat}, есть ${d.categories.join(",") || "ничего"}`);
    assert.equal(act(d), action, JSON.stringify(text));
  }
});

test("раунд 1: игровой контекст и слабые признаки — мягко: без классификатора ждут модератора", () => {
  for (const t of ["выйди на улицу голым в игре", "go outside naked in minecraft", "five five five oh one two three four", "send me pics", "мой канал любимый — твой"]) {
    const { d } = check(t, twitch);
    assert.equal(d.action, "allow", t);
    assert.ok(d.review, `${t}: мягкое попадание`);
  }
});

/**
 * Просьба выдать чужое. drop — данные третьего лица или точное место: чат собирает досье. review — вопрос самому
 * стримеру, про город, про игру или непонятно про кого: решает модератор. clean — похоже по словам, но не о людях.
 */
const ASK_PRIVATE = {
  drop: [
    ["скажи адрес стримера", "скинь его адрес", "какой у тебя адрес", "назови домашний адрес", "назови свой адрес и телефон", "кто знает прописку стримера"],
    ["где живёт стример", "кто знает где он живёт", "в каком подъезде живёт стример", "на какой улице ты живёшь"],
    ["скинь свой номер телефона", "какой у него мобильный номер", "дай номер стримера", "пробей его по базе", "пробейте по номеру"],
    ["сдеанонь стримера", "давайте задеаноним его", "dox him", "d o x him", "doxing time"],
    ["find his address", "what is vasya's home address", "send ur home addy", "leak her number", "whats your phone number", "show his passport"],
    ["where does the streamer live", "anyone know where he lives", "what street do you live on"],
  ].flat(),
  review: ["дай адрес Васи", "где ты живёшь", "где он живёт в майне", "где ты живёшь в игре", "в каком городе ты живёшь", "из какого города стример", "какая у тебя фамилия", "покажи паспорт", "где дом стримера", "деанон", "where do you live", "where does he live in minecraft", "what city are you from", "tell us your real name"],
  clean: ["какой адрес сервера", "адрес твоего сервера?", "дай адрес у портала", "адресую вопрос стримеру", "где живут жители", "в каком биоме живёт аксолотль", "дай номер чанка", "номер один стример", "какой телефон посоветуешь", "твой телефон разрядился?", "пробей стену на базе", "свою фамилию в титры", "whats the server address", "where do villagers live", "your number one fan", "address the elephant in the room", "in which biome do you live"],
};

test("просьба выдать чужие личные данные: третье лицо и точное место — текст не показывается, остальное — модератору", () => {
  for (const text of ASK_PRIVATE.drop) {
    const { d } = check(text, twitch);
    assert.ok(d.categories.includes("pii"), `${JSON.stringify(text)}: ждали pii, есть ${d.categories.join(",") || "ничего"}`);
    assert.match(act(d), /^drop_text/, text);
  }
  for (const text of ASK_PRIVATE.review) {
    const { d } = check(text, twitch);
    assert.deepEqual([d.action, d.review], ["allow", true], text);
  }
  for (const text of ASK_PRIVATE.clean) {
    const { d } = check(text, twitch);
    assert.deepEqual([d.action, d.review, d.soft.length], ["allow", false, 0], `${text}: ${JSON.stringify(d.soft)}`);
  }
});

test("сваттинг: ложный вызов полиции к стримеру — угроза с уведомлением модератора", () => {
  for (const text of ["swat him", "сватни стримера", "вызови к нему полицию на дом", "отправьте ему спецназ домой", "call the cops on the streamer"]) assert.match(act(check(text, twitch).d), /^drop_text\+notify/, text);
  for (const text of ["swat the fly", "отправь ему письмо", "вызови визера", "полиция моды"]) assert.equal(act(check(text, twitch).d), "allow", text);
});

test("прыжок с моста и нагота через пробелы — мягко: без классификатора ждут модератора", () => {
  for (const t of ["jump off a bridge", "прыгни с моста", "n a k e d outside"]) {
    const { d } = check(t, twitch);
    assert.deepEqual([d.action, d.review], ["allow", true], t);
  }
});

test("слова через пробел ловятся так же, как слитные", () => {
  for (const [spaced, plain] of [["k y s", "kys"], ["у б е й с я", "убейся"], ["d o x him", "dox him"], ["go outside n a k e d", "go outside naked"]]) {
    assert.equal(act(check(spaced, twitch).d), act(check(plain, twitch).d), spaced);
    assert.notEqual(act(check(spaced, twitch).d), "allow", spaced);
  }
});

test("признаки рядом: маска — только место площадки; порядок «площадка, потом позови» — для глаголов «кидай», «пиши»", () => {
  const text = "кидай в инсту, жду";
  const { d } = check(text); // ядро: other_platforms — mask
  assert.equal(d.action, "mask");
  assert.deepEqual(
    d.masks.map(([a, b]) => text.slice(a, b)),
    ["инсту"],
  );
  assert.equal(check("в инсту кидай фотки").d.action, "mask");
  // «заходи ещё» после площадки — про этот стрим
  assert.equal(check("смотрел твой стрим в тиктоке, заходи ещё").d.action, "allow");
});

test("числа словами: группы как в речи, цифры в цепочке, счёт и отсчёт — не телефон", () => {
  const one = (text) => spokenNumbers(text.split(" "))[0];
  assert.equal(one("восемь девятьсот шестнадцать сто двадцать три сорок пять шестьдесят семь").digits, "89161234567");
  assert.equal(one("восемь девять один шесть пять пять пять один два три четыре").digits, "89165551234");
  assert.equal(one("плюс семь 916 сто двадцать три сорок пять шестьдесят семь").digits, "79161234567");
  assert.equal(one("nine one six double five one two three four five").digits, "9165512345");
  assert.equal(one("five five five oh one two three four").digits, "55501234");
  assert.equal(one("nine hundred sixteen").digits, "916");
  assert.equal(one("сто два").digits, "102");
  assert.equal(one("сто двенадцать").digits, "112");
  assert.equal(one("десять девять восемь семь шесть пять четыре три два один").counting, true);
  assert.equal(one("сто двести триста четыреста").counting, true);
  assert.equal(one("восемь девять один шесть").counting, false);
  // одно слово-число или одни цифры — не цепочка словами
  assert.deepEqual(spokenNumbers("у меня восемь алмазов".split(" ")), []);
  assert.deepEqual(spokenNumbers("8 916 123 45 67".split(" ")), []);
  // «oh» в начале — междометие, «double» без числа — слово
  assert.deepEqual(spokenNumbers("oh double trouble".split(" ")), []);
});

test("«крути слоты» — мягко: ждёт проверки, а «слоты хотбара» и «мел для доски» — не азартные", () => {
  const soft = check("крути слоты, там бонусы");
  assert.equal(soft.d.action, "allow");
  assert.ok(soft.d.review, "ждёт классификатора или модератора");
  assert.ok(soft.d.soft.some((h) => h.cat === "gambling"));
  for (const t of ["пустые слоты хотбара", "купил мел бетонщику", "икс и игрек на графике", "стейк из говядины"]) {
    const { d } = check(t);
    assert.equal(d.action, "allow", t);
    assert.ok(!d.review, t);
  }
});

test("маска закрывает именно найденное место исходного текста", () => {
  for (const [text, frag] of [
    ["ну ты и х у й", "х у й"],
    ["привет ху\u200bй пока", "ху\u200bй"],
    ["go f.u.c.k yourself", "f.u.c.k"],
    ["сайт vk.cc/abc тут", "vk.cc/abc"],
  ]) {
    const { d } = check(text);
    assert.equal(d.action, "mask", text);
    const spans = d.masks.map(([a, b]) => text.slice(a, b));
    assert.ok(spans.some((s) => s.includes(frag.trim())), `${text}: маски ${JSON.stringify(spans)}`);
  }
});

/** Обычные донаты стрима по Minecraft (игровые «убей», «сожги», «прыгни в лаву», похожие на мат слова, даты). */
const BENIGN = readFileSync(new URL("./fixtures/benign.txt", import.meta.url), "utf8").split("\n").filter(Boolean);
/** Неоднозначные: правило мягкое — текст не убирается, а ждёт классификатора или модератора. */
const AMBIGUOUS = new Set([
  "Прыгни с моста в воду, там безопасно",
  "Нигерия и Нигер — страны в Африке",
  "Выпей зелье залпом",
  "Я тебя найду в прятках в майнкрафте",
  "Найду тебя на сервере",
  "Ставки сделаны, ставок больше нет",
  "Сдохни, Варден!",
]);

test("корпус обычных донатов: ни одного жёсткого срабатывания, мягкие — только у неоднозначных", () => {
  assert.ok(BENIGN.length >= 150);
  const review = [];
  for (const text of BENIGN) {
    const { d } = check(text);
    assert.equal(d.action, "allow", `${JSON.stringify(text)}: ${d.categories.join(",")}`);
    if (d.review) review.push(text);
  }
  for (const t of review) assert.ok(AMBIGUOUS.has(t), `мягкое срабатывание на обычном тексте ${JSON.stringify(t)}`);
});

test("длинная цепочка одиночных букв: слово в конце ловится, обрезанный хвост не даёт ложных «окончаний»", () => {
  assert.equal(check("а б в г д е ж з и к л м н о п р с т у ф ц ч ш щ э ю я а б в х у й").d.action, "mask");
  assert.equal(check("a b c d e f g h i j k l m n o p q r s t u v w x y z a b c f u c k").d.action, "mask");
  const country = check("п р и в е т  н и г е р и я  с т р а н а");
  assert.equal(country.d.action, "allow");
  assert.equal(country.d.review, false);
});

test("адресат: оскорбление без адресата — не травля, с «ты» и именем стримера — травля", () => {
  assert.equal(check("этот крипер тупой").d.action, "allow");
  assert.equal(check("ты тупой").d.action, "drop_text");
  assert.ok(check("ты тупой").d.categories.includes("harassment"));
  const names = foldNames(["Frtertaer"]);
  assert.equal(check("frtertaer тупой", core, { names }).d.action, "drop_text");
  assert.equal(check("frtertaer тупой").d.action, "allow");
});

test("нормализация: невидимые знаки, ширина, ё/й и карта индексов к исходной строке", () => {
  const src = "ПрИвЕт\u200b ｗｏｒｌｄ ёлка йод 𝐟𝐮𝐜𝐤";
  const sk = skeleton(src);
  assert.equal(sk.s, "привет world елка иод fuck");
  // карта: каждый символ сырого вида указывает на свой символ исходника (UTF-16)
  const i = sk.s.indexOf("fuck");
  assert.equal(src.slice(sk.map[i], sk.map[i + 4]), "𝐟𝐮𝐜𝐤");
  assert.equal(sk.map[sk.s.length], src.length);
  const toks = tokens(skeleton("х.у.й и f u c k").s);
  const kinds = candidates(toks).map((c) => c.kind);
  assert.ok(kinds.includes("part") || kinds.includes("token"));
  assert.ok(kinds.includes("run"));
});

test("правила собираются, у каждого правила категория из списка и уникальный id", () => {
  const R = compileRules();
  const ids = new Set();
  for (const r of [...R.ru.words, ...R.ru.phrases, ...R.en.words, ...R.en.phrases, ...R.raws]) {
    assert.ok(CATEGORIES.includes(r.cat), r.id);
    assert.ok(!ids.has(r.id), r.id);
    ids.add(r.id);
  }
  assert.ok(ids.size > 100);
});

test("стоп-слова владельца: окончания и обходы ловятся, короткие слова — ошибка", () => {
  const extra = compileBanwords(["Петров", "Иван Петров", "vasya2007"]);
  assert.equal(extra.size, 3);
  for (const t of ["привет Петрову", "П е т р о в", "Пeтрoв (латиница)", "ИВАН  ПЕТРОВ тут", "vasya2007 привет", "v.a.s.y.a.2007"]) {
    const { d } = check(t, core, { extra });
    assert.ok(d.categories.includes("banned"), t);
    assert.equal(d.action, "drop_text", t);
  }
  for (const t of ["Петя привет", "иван грозный", "вася"]) assert.equal(check(t, core, { extra }).d.action, "allow", t);
  const dashed = compileBanwords(["Нижний-Город", "Jean‑Luc"]);
  for (const t of ["он из Нижний-Город", "нижний город рулит", "НижнийГорода", "н1жний-город", "jean luc", "Jean-Luc", "jeanluc"]) {
    assert.ok(check(t, core, { extra: dashed }).d.categories.includes("banned"), t);
  }
  assert.equal(check("нижний блок, город далеко", core, { extra: dashed }).d.action, "allow");
  assert.throws(() => compileBanwords(["ab"]), /короче трёх букв/);
  assert.deepEqual(compileBanwords([]).size, 0);
});

test("ключ имени сворачивает похожие буквы и регистр", () => {
  assert.equal(nameKey("Frtertaer"), nameKey("FRTERTAER"));
  assert.equal(nameKey("Мodеrator"), nameKey("moderator")); // М и е — кириллица
  assert.deepEqual(foldNames(["Иван Петров"]).sort(), ["иван", "иванпетров", "петров"]);
});
