// Один сервер Paper для стенда: свой каталог, порт, сид и консоль.
// Всё, что стенд знает о прогоне, берётся отсюда (события сервера), а не из слов бота.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

const HEAVY = ["paper.jar", "libraries", "versions", "cache"];
const COPY = ["bukkit.yml", "spigot.yml", "commands.yml", "eula.txt", "config"];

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
  constructor({ template, dir, port, seed, heapMb = 1800, view = 5, sim = 4, player = "OpusBot", java = process.env.MC_JAVA || "java", difficulty = "normal", hardcore = false }) {
    super();
    Object.assign(this, { template, dir, port, seed, heapMb, view, sim, player, java, difficulty, hardcore });
    this.lines = [];
    this.waiters = [];
    this.closed = false;
  }

  prepare({ worlds = null } = {}) {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of HEAVY) {
      const dst = path.join(this.dir, f);
      if (!fs.existsSync(dst)) fs.symlinkSync(path.join(this.template, f), dst);
    }
    for (const f of COPY) fs.cpSync(path.join(this.template, f), path.join(this.dir, f), { recursive: true });
    fs.mkdirSync(path.join(this.dir, "plugins"), { recursive: true });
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
      "sync-chunk-writes": "false",
      "online-mode": "false",
      motd: "maincraft live stand",
    };
    const src = fs.readFileSync(path.join(this.template, "server.properties"), "utf8").split("\n");
    const out = src.map((l) => {
      const k = l.split("=")[0];
      if (!(k in set)) return l;
      const v = set[k];
      delete set[k];
      return `${k}=${v}`;
    });
    for (const [k, v] of Object.entries(set)) out.push(`${k}=${v}`);
    fs.writeFileSync(path.join(this.dir, "server.properties"), out.join("\n"));
    // Бот на стенде — обычный игрок без прав оператора: честность проверяется самим сервером.
    fs.writeFileSync(path.join(this.dir, "ops.json"), "[]");
    if (worlds) {
      for (const [from, to] of worlds) {
        fs.cpSync(from, path.join(this.dir, to), { recursive: true });
        fs.rmSync(path.join(this.dir, to, "session.lock"), { force: true });
      }
    }
  }

  start({ timeoutMs = 180000 } = {}) {
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS; // прокси и сертификаты контейнера серверу не нужны
    this.logStream = fs.createWriteStream(path.join(this.dir, "console.log"), { flags: "a" });
    this.proc = spawn(
      this.java,
      [`-Xms${Math.min(1000, this.heapMb)}M`, `-Xmx${this.heapMb}M`, "-XX:+UseG1GC", "-XX:MaxGCPauseMillis=100", "-Dpaper.playerconnection.keepalive=300", "-Dterminal.jline=false", "-Dterminal.ansi=false", "-jar", "paper.jar", "--nogui"],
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
      if (!this.freezing) this.emit("exit", code);
      this.emit("down", code);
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
    if (!this.closed) this.proc.stdin.write(`${line}\n`);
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
    if (inventory) out.gamemode = parseInt(await this.data("playerGameType"), 10);
    if (inventory) out.items = parseSnbtItems((await this.data("Inventory")) || "");
    return out;
  }

  // Остановить с записью мира, не сообщая о конце прогона. Возвращает каталог сервера.
  async freeze() {
    this.freezing = true;
    const gone = new Promise((r) => this.once("down", r));
    this.cmd("stop");
    await gone;
    this.freezing = false;
    return this.dir;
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
