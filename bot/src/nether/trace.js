/**
 * The way back. Every few steps in the Nether are written down as a graph: tunnels, bridges and ground that carried the bot
 * once. Going home along it needs no new bridge over the lava sea and no new tunnel.
 */
const STEP = 6, NEAR = 4;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Called often with the position of the feet; returns true when something was added. */
export function mark(t, p) {
  const at = [p.x, p.y, p.z];
  const last = t.at >= 0 ? t.nodes[t.at] : null, gone = last ? dist(last, at) : Infinity;
  if (gone < NEAR) return false;
  let i = -1;
  t.nodes.forEach((q, k) => { if (k !== t.at && dist(q, at) < NEAR && (i < 0 || dist(q, at) < dist(t.nodes[i], at))) i = k; });
  if (i < 0 && gone < STEP) return false;
  if (i < 0) i = t.nodes.push(at) - 1;
  // farther than that: a restart or a fall, not a walk
  if (gone < STEP * 2.5 && !t.links.some(([a, b]) => (a === i && b === t.at) || (a === t.at && b === i))) t.links.push([t.at, i]);
  t.at = i;
  return true;
}

/** Nodes from the one nearest to `from` to the one nearest to `to`; [] when they are not connected or too far away. */
export function route(t, from, to, { reach = 14 } = {}) {
  if (!t?.nodes.length) return [];
  const F = [from.x, from.y, from.z], T = [to.x, to.y, to.z];
  const next = new Map();
  for (const [a, b] of t.links) { (next.get(a) ?? next.set(a, []).get(a)).push(b); (next.get(b) ?? next.set(b, []).get(b)).push(a); }
  // backwards from home, so that every node knows its way
  const ends = t.nodes.map((q, i) => i).filter((i) => dist(t.nodes[i], T) < reach);
  const cost = new Map(ends.map((i) => [i, dist(t.nodes[i], T)])), way = new Map();
  const open = [...ends];
  while (open.length) {
    open.sort((a, b) => cost.get(b) - cost.get(a));
    const i = open.pop();
    for (const j of next.get(i) ?? []) {
      const d = cost.get(i) + dist(t.nodes[i], t.nodes[j]);
      if (d < (cost.get(j) ?? Infinity)) { if (!cost.has(j)) open.push(j); cost.set(j, d); way.set(j, i); }
    }
  }
  const start = [...cost.keys()].filter((i) => dist(t.nodes[i], F) < reach).sort((a, b) => cost.get(a) + 3 * dist(t.nodes[a], F) - cost.get(b) - 3 * dist(t.nodes[b], F))[0];
  if (start === undefined) return [];
  const out = [];
  for (let i = start; i !== undefined; i = way.get(i)) out.push({ x: t.nodes[i][0], y: t.nodes[i][1], z: t.nodes[i][2] });
  return out;
}
export const empty = () => ({ nodes: [], links: [], at: -1 });
