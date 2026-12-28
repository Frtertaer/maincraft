// Поиск пути по вокселям: ходьба, подъём, спуск, копание, мост, столб, плавание, прыжок через щель.
// Цена шага — игровые тики. Если цель дальше загруженных чанков, возвращается лучший путь к краю известного.
import { F, Grid, Tools, buildCount, hangs } from "./blocks.js";

export const M = { START: 0, WALK: 1, UP: 2, DROP: 3, DIAG: 4, PILLAR: 5, DOWN: 6, SWIM: 7, SWIM_UP: 8, SWIM_DOWN: 9, BRIDGE: 10, JUMP: 11, STEP_PLACE: 12 };
export const MNAME = Object.fromEntries(Object.entries(M).map(([k, v]) => [v, k.toLowerCase()]));

const RUN = 3.6; // тиков на блок спринтом
const SWIM_COST = 9.5;
const PLACE = 11;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
const DIAGS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

// ---- цели ----
const oct = (dx, dz) => {
  dx = Math.abs(dx);
  dz = Math.abs(dz);
  return (dx > dz ? dx + 0.4142 * dz : dz + 0.4142 * dx) * RUN;
};
export const goalXZ = (x, z, r = 1) => ({ x, z, done: (a, b, c) => Math.hypot(a - x, c - z) <= r, h: (a, b, c) => oct(a - x, c - z) });
export const goalNear = (x, y, z, r = 1) => ({
  x, y, z,
  done: (a, b, c) => Math.hypot(a - x, b - y, c - z) <= r,
  h: (a, b, c) => oct(a - x, c - z) + (b < y ? (y - b) * 5 : (b - y) * 2.5),
});
export const goalBlock = (x, y, z) => goalNear(x, y, z, 0);
export const goalAway = (points, dist) => ({
  done: (a, b, c) => points.every((p) => Math.hypot(a - p.x, c - p.z) >= dist),
  h: (a, b, c) => Math.max(0, ...points.map((p) => (dist - Math.hypot(a - p.x, c - p.z)) * RUN)),
});

class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const { k, v } = this;
    const top = v[0];
    const key = k.pop();
    const val = v.pop();
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c += 1;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }
}

const breathe = () => new Promise((r) => setImmediate(r));

/**
 * @param opts.canDig, opts.canPlace, opts.maxDrop (3 — без урона), opts.maxNodes, opts.maxMs
 * @param opts.avoid [{x,y,z,r,cost}] — мобы и места, где уже застревали
 * @param opts.weight вес эвристики (1.0 — точно, 1.5 — быстро)
 * @param opts.cave цена вскрыть стенку пещеры, opts.openAir цена клетки чужого воздуха, opts.wet цена копать у воды
 * @param opts.keep (x,y,z) => bool — клетки, которые нельзя копать (стенки будущего портала)
 * @param opts.swim цена клетки вплавь, opts.dive добавка, когда голова под водой
 * @param opts.guard () => string|null — пока ищем путь, игра идёт: угроза прерывает поиск
 * @param opts.spend сколько блоков уходит на клетку моста (с бортами больше одного)
 * @param opts.diag, opts.jump false — без шагов наискосок и без прыжков через щель (туннель со стенами)
 * @param opts.waterCell надбавка за каждую клетку воды на пути
 * @param opts.extra (x,y,z,grid) => цена клетки по правилам этапа (Нижний мир: лава внизу, пол крепости)
 * @param opts.own (x,y,z) => bool — клетка своего туннеля: за неё cave и openAir не берутся
 * @returns {{ok, partial, path:[{x,y,z,t}], cost, nodes, ms, reason}}
 */
export async function findPath(bot, start, goal, opts = {}) {
  const t0 = performance.now();
  const g = new Grid(bot);
  const tools = opts.tools || new Tools(bot);
  tools.refresh();
  const canDig = opts.canDig !== false;
  const blocks = opts.canPlace === false ? 0 : buildCount(bot);
  const maxDrop = opts.maxDrop ?? 3;
  const maxNodes = opts.maxNodes ?? 60000;
  const maxMs = opts.maxMs ?? 2500;
  const weight = opts.weight ?? 1.25;
  const avoid = opts.avoid || [];
  const minY = opts.minY ?? -1e9;
  const maxY = opts.maxY ?? 1e9;
  const digK = opts.digCost ?? 1; // дороже копать — больше ходить
  const cave = opts.cave ?? 0;
  const openAir = opts.openAir ?? 0;
  const SWIM = opts.swim ?? SWIM_COST;
  // a block that takes longer than the breath is never through: up for air, and the next try starts from nothing. Sixteen times in a row, or once too often
  const breath = opts.breath ?? 60;
  const under = opts.dive ?? 25; // голова под водой: воздух кончается, утопленники рядом; плывём по поверхности
  // кто уже в воде, тому копать у воды не страшно: иначе из подводной ямы не выйти
  const wetDig = g.f(start.x, start.y, start.z) & F.WATER ? 40 : opts.wet ?? 40;
  const own = opts.own || (() => false);
  const keep = opts.keep || null;
  const extra = opts.extra || null;
  const spend = opts.spend ?? 1;
  const wade = opts.waterCell ?? 0; // надбавка за клетку воды: в туннеле вода значит затопленную пещеру
  const nether = /nether/.test(String(bot.game?.dimension || ""));

  // узлы
  const X = [], Y = [], Z = [], G = [], H = [], P = [], T = [], B = [], C = [];
  const at = new Map();
  const ox = start.x - 1024;
  const oz = start.z - 1024;
  const key = (x, y, z) => ((x - ox) * 2048 + (z - oz)) * 1024 + (y + 128);
  const open = new Heap();

  const digMemo = new Map();
  // Цена освободить клетку. Infinity — нельзя или опасно.
  const clear = (x, y, z) => {
    const f = g.f(x, y, z);
    if (f & (F.PASS | F.LOW) && !(f & F.LAVA)) return (f & F.WATER ? 1 : 0) + (openAir && !own(x, y, z) ? openAir : 0);
    if (f & (F.VOID | F.LAVA | F.HURT)) return Infinity;
    if (!canDig || !(f & F.DIG) || keep?.(x, y, z)) return Infinity;
    const k = key(x, y, z);
    let c = digMemo.get(k);
    if (c !== undefined) return c;
    const a = g.f(x, y + 1, z);
    const sides = g.f(x + 1, y, z) | g.f(x - 1, y, z) | g.f(x, y, z + 1) | g.f(x, y, z - 1);
    const u = g.f(x, y - 1, z);
    if ((a | sides) & F.LAVA) c = Infinity;
    else if (u & F.FALL && !(u & F.STAND)) c = Infinity; // на блоке висит сталактит: упадёт вместе с тем, кто копает
    else {
      const b = tools.best(g.state(x, y, z));
      c = (b.ticks + 5) * digK;
      if (b.ticks > 160) c = Infinity;
      if (f & F.INFEST) c += 150;
      if ((a | sides) & F.WATER) c += wetDig;
      if (cave) for (const [ax, ay, az] of AROUND) if (g.f(x + ax, y + ay, z + az) & F.PASS && !own(x + ax, y + ay, z + az)) c += cave;
      if (a & F.FALL) {
        // осыпь: придётся разбирать весь столб
        let n = 1;
        while (n < 8 && g.f(x, y + 1 + n, z) & F.FALL) n += 1;
        c += n * (tools.best(g.state(x, y + 1, z)).ticks + 12);
        if (n >= 8) c = Infinity;
      }
    }
    digMemo.set(k, c);
    return c;
  };
  /** Чужая пустота в клетках тела: раньше её брали только прямые шаги, и наискосок пещера была бесплатной. */
  const alien = (x, y, z, h = 2) => {
    if (!openAir) return 0;
    let c = 0;
    for (let k = 0; k < h; k += 1) if (g.f(x, y + k, z) & (F.PASS | F.LOW) && !own(x, y + k, z)) c += openAir;
    return c;
  };
  const hazard = (x, y, z) => {
    // штраф за стояние рядом с лавой
    let c = 0;
    if ((g.f(x + 1, y, z) | g.f(x - 1, y, z) | g.f(x, y, z + 1) | g.f(x, y, z - 1)) & F.LAVA) c += 40;
    if ((g.f(x + 1, y - 1, z) | g.f(x - 1, y - 1, z) | g.f(x, y - 1, z + 1) | g.f(x, y - 1, z - 1)) & F.LAVA) c += 8;
    if (g.f(x, y + 2, z) & F.LAVA) c += 30;
    if (extra) c += extra(x, y, z, g);
    for (const a of avoid) {
      const d = Math.hypot(a.x - x, (a.y ?? y) - y, a.z - z);
      if (d < a.r) c += a.cost * (1 - d / a.r) + 1;
    }
    return c;
  };
  const floorSlow = (x, y, z) => {
    const n = g.name(x, y - 1, z);
    return n === "soul_sand" || n === "honey_block" ? 1.9 : 1;
  };

  // Полублок и слой снега поднимают ноги, а с ними и голову: такому шагу нужна третья клетка над обоими местами.
  const raised = (x, y, z) => !!(g.f(x, y, z) & F.LOW) && g.top(x, y, z) > 0.2;

  let best = 0;
  let far = 0; // просто ближайший к цели: берём его, когда по цене любой шаг кажется хуже места
  let bestScore = Infinity;
  const add = (x, y, z, cost, t, from, placed) => {
    if (!(cost < 1e6) || y < minY || y > maxY || Math.abs(x - start.x) > 1000 || Math.abs(z - start.z) > 1000) return;
    const k = key(x, y, z);
    const ng = G[from] + cost;
    let i = at.get(k);
    if (i !== undefined) {
      if (C[i] || G[i] <= ng + 0.01) return;
      G[i] = ng;
      P[i] = from;
      T[i] = t;
      B[i] = B[from] + placed;
    } else {
      i = X.length;
      at.set(k, i);
      X.push(x); Y.push(y); Z.push(z); G.push(ng); H.push(goal.h(x, y, z)); P.push(from); T.push(t); B.push(B[from] + placed); C.push(0);
    }
    open.push(ng + H[i] * weight, i);
  };

  X.push(start.x); Y.push(start.y); Z.push(start.z); G.push(0); H.push(goal.h(start.x, start.y, start.z)); P.push(-1); T.push(M.START); B.push(0); C.push(0);
  at.set(key(start.x, start.y, start.z), 0);
  open.push(H[0] * weight, 0);

  let found = -1;
  let n = 0;
  let slice = performance.now();
  // sand or gravel over a hole is no floor: it comes down with the first block dug beside it, and the bot after it
  const ground = (x, y, z) => { const f = g.f(x, y, z); return f & F.FALL && f & F.STAND && hangs(g, x, y, z) ? f & ~F.STAND : f; };
  let reason = "exhausted";
  while (open.size) {
    const i = open.pop();
    if (C[i]) continue;
    C[i] = 1;
    n += 1;
    const x = X[i], y = Y[i], z = Z[i];
    if (goal.done(x, y, z)) {
      found = i;
      reason = "goal";
      break;
    }
    // край известного: лучший узел тот, от которого ближе всего до цели, с поправкой на пройденное
    if (H[i] < H[far]) far = i;
    const score = H[i] + G[i] * 0.15;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
    if (n >= maxNodes) {
      reason = "nodes";
      break;
    }
    if ((n & 127) === 0) {
      const now = performance.now();
      if (now - t0 > maxMs) {
        reason = "time";
        break;
      }
      if (opts.signal?.aborted) return { ok: false, partial: false, path: [], reason: "aborted", nodes: n };
      if (now - slice > 12) {
        await breathe();
        const why = opts.guard?.();
        if (why) return { ok: false, partial: false, path: [], reason: why, nodes: n, stopped: true };
        slice = performance.now();
      }
    }

    const hereF = g.f(x, y, z);
    const wet = !!(hereF & F.WATER);
    // a swimmer under a ceiling has his head in the water as well
    const lid = g.f(x, y + 1, z), headWet = wet && (!!(lid & F.WATER) || !(lid & (F.PASS | F.LOW)));
    const slow = floorSlow(x, y, z);
    const stock = blocks - B[i];
    const high = raised(x, y, z);
    const roof = !!(g.f(x, y + 2, z) & F.PASS);
    const grounded = !wet || !!(g.f(x, y - 1, z) & F.STAND);

    // под водой копается впятеро дольше, на плаву ещё впятеро: дешёвый на бумаге ход вверх топил бота
    const wk = (headWet ? 5 : 1) * (wet && !grounded ? 5 : 1);
    const cl = wk === 1 ? clear : (a, b, e) => { const v = clear(a, b, e); return g.f(a, b, e) & (F.PASS | F.LOW) ? v : headWet && (v / digK) * wk > breath ? Infinity : v * wk; };
    // клетка над головой, в которую поднимаются: кувшинка, ковёр и плита снизу держат, как потолок
    const over = (x, y, z) => {
      const f = g.f(x, y, z);
      return f & F.LOW && !(f & F.PASS) ? (canDig && f & F.DIG ? 10 : Infinity) : cl(x, y, z);
    };

    for (const [dx, dz] of DIRS) {
      const nx = x + dx;
      const nz = z + dz;
      const feet = g.f(nx, y, nz);
      if (feet & F.VOID) continue;
      const belowF = ground(nx, y - 1, nz);
      // --- тот же уровень и ниже
      const c = cl(nx, y, nz) + cl(nx, y + 1, nz);
      if (c < Infinity) {
        if (feet & F.WATER) {
          // an amethyst bud on the bottom of a passage two blocks high: whoever stands on it has the head in the ceiling and drowns there
          const buds = high + raised(nx, y, nz), tight = buds && !(roof && g.f(nx, y + 2, nz) & F.PASS) ? (canDig ? 25 * buds : Infinity) : 0;
          add(nx, y, nz, SWIM + wade + c + tight + (g.f(nx, y + 1, nz) & F.WATER ? under : 0) + hazard(nx, y, nz), M.SWIM, i, 0);
        } else if ((belowF & F.STAND && !(belowF & F.HURT)) || feet & F.LOW) {
          if (!(high || raised(nx, y, nz)) || (roof && g.f(nx, y + 2, nz) & F.PASS)) add(nx, y, nz, (wet ? SWIM : RUN * slow) + c + hazard(nx, y, nz), M.WALK, i, 0);
        } else if (!(belowF & (F.LAVA | F.HURT | F.VOID)) && !(high && !(g.f(nx, y + 2, nz) & F.PASS))) {
          // спуск: падаем до первой опоры
          let d = 1;
          let landed = false;
          for (; d <= 40; d += 1) {
            const f = g.f(nx, y - d, nz);
            if (f & (F.LAVA | F.HURT | F.VOID | F.WEB)) break;
            if (f & F.WATER) {
              landed = true;
              break;
            }
            if (f & F.LOW) {
              landed = d <= maxDrop;
              break;
            }
            if (!(f & F.PASS)) break; // не бывает: опора проверена ниже
            if (ground(nx, y - d - 1, nz) & F.STAND) {
              landed = d <= maxDrop;
              break;
            }
          }
          if (landed) add(nx, y - d, nz, RUN + 3 + d * 2 + c + alien(nx, y - d, nz, d) + hazard(nx, y - d, nz), M.DROP, i, 0);
        }
        // мост: опоры нет, ставим блок под ноги. По своду пещеры без брони не ходим: внизу ждут
        if (stock >= spend && !wet && grounded && !(belowF & F.STAND) && !(feet & (F.WATER | F.LOW)) && belowF & F.REPL && c < 1 + 2 * openAir && !(openAir === Infinity && !own(nx, y - 1, nz))) {
          add(nx, y, nz, PLACE + RUN * 2 + hazard(nx, y, nz) * 0.4, M.BRIDGE, i, spend);
        }
      }
      // --- вверх на блок
      const stepF = g.f(nx, y, nz);
      if (stepF & F.STAND) {
        const u = over(x, y + 2, z) + cl(nx, y + 1, nz) + cl(nx, y + 2, nz);
        if (u < Infinity && !headWet && !(raised(nx, y + 1, nz) && !(g.f(nx, y + 3, nz) & F.PASS))) add(nx, y + 1, nz, (wet ? 14 : 7) + u + hazard(nx, y + 1, nz), M.UP, i, 0);
      } else if (stock > 0 && grounded && !wet && stepF & F.REPL && !(stepF & (F.LAVA | F.WATER)) && belowF & F.STAND) {
        // поставить ступеньку и подняться
        const u = over(x, y + 2, z) + cl(nx, y + 1, nz) + cl(nx, y + 2, nz);
        if (u === 0) add(nx, y + 1, nz, 9 + PLACE + hazard(nx, y + 1, nz), M.STEP_PLACE, i, 1);
      }
      // --- прыжок через щель в один или два блока, только над мелким сухим дном
      if (opts.jump !== false && !wet && c === 0 && !(feet & (F.WATER | F.LOW)) && !(belowF & (F.STAND | F.LAVA | F.HURT)) && g.f(x, y + 2, z) & F.PASS && g.f(nx, y + 2, nz) & F.PASS && slow === 1) {
        for (let gap = 1; gap <= 2; gap += 1) {
          if (gap === 2 && !(P[i] >= 0 && (T[i] === M.WALK) && X[P[i]] === x - dx && Z[P[i]] === z - dz)) break;
          let safe = true;
          for (let q = 1; q <= gap && safe; q += 1) {
            // дно щели
            const qx = x + dx * q, qz = z + dz * q;
            if (!(g.f(qx, y, qz) & F.PASS) || !(g.f(qx, y + 1, qz) & F.PASS) || !(g.f(qx, y + 2, qz) & F.PASS)) safe = false;
            let d = 1;
            while (safe && d <= 5) {
              const f = g.f(qx, y - d, qz);
              if (f & (F.LAVA | F.HURT | F.VOID)) safe = false;
              if (f & (F.STAND | F.WATER | F.LOW)) break;
              d += 1;
            }
            if (d > 5) safe = false;
          }
          const lx = x + dx * (gap + 1), lz = z + dz * (gap + 1);
          if (!safe) break;
          // a jump that runs too far or slips off the edge must not end in lava
          if (!(gap && [[dx, dz], [dz, dx], [-dz, -dx]].some(([ax, az]) => [-1, -2, -3].some((dy) => (g.f(lx + ax, y + dy, lz + az) | g.f(x + dx + (ax === dx ? 0 : ax), y + dy, z + dz + (az === dz ? 0 : az))) & F.LAVA))) && g.standable(lx, y, lz) && !(g.f(lx, y, lz) & F.WATER) && g.f(lx, y + 2, lz) & F.PASS) {
            add(lx, y, lz, 6 + gap * 4 + alien(lx, y, lz) * (gap + 1) + hazard(lx, y, lz), M.JUMP, i, 0);
            break;
          }
        }
      }
    }

    // --- диагонали: оба угла свободны
    if (!wet && opts.diag !== false) {
      for (const [dx, dz] of DIAGS) {
        const nx = x + dx;
        const nz = z + dz;
        const a = g.f(nx, y, z), a1 = g.f(nx, y + 1, z), b = g.f(x, y, nz), b1 = g.f(x, y + 1, nz);
        if (!(a & F.PASS) || !(a1 & F.PASS) || !(b & F.PASS) || !(b1 & F.PASS)) continue;
        if ((high || raised(nx, y, nz)) && !(roof && g.f(nx, y + 2, nz) & F.PASS && g.f(nx, y + 2, z) & F.PASS && g.f(x, y + 2, nz) & F.PASS)) continue;
        if ((a | b | g.f(nx, y - 1, z) | g.f(x, y - 1, nz)) & (F.LAVA | F.WATER | F.HURT)) continue;
        if (g.standable(nx, y, nz) && !(g.f(nx, y, nz) & F.WATER)) add(nx, y, nz, RUN * 1.4142 * slow + alien(nx, y, nz) + alien(nx, y, z) / 2 + alien(x, y, nz) / 2 + hazard(nx, y, nz), M.DIAG, i, 0);
        else if (g.f(nx, y, nz) & F.PASS && g.f(nx, y + 1, nz) & F.PASS && g.standable(nx, y - 1, nz) && !(g.f(nx, y - 1, nz) & F.WATER)) add(nx, y - 1, nz, RUN * 1.4142 + 3 + alien(nx, y - 1, nz, 3) + alien(nx, y, z) / 2 + alien(x, y, nz) / 2 + hazard(nx, y - 1, nz), M.DIAG, i, 0);
      }
    }

    // --- вертикаль
    if (wet) {
      const up = g.f(x, y + 1, z);
      // the head must fit too: under a ceiling the swimmer stays 0.2 below the cell and never arrives
      if (up & F.WATER && g.f(x, y + 2, z) & F.PASS) add(x, y + 1, z, 7, M.SWIM_UP, i, 0);
      else if (up & F.WATER && canDig) {
        // под потолком: пробить его над головой и всплыть в пролом
        const u = over(x, y + 2, z);
        if (u < Infinity) add(x, y + 1, z, 7 + u, M.SWIM_UP, i, 0);
      }
      if (g.f(x, y - 1, z) & F.WATER) add(x, y - 1, z, 11 + under + wade, M.SWIM_DOWN, i, 0);
    } else {
      const floorF = g.f(x, y - 1, z);
      if (stock > 0 && floorF & F.STAND && !(hereF & F.LOW)) {
        const u = over(x, y + 2, z);
        if (u < Infinity) add(x, y + 1, z, 9 + PLACE + u + hazard(x, y + 1, z), M.PILLAR, i, 1);
      }
      if (canDig && floorF & F.DIG && !(hereF & F.LOW) && !keep?.(x, y - 1, z)) {
        const sides = g.f(x + 1, y - 1, z) | g.f(x - 1, y - 1, z) | g.f(x, y - 1, z + 1) | g.f(x, y - 1, z - 1);
        if (!(sides & F.LAVA)) {
          let d = 1;
          let landed = false;
          for (; d <= maxDrop; d += 1) {
            const f = ground(x, y - d - 1, z);
            if (f & (F.LAVA | F.HURT | F.VOID | F.WEB)) break;
            if (f & F.STAND) {
              landed = true;
              break;
            }
            if (f & F.WATER) {
              d += 1;
              landed = true;
              break;
            }
            if (!(f & (F.PASS | F.LOW))) break;
          }
          if (landed) {
            const bt = tools.best(g.state(x, y - 1, z));
            add(x, y - d, z, (bt.ticks + 6) * digK + d * 2 + (sides & F.WATER ? 40 : 0) + (floorF & F.INFEST ? 150 : 0) + alien(x, y - d, z, d - 1) + hazard(x, y - d, z), M.DOWN, i, 0);
          }
        }
      }
    }
  }

  const end = found >= 0 ? found : best || far;
  const path = [];
  for (let i = end; i >= 0; i = P[i]) path.push({ x: X[i], y: Y[i], z: Z[i], t: T[i] });
  path.reverse();
  return { ok: found >= 0, partial: found < 0 && path.length > 1, path, cost: G[end], h: H[end], h0: H[0], nodes: n, ms: Math.round(performance.now() - t0), reason, nether };
}
