#!/usr/bin/env node
// Честное сохранение из bot/bench (один .tgz) → библиотека стенда. Мир и данные игрока не меняются: переносится и имя игрока.
//   node tools/live/import-save.mjs <архив.tgz> [...] [--saves каталог]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { libraryDir } from "./lib/saves.mjs";

const argv = process.argv.slice(2);
const at = argv.indexOf("--saves");
const lib = libraryDir(at >= 0 ? argv.splice(at, 2)[1] : null);
for (const tgz of argv) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "save-"));
  execFileSync("tar", ["-xzf", tgz, "-C", tmp]);
  const box = path.join(tmp, fs.readdirSync(tmp)[0]);
  const s = JSON.parse(fs.readFileSync(path.join(box, "save.json"), "utf8"));
  if (!/nothing given, no teleports, no op/.test(s.how) || s.server.monsters !== 70 || s.server.view !== 10 || s.server.simulation !== 10) throw new Error(`${tgz}: не честное или не на обычных настройках`);
  const end = JSON.parse(fs.readFileSync(path.join(box, "result.json"), "utf8") || "{}");
  const hardcore = s.mode === "hardcore";
  const id = `${s.stage}-${s.seed}-${s.commit}-${hardcore ? "hc-" : ""}bench`;
  if (fs.existsSync(path.join(lib, id))) { console.log(`${id}: уже есть`); continue; }
  const dst = path.join(lib, `.${id}.part`);
  fs.mkdirSync(dst, { recursive: true });
  const names = fs.readdirSync(box).filter((f) => /^world|^memory\.json$/.test(f));
  execFileSync("tar", ["-czf", path.join(tmp, "save.tar.gz"), "-C", box, ...names]);
  fs.copyFileSync(path.join(tmp, "save.tar.gz"), path.join(dst, "save.tar.gz"));
  const bytes = fs.readFileSync(path.join(tmp, "save.tar.gz"));
  const seconds = Math.round((end.ticks ?? 0) / 20);
  fs.writeFileSync(path.join(dst, "meta.json"), `${JSON.stringify({
    id, stage: s.stage, seed: String(s.seed), player: s.player, server: `Paper ${s.version}`, mode: s.mode, difficulty: hardcore ? "hard" : "normal", hardcore, honest: true, rate: s.tickRate, rules: s.server, parent: s.continuedFrom || null, chain: [],
    seconds, total: seconds, deaths: s.deaths, bot: { commit: s.commit, dirty: false, cmd: "bot/bench" }, now: { pos: end.pos, dim: end.dimension, hp: end.hp, items: end.inventory }, from: path.basename(tgz), created: new Date(s.date).toISOString(), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
  }, null, 1)}\n`);
  fs.renameSync(dst, path.join(lib, id));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${id}: ${(bytes.length / 1e6).toFixed(1)} МБ`);
}
