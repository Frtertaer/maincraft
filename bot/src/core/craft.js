/**
 * Window clicks with the server as the only judge. mineflayer predicts every click and loses items when a slot update
 * of the server lands between two predictions (seen on 1.21.1: four planks became a button), and waits long for each.
 * A click with an unknown state id is executed as usual and always answered with the whole window, so a series of clicks
 * can be sent at once: after the last answer the client has the exact contents.
 * Versions before 1.17.1 confirm every click themselves, there the library version is used.
 */
import prismarineItem from "prismarine-item";

export class Clicks {
  constructor(c, win) {
    this.c = c;
    this.win = win;
    this.sent = 0;
    this.seen = 0;
    this.none = prismarineItem(c.bot.registry).toNotch(null);
    this.on = () => { this.seen++; };
    c.bot.on(`setWindowItems:${win.id}`, this.on);
  }
  click(slot, button = 0, mode = 0) {
    this.c.bot._client.write("window_click", { windowId: this.win.id, stateId: -1, slot, mouseButton: button, mode, changedSlots: [], cursorItem: this.none });
    this.sent++;
  }
  left(slot) { this.click(slot, 0, 0); }
  right(slot) { this.click(slot, 1, 0); }
  shift(slot) { this.click(slot, 0, 1); }
  /** Wait for the answers to everything sent so far. */
  async settle() {
    if (this.seen >= this.sent) this.click(-999, 2, 5); // the end of a drag that never began: changes nothing
    for (let t = 0; t < 60 && this.seen < this.sent; t++) await this.c.tick();
    if (this.seen < this.sent) throw new Error("window does not answer");
  }
  end() { this.c.bot.removeListener(`setWindowItems:${this.win.id}`, this.on); }
}

/**
 * What is really in the bag: now and then the server is asked for all of it. Whatever was picked up between two guesses of the
 * library lies in the bag unseen, tables as well as rods. Says in the journal what had been missing.
 */
export function pulse(c) {
  const { bot } = c;
  if (c.calls || bot.currentWindow || bot.inventory.selectedItem || !bot.supportFeature("stateIdUsed")) return;
  const count = () => { const m = {}; for (const i of bot.inventory.items()) m[i.name] = (m[i.name] ?? 0) + i.count; return m; };
  const was = count();
  bot.once("setWindowItems:0", () => {
    const now = count(), diff = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((n) => (was[n] ?? 0) !== (now[n] ?? 0));
    if (diff.length) c.journal.log("bag", { fixed: diff.map((n) => `${n} ${was[n] ?? 0}>${now[n] ?? 0}`).join(", ") });
  });
  bot._client.write("window_click", { windowId: 0, stateId: -1, slot: -999, mouseButton: 2, mode: 5, changedSlots: [], cursorItem: prismarineItem(bot.registry).toNotch(null) });
}

/** Open a block with a window; null when nothing opens. */
export async function openWindow(c, pos) {
  let win = null;
  const got = (w) => { win = w; };
  c.bot.once("windowOpen", got);
  try {
    for (let k = 0; k < 3 && !win; k++) {
      await c.act.useOn(pos);
      for (let t = 0; t < 15 && !win; t++) await c.tick();
    }
  } finally { c.bot.removeListener("windowOpen", got); }
  return win;
}

export async function craftOnServer(c, recipe, times, tablePos) {
  const { bot } = c;
  if (!bot.supportFeature("stateIdUsed")) return bot.craft(recipe, times, tablePos ? bot.blockAt(tablePos) : null);
  const win = tablePos ? await openWindow(c, tablePos) : bot.inventory;
  if (!win) throw new Error("table did not open");
  const w = tablePos ? 3 : 2;
  const grid = [];
  if (recipe.inShape) recipe.inShape.forEach((row, y) => row.forEach((it, x) => { if (it.id !== -1) grid.push({ slot: 1 + x + w * y, id: it.id }); }));
  const used = new Set(grid.map((g) => g.slot));
  for (const it of recipe.ingredients ?? []) {
    let s = 1;
    while (used.has(s)) s++;
    used.add(s);
    grid.push({ slot: s, id: it.id });
  }
  const from = win.inventoryStart, to = win.inventoryEnd;
  const count = () => { let n = 0; for (let s = from; s < to; s++) if (win.slots[s]?.type === recipe.result.id) n += win.slots[s].count; return n; };
  const k = new Clicks(c, win);
  try {
    await k.settle();
    const before = count();
    const stock = win.slots.map((s) => (s ? { id: s.type, n: s.count } : null));
    for (const id of new Set(grid.map((g) => g.id))) {
      const cells = grid.filter((g) => g.id === id);
      let need = cells.length * times, i = 0;
      while (need > 0) {
        let src = -1;
        for (let s = from; s < to; s++) if (stock[s]?.id === id && stock[s].n > 0 && (src < 0 || stock[s].n > stock[src].n)) src = s;
        if (src < 0) throw new Error(`missing ingredient ${bot.registry.items[id]?.name} x${need}, has ${bot.inventory.items().filter((i) => i.type === id).map((i) => `${i.count}@${i.slot}`).join(" ")}, window ${win.slots.map((q, n) => (q?.type === id ? `${q.count}@${n}` : "")).filter(Boolean).join(" ")}, cursor ${win.selectedItem?.name}`);
        const take = Math.min(need, stock[src].n);
        k.left(src);
        for (let j = 0; j < take; j++, i++) k.right(cells[i % cells.length].slot);
        need -= take;
        stock[src].n -= take;
        if (stock[src].n > 0) k.left(src);
      }
    }
    await k.settle();
    for (let t = 0; t < 10 && win.slots[0]?.type !== recipe.result.id; t++) await c.tick();
    if (win.slots[0]?.type !== recipe.result.id) throw new Error(`grid shows ${win.slots[0]?.name ?? "nothing"}`);
    k.shift(0);
    await k.settle();
    return count() > before;
  } finally {
    await tidyGrid(c, win, k, w * w, from, to);
    k.end();
    if (tablePos) bot.closeWindow(win);
  }
}

/** Nothing may stay in the grid or on the cursor. */
async function tidyGrid(c, win, k, cells, from, to) {
  if (c.dead || c.gone) return;
  let dirty = false;
  if (win.selectedItem) { const e = win.firstEmptySlotRange(from, to); if (e != null) { k.left(e); dirty = true; } }
  for (let s = 1; s <= cells; s++) if (win.slots[s]) { k.shift(s); dirty = true; }
  if (dirty) await k.settle();
}
