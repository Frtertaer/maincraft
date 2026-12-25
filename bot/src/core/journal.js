/** Event journal: one JSON line per event, plus listeners (the outlet and the survival layer read the same stream). */
import { mkdirSync, createWriteStream } from "node:fs";
import { dirname } from "node:path";

export class Journal {
  constructor({ file = null, echo = true, meta = {} } = {}) {
    this.listeners = new Set();
    this.echo = echo;
    this.meta = meta;
    this.tick = () => 0;
    if (file) {
      mkdirSync(dirname(file), { recursive: true });
      this.out = createWriteStream(file, { flags: "a" });
    }
  }

  /** type: "stage.start", "stage.done", "stage.fail", "alarm", "death", "note", ... */
  log(type, data = {}) {
    const ev = { tick: this.tick(), type, ...data };
    this.out?.write(JSON.stringify({ ...this.meta, ...ev }) + "\n");
    if (this.echo && type !== "status") console.log(`[${String(ev.tick).padStart(7)}] ${type} ${brief(data)}`);
    for (const fn of this.listeners) {
      try { fn(ev); } catch { /* a listener never breaks the run */ }
    }
    return ev;
  }

  note(text) { this.log("note", { text }); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}

const brief = (d) => d.text ?? Object.entries(d).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" ");
