/**
 * Everything that depends on the Minecraft version lives here. The rest of the bot asks by name and never by number.
 */

/** Known errors in minecraft-data; `mcData` is the module, patched in place before the bot connects. */
export function fixData(mcData, version) {
  const d = mcData(version);
  if (!d) return;
  // 1.21 and 1.21.1 have no customName in potion_contents (found live in PR #8): without this any packet with a potion is lost
  if (d.version.version === 767) {
    const comp = d.protocol?.types?.SlotComponent;
    const pc = comp?.[1]?.find?.((f) => f.name === "data")?.type?.[1]?.fields?.potion_contents?.[1];
    const i = pc?.findIndex?.((f) => f.name === "customName") ?? -1;
    if (i >= 0) pc.splice(i, 1);
  }
  // ores and obsidian carry a tag of their drops ("incorrect_for_wooden_tool") in place of the tool that speeds them up:
  // every digging time came out six times too long with an iron pickaxe
  for (const b of d.blocksArray) {
    if (!/^incorrect_for_/.test(b.material ?? "") || !b.harvestTools) continue;
    const kind = ["pickaxe", "shovel", "axe"].find((k) => Object.keys(b.harvestTools).some((id) => d.items[id]?.name.endsWith(`_${k}`)));
    if (kind && d.materials[`mineable/${kind}`]) b.material = `mineable/${kind}`;
  }
  // some data sets ship without the shield recipe
  const { shield, iron_ingot: iron } = d.itemsByName;
  if (shield && iron && !d.recipes[shield.id]?.length) {
    const planks = d.itemsArray.filter((x) => x.name.endsWith("_planks")).map((x) => x.id);
    d.recipes[shield.id] = planks.map((p) => ({ inShape: [[p, iron.id, p], [p, p, p], [null, p, null]], result: { id: shield.id, count: 1 } }));
  }
}

/** Height where each ore is most common, and the usable band, for blind strip mining. */
export function oreLevels(registry) {
  const deep = registry.version[">="]("1.18");
  return deep
    ? { coal: { best: 45, min: 0, max: 180 }, iron: { best: 15, min: -30, max: 60 }, gold: { best: -16, min: -60, max: 30 }, diamond: { best: -58, min: -60, max: -20 } }
    : { coal: { best: 40, min: 5, max: 120 }, iron: { best: 30, min: 5, max: 62 }, gold: { best: 11, min: 5, max: 30 }, diamond: { best: 11, min: 5, max: 15 } };
}
/** Lava fills caves below this level. */
export const lavaLevel = (registry) => (registry.version[">="]("1.18") ? -55 : 10);

export const oreBlocks = (kind) => (kind === "gold" ? ["gold_ore", "deepslate_gold_ore", "nether_gold_ore"] : [`${kind}_ore`, `deepslate_${kind}_ore`]);
/** What the ore drops: raw metal since 1.17, the ore block itself before. */
export const oreDrop = (registry, kind) => (kind === "coal" || kind === "diamond" ? kind : registry.itemsByName[`raw_${kind}`] ? `raw_${kind}` : `${kind}_ore`);
