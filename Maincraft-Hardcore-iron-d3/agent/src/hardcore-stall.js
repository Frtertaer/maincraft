/**
 * Optional post-mortem. No listeners, timers, movement requests, gameplay
 * writes or parsing of messages. One private frame per client, 32 committed
 * turns; a deadline never turns a half-finished action into a failed action.
 */
const active = new WeakMap();
const windowSize = 32;
const options = Object.freeze({
  ore:["unsearched","scan_empty","seen","gained"],
  smelt:["not_tried","no_gain","gain"],
  nav:["none","moved","blocked","mixed"],
  guard:["none","recover","danger","mixed"],
  food:["none","needed","gained","mixed"],
  action:["survey","mine","move","smelt","craft","food","guard","other"],
  repeat:["short","4_15","16_plus"]
});

// All-or-nothing. The public fallback is a single unknown, never defaults
// for missing fields. No IDs, positions, action targets or dynamic labels.
export function stallFields(value) {
  if (!value || typeof value!=="object" || Array.isArray(value) ||
      Object.keys(value).length!==Object.keys(options).length) return;
  const out={};
  for (const [k,allowed] of Object.entries(options)) {
    if (!Object.hasOwn(value,k) || !allowed.includes(value[k])) return;
    out[k]=value[k];
  }
  return out;
}

function read(bot,guard) {
  const {needsFood,foodPoints,emergency,stalledSteps}=guard.status();
  const {recoveries,rescues,forages,meals,improvements}=guard.data;
  const raw=bot.inventory.items().reduce((n,i)=>n+(i.name==="raw_iron"?i.count:0),0);
  const pos=bot.entity.position.floored();
  if (typeof needsFood!=="boolean" ||
      ![foodPoints,stalledSteps,recoveries,rescues,forages,meals,improvements,raw]
        .every(n=>Number.isSafeInteger(n)&&n>=0) || ![pos.x,pos.y,pos.z].every(Number.isSafeInteger)) throw Error();
  return {needsFood,foodPoints,danger:!!emergency,stalledSteps,recoveries,rescues,forages,meals,
    improvements,raw,pos};
}

// Marks are synchronous; never insert an await into the client's control path.
// An invalid or unavailable observation loses only the optional diagnosis.
export function markTurn(bot,kind,target) {
  const t=active.get(bot);
  if (!t) return;
  switch (kind) {
    case "scan": t.scanned=true; t.seen ||= target===true; t.action="survey"; t.target=null; break;
    case "ore": t.seen=true; break;
    case "ironBreak":
      if (!Number.isSafeInteger(target) || target<0) t.bad=true;
      t.seen=true; t.beforeBreak=target; break;
    case "smelt": t.smelt=true; t.action=kind; t.target=target; break;
    case "ironOutput": if (t.smelt) t.refined=true; break;
    case "blocked": t.blocked=true; break;
    case "move": case "mine": case "craft": case "food": case "survey":
      t.action=kind; t.target=target??null; break;
    default: t.bad=true;
  }
}

// A local equality key for the most recent action only. Not stored in the
// ring or returned. Cycle length means the trailing run, not the maximum.
const same=(a,b)=>a===b || !!a && !!b && typeof a.equals==="function" && a.equals(b);
export function observeTurns(bot,guard) {
  const ring=[];
  let ore=0,smelt=0,bad=false,last=null;
  function begin() {
    try {
      if (active.has(bot)) throw Error();
      active.set(bot,{before:read(bot,guard),action:"other",target:null});
    } catch {bad=true;}
  }
  function complete(intervened) {
    const t=active.get(bot);
    active.delete(bot);
    try {
      if (!t || t.bad || typeof intervened!=="boolean") throw Error();
      const p=t.before,q=read(bot,guard);
      const moved=!p.pos.equals(q.pos), recovered=q.recoveries>p.recoveries;
      const danger=p.danger||q.danger||q.rescues>p.rescues;
      const needed=p.needsFood||q.needsFood, gained=q.foodPoints>p.foodPoints;
      const food=q.forages>p.forages||q.meals>p.meals;
      // Iron requires a server-reported air update during a real iron dig
      // AND a matching inventory increase in this same completed turn.
      const mined=t.beforeBreak!=null && q.raw>Math.max(t.beforeBreak,p.raw);
      const refined=t.refined===true;
      ore=Math.max(ore,mined?3:t.seen?2:t.scanned?1:0);
      smelt=Math.max(smelt,refined?2:t.smelt?1:0);
      const action=intervened?(food?"food":"guard"):t.action;
      const target=intervened?null:t.target;
      const progress=mined || refined || gained || q.meals>p.meals || q.improvements>p.improvements ||
        (intervened ? moved : q.stalledSteps===0);
      const count=progress?0:1+(last?.action===action && same(last.target,target)?last.count:0);
      last={action,target,count:Math.min(count,windowSize)};
      ring.push({moved,blocked:!!t.blocked,recovered,danger,needed,gained});
      if (ring.length>windowSize) ring.shift();
    } catch {bad=true;}
  }
  function summary() {
    if (bad || ring.length!==windowSize) return;
    const pair=(group,a,b)=>options[group][Number(ring.some(t=>t[a]))+2*Number(ring.some(t=>t[b]))];
    return stallFields({ore:options.ore[ore],smelt:options.smelt[smelt],
      nav:pair("nav","moved","blocked"),guard:pair("guard","recovered","danger"),
      food:pair("food","needed","gained"),action:last.action,
      repeat:last.count>=16?"16_plus":last.count>=4?"4_15":"short"});
  }
  return {begin,complete,summary};
}
