// Обход potion_contents 1.21.1 на настоящем minecraft-protocol (из agent/node_modules): без патча клиент не
// разбирает зелья сервера 1.21.1 (set_slot — PartialReadError, window_items с зельем теряется целиком), с патчем —
// разбирает полностью. Каждый случай — в своём процессе: протокол компилируется и кешируется при первом клиенте.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const AGENT_PKG = join(ROOT, "agent/package.json");
const HAVE_NMP = existsSync(join(ROOT, "agent/node_modules/minecraft-protocol/package.json"));
const SKIP = HAVE_NMP ? false : "нет agent/node_modules (cd agent && npm ci)";

const CHILD = `
import { createRequire } from "node:module";
const { patchMinecraftData, potionWireCheck, potionSetSlotPacket } = await import(${JSON.stringify(pathToFileURL(join(ROOT, "modules/warden-killer/adapter/protocol-fix.js")).href)});
const req = createRequire(${JSON.stringify(AGENT_PKG)});
const mcData = req("minecraft-data");
const nmp = req("minecraft-protocol");
const mode = process.argv[1];
const out = { mcData: req("minecraft-data/package.json").version, nmp: req("minecraft-protocol/package.json").version };
if (mode === "patch") {
  out.patch = patchMinecraftData(mcData, "1.21.1");
  out.again = patchMinecraftData(mcData, "1.21.1");
  out.other = { "1.20.6": patchMinecraftData(mcData, "1.20.6"), "1.21.4": patchMinecraftData(mcData, "1.21.4") };
}
const reg = mcData("1.21.1");
const des = nmp.createDeserializer({ state: "play", isServer: false, version: "1.21.1", noErrorLogging: true });
out.check = potionWireCheck({ registry: reg, _client: { deserializer: des } });
const v = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
const setSlot = potionSetSlotPacket(reg, { potionId: 33, slot: 37 });
try {
  const p = des.parsePacketBuffer(setSlot);
  out.setSlot = { name: p.data.name, slot: p.data.params.slot, item: p.data.params.item.itemId, potionId: p.data.params.item.components[0].data.potionId, whole: p.metadata.size === setSlot.length };
} catch (e) { out.setSlot = { error: String(e.message).slice(0, 120), partial: Boolean(e.partialReadError) }; }
// window_items: [зелье, 64 стрелы, пусто × 44] + пустой carried — как инвентарь после /give
const map = reg.protocol.play.toClient.types.packet[1][0].type[1].mappings;
const wid = Number(Object.keys(map).find((k) => map[k] === "window_items"));
const potion = setSlot.subarray(5); // Slot из set_slot: после id, windowId, stateId, slot (i16)
const arrow = Buffer.from([...v(64), ...v(reg.itemsByName.arrow.id), 0, 0]);
const items = [potion, arrow, ...Array(44).fill(Buffer.from([0]))];
const wi = Buffer.concat([Buffer.from([...v(wid), 0, ...v(2), ...v(items.length)]), ...items, Buffer.from([0])]);
try {
  const p = des.parsePacketBuffer(wi);
  const it = p.data.params.items;
  out.windowItems = { whole: p.metadata.size === wi.length, n: it.length, slot0: it[0].itemId, slot1: [it[1].itemId, it[1].itemCount], nonEmpty: it.filter((x) => x.itemCount > 0).length };
} catch (e) { out.windowItems = { error: String(e.message).slice(0, 120) }; }
out.ids = { potion: reg.itemsByName.potion.id, arrow: reg.itemsByName.arrow.id };
console.log(JSON.stringify(out));
`;
const run = (mode) => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", CHILD, mode], { encoding: "utf8" }).trim().split("\n").pop());

test("minecraft-data 1.21.1 без патча: зелья сервера 1.21.1 не разбираются", { skip: SKIP }, () => {
  const r = run("plain");
  assert.equal(r.check, false);
  assert.ok(r.setSlot.error, `set_slot разобран: ${JSON.stringify(r.setSlot)}`); // клиент молча отбросит пакет
  assert.ok(r.windowItems.error, `window_items разобран: ${JSON.stringify(r.windowItems)}`); // теряется весь инвентарь, стрелы тоже
});

test("patchMinecraftData до клиента: set_slot и window_items с зельем разбираются целиком", { skip: SKIP }, () => {
  const r = run("patch");
  assert.deepEqual(r.patch, { patched: true, already: false, protocol: 767 });
  assert.deepEqual(r.again, { patched: false, already: true, protocol: 767 });
  assert.equal(r.other["1.20.6"].reason, "not_needed");
  assert.equal(r.other["1.21.4"].reason, "not_needed");
  assert.equal(r.check, true);
  assert.deepEqual(r.setSlot, { name: "set_slot", slot: 37, item: r.ids.potion, potionId: 33, whole: true });
  assert.deepEqual(r.windowItems, { whole: true, n: 46, slot0: r.ids.potion, slot1: [r.ids.arrow, 64], nonEmpty: 2 });
});
