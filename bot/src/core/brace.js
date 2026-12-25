/**
 * Stand your ground: keep the feet over the middle of a cell while the eyes and hands are busy elsewhere. In running
 * water a bot that stops walking is carried away before its next click. The keys are chosen from the current yaw, the
 * way a player holds A or D while looking at something else.
 *
 *   const b = new Brace(c);
 *   await b.to(cell)     walk to a neighbour cell (true / false) and keep standing there
 *   b.free()             let go; always before c.nav.go
 */
import { F } from "./cells.js";

export class Brace {
  constructor(ctx) {
    this.ctx = ctx;
    this.cell = null;
    this.step = () => this.push();
  }

  free() {
    if (!this.cell) return;
    this.cell = null;
    this.ctx.bot.removeListener("physicsTick", this.step);
    this.ctx.nav.halt();
  }

  async to(cell, { ticks = 160 } = {}) {
    if (!this.cell) this.ctx.bot.on("physicsTick", this.step);
    this.cell = cell;
    for (let t = 0; t < ticks; t++) {
      if (this.there()) return true;
      await this.ctx.tick();
    }
    return this.there();
  }

  there() {
    const p = this.ctx.bot.entity.position;
    return Math.abs(p.x - this.cell.x - 0.5) < 0.26 && Math.abs(p.z - this.cell.z - 0.5) < 0.26;
  }

  push() {
    const { bot, cells: C } = this.ctx;
    const e = bot.entity;
    if (!e || !this.cell) return;
    const p = e.position;
    const cx = Math.floor(p.x), cz = Math.floor(p.z), y = Math.floor(p.y + 0.01);
    let dx = this.cell.x + 0.5 - p.x, dz = this.cell.z + 0.5 - p.z;
    const nx = Math.sign(this.cell.x - cx), nz = Math.sign(this.cell.z - cz);
    // through a gap one block wide: first in line with it, then forward, or the corner and the current hold the body
    const crossX = nx && (!nz || (C.refresh().at(cx + nx, y, cz) & F.PASS && C.at(cx + nx, y + 1, cz) & F.PASS));
    if (crossX) { dz = (nz ? cz + 0.5 : this.cell.z + 0.5) - p.z; if (Math.abs(dz) > 0.19) dx = 0; } else if (nz) { dx = (nx ? cx + 0.5 : this.cell.x + 0.5) - p.x; if (Math.abs(dx) > 0.19) dz = 0; }
    const wet = e.isInWater;
    const dead = wet ? 0.06 : 0.16;
    const s = Math.sin(e.yaw), k = Math.cos(e.yaw);
    const f = -dx * s - dz * k, r = dx * k - dz * s;
    bot.setControlState("forward", f > dead);
    bot.setControlState("back", f < -dead);
    bot.setControlState("right", r > dead);
    bot.setControlState("left", r < -dead);
    bot.setControlState("sprint", false);
    bot.setControlState("jump", false);
    bot.setControlState("sneak", !wet);
  }
}
