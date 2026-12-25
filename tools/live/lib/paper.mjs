// Один сервер Paper для стенда: свой каталог, порт, сид и консоль.
// Всё, что стенд знает о прогоне, берётся отсюда (события сервера), а не из слов бота.
import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isReadOnly } from "./honesty.mjs";
import { PRESET } from "./rules.mjs";

const HEAVY = ["paper.jar", "libraries", "versions", "cache"];

export function parseSnbtItems(text) {
  // [{count: 3, Slot: 0b, id: "minecraft:dirt"}, ...] — порядок ключей не важен
  const out = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const body = text.slice(start, i + 1);
        const id = /(?:^|[{,]\s*)id: "minecraft:([a-z0-9_]+)"/.exec(body)?.[1];
        const count = Number(/(?:^|[{,]\s*)count: (\d+)/.exec(body)?.[1] || 1);
        const slot = Number(/(?:^|[{,]\s*)Slot: (-?\d+)b/.exec(body)?.[1] ?? NaN);
        if (id) out.push({ id, count, slot });
        start = -1;
      }
    }
  }
  return out;
}

export class Paper extends EventEmitter {
  constructor({ template, dir, port, seed, heapMb = 2600, view = 10, sim = 10, player = "OpusBot", java = process.env.MC_JAVA || "java", difficulty = "normal", hardcore = false, rate = 20 }) {
    super();
    Object.assign(this, { template, dir, port, seed, heapMb, view, sim, player, java, difficulty, hardcore, rate });
    this.lines = [];
    this.waiters = [];
    this.closed = false;
    this.meddling = []; // всё, что стенд написал в консоль сверх чтения и записи мира: делает прогон нечестным
  }

  prepare({ worlds = null } = {}) {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of HEAVY) {
      const dst = path.join(this.dir, f);
      if (!fs.existsSync(dst)) fs.symlinkSync(path.join(this.template, f), dst);
    }
    // настройки шаблона не берём: Paper создаёт файлы со своими значениями по умолчанию, поверх только правки к обычной игре
    fs.writeFileSync(path.join(this.dir, "eula.txt"), "eula=true\n");
    for (const [f, text] of Object.entries(PRESET)) fs.writeFileSync(path.join(this.dir, f), text);
    const set = {
      "server-ip": "127.0.0.1",
      "server-port": this.port,
      "query.port": this.port,
      "level-name": "world",
      "level-seed": this.seed ?? "",
      "view-distance": this.view,
      "simulation-distance": this.sim,
      difficulty: this.difficulty,
      hardcore: String(!!this.hardcore),
      "online-mode": "false",
      "enforce-secure-profile": "false",
      "max-tick-time": "-1", // сторож Paper не убивает сервер на медленной машине
      motd: "maincraft live stand",
    };
    fs.writeFileSync(path.join(this.dir, "server.properties"), Object.entries(set).map(([k, v]) => `${k}=${v}\n`).join(""));
    // Бот на стенде — обычный игрок без прав оператора: честность проверяется самим сервером.
    fs.writeFileSync(path.join(this.dir, "ops.json"), "[]");
    if (worlds) {
      for (const [from, to] of worlds) {
        fs.cpSync(from, path.join(this.dir, to), { recursive: true });
        fs.rmSync(path.join(this.dir, to, "session.lock"), { force: true });
      }
    }
  }

  /** На обычной скорости — нетронутый Paper. Ускоренный считает копание по часам на стене, поэтому для отладки у него подменён один класс (bot/bench/fast-paper.py). */
  jar() {
    if (!(this.rate > 20)) return ["-jar", "paper.jar"];
    const base = path.join(os.tmpdir(), "maincraft-fast");
    const fast = path.join(base, `fast-${this.rate}`);
    fs.mkdirSync(base, { recursive: true });
    for (const f of ["versions", "libraries"]) if (!fs.existsSync(path.join(base, f))) fs.symlinkSync(path.join(this.template, f), path.join(base, f));
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    if (!fs.existsSync(fast)) execFileSync("python3", ["-I", path.join(root, "bot/bench/fast-paper.py"), base, String(this.rate)]);
    const jars = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jars(path.join(dir, e.name)) : e.name.endsWith(".jar") ? [path.join(dir, e.name)] : []));
    const main = jars(fs.realpathSync(path.join(base, "versions")));
    return ["-cp", [fast, main[0], ...jars(fs.realpathSync(path.join(base, "libraries")))].join(":"), "org.bukkit.craftbukkit.Main"];
  }

  start({ timeoutMs = 180000 } = {}) {
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS; // прокси и сертификаты контейнера серверу не нужны
    this.logStream = fs.createWriteStream(path.join(this.dir, "console.log"), { flags: "a" });
    this.proc = spawn(
      this.java,
      [`-Xms${Math.min(1000, this.heapMb)}M`, `-Xmx${this.heapMb}M`, "-XX:+UseG1GC", "-XX:MaxGCPauseMillis=100", "-Dpaper.playerconnection.keepalive=300", "-Dterminal.jline=false", "-Dterminal.ansi=false", ...this.jar(), "--nogui"],
      { cwd: this.dir, env, stdio: ["pipe", "pipe", "pipe"] }
    );
    let buf = "";
    const feed = (d) => {
      this.logStream.write(d);
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        this._line(buf.slice(0, i).replace(/\r$/, ""));
        buf = buf.slice(i + 1);
      }
    };
    this.proc.stdout.on("data", feed);
    this.proc.stderr.on("data", feed);
    this.closed = false;
    this.proc.on("exit", (code) => {
      this.closed = true;
      this.emit("exit", code);
    });
    return this.waitFor(/Done \([\d.]+s\)!/, timeoutMs);
  }

  _line(colored) {
    const raw = colored.replace(/\u001b\[[0-9;]*m/g, ""); // консоль Paper раскрашивает ответы `data get`
    const m = /^\[(\d\d:\d\d:\d\d) (\w+)\]: (.*)$/.exec(raw);
    const text = m ? m[3] : raw;
    this.waiters = this.waiters.filter((w) => {
      const hit = w.re.exec(text);
      if (!hit) return true;
      w.done(hit);
      return false;
    });
    const p = this.player;
    if (text.startsWith(`${p} has the following entity data: `)) return;
    if (/^No entity was found$/.test(text)) return;
    const adv = new RegExp(`^${p} has (?:made the advancement|reached the goal|completed the challenge) \\[(.+)\\]$`).exec(text);
    if (adv) return void this.emit("advancement", adv[1]);
    if (new RegExp(`^${p} joined the game`).test(text)) return void this.emit("joined");
    if (new RegExp(`^${p} left the game`).test(text)) return void this.emit("left");
    if (new RegExp(`^${p} lost connection: (.*)`).test(text)) return void this.emit("lost", text);
    if (/Can't keep up!/.test(text)) return void this.emit("lag", text);
    // Сообщение о смерти — единственная оставшаяся строка вида «OpusBot was slain by Zombie».
    if (text.startsWith(`${p} `) && !/issued server command|moved (?:too quickly|wrongly)|\[.*logged in|has the following|\(vehicle/.test(text)) return void this.emit("death", text);
    if (/ERROR|Exception/.test(raw)) this.emit("error-line", raw);
  }

  cmd(line) {
    if (!isReadOnly(line)) this.meddling.push(line.slice(0, 160));
    if (!this.closed) this.proc.stdin.write(`${line}\n`);
  }

  /** Отладочное ускорение. Только быстрее обычного: медленный сервер дал бы боту лишнее время. */
  hurry() {
    if (this.rate > 20 && !this.closed) this.proc.stdin.write(`tick rate ${this.rate}\n`);
  }

  waitFor(re, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const w = {
        re,
        done: (hit) => {
          clearTimeout(t);
          resolve(hit);
        },
      };
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new Error(`console: no ${re} in ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  async ask(line, re, timeoutMs = 10000) {
    const p = this.waitFor(re, timeoutMs);
    this.cmd(line);
    return p;
  }

  // Запросы идут строго по одному: ответы `data get` не подписаны полем.
  async data(field, timeoutMs = 4000) {
    this._q = (this._q || Promise.resolve()).then(async () => {
      try {
        const hit = await this.ask(`data get entity ${this.player} ${field}`, new RegExp(`^(?:${this.player} has the following entity data: (.*)|No entity was found|Found no elements matching.*)$`), timeoutMs);
        return hit[1] ?? null;
      } catch {
        return null;
      }
    });
    return this._q;
  }

  async truth({ inventory = false } = {}) {
    const pos = await this.data("Pos");
    if (!pos) return null;
    const xyz = pos.match(/-?[\d.]+(?:E-?\d+)?/g).map(Number);
    const out = {
      pos: xyz.map((v) => Math.round(v * 10) / 10),
      dim: (await this.data("Dimension"))?.replace(/"|minecraft:/g, "") ?? null,
      hp: parseFloat(await this.data("Health")),
      food: parseInt(await this.data("foodLevel"), 10),
    };
    if (inventory) out.gametime = Number((await this.ask("time query gametime", /^The time is (\d+)$/, 4000).catch(() => null))?.[1] ?? NaN);
    if (inventory) out.gamemode = parseInt(await this.data("playerGameType"), 10);
    if (inventory) out.items = parseSnbtItems((await this.data("Inventory")) || "");
    return out;
  }

  async stop() {
    if (this.closed) return;
    const gone = new Promise((r) => this.once("exit", r));
    this.cmd("stop");
    const t = setTimeout(() => this.proc.kill("SIGKILL"), 40000);
    await gone;
    clearTimeout(t);
    this.logStream.end();
  }
}
