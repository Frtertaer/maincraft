/**
 * Бой, в котором случается то, чего в симуляторе не бывает: сервер вернул блок, кого-то телепортировало, инвентарь
 * опустел, тики пропущены, участник вышел за снимок мира. Выиграть такой бой никто не обещает, но оба движка тактики
 * обязаны решать в нём одинаково.
 */
import { Rng } from "../../core/src/rng.js";
import { PARAM_SPACE, clampParams } from "../src/controller.js";
import { Episode } from "../src/sim.js";
import { AIR, BEDROCK, DEEPSLATE, WOOL } from "../src/voxel.js";

/** По одной на бой, в последнем — всё сразу. plain — голая равнина: ни скалы для тоннеля, ни крыши. */
export const TROUBLES = ["none", "blocks", "teleport", "items", "lag", "plain", "senses", "outside", "all"];

const BLOCKS = ["wool", "cobbled_deepslate", "deepslate_bricks"];
const SUPPLIES = ["arrow", "snowball", ...BLOCKS, "golden_apple", "golden_carrot", "steak", "potion_healing_2"];
const POSES = ["standing", "emerging", "digging", "roaring", "sniffing"];
const MAX_TICKS = 3000;

const randomParams = (rng) => clampParams(Object.fromEntries(Object.entries(PARAM_SPACE).map(([name, [low, high]]) => [name, rng.range(low, high)])));

export class TroubledFight {
  constructor(i) {
    const seed = `неприятности ${i}`;
    const rng = new Rng(seed);
    this.rng = rng;
    this.trouble = TROUBLES[i % TROUBLES.length];
    this.params = rng.chance(0.5) ? {} : randomParams(rng);
    this.ep = new Episode({ seed, tier: rng.pick(["T0", "T1", "T2"]), difficulty: rng.pick(["easy", "normal", "hard"]), maxTicks: MAX_TICKS, wardenTriggered: rng.chance(0.8) });
    /** Симулятор без кирки копать не умеет, поэтому её нет только в наблюдении. */
    this.loadout = rng.chance(0.2) ? { ...this.ep.loadout, pickaxe: null } : this.ep.loadout;
    this.skippedTicks = 0;
    this.missing = this.trouble === "plain" && rng.chance(0.5) ? BLOCKS : [];
    /** Где бота и Вардена видно, если не там, где они есть. */
    this.seenAt = { me: null, warden: null };
    /** Что бот поставил и сломал: клетка и прежний блок. */
    this.edits = [];
    if (this.trouble === "plain") this.level();
  }

  has(trouble) {
    return this.trouble === trouble || this.trouble === "all";
  }

  get over() {
    return this.ep.outcome !== null;
  }

  observe() {
    const { me, warden, ...rest } = this.ep.observe();
    const seen = {
      ...rest,
      tick: this.ep.tick + this.skippedTicks,
      loadout: this.loadout,
      me: { ...me, ...this.seenAt.me, inv: { ...me.inv, ...Object.fromEntries(this.missing.map((item) => [item, 0])) } },
      warden: { ...warden, ...this.seenAt.warden },
    };
    if (this.has("senses")) this.confuse(seen);
    return seen;
  }

  step(action) {
    const { ep, rng, edits } = this;
    for (const cell of [action.place, action.dig]) if (cell) edits.push([cell.x, cell.y, cell.z, ep.world.get(cell.x, cell.y, cell.z)]);
    ep.step(action);
    if (this.has("blocks") && rng.chance(0.05)) this.changeBlock();
    if (this.has("teleport") && rng.chance(0.004)) Object.assign(rng.pick([ep.body, ep.warden.body]), this.standingPlace());
    if (this.has("outside")) for (const who of ["me", "warden"]) if (rng.chance(0.01)) this.seenAt[who] = rng.chance(0.5) ? this.anywhere() : null;
    if (this.has("items") && rng.chance(0.01)) this.missing = rng.chance(0.4) ? [] : SUPPLIES.filter(() => rng.chance(0.4));
    if (this.has("lag") && rng.chance(0.01)) this.skippedTicks += rng.int(1, 200);
  }

  /** Сервер вернул блок назад, либо рядом с ботом возник новый. */
  changeBlock() {
    const { ep, rng, edits } = this;
    if (edits.length && rng.chance(0.6)) return ep.world.set(...edits.pop());
    const [x, y, z] = [ep.body.x, ep.body.y, ep.body.z].map(Math.floor);
    return ep.world.set(x + rng.int(-2, 2), y + rng.int(-1, 3), z + rng.int(-2, 2), rng.pick([AIR, DEEPSLATE, WOOL, BEDROCK]));
  }

  /** Поза, гнев, щелчки и здоровье — не те, что должны быть. */
  confuse({ tick, me, warden }) {
    const { rng } = this;
    if (rng.chance(0.02)) warden.pose = rng.pick(POSES);
    if (rng.chance(0.02)) warden.anger = rng.int(0, 150);
    if (rng.chance(0.02)) warden.chargeTick = tick - rng.int(0, 60);
    if (rng.chance(0.02)) warden.heardTick = tick - rng.int(0, 5);
    if (rng.chance(0.005)) warden.alive = false;
    if (rng.chance(0.01)) me.health = rng.range(0.5, 20);
    if (rng.chance(0.01)) me.food = rng.int(0, 20);
    if (rng.chance(0.01)) me.onGround = !me.onGround;
  }

  /** Срыть всё, что выше ног бота, и засыпать всё, что ниже. */
  level() {
    const { world, body } = this.ep;
    for (let y = 1; y < world.sy; y++) for (let z = 0; z < world.sz; z++) for (let x = 0; x < world.sx; x++) world.set(x, y, z, y < Math.floor(body.y) ? DEEPSLATE : AIR);
  }

  standingPlace() {
    const { ep, rng } = this;
    const { world } = ep;
    for (let attempt = 0; attempt < 200; attempt++) {
      const [x, y, z] = [rng.int(1, world.sx - 2), rng.int(1, world.sy - 3), rng.int(1, world.sz - 2)];
      if (!world.solid(x, y, z) && !world.solid(x, y + 1, z) && world.solid(x, y - 1, z)) return { x: x + 0.5, y, z: z + 0.5 };
    }
    return { x: ep.body.x, y: ep.body.y, z: ep.body.z };
  }

  /** Точка в снимке, рядом с ним или на другом краю света. */
  anywhere() {
    const { ep, rng } = this;
    const beyond = rng.pick([12, 12, 300, 30000, 2.9e7]);
    const [x, y, z] = [ep.world.sx, ep.world.sy, ep.world.sz].map((size) => rng.range(-beyond, size + beyond));
    return { x, y, z };
  }
}
