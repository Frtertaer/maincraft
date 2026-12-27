import test from "node:test";
import assert from "node:assert/strict";
import { isReadOnly, tracesOf } from "../lib/honesty.mjs";

const con = (...l) => l.map((x) => `[12:00:00 INFO]: ${x}`).join("\n");

test("чтение и запись мира честности не портят", () => {
  for (const c of ["data get entity OpusBot Pos", "data get entity OpusBot Inventory", "save-all flush", "save-off", "save-on", "stop"]) assert.ok(isReadOnly(c), c);
  assert.deepEqual(tracesOf(con("OpusBot joined the game", "OpusBot has made the advancement [Acquire Hardware]", "OpusBot was slain by Zombie", "Saved the game", "Automatic saving is now disabled", "OpusBot left the game"), "OpusBot"), []);
});

test("любая другая команда стенда делает прогон нечестным", () => {
  for (const c of ["give OpusBot minecraft:bucket 1", "tp OpusBot 0 80 0", "execute in minecraft:the_nether run tp OpusBot 0 80 0", "gamemode creative OpusBot", "time set day", "tick rate 60", "data merge entity OpusBot {Health:20f}", "item replace entity OpusBot armor.head with minecraft:iron_helmet", "data get entity OpusBot Pos\ngive OpusBot stone", "op OpusBot"]) assert.ok(!isReadOnly(c), c);
});

test("следы вмешательства видны и тогда, когда команду дал кто-то ещё", () => {
  const got = tracesOf(con("Gave 1 [Bucket] to OpusBot", "Teleported OpusBot to 0.5, 80.0, 0.5", "Set the time to 1000", "Replaced a slot on OpusBot with [Iron Helmet]", "Helper joined the game", "[OpusBot: Set own game mode to Creative Mode]"), "OpusBot");
  assert.equal(got.length, 6);
  assert.match(got[0], /выдача вещей/);
  assert.match(got[1], /телепорт/);
});

test("чат не выдаёт себя за сервер", () => {
  assert.deepEqual(tracesOf(con("<OpusBot> Gave 1 [Bucket] to OpusBot"), "OpusBot"), []);
});
