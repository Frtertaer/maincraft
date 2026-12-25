// Библиотека честных сохранений: мир, данные игрока и память бота в том виде, до которого бот дошёл сам от пустых рук.
// Сохранение получается только из честного прогона и помнит всю свою цепочку: сид, коммиты бота, смерти, вехи.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const WORLDS = ["world", "world_nether", "world_the_end"];
// этапы бота, после которых снимается мир: с них есть смысл начинать следующий кусок
export const SAVE_AFTER = ["iron", "lighter", "portal", "foothold", "fortress", "rods", "pearls", "leave_nether", "stronghold", "end_portal"];
const SHARED = "/mnt/project-files/maincraft-saves";

export const libraryDir = (arg) => path.resolve(arg || process.env.LIVE_SAVES || (fs.existsSync(path.dirname(SHARED)) ? SHARED : "logs/live/saves"));
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Снять мир с работающего сервера. Сервер только пишет себя на диск, игра не останавливается. */
export async function takeSave({ paper, lib, meta, memoryFile, tmp }) {
  const id = `${meta.stage}-${meta.seed}-${meta.bot.commit.slice(0, 7)}-${meta.hardcore ? "hc-" : ""}${Date.now().toString(36)}`;
  const box = path.join(tmp, id);
  fs.mkdirSync(box, { recursive: true });
  try {
    paper.cmd("save-off");
    const wrote = paper.waitFor(/^Saved the game/, 60000);
    paper.cmd("save-all flush");
    await wrote;
    for (const w of WORLDS) if (fs.existsSync(path.join(paper.dir, w))) await fs.promises.cp(path.join(paper.dir, w), path.join(box, w), { recursive: true, filter: (f) => !f.endsWith("session.lock") });
    if (fs.existsSync(memoryFile)) fs.copyFileSync(memoryFile, path.join(box, "memory.json"));
  } finally {
    paper.cmd("save-on");
  }
  const dst = path.join(lib, `.${id}.part`);
  fs.mkdirSync(dst, { recursive: true });
  const tar = path.join(tmp, `${id}.tar.gz`);
  await run("tar", ["-czf", tar, "-C", box, "."], { maxBuffer: 1 << 20 });
  fs.rmSync(box, { recursive: true, force: true });
  fs.copyFileSync(tar, path.join(dst, "save.tar.gz"));
  const full = { id, ...meta, created: new Date().toISOString(), bytes: fs.statSync(tar).size, sha256: sha(tar) };
  fs.rmSync(tar, { force: true });
  fs.writeFileSync(path.join(dst, "meta.json"), `${JSON.stringify(full, null, 1)}\n`);
  fs.renameSync(dst, path.join(lib, id)); // появляется в библиотеке сразу целым
  return full;
}

export function listSaves(lib, { stage = null, hardcore = null } = {}) {
  let names = [];
  try { names = fs.readdirSync(lib); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (n.startsWith(".")) continue;
    try {
      const m = JSON.parse(fs.readFileSync(path.join(lib, n, "meta.json"), "utf8"));
      if ((!stage || m.stage === stage) && (hardcore == null || !!m.hardcore === hardcore)) out.push({ ...m, dir: path.join(lib, n) });
    } catch { /* чужой каталог или недописанное сохранение */ }
  }
  return out.sort((a, b) => a.created.localeCompare(b.created));
}

/** Развернуть сохранение в каталог; проверяет, что архив тот самый и вся цепочка честная. */
export async function openSave(save, dir) {
  const tar = path.join(save.dir, "save.tar.gz");
  if (sha(tar) !== save.sha256) throw new Error(`сохранение ${save.id} повреждено: сумма не сошлась`);
  if (save.honest !== true || save.chain?.some((c) => c.honest !== true)) throw new Error(`сохранение ${save.id} нечестное`);
  fs.mkdirSync(dir, { recursive: true });
  await run("tar", ["-xzf", tar, "-C", dir]);
  return { worlds: WORLDS.filter((w) => fs.existsSync(path.join(dir, w))).map((w) => [path.join(dir, w), w]), memory: path.join(dir, "memory.json") };
}
