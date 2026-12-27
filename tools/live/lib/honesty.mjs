// Честность прогона стенд решает сам, по консоли сервера. Правило: боту нельзя выдать вещь, перенести его,
// сменить режим, время, погоду или блоки. Любая такая команда, чья бы она ни была, делает прогон нечестным.

// Всё, что стенду можно писать в консоль: чтение состояния и запись мира на диск.
const READ_ONLY = /^(data get entity \w+ (Pos|Dimension|Health|foodLevel|playerGameType|Inventory)|time query gametime|save-(all( flush)?|off|on)|stop)$/;
export const isReadOnly = (line) => READ_ONLY.test(line.trim());

// Следы вмешательства в консоли: ответы сервера на команды, которые меняют мир или игрока.
const TRACES = [
  [/^Gave \d+ \[/, "выдача вещей"],
  [/^Replaced a slot/, "выдача вещей"],
  [/^Teleported /, "телепорт"],
  [/^Spread \d+ (player|entit|team)/, "телепорт"],
  [/^(Set .* game ?mode|Set own game mode|The default game mode is now)/i, "смена режима игры"],
  [/^(Applied effect|Removed (every|effect)|Gave \d+ experience|Set \d+ experience)/, "эффекты или опыт"],
  [/^(Changed the block|Successfully filled|Loaded structure|Placed )/, "правка блоков"],
  [/^(Set the time|Set the weather|Added \d+ to the time)/, "время или погода"],
  [/^(Summoned new|Killed |Damaged )/, "правка существ"],
  [/^(Gamerule .* is now set|The difficulty has been set|Made \w+ a server operator)/, "правила сервера"],
  [/^(Modified entity data|Modified block data|Granted the advancement|Set spawn point)/, "правка данных"],
  [/^The game is (now )?(sprinting|frozen)/, "остановка или прокрутка времени"],
  [/^Set the target tick rate to (?:1?\d|\d)(?:\.\d+)? /, "замедление времени"],
];

/** @param text консоль сервера; @param player имя бота. Возвращает список нарушений без повторов. */
export function tracesOf(text, player) {
  const out = new Set();
  for (const raw of text.split("\n")) {
    const m = /^\[\d\d:\d\d:\d\d \w+\]: (.*)$/.exec(raw.replace(/\u001b\[[0-9;]*m/g, "").trimEnd());
    if (!m || m[1].startsWith("<")) continue; // «<имя> …» — чат
    const line = m[1];
    for (const [re, what] of TRACES) if (re.test(line)) out.add(`${what}: ${line.slice(0, 120)}`);
    const own = new RegExp(`^\\[${player}: (.+)\\]$`).exec(line);
    if (own) out.add(`команда бота выполнена: ${own[1].slice(0, 120)}`);
    const other = /^(\w+) joined the game$/.exec(line);
    if (other && other[1] !== player) out.add(`на сервер зашёл ещё один игрок: ${other[1]}`);
  }
  return [...out];
}
