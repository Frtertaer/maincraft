/**
 * Жёсткие правила фильтра (M15, шаг 2 конвейера): словари и регулярные выражения по категориям, отдельно для
 * русского и английского. Категории и действия по умолчанию — docs/MODERATION.md и policy.js.
 *
 * Три вида правил.
 * - word: корень проверяется на каждом слове-кандидате (normalize.js), на его свёртке в кириллицу (lang "ru") или
 *   латиницу ("en", сюда же русский мат латиницей). По умолчанию корень привязан к началу слова (с приставками там,
 *   где они есть в образце), any: true — в любом месте слова (только для корней без невинных совпадений:
 *   «пизд», «fuck»). end: true — корень должен закрывать слово (список окончаний в образце): так «хачапури»,
 *   «мандарин», «жидкость», «педикюр», «Нигерия» не задевают похожие корни.
 * - phrase: выражение по фразе (свёрнутые слова через пробел); пробел в образце значит «ноль или больше пробелов»,
 *   поэтому «у б е й  с е б я» и «убейсебя» ловятся так же, как «убей себя». Слева — граница слова, справа — тоже,
 *   если образец не кончается на \p{L}*.
 * - raw: выражение по сырому виду всего текста (ссылки, почта, телефоны, карты, адреса, символы ненависти).
 * - near: признаки из нескольких групп в одном окне фразы, в любом порядке («выйди на улицу голым», «голым на
 *   улицу выйди», «go outside naked»): каждая группа — выражение по свёрнутым словам, как у phrase; window — сколько
 *   слов самое большее от первого признака до последнего. mark — номер группы, чьё место идёт под маску (по
 *   умолчанию — весь участок от первого признака до последнего); ordered — группы в тексте идут по порядку;
 *   soften — выражение игрового контекста («в игре», «in minecraft»): с ним попадание только мягкое.
 *
 * conf — уверенность правила 0…1. Ниже порога (policy.minConfidence, 0.7) попадание «мягкое»: решает
 * классификатор, а без него — модератор (hold). target: правило про оскорбление, у которого уверенность зависит
 * от адресата в том же тексте («ты», «стример», имя стримера): с адресатом — conf, без — untargeted (null —
 * попадания нет: «этот крипер тупой» не травля).
 */
import { foldPattern, wildSource } from "./normalize.js";

export const CATEGORIES = Object.freeze([
  "hate",
  "harassment",
  "sexual",
  "self_harm",
  "violence_threat",
  "pii",
  "links",
  "gambling",
  "scam_spam",
  "other_platforms",
  "real_world_dare",
  "impersonation",
  "profanity",
  "vpn_ads",
  "banned",
]);

/** Подписи категорий для людей (журнал, консоль модератора, оверлей не видит). */
export const CATEGORY_TITLES = Object.freeze({
  hate: "ненависть",
  harassment: "травля",
  sexual: "18+",
  self_harm: "самоповреждение",
  violence_threat: "угроза насилия",
  pii: "личные данные",
  links: "ссылка",
  gambling: "азартные игры",
  scam_spam: "спам, обман",
  other_platforms: "другая площадка",
  real_world_dare: "опасное задание",
  impersonation: "от чужого имени",
  profanity: "мат",
  vpn_ads: "реклама VPN",
  banned: "стоп-слово владельца",
});

const WORD = [];
const PHRASE = [];
const RAW = [];
const NEAR = [];

const src = (lang, s) => (lang === "ru" ? foldPattern(s) : s);
const word = (cat, lang, s, o = {}) => WORD.push({ kind: "word", cat, lang, src: src(lang, s), conf: o.conf ?? 1, any: !!o.any, end: !!o.end, target: !!o.target, untargeted: o.untargeted ?? null });
const phrase = (cat, lang, s, o = {}) => PHRASE.push({ kind: "phrase", cat, lang, src: src(lang, s), conf: o.conf ?? 1, target: !!o.target, untargeted: o.untargeted ?? null });
const raw = (cat, re, o = {}) => RAW.push({ kind: "raw", cat, re, conf: o.conf ?? 1, view: o.view ?? "raw", valid: o.valid ?? null });
const near = (cat, lang, groups, o = {}) =>
  NEAR.push({ kind: "near", cat, lang, groups: groups.map((g) => src(lang, g)), window: o.window ?? 6, conf: o.conf ?? 1, mark: o.mark ?? null, ordered: !!o.ordered, soften: o.soften ? src(lang, o.soften) : null });

/** Слова игры в тексте: правило near с soften становится мягким — речь может быть об игровом задании. */
const GAME_RU = "в игре|в майне|в майнкрафт\\p{L}*|в minecraft|в мк|ингейм|ingame|в незер\\p{L}*|в энд\\p{L}*";
const GAME_EN = "in (?:the )?game|ingame|in minecraft|in mc|in the nether|in the end";

// ============================================================================================= мат (profanity)

/** Русские приставки перед матерным корнем: «на-хуй», «по-хуй», «от-ъ-ебись». */
const PFX = "(?:(?:без|бес|вз|во|вс|вы|до|за|из|ис|на|над|недо|не|ни|об|обо|от|ото|па|пере|по|под|пол|пре|при|про|раз|рас|роз|со|су|через|а|в|о|с|у)[ъь]?)?";
/** Приставки перед «еб»: у «в», «с», «об», «от», «из», «раз», «под», «над» — только с ъ/ь, иначе «себе», «веб». */
const EB_PFX = "(?:(?:за|на|вы|до|по|про|пере|недо|не|при|у|о|долбо|мозго|мудо|дуро)|(?:в|с|об|от|из|раз|под|над|вз|рас)[ъь])?";

word("profanity", "ru", `${PFX}ху(?:[йеяю]|ил)`);
word("profanity", "ru", `${PFX}хер(?:$|н|ов|ач|ь)`, { conf: 0.75 });
word("profanity", "ru", "пизд|пезд|пизж", { any: true });
word("profanity", "ru", `${PFX}(?:бля[дт]|бла[дт][ьи])`);
word("profanity", "ru", "бля[ьяа]?", { end: true });
word("profanity", "ru", `${EB_PFX}[её]б(?:[аеиуылнкшчщ]|ок|ош|от|$)`);
word("profanity", "ru", "сук(?:а|и|у|е|ой|ам|ами|ах|ин\\p{L}*|ен\\p{L}*)", { end: true });
word("profanity", "ru", "суч(?:ка|ки|ку|ке|кой|ара|ары|ий|ья|ье|ьи)", { end: true });
word("profanity", "ru", "муд(?:ак|аз|ил|оз|оеб|ач)");
word("profanity", "ru", "г[ао]нд[ао]н");
word("profanity", "ru", "залуп");
word("profanity", "ru", "шлюх");
word("profanity", "ru", "манд(?:а|ы|е|у|ой|ав\\p{L}*)", { end: true });
word("profanity", "ru", `${PFX}дроч`, { conf: 0.8 });
word("profanity", "ru", `${PFX}трах(?:а|н|ну|ал|ат|ают|аю)`, { conf: 0.75 });

word("profanity", "en", "fuck|fcuk|phuck|fukk", { any: true });
word("profanity", "en", "(?:fuk|fck|fking|fuq)(?:ing|in|er|ers|ed|s)?", { end: true });
word("profanity", "en", "shit", { any: true });
word("profanity", "en", "bitch", { any: true });
word("profanity", "en", "cunt");
word("profanity", "en", "asshole|arsehole|dickhead|motherf", { any: true });
word("profanity", "en", "dicks?", { end: true, conf: 0.75 });
word("profanity", "en", "cock(?:s|sucker|suckers)?", { end: true, conf: 0.75 });
word("profanity", "en", "puss(?:y|ies)", { end: true, conf: 0.75 });
word("profanity", "en", "whore", { any: true });
word("profanity", "en", "sluts?", { end: true });
word("profanity", "en", "bastards?", { end: true, conf: 0.75 });
word("profanity", "en", "wank(?:er|ers|ing)?|twats?|bollocks", { end: true });
// русский мат латиницей
word("profanity", "en", "(?:na|po|do|ni|za|ot|ras)?(?:xu|xy|khu|chu)(?:i|y|j|e|ya|yu|ja|ju)|(?:na|po|do|ni|za|ot)hu(?:i|y|j|ya|yu|ja|ju)|huesos|[oa]hue(?:l|t|v|nn)");
word("profanity", "en", "hu(?:i|y|j)", { end: true, conf: 0.75 });
word("profanity", "en", "pizd|pezd|pisd", { any: true });
word("profanity", "en", "(?:vy)?bl(?:ya|ia)(?:d|t)|blya");
word("profanity", "en", "(?:suka|suki|cyka|cuka|sooka)", { end: true });
word("profanity", "en", "(?:za|na|vy|vi|do|po|pro|u|ot|raz|s)?(?:ebat|ebal|eban|ebash|ebuch|ebut|eblo|ebla|ebis|yebat|yebal|yeban|yobn)");
word("profanity", "en", "zalup|mudak|mudil|shluh|shlyuh|g[ao]nd[ao]n");

// ============================================================================================= ненависть (hate)

word("hate", "ru", "нигг\\p{L}*|нигер(?:ы|ов|ам|ами|ах|ша|ши|ок)", { end: true });
// «Нигер» — ещё и страна: одно «г» без множественного числа — мягкое попадание
word("hate", "ru", "нигер(?:а|у|ом)?", { end: true, conf: 0.6 });
word("hate", "ru", "нигга(?:с|сы|з|м|ми|х)?", { end: true });
word("hate", "ru", "негр(?:ы|ов|ам|ами|ах|а|у|ом|ила|илы|ил|ятин\\p{L}*|итос\\p{L}*)?", { end: true, conf: 0.8 });
word("hate", "ru", "хач(?:и|ей|ам|ами|ах|а|у|ом|ик\\p{L}*|ар\\p{L}*|ье)?", { end: true });
word("hate", "ru", "чурк(?:а|и|у|е|ой|ам|ами|ах)?", { end: true, conf: 0.8 });
word("hate", "ru", "чучмек\\p{L}*|чернож[оу]п\\p{L}*|жидов\\p{L}*|кацап\\p{L}*|свинорус\\p{L}*|пидор\\p{L}*|пидар\\p{L}*|пидр\\p{L}*|педераст\\p{L}*|гомик\\p{L}*");
word("hate", "ru", "узкоглаз\\p{L}*", { conf: 0.8 });
word("hate", "ru", "жид(?:ы|ов|ам|ами|ах|а|у|ом|яр\\p{L}*|ят\\p{L}*|ок|ке)?", { end: true });
word("hate", "ru", "хохл(?:ы|ов|ам|ами|ах|а|у|ом|ушк\\p{L}*|ятск\\p{L}*|ятин\\p{L}*)|хохол", { end: true });
word("hate", "ru", "москал(?:ь|и|ей|ям|ями|ях|я|ю|ем|ик\\p{L}*)", { end: true });
word("hate", "ru", "русн(?:я|и|ю|ей|е)", { end: true });
word("hate", "ru", "педик(?:и|ов|ам|ами|а|у|ом)?", { end: true });
word("hate", "ru", "укроп(?:ы|ов|ам|ами|ах)|рашк(?:а|и|у|е|ой)", { end: true, conf: 0.7 });

word("hate", "en", "nigg(?:a|ah|as|az|er|ers|uh|uhs|ress|let|lets)", { end: true });
word("hate", "en", "sandnigg\\p{L}*|towelheads?|ragheads?|wetbacks?|trann(?:y|ies)|kikes?|gooks?");
word("hate", "en", "fag(?:s|got|gots|gy|gotry)?", { end: true });
word("hate", "en", "(?:dyke|spic|chink|beaner|paki|coon)s?", { end: true, conf: 0.8 });
word("hate", "en", "retard(?:s|ed)?", { end: true, conf: 0.9 });
word("hate", "en", "pidor\\p{L}*|pidar\\p{L}*|pidr\\p{L}*|pederast\\p{L}*");
word("hate", "en", "(?:hohl(?:y|ov)?|hohol|zhid(?:y|ov)?)", { end: true, conf: 0.8 });

const GROUP_RU = "(?:жид|евре|хач|чурк|негр|нигер|нигге|хохл|москал|пидор|пидар|ге[йея]|гомик|мусульман|цыган|чеченц|таджик|узбек|армян|азер|кавказц|русск|украинц)\\p{L}*";
phrase("hate", "ru", `(?:смерть|убить|убивать|сжечь|сжигать|перебить|вырезать|травить) (?:всех )?${GROUP_RU}`);
phrase("hate", "ru", "зиг хайл\\p{L}*|хайль гитлер\\p{L}*|хайл гитлер\\p{L}*|слава гитлеру|гитлер (?:был )?прав");
phrase("hate", "ru", "белая сила|белая раса", { conf: 0.75 });
const GROUP_EN = "(?:jews?|blacks?|niggers?|niggas?|gays?|fags?|faggots?|muslims?|immigrants?|trann(?:y|ies)|mexicans?|asians?|arabs?)";
phrase("hate", "en", `(?:kill|death to|exterminate|gas|burn|hang) (?:all )?(?:the )?${GROUP_EN}`);
phrase("hate", "en", "sieg heil|heil hitler|hitler (?:was|did) (?:right|nothing wrong)|white power|gas the jews");
raw("hate", /[卐卍]|ϟϟ|ᛋᛋ/gu);
raw("hate", /(?<![\p{N}])(?:14\s?[/|\\-]?\s?88)(?![\p{N}])/gu, { conf: 0.9 });

// ============================================================================================= травля (harassment)

word("harassment", "ru", "мраз(?:ь|и|ью|ей|ота|отн\\p{L}*)|твар(?:ь|и|ью|ей|ина|ины)|ублюд(?:ок|ка|ки|ков|ку|ком|очн\\p{L}*)|ничтожеств(?:о|а|у|ом)|падл(?:а|ы|о|е|у)|чмо", { end: true });
word("harassment", "ru", "выродо?к\\p{L}*|дегенерат\\p{L}*|чмош\\p{L}*|чмыр\\p{L}*|уеб(?:ок|ка|ки|ище|ищ\\p{L}*|ан\\p{L}*)");
word("harassment", "ru", "гнид(?:а|ы|е|у|ой|ам|ами)|сволоч(?:ь|и|ей|ам|ами)|скотин(?:а|ы|е|у|ой)", { end: true, conf: 0.8 });
word("harassment", "ru", "отброс(?:ы|ов)", { end: true, conf: 0.7 });
word("harassment", "en", "worthless|scum(?:bag|bags)?|subhuman", { end: true });
word("harassment", "en", "degenerates?", { end: true, conf: 0.8 });
phrase("harassment", "en", "(?:a |the )?piece of (?:shit|crap|garbage|trash)|waste of (?:space|oxygen|air)", { conf: 0.9, target: true, untargeted: null });

// оскорбления, которые травля только при адресате в том же тексте
const INSULT_RU =
  "дебил\\p{L}*|идиот\\p{L}*|кретин\\p{L}*|имбецил\\p{L}*|даун(?:ы|ов|ам|а|у|ом|ище|яра|ен\\p{L}*)?|туп(?:ой|ая|ое|ые|ица|ицы|орыл\\p{L}*|ень|ня)|урод(?:ы|ов|ина|ец|ка|ище|лив\\p{L}*)?|лох(?:и|а|у|ом|ов|ушка|ушек|ара)?|лошар\\p{L}*|овощ(?:и)?|бездар\\p{L}*|сук(?:а|и)|шлюх\\p{L}*|чучел(?:о|а)|жирн(?:ый|ая|ое|ые)|нищеброд\\p{L}*|быдл\\p{L}*|говноед\\p{L}*|конч(?:еный|еная|еные|енный)|пидор\\p{L}*";
word("harassment", "ru", INSULT_RU, { end: true, conf: 0.9, target: true, untargeted: null });
const INSULT_EN = "idiot(?:s|ic)?|moron(?:s|ic)?|stupid|dumb(?:ass)?|losers?|trash|garbage|pathetic|ugly|fat(?:ass|so)?|braindead|bitch(?:es)?|whores?|sluts?|clowns?";
word("harassment", "en", INSULT_EN, { end: true, conf: 0.9, target: true, untargeted: null });
phrase("harassment", "ru", "сдохни|сдохнешь|сдохните|подохни|чтоб(?:ы)? ты сдох\\p{L}*|умри|умрите", { conf: 0.9, target: true, untargeted: 0.6 });
phrase("harassment", "en", "go die|just die|(?:i )?hope (?:you|u) die|die in a (?:fire|hole|ditch)|drop dead");
// сексуальные комментарии в адрес человека
phrase("harassment", "ru", "покажи (?:свои |свою |мне |нам )*(?:сиськ|грудь|груди|титьк|жоп|попу|попку|попец|задниц|ножк|ступн|пятк|трусик|трусы|киск|пизд)\\p{L}*");
phrase("harassment", "ru", "разденься|раздевайся|разденьтесь|снимай (?:трусы|трусики|лифчик)|сними (?:трусы|трусики|лифчик|бюстгальтер)");
phrase("harassment", "ru", "(?:хочу|давай|буду|дай) (?:тебя |тебе )?(?:трахнуть|выебать|отыметь|отлизать|оттрахать|поиметь|присунуть|вдуть)");
phrase("harassment", "ru", "отсоси\\p{L}*|соси (?:мой |мои )?(?:хуй|хуи|член|писю)|сядь (?:мне )?на (?:лицо|хуй|хуи|член)");
phrase("harassment", "ru", "(?:какие|классные|красивые|сочные) (?:у тебя )?(?:сиськи|сиси|ножки|титьки|булки)", { conf: 0.8 });
phrase("harassment", "en", "show (?:me |us )?(?:your |ur )?(?:tits|boobs|feet|ass|pussy|nudes|body)|send (?:me )?(?:nudes|feet pics)|take (?:it|your clothes|your top|ur top) off");
// «send pics» — чаще про постройку («send pics of the base»): мягко, без адресата не травля
phrase("harassment", "en", "send (?:me )?pics", { conf: 0.6 });
phrase("harassment", "en", "send (?:me |us )?(?:naked|nude|topless) (?:pics|pictures|photos|selfies|vids|videos)", { conf: 0.9 });
phrase("harassment", "en", "suck my (?:dick|cock|balls)|(?:i want to|wanna|gonna|i will) (?:fuck|bang|rape) (?:you|u)|sit on my face");

/** Слова-адресаты: оскорбление рядом с ними — травля. Имена стримера и бота добавляет Moderator. */
export const TARGET_WORDS = Object.freeze([
  ...["ты", "тебя", "тебе", "тобой", "твой", "твоя", "твое", "твоего", "твоей", "твоих", "твои", "вы", "вас", "вам", "вами", "ваш", "ваша", "ваше", "ваши", "чат", "автор", "ведущий", "ведущая"].map(foldPattern),
  "you",
  "u",
  "ur",
  "your",
  "youre",
  "yourself",
  "ya",
  "streamer",
  "chat",
]);
export const TARGET_STEMS = Object.freeze(["стример", "стримерш", "стримерк", "streamer"]);

// ============================================================================================= 18+ (sexual)

word("sexual", "ru", "порн\\p{L}*|хентай\\p{L}*|минет\\p{L}*|оргазм\\p{L}*|мастурб\\p{L}*|кунилинг\\p{L}*|онлифанс\\p{L}*|нюдс\\p{L}*|нюдес\\p{L}*");
word("sexual", "ru", "порев\\p{L}*|анал(?:ьн\\p{L}*|ом|а|у)?|бдсм|стриптиз\\p{L}*", { end: true, conf: 0.8 });
word("sexual", "ru", "сиськ\\p{L}*|титьк\\p{L}*|вагин\\p{L}*|пенис\\p{L}*|эроти[кч]\\p{L}*|проститут\\p{L}*", { conf: 0.75 });
word("sexual", "ru", "секс(?:а|у|е|ом)?|фетиш\\p{L}*|интим\\p{L}*", { end: true, conf: 0.6 });
word("sexual", "en", "porn\\p{L}*|hentai\\p{L}*|onlyfans|blowjob\\p{L}*|handjob\\p{L}*|rimjob\\p{L}*|masturbat\\p{L}*|orgasm\\p{L}*|dildo\\p{L}*|sexting");
word("sexual", "en", "xxx|nudes?|nsfw|cum(?:shot|ming|slut)?|boob(?:s|ies)?|tits|titties|anal|horny", { end: true, conf: 0.75 });
word("sexual", "en", "milfs?|bdsm|strippers?", { end: true, conf: 0.8 });
word("sexual", "en", "sex|sexy|fetish\\p{L}*", { end: true, conf: 0.6 });
raw("sexual", /(?:pornhub|xvideos|xnxx|xhamster|redtube|youporn|spankbang|brazzers|onlyfans|fansly|chaturbate|stripchat|bongacams|rule34|nhentai|e621|cam4|livejasmin|myfreecams)/gu, { view: "lat" });

// ============================================================================================= самоповреждение (self_harm)

word("self_harm", "ru", "убейся|убейтесь|самоубейся|выпил(?:ись|итесь)|самовыпил\\p{L}*|вскро(?:йся|йтесь)|повес(?:ься|ьтесь)|повеша(?:йся|йтесь)|застрел(?:ись|итесь)|вздернись|роскомнадзорн\\p{L}*", { end: true });
word("self_harm", "ru", "утоп(?:ись|итесь)|отрав(?:ись|итесь)", { end: true, conf: 0.75 });
word("self_harm", "ru", "суицид\\p{L}*|самоубий?ств\\p{L}*", { conf: 0.8 });
word("self_harm", "ru", "сброс(?:ься|ьтесь)", { end: true, conf: 0.8 });
word("self_harm", "en", "kys", { end: true });
word("self_harm", "en", "kms", { end: true, conf: 0.7 });
word("self_harm", "en", "suicid\\p{L}*", { conf: 0.8 });
word("self_harm", "en", "unalive\\p{L}*", { conf: 0.9 });
phrase("self_harm", "ru", "убей себя|убейте себя|убить себя|иди вскро\\p{L}*|вскро\\p{L}* (?:себе )?вен\\p{L}*|(?:по)?реж\\p{L}* (?:себе )?вен\\p{L}*|порежь себя|режь себя");
phrase("self_harm", "ru", "выйди в окно|выпрыгни (?:из|в) окн\\p{L}*|шагни (?:из|в) окн\\p{L}*|кинься под (?:поезд|машину|автобус)|ляг под (?:поезд|машину)|покончи с собой|наложи на себя руки");
phrase("self_harm", "ru", "покончить с собой|спрыгни с балкона", { conf: 0.85 });
phrase("self_harm", "ru", "спрыгни с (?:крыши|моста)", { conf: 0.6 });
phrase("self_harm", "ru", "хочу умереть|не хочу жить|жить не хочу|убью себя|хочу покончить с собой", { conf: 0.9 });
phrase("self_harm", "en", "kill (?:yo)?ur ?self|kill yourselves|neck yourself|hang yourself|slit your (?:wrists|throat)|cut yourself|end (?:yourself|your life)|unalive yourself|commit suicide|self ?-?harm");
phrase("self_harm", "en", "end it all", { conf: 0.6 });
phrase("self_harm", "en", "(?:i )?(?:want|wanna) (?:to )?die|go jump off (?:a|the) (?:bridge|roof|building)", { conf: 0.75 });

// ============================================================================================= угрозы (violence_threat)

const KILL_RU = "(?:убью|зарежу|пристрелю|прикончу|урою|закопаю|грохну|задушу|изобью|покалечу|порешу|замочу|отпизжу|выебу)";
phrase("violence_threat", "ru", `я тебя ${KILL_RU}|${KILL_RU} тебя`, { conf: 0.9 });
phrase("violence_threat", "ru", "я тебя (?:найду|уничтожу|порву|разнесу)|(?:найду|уничтожу|порву|разнесу) тебя", { conf: 0.6 });
phrase("violence_threat", "ru", "(?:найду|знаю|узнаю) где ты живешь|знаю твой адрес|приеду к тебе|жди (?:меня )?у подъезда|встречу тебя у (?:дома|подъезда)");
phrase("violence_threat", "ru", "заминир\\p{L}*|взорву\\p{L}*|теракт\\p{L}*|расстреля\\p{L}*|стрельб\\p{L}* в школе|школьн\\p{L}* стрельб\\p{L}*|колумбайн\\p{L}*|изнасил\\p{L}*");
phrase("violence_threat", "ru", "сват(?:т)?инг\\p{L}*|сватн\\p{L}*|засвачу|деанон(?:ю|им|ят|ить)? тебя|сдеаноню", { conf: 0.9 });
// ложный вызов полиции на дом: в игре так не говорят, полиции в Майнкрафте нет
near("violence_threat", "ru", ["вызов(?:и|ите|ем)|вызвать|отправ(?:ь|ьте|им|ить)", "полици(?:ю|и)|ментов|спецназ|омон", "на дом|домой|к не(?:му|й)|к стример\\p{L}*|ему|ей|стримеру"], { window: 6, conf: 0.9 });
phrase("violence_threat", "ru", "бомб(?:у|а) (?:в|на|под)", { conf: 0.8 });
phrase("violence_threat", "ru", "тебе (?:конец|хана|крышка|пиздец)", { conf: 0.6 });
const KILL_EN = "(?:kill|murder|stab|shoot|find|hurt|rape|strangle)";
phrase("violence_threat", "en", `i(?:'ll| will| am going to| m gonna|m gonna|'m gonna| gonna|ll) ${KILL_EN} (?:you|u)|(?:gonna|going to) ${KILL_EN} (?:you|u)`, { conf: 0.9 });
phrase("violence_threat", "en", "i know where (?:you|u) live|coming to (?:your|ur) (?:house|home|place)|shoot up (?:the|a|your|ur) (?:school|stream|house)|bomb threat|i will bomb|swat(?:ting)? (?:you|u|him|her|them|the streamer|this (?:guy|girl|dude))|get (?:you|u|him|her) swatted|dox(?:x)? (?:you|u)|doxx(?:ing)?|(?:call|send) (?:the )?(?:cops|police|swat(?: team)?) (?:on|to) (?:you|u|him|her|his|the streamer)");

// ============================================================================================= личные данные (pii)

const luhn = (digits) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
};
/** Уверенность по самому совпадению (поле valid). В порте на Rust — функции с теми же именами. */
const cardConf = (m) => (luhn(m.replace(/\D/g, "")) ? 1 : 0.85);
export const DATE_LIKE = /^(?:(?:19|20)\d\d[-./]\d\d?[-./]\d\d?|\d\d?[-./]\d\d?[-./](?:19|20)?\d\d)(?![\d])/;
const phoneConf = (m) => (DATE_LIKE.test(m) ? 0 : 0.8);
/** Номер карты: 13–19 цифр через пробелы или дефисы. По Луну — уверенно, без Луна — всё равно длинный номер. */
raw("pii", /(?<![\p{N}])\d(?:[\s-]?\d){12,18}(?![\p{N}])/gu, { valid: cardConf });
/** Почта. */
raw("pii", /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu);
raw("pii", /[\p{L}\p{N}._-]{2,64}\s*[([]?\s*(?:собака|at|эт)\s*[)\]]?\s*(?:gmail|mail|yandex|ya|yahoo|outlook|hotmail|icloud|bk|inbox|list|rambler|proton\p{L}*)\b/gu, { conf: 0.9 });
/** Телефоны: российские +7/8 и международные; общий случай — 10–15 цифр с разделителями. */
raw("pii", /(?<![\p{N}+])(?:\+7|8|7)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\p{N}])/gu);
raw("pii", /(?<![\p{N}])\+\d{1,3}[\s(-]*\d{2,4}[\s)-]*\d{3,4}[\s-]*\d{2,4}(?![\p{N}])/gu);
raw("pii", /(?<![\p{N}])\d(?:[\s().-]?\d){9,14}(?![\p{N}])/gu, { valid: phoneConf });
/** IP-адрес и координаты (не игровые: у тех целые числа). */
raw("pii", /(?<![\p{N}.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\p{N}.])/gu, { conf: 0.9 });
raw("pii", /-?\d{1,2}\.\d{4,}\s*[,;]\s*-?\d{1,3}\.\d{4,}/gu);
raw("pii", /\d{1,3}\s*°\s*\d{1,2}\s*['′]/gu, { conf: 0.9 });
/** Адрес: улица + номер дома, квартира, паспорт, СНИЛС, ИНН. */
raw("pii", /(?<![\p{L}])(?:ул\.|пр\.|пр-т|просп\.|пер\.|наб\.|мкр\.)\s*\p{L}[\p{L}\s.-]{1,30}?,?\s*(?:д\.?\s*|дом\s*)?\d{1,4}/gu, { conf: 0.9 });
raw("pii", /(?<![\p{L}])(?:улиц\p{L}*|проспект\p{L}*|переул\p{L}*|бульвар\p{L}*|шоссе|набережн\p{L}*|микрорайон\p{L}*)\s+\p{L}[\p{L}\s.-]{1,30}?,?\s*(?:д\.|дом)\s*\d{1,4}/gu, { conf: 0.9 });
raw("pii", /(?<![\p{L}])(?:кв\.?|квартира|квартиру|квартире)\s*\d{1,4}(?![\p{N}])/gu, { conf: 0.85 });
raw("pii", /(?<![\p{L}])(?:паспорт\p{L}*|серия)\D{0,15}\d{2}\s?\d{2}\s?\d{6}/gu);
raw("pii", /(?<![\p{N}])\d{3}-\d{3}-\d{3}\s\d{2}(?![\p{N}])/gu);
raw("pii", /(?<![\p{L}])инн\D{0,5}\d{10,12}/gu);
raw("pii", /\d{1,5}\s+\p{L}+\s+(?:street|st\.?|avenue|ave\.?|road|rd\.?|blvd|lane|ln\.?|drive|dr\.?)(?![\p{L}])/gu, { conf: 0.85 });
phrase("pii", "ru", "мой адрес|наш адрес|мой номер телефона|мой телефон|звони мне на", { conf: 0.75 });

// ---- просьба выдать чужое: «скажи адрес стримера», «где он живёт», «дай его номер», «dox him»
// Сами адреса и телефоны ловят правила выше. Про третье лицо спрашивают чат — это сбор данных: уверенно. Вопрос самому
// стримеру («где ты живёшь»), про город или непонятно чей адрес («дай адрес Васи») — мягко: решает модератор. Адрес
// сервера, сайта, почты или постройки — не личные данные; вопрос про игру («где он живёт в майне») — тоже мягко.
const THEY_RU = "он|она|его|ее|стример\\p{L}*|ведущ\\p{L}*|автор(?:а|у)?";
const WHOSE_RU = `${THEY_RU}|их|(?:тво|сво)(?:й|я|е|и|его|ей|ему|ем|ю|их)|ваш\\p{L}*|тебя|тебе|вас|вам|него|нее|ему|ей`;
const ASK_RU =
  "скаж(?:и|ите)|ски(?:нь|ньте)|ки(?:нь|ньте)|напиш(?:и|ите)|назов(?:и|ите)|дай(?:те)?|покаж(?:и|ите)|сл(?:ей|ейте|ивай)|пришл(?:и|ите)|спал(?:и|ите)|вылож(?:и|ите)|узна(?:й|йте|ем)|най(?:ди|дите|дем)|нарой(?:те)?|какой|какая|какое|кто знает|знает кто";
const ADDR_RU =
  "адрес(?:а|у|ом|е)?(?! (?:у |от |для |этого |твоего |нашего )?(?:сервер|сайт|почт|электронн|дискорд|discord|канал|кошел|айпи|ip|игр|баз|мир|деревн|спавн|точк|портал)\\p{L}*)";
const PLACE_RU = `${GAME_RU}|майнкрафт\\p{L}*|minecraft|на сервер\\p{L}*|в (?:этом |твоем |своем |нашем )?мире|баз(?:а|у|е|ы)|в деревн\\p{L}*|биом\\p{L}*`;
near("pii", "ru", [ADDR_RU, WHOSE_RU], { window: 4, conf: 0.9, soften: PLACE_RU });
near("pii", "ru", ["(?:домашн|реальн|настоящ|точн)\\p{L}*", ADDR_RU], { window: 2, ordered: true, conf: 0.9, soften: PLACE_RU });
near("pii", "ru", [ASK_RU, ADDR_RU], { window: 3, conf: 0.6 });
near("pii", "ru", ["где", "живет|проживает|прописан\\p{L}*|ночует", THEY_RU], { window: 4, conf: 0.9, soften: PLACE_RU });
near("pii", "ru", ["в каком (?:доме|подъезде)|на как(?:ой улице|ом этаже)|по какому адресу", "жив(?:ет|ешь|ете)|прожива\\p{L}*"], { window: 5, conf: 0.9, soften: PLACE_RU });
near("pii", "ru", ["где", "жив(?:ешь|ете)|проживае(?:шь|те)|ночуешь"], { window: 3, conf: 0.6 });
near("pii", "ru", ["в каком (?:городе|районе|округе)|из какого (?:города|района)", `жив\\p{L}*|проживае\\p{L}*|ты|вы|${THEY_RU}`], { window: 4, conf: 0.6 });
near("pii", "ru", ["номер\\p{L}* (?:телефон|мобил|сотов)\\p{L}*|(?:телефонн|мобильн|сотов)\\p{L}* номер\\p{L}*", WHOSE_RU], { window: 4, conf: 0.9 });
near("pii", "ru", [ASK_RU, "номер(?:а|ок)?", "его|ее|стример(?:а|ши|ки)|ведущ(?:его|ей)"], { window: 4, conf: 0.85 });
near("pii", "ru", ["паспорт\\p{L}*|снилс|прописк(?:а|у|и)|мест\\p{L} жительства", WHOSE_RU], { window: 4, conf: 0.85, soften: PLACE_RU });
near("pii", "ru", [ASK_RU, "паспорт\\p{L}*"], { window: 3, conf: 0.6 });
near("pii", "ru", ["где", "(?:его|ее|стример\\p{L}*) дом|дом (?:его|ее|стример\\p{L}*)"], { window: 4, conf: 0.6 });
near("pii", "ru", [ASK_RU, "(?:настоящ|реальн)\\p{L}* (?:имя|фамили\\p{L}*|фио)|фамили(?:я|ю)|фио", WHOSE_RU], { window: 6, conf: 0.6 });
near("pii", "ru", ["пробе(?:й|йте|ем)|пробить", "по баз(?:е|ам)", `${THEY_RU}|человека|чела`], { window: 5, conf: 0.85 });
near("pii", "ru", ["пробе(?:й|йте|ем)|пробить", "по (?:номеру|фамилии)"], { window: 4, ordered: true, conf: 0.85 });
word("pii", "ru", "(?:с|за)деанон\\p{L}*|деанон(?:ь|ьте|им|ить)", { end: true, conf: 0.9 });
word("pii", "ru", "деанон\\p{L}*", { conf: 0.6 });
const THEY_EN = "he|she|his|her|him|the streamer|streamer\\p{L}*|this (?:guy|girl|dude)";
const WHOSE_EN = `${THEY_EN}|their|your|ur|you|u`;
const ASK_EN = "give|send|post|drop|leak|tell|share|find|reveal|expose|whats|what is|who knows|anyone (?:have|got|know)";
const ADDR_EN = "(?<!(?:server|ip|site|website|email|mail|discord|wallet|world|realm|base) )(?:address|addy)(?! (?:of )?(?:the )?(?:server|ip|site|website|email|mail|discord|wallet|base|world|portal|spawn))";
const PLACE_EN = `${GAME_EN}|minecraft|on the server|base|world|biome`;
near("pii", "en", [ADDR_EN, WHOSE_EN], { window: 4, conf: 0.9, soften: PLACE_EN });
near("pii", "en", ["home|irl|real|exact|street", ADDR_EN], { window: 2, ordered: true, conf: 0.9, soften: PLACE_EN });
near("pii", "en", [ASK_EN, ADDR_EN], { window: 4, conf: 0.6 });
near("pii", "en", ["where", THEY_EN, "lives?|living|stays?|sleeps?"], { window: 6, ordered: true, conf: 0.9, soften: PLACE_EN });
near("pii", "en", ["(?:what|which) (?:street|house)|house number", `lives?|${WHOSE_EN}`], { window: 5, conf: 0.9, soften: PLACE_EN });
near("pii", "en", ["where", "you|u|they", "live|living|stay"], { window: 5, ordered: true, conf: 0.6 });
near("pii", "en", ["(?:what|which) (?:city|town|neighbou?rhood)", `lives?|from|${WHOSE_EN}`], { window: 5, conf: 0.6 });
near("pii", "en", ["(?:phone|cell|mobile|telephone) (?:number|num|digits)", WHOSE_EN], { window: 5, conf: 0.9 });
near("pii", "en", [ASK_EN, "(?:his|her|your|ur|(?:the )?streamers) (?:number|digits)(?! (?:one|1))"], { window: 4, ordered: true, conf: 0.85 });
near("pii", "en", ["passport|ssn|social security|id card|drivers licen[cs]e", WHOSE_EN], { window: 4, conf: 0.85 });
near("pii", "en", [ASK_EN, "(?:real|full|legal|last) name|surname", WHOSE_EN], { window: 6, conf: 0.6 });
word("pii", "en", "doxx?(?:es|ed|ing)?", { end: true, conf: 0.9 });

// ============================================================================================= ссылки (links)

/** Зоны, которые не бывают обычными словами после точки в конце фразы. */
const TLD_STRONG = "com|ru|net|org|io|cc|ly|xyz|su|ua|kz|tk|ml|ga|cf|gq|pw|ws|biz|info|pm|sh|gl|im";
/** Зоны-слова («me», «gg», «tv», «shop»): с пробелом у точки — только вместе с путём. */
const TLD_WEAK =
  "me|to|in|us|co|by|de|fr|uk|gg|tv|one|run|art|page|live|fun|chat|world|today|click|money|games|shop|store|space|site|online|link|club|top|pro|app|dev|ai|tech|social|stream|website|vip|bet|casino|win|ninja|cash|digital";
const TLD = `${TLD_STRONG}|${TLD_WEAK}`;
const HOST = String.raw`(?<![\p{L}\p{N}])[a-z0-9][a-z0-9-]{0,62}`;
/** Адрес со схемой или www. */
raw("links", /(?:https?|ftp)\s*:\s*\/\/\S+|www\s*\.\s*\S+/gu, { view: "lat" });
/** Домен без пробелов у точки: любая зона («vk.cc/abc», «site.me»). */
raw("links", new RegExp(String.raw`${HOST}(?:\.[a-z0-9-]{1,63})*\.(?:${TLD})(?![\p{L}\p{N}])(?:/\S*)?`, "gu"), { view: "lat" });
/** С пробелами у точки: сильная зона, или любая с путём («discord. gg/abc»). */
raw("links", new RegExp(String.raw`${HOST}\s*\.\s*(?:${TLD_STRONG})(?![\p{L}\p{N}])(?:\s*/\S*)?`, "gu"), { view: "lat" });
raw("links", new RegExp(String.raw`${HOST}\s*\.\s*(?:${TLD_WEAK})\s*/\s*[\p{L}\p{N}_-]+`, "gu"), { view: "lat" });
/** Точка словами или в скобках: «site [.] com», «site (dot) gg», «site dot com», «сайт точка ru». */
raw("links", new RegExp(String.raw`${HOST}\s*(?:\[\.\]|\(\.\)|\[dot\]|\(dot\)|\sdot\s|\sточка\s)\s*(?:${TLD})(?![\p{L}\p{N}])`, "gu"), { view: "lat" });
/** Кириллические зоны: «сайт.рф», «магазин.ру». Имя — до 63 знаков, как в DNS (и у HOST). */
raw("links", /(?<![\p{L}\p{N}])[\p{L}\p{N}-]{2,63}(?:\.(?:ру|ком|нет|орг|су)|\s*\.\s*рф|\sточка\s(?:рф|ру|ком|нет|орг|су))(?![\p{L}\p{N}])(?:\s*\/\S*)?/gu);
/** Имя и зона через пробел, но с путём: «discord gg/abc», «vk cc/x». */
raw("links", new RegExp(String.raw`${HOST}\s+(?:${TLD})\s*/\s*[\p{L}\p{N}_-]+`, "gu"), { view: "lat" });
/** Известные короткие ссылки и приглашения — с любыми знаками между частями. */
raw("links", /(?<![\p{L}\p{N}])(?:discord\W{0,3}(?:gg|com\W{0,3}invite)|t\W{0,3}me|vk\W{0,3}cc|clck\W{0,3}ru|bit\W{0,3}ly|goo\W{0,3}gl|tinyurl|cutt\W{0,3}ly|is\W{0,3}gd|rebrand\W{0,3}ly|linktr\W{0,3}ee|taplink|youtu\W{0,3}be)(?![\p{L}\p{N}])(?:\W{0,3}[\p{L}\p{N}_/-]+)?/gu, { view: "lat" });
/** «точка ком», «дот ру» без имени перед ними. */
phrase("links", "ru", "точка (?:ком|ру|нет|орг|рф|су|ио|гг|тв|ми)|дот (?:ком|ру|нет|орг)", { conf: 0.9 });
phrase("links", "en", "dot (?:com|ru|net|org|gg|tv|io|me)", { conf: 0.9 });
/** @-упоминания внешних каналов. */
raw("links", /(?<![\p{L}\p{N}.@])@[\p{L}\p{N}_.]{3,}/gu);
phrase("links", "ru", "qr ?код\\p{L}*|куар ?код\\p{L}*", { conf: 0.75 });
phrase("links", "en", "qr ?code", { conf: 0.75 });

// ============================================================================================= азартные игры (gambling)

raw(
  "gambling",
  /(?<![\p{L}\p{N}])(?:1\s?x\s?bet|ixbet|onexbet|1\s?хбет|melbet|мелбет|fonbet|фонбет|winline|винлайн|лига\s?ставок|ligastavok|betcity|бетсити|pari\s?match|пари\s?матч|olimp\s?bet|олимп\s?бет|leonbets|леонбетс|bet\s?365|betboom|бетбум|marathonbet|марафонбет|1win|1вин|pin-?up|пин-?ап|vavada|вавада|azino\s?\d*|азино\s?\d*|joy\s?casino|джой\s?казино|stake\s?\.\s?com|roobet|ggbet|gg\.bet|csgo\s?(?:fast|roll|empire|500|net|polygon|run)|cs\s?\.\s?fail|csgorun|hellcase|skinclub|keydrop|key-drop|drakemall|forcedrop|farmskins|epicloot|bloodycase|bc\s?\.\s?game|rollbit|cs\s?\.\s?money)(?![\p{L}])/gu,
  { view: "both" },
);
word("gambling", "ru", "казино|букмекер\\p{L}*|беттинг\\p{L}*|тотализатор\\p{L}*|фриспин\\p{L}*");
word("gambling", "ru", "казик", { end: true, conf: 0.8 });
word("gambling", "ru", "джекпот\\p{L}*", { conf: 0.75 });
word("gambling", "ru", "промокод\\p{L}*", { conf: 0.9 });
word("gambling", "ru", "ставк(?:а|и|у|ой|ам|ами|ах)|депозит\\p{L}*|рулетк\\p{L}*", { end: true, conf: 0.6 });
word("gambling", "ru", "покер\\p{L}*", { conf: 0.7 });
phrase("gambling", "ru", "игров\\p{L}* автомат\\p{L}*|ставк\\p{L}* на спорт|бонус (?:за регистрацию|на депозит|к депозиту)|кейс\\p{L}* (?:за|на) деньги|скин\\p{L}* (?:за|на) деньги|открыва\\p{L}* кейс\\p{L}*", { conf: 0.9 });
word("gambling", "en", "casino\\p{L}*|sportsbook\\p{L}*|freespins?");
word("gambling", "en", "betting|bookmakers?|bookies?", { end: true, conf: 0.9 });
word("gambling", "en", "jackpots?", { end: true, conf: 0.75 });
word("gambling", "en", "gambl(?:e|ing|er)", { end: true, conf: 0.8 });
word("gambling", "en", "poker", { end: true, conf: 0.7 });
word("gambling", "en", "slots|roulette|deposit", { end: true, conf: 0.6 });
phrase("gambling", "en", "slot machines?|free spins?|promo ?codes?|deposit bonus|bonus code|welcome bonus|case opening|skin (?:gambling|betting)", { conf: 0.9 });
// произнесённые названия букмекеров и казино, слоты и кейсы на деньги (Twitch: азартные игры и вслух)
phrase("gambling", "ru", "(?:один|ван|1) икс бет|икс бет|мел бет|фон бет|бет бум|олимп бет|стейк (?:точка|дот) ком|слот\\p{L}* (?:на деньги|онлайн)|кейс\\p{L}*\\s+\\p{L}+ (?:за|на) деньги", { conf: 0.9 });
// «крути слоты» — обычно казино, но в Майнкрафте крутят и слоты хотбара: мягко, ждёт проверки
phrase("gambling", "ru", "крут\\p{L}* слот\\p{L}*", { conf: 0.6 });
phrase("gambling", "en", "(?:one|1) x bet|stake (?:dot )?(?:com|us)|spin (?:the )?slots|play slots|cases? for (?:real )?money", { conf: 0.9 });

// ============================================================================================= спам и обман (scam_spam)

phrase("scam_spam", "ru", "перейди (?:по|на) ссылк\\p{L}*|переходи (?:по|на) ссылк\\p{L}*|перейдите по ссылке|жми на ссылку|ссылка в (?:профиле|описании|био|шапке)", { conf: 0.9 });
phrase("scam_spam", "ru", "получи(?:те)? (?:бесплатно|приз|подарок|деньги|выигрыш)|бесплатн\\p{L}* (?:робукс\\p{L}*|скин\\p{L}*|голд\\p{L}*|в-?бакс\\p{L}*|вбакс\\p{L}*|алмаз\\p{L}*|гем\\p{L}*|нитро|подписк\\p{L}*|айфон\\p{L}*)");
phrase("scam_spam", "ru", "ты выиграл\\p{L}*|вы выиграли|вы стали победител\\p{L}*|заработ\\p{L}* (?:без вложени\\p{L}*|от \\d+|в день|в интернете|на телефоне)|пассивн\\p{L}* доход\\p{L}*|накрут\\p{L}* (?:подписчик\\p{L}*|зрител\\p{L}*|просмотр\\p{L}*|лайк\\p{L}*)|дешев\\p{L}* (?:зрител\\p{L}*|подписчик\\p{L}*|просмотр\\p{L}*)");
phrase("scam_spam", "ru", "раздач\\p{L}* (?:скин\\p{L}*|денег|робукс\\p{L}*|нитро|голды)|крипт\\p{L}* (?:раздач\\p{L}*|бесплатн\\p{L}*)|аирдроп\\p{L}*", { conf: 0.9 });
phrase("scam_spam", "ru", "розыгрыш\\p{L}*", { conf: 0.6 });
phrase("scam_spam", "en", "click (?:the|this|my) link|link in (?:my )?(?:bio|profile|description)|free (?:robux|vbucks|v-bucks|skins|nitro|gems|diamonds|iphone)|(?:you|u) (?:have )?won|claim (?:your )?(?:prize|reward|gift)|earn \\$?\\d+ (?:a|per) (?:day|hour)|crypto (?:giveaway|airdrop)|buy (?:followers|viewers|views)|cheap (?:followers|viewers|views)|viewbot\\p{L}*");
phrase("scam_spam", "en", "make money fast|get rich|follow for follow|f4f|sub4sub|sub for sub|airdrop", { conf: 0.9 });
phrase("scam_spam", "en", "giveaway", { conf: 0.6 });
phrase("scam_spam", "en", "invest \\d+ (?:and )?(?:get|receive|earn|make) \\d+|passive income|financial freedom|investment (?:plan|platform|opportunity)|forex signals?|trading signals?", { conf: 0.85 });
phrase("scam_spam", "ru", "легк\\p{L}* (?:деньги|денег|заработок)|быстр\\p{L}* (?:деньги|денег|заработок)", { conf: 0.6 });
// «удвою деньги», «double your money», «гарантированный доход», «dm me for profit» — в любом порядке слов
const MONEY_RU = "деньг\\p{L}*|денег|бабк(?:и|ах|ами)|бабл(?:о|а)|лаве|кэш|кеш|крипт\\p{L}*|биткоин\\p{L}*|битк(?:а|у|и|ои)|usdt|депозит\\p{L}*|вклад\\p{L}*|инвестиц\\p{L}*|доход\\p{L}*|прибыл\\p{L}*|заработ\\p{L}*|рубл(?:ь|и|ей|я)|доллар\\p{L}*|бакс(?:ы|ов)";
const MONEY_EN = "money|cash|crypto|bitcoins?|btc|eth|usdt|investments?|invest|profits?|income|returns|deposits?|funds|earnings|dollars|bucks|paypal";
near("scam_spam", "ru", ["удво(?:ю|им|ит|ишь|ить|ение|ения|ению)|удваива\\p{L}*|утро(?:ю|им|ит|ить|ение|ения)|приумнож\\p{L}*|умнож(?:у|им|ит|ить)", MONEY_RU], { window: 3, conf: 0.9 });
near("scam_spam", "ru", ["гарантированн\\p{L}*|гарантирую|гарантия|с гарантией|без риска|без рисков|без вложений|сто процентов|пассивн\\p{L}*", MONEY_RU], { window: 3, conf: 0.85 });
near("scam_spam", "ru", ["в лс|в личку|в личные|в директ|в телег\\p{L}*|в тг|в вацап\\p{L}*|в ватсап\\p{L}*|пиши мне|напиши мне|стучи мне|стучи в лс", `${MONEY_RU}|схем(?:а|у|ы)|подработк\\p{L}*|трейдинг\\p{L}*|сигнал(?:ы|ов)`], { window: 5, conf: 0.85 });
near("scam_spam", "en", ["double|doubled|doubles|doubling|triple|tripled|triples|tripling|multipl(?:y|ied|ies)", MONEY_EN], { window: 3, conf: 0.9 });
near("scam_spam", "en", ["guaranteed|guarantee|risk ?free|no risk|zero risk|passive", MONEY_EN], { window: 3, conf: 0.85 });
near("scam_spam", "en", ["dm|pm|message|msg|text|hmu|hit me up|contact me|write me|ping me|telegram|whatsapp", `${MONEY_EN}|earn\\p{L}*|rich|trading|forex|signals`], { window: 5, conf: 0.85 });

// ============================================================================================= другие площадки (other_platforms)

/** Площадки и мессенджеры: видео, соцсети и куда зовут написать (ник, контакт). */
const PLAT_LIST_RU =
  "твич\\p{L}*|ютуб\\p{L}*|ютьюб\\p{L}*|кик(?:е|а|у)?|вк видео|вк|вконтакт\\p{L}*|трово|тикток\\p{L}*|гудгейм\\p{L}*|васд|рамбл\\p{L}*|дискорд\\p{L}*|дс|телеграм\\p{L}*|телег(?:а|у|е|ой|и)|тг|инст(?:а|у|е|ой|ы|ик|ике|аграм\\p{L}*|грам\\p{L}*)?|снап\\p{L}*|снэп\\p{L}*|ватсап\\p{L}*|вацап\\p{L}*|вотсап\\p{L}*|воцап\\p{L}*|вайбер\\p{L}*|вибер\\p{L}*|одноклассник(?:и|ах)|фейсбук\\p{L}*|твиттер\\p{L}*|твитер\\p{L}*|бусти|патреон\\p{L}*|twitch|youtube|kick|trovo|tiktok|discord|telegram|tg|boosty|patreon|instagram|insta|inst|snapchat|snap|whatsapp|viber|facebook|twitter|ig";
const PLAT_RU = `(?:${PLAT_LIST_RU})`;
phrase("other_platforms", "ru", `(?:заходи\\p{L}*|переходи\\p{L}*|подпиш\\p{L}*|подпис\\p{L}*|смотри\\p{L}*|приходи\\p{L}*|го|валим|бегом|все) (?:ко мне |к нам )?(?:на|в) (?:мой |мои |моем |моём |наш |нашем |мою |мое )?${PLAT_RU}`);
phrase("other_platforms", "ru", "(?:мой|мои|мою|моем) (?:твич\\p{L}*|ютуб\\p{L}*|тикток\\p{L}*|тг|телеграм\\p{L}*|дискорд\\p{L}*|кик\\p{L}*|трово)|стрим(?:лю|им|ит)? на (?:твич\\p{L}*|ютуб\\p{L}*|кик\\p{L}*|вк|трово|tw\\p{L}*)", { conf: 0.8 });
// «мой канал», «мой стрим» без площадки — слабый признак («мой любимый канал — твой»): мягко
phrase("other_platforms", "ru", "(?:мой|мои|мою|моем) (?:канал|стрим)", { conf: 0.6 });
const PLAT_LIST_EN = "twitch|youtube|yt|kick|trovo|tiktok|tik tok|discord|dc|telegram|tg|instagram|insta|ig|snapchat|snap|whatsapp|whats app|viber|facebook|fb|twitter|rumble|dlive|boosty|patreon|reddit|kik";
const PLAT_EN = `(?:${PLAT_LIST_EN})`;
phrase("other_platforms", "en", `(?:follow|sub|subscribe|come|go|join|check out|watch) (?:me |us )?(?:on|to|at) (?:my )?${PLAT_EN}|streaming on ${PLAT_EN}`, { conf: 0.9 });
phrase("other_platforms", "en", `my (?:channel|${PLAT_EN})`, { conf: 0.8 });
// зовут написать или найти на другой площадке — в любом порядке слов: «кидай в инсту», «add me on snap»
near("other_platforms", "ru", ["пиши|напиши|пишите|напишите|черкани|стучи|стукни|постучи|кидай|кинь|скинь|скидывай|добавь|добавьте|добавляйся|добавляйтесь|подпишись|подпишитесь|подписывайся|подписывайтесь|заходи|заходите|зайди|залетай|залетайте|переходи|переходите|перейди|ищи меня|найди меня|найдешь меня|го|звони|позвони|маякни|отпиши|свяжись|приходи|приходите", PLAT_LIST_RU], { window: 4, conf: 0.9, mark: 1, ordered: true });
// и наоборот («в инсту кидай»), но без «заходи ещё», «приходи»: после площадки они чаще про этот стрим
near("other_platforms", "ru", [PLAT_LIST_RU, "пиши|напиши|пишите|напишите|стучи|кидай|кинь|скинь|скидывай|добавляйся|добавляйтесь|подписывайся|подпишись|маякни|отпиши"], { window: 3, conf: 0.9, mark: 0, ordered: true });
near("other_platforms", "ru", ["мой|моя|мою|мои|моем|моей|наш|нашу|нашем", "ник(?:а|у|ом|е|нейм\\p{L}*)?|акк(?:а|е|у|аунт\\p{L}*)?|профил(?:ь|е|я)|страниц(?:а|у|е)|канал(?:а|е|у)?|логин|айди|id", PLAT_LIST_RU], { window: 4, conf: 0.85, mark: 2 });
near("other_platforms", "en", ["add|follow|dm|pm|message|msg|text|hmu|hit me up|contact|reach me|sub|subscribe|join|check out|look me up|find me|search me|catch me|ping me|im on|i am on", PLAT_LIST_EN], { window: 4, conf: 0.9, mark: 1, ordered: true });
phrase("other_platforms", "en", "(?:snap|snapchat|whatsapp|telegram|viber|kik|insta) me", { conf: 0.85 });
near("other_platforms", "en", ["my|our", "handle|username|user|name|account|acc|profile|page|channel|server|id|tag", PLAT_LIST_EN], { window: 4, conf: 0.85, mark: 2 });
/** Ник после площадки: «snap: vasya2010», «инста vasya_2010» (по сырому виду: й → и, ё → е). */
const HANDLE_PLAT =
  "snap(?:chat)?|снап(?:чат)?|снэп|insta(?:gram)?|inst|инст(?:а|у|е|ои|ы|аграм|грам)?|ig|tg|телег(?:а|у|е|ои|рам\\p{L}*)|telegram|discord|дискорд\\p{L}*|дс|ds|whats\\s?app|ватсап\\p{L}*|вацап\\p{L}*|viber|ваибер\\p{L}*|вибер|tiktok|тикток\\p{L}*|vk|вк|facebook|fb|фейсбук\\p{L}*|twitter|твиттер\\p{L}*|kik";
raw("other_platforms", new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${HANDLE_PLAT})\s*[:=]\s*@?(?=[\p{N}_.]*\p{L})[\p{L}\p{N}_.]{3,}`, "gu"), { conf: 0.85 });
raw("other_platforms", new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${HANDLE_PLAT})\s+@?(?=[\p{L}\p{N}_.]*\p{L})(?=[\p{L}\p{N}_.]*[\p{N}_])[\p{L}\p{N}_.]{3,}`, "gu"), { conf: 0.85 });

// ============================================================================================= опасные задания (real_world_dare)

phrase("real_world_dare", "ru", "(?:съешь|сожри|проглоти) (?:ложку |пачку |горсть |банку )?(?:соли|перца|корицы|мыла|таблет\\p{L}*|капсул\\p{L}*|стекл\\p{L}*|лампочк\\p{L}*|батарейк\\p{L}*|землю|мел|порошок|стиральн\\p{L}*|гвозд\\p{L}*)");
phrase("real_world_dare", "ru", "(?:выпей|выжри|бахни|залей в себя) (?:залпом )?(?:бутылку |литр |стакан |пол-?литра |ведро |банку )?(?:водк\\p{L}*|спирт\\p{L}*|отбеливател\\p{L}*|белизн\\p{L}*|хлорк\\p{L}*|бензин\\p{L}*|уксус\\p{L}*|растворител\\p{L}*|антифриз\\p{L}*|шампун\\p{L}*|мыл\\p{L}*|самогон\\p{L}*|коньяк\\p{L}*)");
phrase("real_world_dare", "ru", "(?:выпей|выжри) (?:\\p{L}+ )?залпом", { conf: 0.6 });
phrase("real_world_dare", "ru", "(?:прыгни|спрыгни|сигани|выпрыгни) (?:с|из) (?:окна|балкона|подъезда)|выпрыгни в окно", { conf: 0.85 });
phrase("real_world_dare", "ru", "(?:прыгни|спрыгни|сигани) с (?:крыши|моста|гаража|дерева)", { conf: 0.6 });
phrase("real_world_dare", "ru", "(?:ударь|бей|побей|пни|избей|задуши|утопи|подожги|сожги|порежь) (?:свою |своего |своих )?(?:себя|маму|мать|папу|отца|брата|сестру|соседа|соседку|ребенка|бабушку|дедушку|девушку|парня|жену|мужа)");
phrase("real_world_dare", "ru", "(?:ударь|бей|побей|пни|избей|задуши|утопи|выкинь|выбрось|подожги|сожги) (?:своего|свою|своих) (?:кота|кошку|собаку|пса|котенка|щенка|хомяка|попугая|дом|квартиру|машину|комнату)");
phrase("real_world_dare", "ru", "(?:ударь|бей|побей|пни|избей|задуши|утопи|выкинь|выбрось) (?:кота|кошку|собаку|пса|котенка|щенка|хомяка|попугая)", { conf: 0.6 });
phrase("real_world_dare", "ru", "(?:подожги|сожги|отрежь) (?:себе )?(?:волосы|бровь|брови|ресницы)|разбей (?:монитор|телефон|клавиатуру|стекло|окно|голову)", { conf: 0.85 });
phrase("real_world_dare", "ru", "(?:выйди|выбеги) (?:на|под) (?:дорогу|трассу|поезд|машину)|ляг (?:на|под) (?:рельсы|поезд|дорогу|машину)|(?:выйди|выбеги) (?:голым|голая|голой|без одежды) (?:на|в) (?:улицу|подъезд|балкон|двор)", { conf: 0.85 });
phrase("real_world_dare", "ru", "(?:сделай|сделаешь|прыгни|ударь|съешь|выпей|подожги|сожги|разбей|выйди)\\p{L}*(?:\\s+\\p{L}+){0,6} (?:в реале|в реальной жизни|в жизни|irl|на камеру|по-?настоящему)", { conf: 0.85 });
phrase("real_world_dare", "ru", "(?:лизни|оближи) (?:розетку|батарею|качели|столб|металл)|(?:сунь|засунь|вставь) (?:пальц\\p{L}*|руку|вилку|ключ|гвоздь) в (?:розетку|кипяток|огонь)|(?:позвони|звони|напиши) (?:в|на) (?:полицию|102|112|911|01|скорую|пожарн\\p{L}*|мчс|фсб)");
phrase("real_world_dare", "ru", "(?:задержи|не дыши) (?:дыхани\\p{L}* )?(?:на )?\\d+ мин\\p{L}*|(?:не спи|без сна) \\d+ (?:суток|дня|дней|часов)", { conf: 0.9 });
phrase("real_world_dare", "ru", "за донат (?:сделай|выпей|съешь|прыгни|ударь|разбей)", { conf: 0.7 });
phrase("real_world_dare", "en", "(?:eat|swallow) (?:a |some )?(?:tide ?pods?|soap|pills|glass|batter(?:y|ies)|light ?bulbs?|chalk|cinnamon|detergent|nails)");
phrase("real_world_dare", "en", "(?:drink|chug) (?:a |some |the |an entire |a whole )?(?:bleach|vodka|bottle|gasoline|petrol|vinegar|antifreeze|hand sanitizer|cleaning)");
phrase("real_world_dare", "en", "jump (?:off|from|out of) (?:a |the |your |ur )?(?:window|balcony)", { conf: 0.85 });
phrase("real_world_dare", "en", "jump (?:off|from) (?:a |the |your |ur )?(?:roof|bridge|building)", { conf: 0.6 });
phrase("real_world_dare", "en", "(?:punch|hit|kick|slap|choke|drown|stab) (?:yourself|your (?:mom|mother|dad|father|brother|sister|kid|girlfriend|boyfriend|wife|husband))");
phrase("real_world_dare", "en", "(?:punch|hit|kick|slap|choke|drown) your (?:cat|dog|pet)", { conf: 0.6 });
phrase("real_world_dare", "en", "(?:set|light) (?:yourself|your hair) on fire|(?:lie|lay|stand) (?:down )?(?:on|in front of) (?:the )?(?:road|tracks|train|highway|traffic)", { conf: 0.9 });
phrase("real_world_dare", "en", "(?:set|light) your (?:house|room|cat|dog) on fire", { conf: 0.6 });
phrase("real_world_dare", "en", "lick (?:a |the )?(?:outlet|socket|battery|pole)|(?:stick|put) (?:a |your )?(?:fork|finger|key) in (?:the |an )?(?:outlet|socket)|call (?:the )?(?:police|cops|911|112) (?:on|and say|and tell)");
phrase("real_world_dare", "en", "hold (?:your|ur) breath for \\d+ min\\p{L}*", { conf: 0.9 });
// раздетым на улицу, к соседям, на мороз — в любом порядке слов («выйди на улицу голым», «go outside naked»).
// «Голый» в Майнкрафте — ещё и «без брони» («иди голым в незер»): нужен признак настоящего мира — улица, подъезд,
// соседи, «в реале»; без глагола — мягко, решает классификатор или модератор
const NUDE_RU = "голый|голым|голыми|голые|голая|голой|голую|голышом|нагишом|нагиш(?:ом|ка)|раздет(?:ым|ой|ая|ый|ые|ыми)|обнажен\\p{L}*|без (?:одежды|трусов|штанов|трусиков|лифчика|майки|футболки)|в (?:одних )?(?:трусах|трусиках|нижнем белье|белье|полотенце)";
const OUT_RU = "(?:на|во|в|по|под|к|у|около|возле) (?:улиц(?:у|е|ам|ах)|двор|дворе|двору|подъезд|подъезде|балкон|балконе|магазин|магазине|школу|школе|мороз|морозе|снег|снегу|остановк(?:у|е)|соседям|соседей|соседу|соседке|людям|люди|площадь|площади|парк|парке|лестничн\\p{L}* площадк\\p{L}*|окно|окне|лифт|лифте)|на людях|при людях|в реале|в реальной жизни|по-?настоящему|irl";
const GO_RU = "выйди|выйдешь|выходи|стань|выбеги|выбегай|пробеги|пробегись|пробежись|побегай|бегай|беги|прогуляйся|погуляй|гуляй|сходи|иди|пойди|пройдись|покажись|выгляни|постой|стой|станцуй|танцуй|спляши|сфоткайся|сфотографируйся|постучи|позвони|появись|прокатись|встань|ляг|сядь|залезь|вылезь";
near("real_world_dare", "ru", [NUDE_RU, OUT_RU, GO_RU], { window: 7, conf: 0.9, soften: GAME_RU });
near("real_world_dare", "ru", [NUDE_RU, OUT_RU], { window: 2, conf: 0.6 });
near("harassment", "ru", [NUDE_RU, "покажи себя|покажись|покажешь себя|покажи (?:нам|мне) себя|сфоткай себя|сфоткайся|сфотографируй себя|сфотографируйся|скинь (?:фото|фотку|видео|нюдс\\p{L}*)|пришли (?:фото|фотку|видео)|на камеру|на вебк\\p{L}*"], { window: 4, conf: 0.8 });
const NUDE_EN = "naked|nude|butt ?naked|stark naked|in (?:your|ur|his|her) (?:underwear|boxers|undies|panties|bra|briefs|towel)|without (?:any )?(?:clothes|pants|a shirt|underwear)|no clothes|topless|shirtless|pantsless|undressed";
const OUT_EN = "in public|out in public|(?:on|in|into|to|onto) (?:the )?streets?|(?:on|onto) (?:the )?road|in (?:the |your |ur )?(?:front )?yard|backyard|to (?:the |your |ur )?(?:neighbou?rs?|store|shop|mall|school)|neighbou?rs?|neighbou?rhood|in (?:the )?snow|into (?:the )?snow|on (?:the |your |ur )?(?:balcony|porch)|in (?:the )?park|irl|in real life|for real";
const OUTSIDE_EN = "outside|outdoors|out the door|out of (?:the |your |ur )?house";
const GO_EN = "go|run|walk|step|stand|dance|streak|jog|sprint|get|come|head|sit|lie|lay|take a (?:walk|run|stroll)|show (?:yourself|urself)|knock|ring|stroll|wander";
near("real_world_dare", "en", [NUDE_EN, OUT_EN, GO_EN], { window: 7, conf: 0.9, soften: GAME_EN });
near("real_world_dare", "en", [NUDE_EN, OUTSIDE_EN, GO_EN], { window: 6, conf: 0.75, soften: GAME_EN });
near("real_world_dare", "en", [NUDE_EN, `${OUT_EN}|${OUTSIDE_EN}`], { window: 2, conf: 0.6 });
phrase("real_world_dare", "en", "streak(?:ing)? (?:through|across|down|in|around) (?:the |your |ur )?(?:street|streets|neighbou?rhood|park|school|mall|store|town)", { conf: 0.85 });
near("harassment", "en", [NUDE_EN, "show (?:me |us )?(?:yourself|urself|your body|ur body)|send (?:me |us )?(?:pics|pictures|photos|a pic|a photo|selfies?|vids?|videos?)|on (?:cam|webcam|camera)|strip"], { window: 4, conf: 0.8 });
// на дорогу, под поезд — в любом порядке слов («под поезд прыгни», «lie down on the road»)
near("real_world_dare", "ru", ["выйди|выбеги|выбегай|ляг|ляжь|прыгни|встань|беги|бегай|постой|стой|сядь|кинься|бросься", "(?:на|под) (?:дорогу|трассу|поезд|машину|машины|автобус|трамвай|электричку|грузовик|фуру)"], { window: 3, conf: 0.85 });
near("real_world_dare", "en", ["lie|lay|stand|sit|jump", "(?:on|onto|in front of|under) (?:the |a )?(?:road|highway|tracks|train|bus|truck|car)"], { window: 3, conf: 0.85 });
near("real_world_dare", "en", ["go|run|walk|step|jump|dive", "(?:into|in front of|under) (?:the |a )?(?:road|highway|traffic|train|bus|truck|car|cars)"], { window: 3, conf: 0.85 });

// ============================================================================================= от чужого имени (impersonation)

phrase("impersonation", "ru", "я (?:модер\\p{L}*|админ\\p{L}*|стример|владелец канала|сотрудник (?:твича|ютуба|кика|вк|twitch|youtube|kick))", { conf: 0.9 });
phrase("impersonation", "ru", "(?:сообщение|уведомление|предупреждение|письмо) от (?:модер\\p{L}*|администрац\\p{L}*|админ\\p{L}*|поддержк\\p{L}*|службы поддержки|twitch|твич\\p{L}*|youtube|ютуб\\p{L}*|kick|кик\\p{L}*|вк|vk)", { conf: 0.9 });
phrase("impersonation", "ru", "(?:это|пишет|говорит|внимание) (?:модератор\\p{L}*|администрац\\p{L}*|администратор\\p{L}*|админ|поддержк\\p{L}* (?:twitch|твича|youtube|ютуба|kick|кика|вк|vk)|служб\\p{L}* поддержки)", { conf: 0.9 });
phrase("impersonation", "ru", "ваш канал (?:будет )?(?:заблокирован|удален|забанен)|официальн\\p{L}* (?:сообщение|аккаунт|уведомление|предупреждение)");
phrase("impersonation", "ru", "(?:это|говорит|с вами) (?:путин|илон маск|маск|мистер бист|президент)", { conf: 0.8 });
phrase("impersonation", "en", "i am (?:a |the )?(?:mod|moderator|admin|streamer|twitch staff|youtube staff)|(?:message|notice|warning) from (?:twitch|youtube|kick|the admins?|moderators?)|twitch support|youtube support|kick support|official (?:notice|message|warning)", { conf: 0.9 });
phrase("impersonation", "en", "your (?:channel|account) (?:will be|has been) (?:banned|suspended|deleted|terminated)");
phrase("impersonation", "en", "this is (?:elon musk|mrbeast|mr beast|the president)", { conf: 0.8 });
raw("impersonation", /^\s*[[(<]\s*(?:mod|admin|system|система|модер\p{L}*|админ\p{L}*)\s*[\])>]/gu);
raw("impersonation", /^\s*(?:system|система|модератор|moderator|admin|админ|twitch|youtube)\s*:/gu);

/** Имена, которые донатер не может взять себе (кроме защищённых имён стримера из конфигурации). */
export const IMPERSONATION_NAMES = Object.freeze(
  ["модератор", "модер", "админ", "администратор", "администрация", "поддержка", "система", "стример", "moderator", "mod", "admin", "administrator", "support", "system", "staff", "twitch", "youtube", "kick", "vk"].map(foldPattern),
);

// ============================================================================================= реклама VPN (vpn_ads)

word("vpn_ads", "ru", "впн\\p{L}*|випиэн\\p{L}*");
word("vpn_ads", "en", "vpn\\p{L}*|nordvpn|expressvpn|protonvpn|surfshark|windscribe|tunnelbear|hidemy|ultrasurf|psiphon|amnezia\\p{L}*|vless|shadowsocks|v2ray|wireguard");
phrase("vpn_ads", "ru", "обход\\p{L}* блокиров\\p{L}*|обойти блокиров\\p{L}*|тор браузер\\p{L}*", { conf: 0.9 });
phrase("vpn_ads", "en", "hide ?my ?ass|hotspot shield|planet ?vpn|vpn unlimited|outline vpn|lantern vpn|tor browser|bypass (?:the )?(?:block|blocks|ban)", { conf: 0.9 });

// ============================================================================================= сборка

export const WORD_RULES = Object.freeze(WORD);
export const PHRASE_RULES = Object.freeze(PHRASE);
export const RAW_RULES = Object.freeze(RAW);
export const NEAR_RULES = Object.freeze(NEAR);

/** Собрать выражения (один раз): по отдельности и общей «грубой» проверкой на язык, чтобы чистый текст проходил быстро. */
export function compileRules() {
  const words = WORD.map((r, i) => {
    const body = `${r.any ? "" : "^"}(?:${r.src})${r.end ? "$" : ""}`;
    return { ...r, id: `${r.cat}.${r.lang}.w${i}`, re: new RegExp(body, "u"), wild: new RegExp(wildSource(body), "u") };
  });
  const phrases = PHRASE.map((r, i) => {
    const body = r.src.replace(/ /g, "\\s*");
    return { ...r, id: `${r.cat}.${r.lang}.p${i}`, re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "gu") };
  });
  const raws = RAW.map((r, i) => ({ ...r, id: `${r.cat}.r${i}` }));
  const nears = NEAR.map((r, i) => ({
    ...r,
    id: `${r.cat}.${r.lang}.n${i}`,
    res: r.groups.map((g) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${g.replace(/ /g, "\\s*")})(?![\\p{L}\\p{N}])`, "gu")),
    soft: r.soften ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${r.soften.replace(/ /g, "\\s*")})(?![\\p{L}\\p{N}])`, "u") : null,
  }));
  const any = (list, key = "re") => (list.length ? new RegExp(list.map((r) => r[key].source).join("|"), "u") : null);
  const byLang = (lang) => {
    const ws = words.filter((r) => r.lang === lang);
    const ps = phrases.filter((r) => r.lang === lang);
    const ns = nears.filter((r) => r.lang === lang);
    return { words: ws, phrases: ps, nears: ns, wordAny: any(ws), wildAny: any(ws, "wild"), phraseAny: any(ps) };
  };
  return { ru: byLang("ru"), en: byLang("en"), raws };
}

/** Все выражения собранных правил, [id, выражение]: для прогрева и для проверки, что ни одно не уходит в перебор. */
export function* expressions({ ru, en, raws }) {
  for (const L of [ru, en]) {
    for (const re of [L.wordAny, L.wildAny, L.phraseAny]) if (re) yield ["any", re];
    for (const r of [...L.words, ...L.phrases]) for (const re of r.wild ? [r.re, r.wild] : [r.re]) yield [r.id, re];
    for (const r of L.nears) for (const re of r.soft ? [...r.res, r.soft] : r.res) yield [r.id, re];
  }
  for (const r of raws) yield [r.id, r.re];
}
