// Настройки сервера, от которых зависит трудность игры, и их значения в обычной игре.
// Файлы настроек создаёт сам Paper со своими значениями по умолчанию; стенд правит только то, чем Paper отличается от обычной игры.
// После запуска стенд читает настоящие файлы сервера и мир: любое отличие печатается в итоге и делает прогон незачётным.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { gunzipSync } from "node:zlib";

// spigot «засыпает» мобов дальше 32 блоков от игрока, в обычной игре они живут на всей дальности симуляции. 0 выключает сон.
const AWAKE = Object.fromEntries(["animals", "monsters", "raiders", "misc", "water", "villagers", "flying-monsters"].map((k) => [`world-settings.default.entity-activation-range.${k}`, "0"]));
export const PRESET = {
  "spigot.yml": `world-settings:\n  default:\n    entity-activation-range:\n${Object.keys(AWAKE).map((k) => `      ${k.split(".").pop()}: 0\n`).join("")}`,
};

const EXPECT = {
  "server.properties": { "view-distance": "10", "simulation-distance": "10", "spawn-monsters": "true", "spawn-animals": "true", "spawn-npcs": "true", "allow-nether": "true", "generate-structures": "true", gamemode: "survival", pvp: "true", "level-type": "minecraft\\:normal", "generator-settings": "{}", "initial-enabled-packs": "vanilla", "initial-disabled-packs": "", "entity-broadcast-range-percentage": "100" },
  "bukkit.yml": { "spawn-limits.monsters": "70", "spawn-limits.animals": "10", "spawn-limits.water-animals": "5", "spawn-limits.water-ambient": "20", "spawn-limits.water-underground-creature": "5", "spawn-limits.axolotls": "5", "spawn-limits.ambient": "15", "ticks-per.animal-spawns": "400", "ticks-per.monster-spawns": "1", "ticks-per.water-spawns": "1", "ticks-per.ambient-spawns": "1", "settings.allow-end": "true" },
  "spigot.yml": { ...AWAKE, ...Object.fromEntries(Object.entries({ "mob-spawn-range": "8", "nerf-spawner-mobs": "false", "enable-zombie-pigmen-portal-spawns": "true", "item-despawn-rate": "6000", "arrow-despawn-rate": "1200", "merge-radius.item": "0.5", "hunger.jump-walk-exhaustion": "0.05", "hunger.jump-sprint-exhaustion": "0.2", "hunger.combat-exhaustion": "0.1", "hunger.regen-exhaustion": "6.0", "hunger.swim-multiplier": "0.01", "hunger.sprint-multiplier": "0.1", "hunger.other-multiplier": "0.0" }).map(([k, v]) => [`world-settings.default.${k}`, v])) },
  "config/paper-world-defaults.yml": {
    "anticheat.anti-xray.enabled": "false", "entities.spawning.per-player-mob-spawns": "true", "entities.spawning.monster-spawn-max-light-level": "default", "entities.spawning.despawn-ranges.monster.hard": "default", "entities.spawning.despawn-ranges.monster.soft": "default",
    "entities.spawning.spawn-limits.monster": "-1", "entities.spawning.spawn-limits.creature": "-1", "entities.behavior.disable-creeper-lingering-effect": "false", "entities.behavior.disable-player-crits": "false", "entities.behavior.nerf-pigmen-from-nether-portals": "false", "entities.behavior.should-remove-dragon": "false",
    "environment.disable-explosion-knockback": "false", "environment.portal-create-radius": "16", "environment.portal-search-radius": "128", "environment.fire-tick-delay": "30", "environment.disable-thunder": "false", "tick-rates.mob-spawner": "1", "lootables.auto-replenish": "false",
  },
};

// Гейм-правила нового мира (1.21.1). Незнакомые правила других версий не сравниваются.
const GAMERULES = {
  announceAdvancements: "true", commandBlockOutput: "true", disableElytraMovementCheck: "false", disableRaids: "false", doDaylightCycle: "true", doEntityDrops: "true", doFireTick: "true", doImmediateRespawn: "false", doInsomnia: "true", doLimitedCrafting: "false", doMobLoot: "true", doMobSpawning: "true",
  doPatrolSpawning: "true", doTileDrops: "true", doTraderSpawning: "true", doVinesSpread: "true", doWardenSpawning: "true", doWeatherCycle: "true", drowningDamage: "true", enderPearlsVanishOnDeath: "true", fallDamage: "true", fireDamage: "true", forgiveDeadPlayers: "true", freezeDamage: "true", keepInventory: "false", lavaSourceConversion: "false",
  maxEntityCramming: "24", mobExplosionDropDecay: "true", mobGriefing: "true", naturalRegeneration: "true", playersNetherPortalCreativeDelay: "1", playersNetherPortalDefaultDelay: "80", projectilesCanBreakBlocks: "true", randomTickSpeed: "3", snowAccumulationHeight: "1", spawnRadius: "10", tntExplosionDropDecay: "false", universalAnger: "false", waterSourceConversion: "true",
};
const DIFFICULTY = ["peaceful", "easy", "normal", "hard"];

/** YAML настроек Bukkit → плоские ключи «a.b.c». Списки не нужны и пропускаются. */
export function flatYaml(text) {
  const out = {};
  const stack = [];
  for (const line of text.split("\n")) {
    const m = /^( *)([^\s#:-][^:]*):(?:\s+(.*?))?\s*$/.exec(line);
    if (!m) continue;
    const depth = m[1].length;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const key = [...stack.map((s) => s.key), m[2]].join(".");
    if (m[3] == null || m[3] === "") stack.push({ depth, key: m[2] });
    else out[key] = m[3].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}
const flatProps = (text) => Object.fromEntries(text.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

/** Настройки работающего сервера и всё, чем они отличаются от обычной игры. */
export function readRules({ dir, difficulty, hardcore, nbtFrom }) {
  const diff = [];
  const seen = {};
  const same = (a, b) => a === b || (a !== "" && b !== "" && Number(a) === Number(b));
  for (const [file, want] of Object.entries(EXPECT)) {
    let have = {};
    try { have = (file.endsWith(".properties") ? flatProps : flatYaml)(fs.readFileSync(path.join(dir, file), "utf8")); } catch { diff.push(`${file}: не прочитан`); continue; }
    for (const [k, v] of Object.entries(want)) if (!same(have[k] ?? "нет", v)) diff.push(`${file} ${k}: ${have[k] ?? "нет"} вместо ${v}`);
    if (file === "server.properties") Object.assign(seen, { view: Number(have["view-distance"]), sim: Number(have["simulation-distance"]) });
    if (file === "bukkit.yml") seen.monsters = Number(have["spawn-limits.monsters"]);
  }
  try {
    const nbt = createRequire(path.join(fs.realpathSync(nbtFrom), "package.json"))("prismarine-nbt");
    const data = nbt.simplify(nbt.parseUncompressed(gunzipSync(fs.readFileSync(path.join(dir, "world", "level.dat"))), "big")).Data;
    for (const [k, v] of Object.entries(data.GameRules || {})) if (k in GAMERULES && GAMERULES[k] !== v) diff.push(`гейм-правило ${k}: ${v} вместо ${GAMERULES[k]}`);
    seen.difficulty = DIFFICULTY[data.Difficulty];
    seen.hardcore = !!data.hardcore;
    if (seen.difficulty !== difficulty) diff.push(`сложность мира ${seen.difficulty}, заявлена ${difficulty}`);
    if (seen.hardcore !== !!hardcore) diff.push(`хардкор в мире: ${seen.hardcore}, заявлен: ${!!hardcore}`);
  } catch (e) { diff.push(`level.dat не прочитан: ${e.message}`); }
  return { seen, diff };
}
