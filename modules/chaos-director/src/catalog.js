/**
 * Каталог воздействий зрителей: «страдания с драмой, а не скучный инстакил».
 *
 * У каждого воздействия:
 * - price — базовая цена в рублях (текущая растёт со спросом, см. limiter.js);
 * - danger — класс опасности: 0 нет, 1 низкая (паника), 2 средняя, 3 высокая (может убить, если наложить);
 * - cooldown — базовый кулдаун воздействия, с;
 * - telegraph — сколько секунд оверлей и игра предупреждают до срабатывания: у бота есть время
 *   подготовиться, у зрителей — нарастание;
 * - duration — сколько длится (у временных);
 * - beats — тексты для оверлея: предупреждение, срабатывание и как выжить (контригра).
 * Ни одно воздействие не наносит урон само: опасность создают мобы и обстановка, которые бот может переиграть.
 */

export const DANGER_TITLES = Object.freeze(["нет", "низкая", "средняя", "высокая"]);

/** Сколько жетонов опасности (limiter.js) тратит воздействие каждого класса. */
export const DANGER_TOKENS = Object.freeze([0, 0.5, 1, 2]);

export const CATALOG = Object.freeze({
  taunt: Object.freeze({
    title: "Насмешка",
    price: 50,
    danger: 0,
    cooldown: 2,
    telegraph: 0,
    duration: 0,
    beats: Object.freeze({
      telegraph: "",
      active: "{donor} передаёт привет через моба",
      counterplay: "просто слова — но мобы рядом",
    }),
  }),
  menace_surge: Object.freeze({
    title: "Всплеск угрозы",
    price: 150,
    danger: 1,
    cooldown: 20,
    telegraph: 2,
    duration: 0,
    amount: 0.3,
    beats: Object.freeze({
      telegraph: "{donor} будит Директора…",
      active: "Шкала страха подскочила: Директор стягивает силы",
      counterplay: "занять укрытие, пока волна не собралась",
    }),
  }),
  inventory_curse: Object.freeze({
    title: "Проклятие инвентаря",
    price: 250,
    danger: 2,
    cooldown: 60,
    telegraph: 3,
    duration: 45,
    variants: Object.freeze(["rotten_food", "shuffle_hotbar"]),
    beats: Object.freeze({
      telegraph: "{donor} шепчет проклятие над рюкзаком…",
      active: "Проклятие: {variant} на {duration} с",
      counterplay: "тотем, ведро воды и блоки спасения проклятие не трогает",
    }),
  }),
  boss_mutation: Object.freeze({
    title: "Мутация босса",
    price: 300,
    danger: 2,
    cooldown: 45,
    telegraph: 3,
    duration: 90,
    archetypes: Object.freeze(["berserker", "stalker", "food_hunter"]),
    beats: Object.freeze({
      telegraph: "{donor} вливает в босса что-то странное…",
      active: "{target} теперь {archetype} на {duration} с",
      counterplay: "берсерк не отступает, сталкер ждёт спины, охотник за едой бьёт во время еды",
    }),
  }),
  warden_lure: Object.freeze({
    title: "Приманка для Вардена",
    price: 350,
    danger: 3,
    cooldown: 45,
    telegraph: 5,
    duration: 0,
    distance: Object.freeze([6, 10]),
    beats: Object.freeze({
      telegraph: "{donor} бросает что-то звонкое в темноту…",
      active: "Вибрация в {distance} блоках от бота: Варден идёт на звук",
      counterplay: "красться и не шуметь: Варден ищет источник, а не бота",
    }),
  }),
  nemesis: Object.freeze({
    title: "Немезида",
    price: 500,
    danger: 3,
    cooldown: 40,
    telegraph: 6,
    duration: 0,
    hpMul: 1.5,
    grudge: 0.6,
    beats: Object.freeze({
      telegraph: "{donor} призывает немезиду «{name}»…",
      active: "«{name}» ({traitTitle}) вышла на охоту: ненавидит {bot}",
      counterplay: "немезида сильнее обычного моба, но появляется вне взгляда — отступить к укрытию",
    }),
  }),
  vote_torture: Object.freeze({
    title: "Выбери пытку",
    price: 400,
    danger: 0,
    cooldown: 90,
    telegraph: 0,
    duration: 40,
    options: 3,
    beats: Object.freeze({
      telegraph: "",
      active: "Голосование: !1 / !2 / !3 — {duration} с",
      counterplay: "победитель срабатывает с тем же лимитером",
    }),
  }),
});

export const EFFECTS = Object.freeze(Object.keys(CATALOG));

/** Вид немезиды по черте (выбор среди подходящих — детерминированный, от сида режиссёра). */
export const NEMESIS_KINDS = Object.freeze({
  aggression: Object.freeze(["vindicator", "zombie", "husk"]),
  cunning: Object.freeze(["spider", "enderman", "creeper"]),
  sadism: Object.freeze(["witch", "skeleton", "pillager"]),
  vengefulness: Object.freeze(["enderman", "vindicator"]),
  cowardice: Object.freeze(["skeleton", "witch"]),
  thrill: Object.freeze(["creeper", "spider"]),
  teamwork: Object.freeze(["pillager", "zombie"]),
  curiosity: Object.freeze(["spider", "enderman"]),
});

export const TRAIT_TITLES = Object.freeze({
  aggression: "агрессия",
  cunning: "хитрость",
  sadism: "садизм",
  vengefulness: "мстительность",
  cowardice: "трусость",
  thrill: "азарт",
  teamwork: "стая",
  curiosity: "любопытство",
});

export const ARCHETYPE_TITLES = Object.freeze({ berserker: "Берсерк", stalker: "Сталкер", food_hunter: "Охотник за едой" });

export const CURSE_TITLES = Object.freeze({ rotten_food: "еда сгнила", shuffle_hotbar: "хотбар перепутан" });

/** Предметы спасения, которых проклятие не касается (их держит Hardcore Governor). */
export const PROTECTED_ITEMS = Object.freeze(["totem_of_undying", "water_bucket", "golden_apple", "enchanted_golden_apple", "ender_pearl", "cobblestone", "cobbled_deepslate"]);

/** Подставить {поля} в текст beats. */
export function fillBeat(text, fields) {
  return String(text ?? "").replace(/\{(\w+)\}/g, (m, k) => (fields[k] == null ? m : String(fields[k])));
}

/** Проверка каталога (своего у стримера): все поля на месте и в допустимых пределах. */
export function validateCatalog(catalog) {
  const problems = [];
  for (const [id, e] of Object.entries(catalog)) {
    if (!(e.price > 0)) problems.push(`${id}: цена`);
    if (!(e.danger >= 0 && e.danger <= 3 && Number.isInteger(e.danger))) problems.push(`${id}: класс опасности`);
    if (!(e.cooldown >= 0)) problems.push(`${id}: кулдаун`);
    if (!(e.telegraph >= 0)) problems.push(`${id}: предупреждение`);
    if (!e.beats || typeof e.beats.active !== "string") problems.push(`${id}: тексты`);
  }
  return problems;
}
