/** Перед боем: сделать из того, что в сумке, меч и кирки. Назад из Края дороги нет, так что в дело идёт всё. */
import { furnaces } from "../stages/stone.js";
import { fuelFor } from "../stages/fuel.js";
import { ensurePick } from "../end/kit.js";

const GOOD = /^(iron|diamond|netherite)_sword$/;
const RAW = ["raw_iron", "iron_ore", "deepslate_iron_ore"];

export async function arm(c) {
  const uses = (re) => c.inv.items.filter((i) => re.test(i.name)).reduce((s, i) => s + Math.max(0, c.inv.usesLeft(i) - 1), 0);
  const step = async (name, fn) => {
    try {
      const ok = await fn();
      c.journal.log("dragon.arm", { what: name, ok: ok !== false, why: ok === false ? c.act.why : undefined });
      return ok !== false;
    } catch (e) {
      if (e?.name === "Dead" || c.dead) throw e;
      c.journal.log("dragon.arm", { what: name, ok: false, why: String(e?.reason ?? e?.message ?? e) });
      return false;
    }
  };
  // щит гасит и укус дракона, и его толчок: на столбе это разница между царапиной и падением
  const shield = () => { const s = c.bot.inventory.slots[45]; return (s?.name === "shield" ? c.inv.usesLeft(s) : 0) + uses(/^shield$/); };
  const ingots = () => c.inv.count("iron_ingot");
  const total = ingots() + c.inv.count(RAW);
  const plan = [];
  if (shield() < 40 && total >= 1) plan.push(["shield", 1]);
  if (uses(GOOD) < 60 && total - plan.length >= 2) plan.push(["iron_sword", 2]);
  if (shield() < 200 && !plan.some((p) => p[0] === "shield") && total - plan.reduce((s, p) => s + p[1], 0) >= 1) plan.push(["shield", 1]);
  const want = plan.reduce((s, p) => s + p[1], 0);
  const raw = c.inv.find(RAW);
  if (want > ingots() && raw) {
    await step("smelt", async () => {
      const n = Math.min(raw.count, want - ingots());
      const fuel = await fuelFor(c, n, { keep: 0 });
      await furnaces(c, 1);
      return c.act.smelt(raw.name, "iron_ingot", n, { fuel });
    });
  }
  for (const [name] of plan) await step(name, () => c.act.make(name, c.inv.count(name) + 1));
  if (uses(GOOD) < 60) {
    // каменный тоже годится: сорок ударов на дракона и десяток на кристаллы
    for (let k = 0; k < 2 && uses(GOOD) < 60 && uses(/_sword$/) < 110; k++) if (!(await step("stone_sword", () => c.act.make("stone_sword", c.inv.count("stone_sword") + 1)))) break;
  }
  // на башню уходит сотня ударов киркой, а башен десять; потом булыжник уйдёт в столбы и кирку сделать будет не из чего
  if (!c.inv.has("bow")) for (let k = 0; k < 7 && uses(/_pickaxe$/) < 850; k++) if (!(await step("pickaxe", () => ensurePick(c, uses(/_pickaxe$/) + 100)))) break;
}
