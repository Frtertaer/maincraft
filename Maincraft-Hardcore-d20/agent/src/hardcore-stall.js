/**
 * Optional post-mortem. No listeners, timers, movement requests, gameplay
 * writes or parsing of messages. One private frame per client, 32 committed
 * turns; a deadline never turns a half-finished action into a failed action.
 */
const active = new WeakMap();
const windowSize = 32;
const metalReasons=["ignite_metal","vessel_metal"];
const metalEffects=["move","mine","smelt","craft","food"];

// Derived solely from the inventory array already read for this observation.
// Counts and item identities never leave this private turn observer.
function metalStock(items) {
  if (!Array.isArray(items) || items.length>46 ||
      items.some(i=>typeof i?.name!=="string" || !Number.isSafeInteger(i.count) || i.count<1 || i.count>64)) return;
  const stock=Object.create(null);
  for (const {name,count} of items) stock[name]=(stock[name]??0)+count;
  const n=k=>stock[k]??0;
  return {key:JSON.stringify(Object.entries(stock).sort()),pick:n("diamond_pickaxe"),
    upgraded:n("netherite_pickaxe"),gems:n("diamond"),metal:n("iron_ingot"),
    light:n("flint_and_steel")+n("fire_charge"),vessel:n("bucket")+n("water_bucket")};
}
const options = Object.freeze({
  ore:["unsearched","scan_empty","seen","gained"],
  smelt:["not_tried","no_gain","gain"],
  nav:["none","moved","blocked","mixed"],
  guard:["none","recover","danger","mixed"],
  food:["none","needed","gained","mixed"],
  action:["survey","mine","move","smelt","craft","food","guard","other"],
  repeat:["short","4_15","16_plus"]
});

// Last 16 completed turns only, when the final craft target was identical.
// Branch names are fixed call-site tags, never item names or log strings.
// A positive inventory delta is an observation, not proof of server acceptance.
const craftOptions={
  branch:["ignite","metal","station","vessel","mixed","unknown"],
  craft:["pre","call","flat","delta","some_delta","mixed","unknown"]
};
// Exact sites of a caught early turn fault, never exception contents.
const earlySites=["pickup","survey","route","station"];
const earlyOptions={early:[...earlySites,"turn","guard_only","no_catch","mixed"]};
const oreWorkSites=["seek","target","handles"];
const oreWorkKinds=["seek_reached","seek_unconfirmed","target","handles"];
const oreWorkValues=[...oreWorkKinds,"mixed"];
function combine(a,b) {
  if (!a || a===b) return b;
  if (a==="unknown" || b==="unknown") return "unknown";
  return a==="delta" || b==="delta" || a==="some_delta" || b==="some_delta" ? "some_delta" : "mixed";
}

// All-or-nothing. The public fallback is a single unknown, never defaults
// for missing fields. No IDs, positions, action targets or dynamic labels.
export function stallFields(value) {
  if (!value || typeof value!=="object" || Array.isArray(value)) return;
  const extended=Object.hasOwn(value,"branch") || Object.hasOwn(value,"craft");
  if (extended && (value.action!=="craft" || value.repeat!=="16_plus")) return;
  const early=Object.hasOwn(value,"early");
  if (early && (extended || value.action!=="other" || value.repeat!=="16_plus")) return;
  const legacy=extended?{...options,...craftOptions}:early?{...options,...earlyOptions}:options;
  const fields=Object.hasOwn(value,"post_ore")?{...legacy,post_ore:oreWorkValues}:legacy;
  if (Object.keys(value).length!==Object.keys(fields).length) return;
  const out={};
  for (const [k,allowed] of Object.entries(fields)) {
    if (!Object.hasOwn(value,k) || !allowed.includes(value[k])) return;
    out[k]=value[k];
  }
  return out;
}

function read(bot,guard,watchMetal=false) {
  const {needsFood,foodPoints,emergency,stalledSteps}=guard.status();
  const {recoveries,rescues,forages,meals,improvements}=guard.data;
  const items=bot.inventory.items();
  const raw=items.reduce((n,i)=>n+(i.name==="raw_iron"?i.count:0),0);
  const pos=bot.entity.position.floored();
  if (typeof needsFood!=="boolean" ||
      ![foodPoints,stalledSteps,recoveries,rescues,forages,meals,improvements,raw]
        .every(n=>Number.isSafeInteger(n)&&n>=0) || ![pos.x,pos.y,pos.z].every(Number.isSafeInteger)) throw Error();
  const sample={needsFood,foodPoints,danger:!!emergency,stalledSteps,recoveries,rescues,forages,meals,
    improvements,raw,pos,known:emergency===null||typeof emergency==="string"&&!!emergency};
  if (watchMetal) try {sample.stock=metalStock(items);} catch { /* Optional evidence. */ }
  return sample;
}

// Only the fully committed intervention, never a rolling window, current
// threat or inference about the attacker. A recovery need not have succeeded.
function guardTurn(p,q) {
  if (!p.known || !q.known || q.meals!==p.meals || q.forages!==p.forages) return "unknown";
  const retries=q.recoveries-p.recoveries, rescues=q.rescues-p.rescues;
  if (retries===1 && rescues===0 && !p.danger && !q.danger) return "recovery";
  if (retries===0 && q.danger && rescues===(p.danger?0:1)) return "emergency";
  return "unknown";
}

// At the FIRST death signal only. Re-entry, teardown and ambiguous input
// are not a continuation. A local input is neither motion nor a server ACK.
function guardLocal(bot,guard,series) {
  try {
    if (!Object.hasOwn(guard,"running")) return; // unavailable on legacy frames
    if (guard.running!==true || guard.dead!==false || series<1 ||
        guard.data.rescues!==series) return "unknown";
    const {forward,jump}=bot.controlState, brace=guard.shieldRaised;
    if (typeof forward!=="boolean" || typeof jump!=="boolean" ||
        brace!==undefined && typeof brace!=="boolean") return "unknown";
    if (guard.emergency===null) return !forward && !jump && !brace?"released":"unknown";
    if (typeof guard.emergency!=="string" || !guard.emergency) return "unknown";
    if (forward || jump) return "input";
    // A slot correction can precede the next guard tick and leave both
    // item-use flags stale. Check only the current local type, not identity.
    return brace && bot.usingHeldItem===true && bot.inventory?.slots?.[45]?.name==="shield"?"input":"unknown";
  } catch {return "unknown";}
}

// Marks are synchronous; never insert an await into the client's control path.
// An invalid or unavailable observation loses only the optional diagnosis.
export function markTurn(bot,kind,target) {
  const t=active.get(bot);
  if (!t) return;
  if (t.metalOwner) {
    if (metalEffects.includes(kind)) t.metalEffect=true;
    if (kind==="portalMetal") {
      t.metalReason=t.metalReason===undefined && metalReasons.includes(target)?target:"unknown";
    }
    if (kind==="craft") {
      t.metalPickRecipe=target==="diamond_pickaxe";
      if (t.metalPickRecipe) t.metalPickAttempts=(t.metalPickAttempts??0)+1;
    }
  }
  switch (kind) {
    case "portalMetal": break; // A source mark, not a legacy action.
    case "scan": t.scanned=true; t.seen ||= target===true; t.action="survey"; t.target=null; break;
    case "ore": t.seen=true; break;
    case "ironBreak":
      if (!Number.isSafeInteger(target) || target<0) t.bad=true;
      t.seen=true; t.beforeBreak=target; break;
    case "smelt": t.smelt=true; t.action=kind; t.target=target; break;
    case "ironOutput": if (t.smelt) t.refined=true; break;
    case "blocked": t.blocked=true; break;
    case "oreWork":
      if (t.oreWork!==undefined || !oreWorkSites.includes(target)) t.oreAmbiguous=true;
      else t.oreWork=target;
      break;
    case "turnEntered": t.entered=true; break;
    case "earlySite": t.earlySite=earlySites.includes(target)?target:undefined; break;
    case "turnCaught": t.caught=t.earlySite??"turn"; break;
    case "guardCaught": t.guardCaught=true; break;
    case "portalBranch":
      t.path=craftOptions.branch.includes(target)?target:"unknown"; break;
    case "craft":
      if (t.stage) t.prior=combine(t.prior,t.stage);
      t.stage=typeof target==="string" && target.length?"pre":"unknown";
      t.branch=t.path??"unknown"; t.action=kind; t.target=target??null; break;
    case "craftCall": t.stage=t.stage==="pre"?"call":"unknown"; break;
    case "craftDelta":
      t.stage=t.stage==="call" && Number.isSafeInteger(target)?(target>0?"delta":"flat"):"unknown";
      if (t.metalPickRecipe) t.metalPickDelta=t.stage==="delta" && target===1;
      break;
    case "move": case "mine": case "food": case "survey":
      t.action=kind; t.target=target??null; break;
    default: t.bad=true;
  }
}

// A local equality key for the most recent action only. Not stored in the
// ring or returned. Cycle length means the trailing run, not the maximum.
const same=(a,b)=>a===b || !!a && !!b && typeof a.equals==="function" && a.equals(b);
export function observeTurns(bot,guard,proof) {
  const ring=[];
  let ore=0,smelt=0,bad=false,last=null;
  const metalOwner=proof && {invalid:false}, metalWorld=metalOwner && bot.world;
  let metalAnchor=false,metalLost=false;
  const validMetal=()=>!!metalWorld && bot.world===metalWorld && bot.game?.dimension==="overworld" &&
    proof?.hardcore===true && proof.survival===true && proof.hard===true && proof.invalid===null &&
    proof.deaths===0 && proof.commandsBlocked===0 && proof.wentToEnd===false && proof.credits===false &&
    bot.isAlive===true && bot.health>0;
  function recordMetal(t,p,q,intervened,step,row) {
    row.metal="unknown";
    const a=p.stock,b=q.stock;
    if (!validMetal() || t.metalOwner!==metalOwner || !a || !b || a.upgraded || b.upgraded ||
        metalAnchor && (a.pick!==1 || b.pick!==1)) {metalLost=true;return;}
    if (metalLost) return;
    if (!metalAnchor) {
      // Bind the new pick to this completed craft and actually observed
      // ingredient/output change, not spawn stock or an arbitrary milestone.
      metalAnchor=!intervened && t.entered && p.known && q.known && !row.danger && !row.recovered &&
        !t.caught && !t.guardCaught && step?.phase==="diamond" && step.ok===true &&
        step.milestone==="DIAMOND_GEAR" && t.metalPickAttempts===1 && t.metalPickDelta===true &&
        a.pick===0 && b.pick===1 && a.gems-b.gems===3;
      if (!metalAnchor && (a.pick || b.pick)) metalLost=true;
      return;
    }
    if (intervened || !t.entered || t.caught || t.guardCaught || t.metalEffect || !p.known || !q.known ||
        row.moved || row.danger || row.recovered || row.needed || row.gained || a.key!==b.key ||
        p.meals!==q.meals || p.forages!==q.forages || p.rescues!==q.rescues ||
        p.recoveries!==q.recoveries || p.improvements!==q.improvements ||
        step?.phase!=="portal" || step.ok!==false || step.milestone!==undefined || t.action!=="survey") return;
    if (t.metalReason==="ignite_metal" && !a.light && !a.metal ||
        t.metalReason==="vessel_metal" && a.light && !a.vessel && a.metal<3) row.metal=t.metalReason;
  }
  function portalMetal(reason) {
    if (reason!=="timeout" || bad || metalOwner.invalid || active.has(bot) || !validMetal() || !metalAnchor || metalLost ||
        ring.length<16) return "unknown";
    const tail=ring.slice(-16).map(row=>row.metal);
    if (!tail.every(x=>metalReasons.includes(x))) return "unknown";
    return tail.every(x=>x===tail[0])?tail[0]:"mixed";
  }
  let oreAnchor=false,oreFinished=false,oreTurns=0,trackedOreTurns=0;
  const workCounts={seek_reached:0,seek_unconfirmed:0,target:0,handles:0};
  function recordOreWork(t,intervened,step) {
    if (oreFinished) return;
    // The milestone is anchored at the same committed step as the producer.
    // A pending action, visible block or inventory at spawn is not an anchor.
    if (step?.milestone==="DIAMOND_GEAR") {oreFinished=true;return;}
    const gained=step?.milestone==="DIAMOND_ORE";
    if (gained && (intervened || step.ok!==true || t.oreWork!=="target" || t.oreAmbiguous)) {
      oreFinished=true;return;
    }
    if (!oreAnchor) {oreAnchor=gained;return;}
    // Count only completed turns after the first gain. Override and unrelated
    // activity stay in the denominator so they cannot make a tracked task dominant.
    if (t.oreAmbiguous || intervened && (step!==undefined || t.oreWork!==undefined) ||
        !intervened && typeof step?.ok!=="boolean" || oreTurns===65535) {
      oreFinished=true;return;
    }
    oreTurns++;
    const k=t.oreWork;
    if (k===undefined) return;
    trackedOreTurns++;
    if (k==="seek") workCounts[step.ok?"seek_reached":"seek_unconfirmed"]++;
    else if (k==="target" || k==="handles") workCounts[k]++;
  }
  function begin() {
    try {
      const prior=active.get(bot);
      if (prior) {
        if (prior.metalOwner) prior.metalOwner.invalid=true;
        throw Error();
      }
      active.set(bot,{before:read(bot,guard,!!metalOwner),action:"other",target:null,metalOwner});
    } catch {bad=true;}
  }
  function complete(intervened,step) {
    const t=active.get(bot);
    active.delete(bot);
    if (t?.metalOwner && t.metalOwner!==metalOwner) t.metalOwner.invalid=true;
    try {
      if (!t || t.bad || typeof intervened!=="boolean") throw Error();
      const p=t.before,q=read(bot,guard,!!metalOwner);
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
      if (action==="guard") {last.guard=guardTurn(p,q); last.series=q.rescues;}
      const row={moved,blocked:!!t.blocked,recovered,danger,needed,gained};
      if (action==="craft") {
        row.branch=t.branch;
        row.craft=combine(t.prior,t.stage);
      }
      if (action==="other" && t.entered) {
        // A swallowed guard exception need not abort the skill; if both
        // happened, the failed dispatcher/skill site is more specific.
        row.early=t.caught??(t.guardCaught?"guard_only":"no_catch");
      }
      if (metalOwner) try {recordMetal(t,p,q,intervened,step,row);} catch {metalLost=true;}
      ring.push(row);
      if (ring.length>windowSize) ring.shift();
      try {recordOreWork(t,intervened,step);} catch {oreFinished=true;}
    } catch {bad=true;}
  }
  function summary() {
    if (bad || ring.length!==windowSize) return;
    const pair=(group,a,b)=>options[group][Number(ring.some(t=>t[a]))+2*Number(ring.some(t=>t[b]))];
    const extra={};
    if (last.action==="craft" && last.count>=16) {
      // Branch concerns the last craft in each turn. The delta mix includes
      // earlier crafts too, so a later preflight failure cannot hide a gain.
      for (const row of ring.slice(-16)) {
        extra.branch=combine(extra.branch,row.branch);
        extra.craft=combine(extra.craft,row.craft);
      }
    }
    if (last.action==="other" && last.count>=16) {
      const completed=ring.slice(-16).map(row=>row.early);
      if (completed.every(x=>earlyOptions.early.includes(x))) {
        extra.early=completed.every(x=>x===completed[0])?completed[0]:"mixed";
      }
    }
    // One finite label, not a phase timeline, count, elapsed time or cause.
    if (oreAnchor && !oreFinished && trackedOreTurns>=8) {
      extra.post_ore=oreWorkKinds.find(k=>3*workCounts[k]>2*oreTurns)??"mixed";
    }
    return stallFields({ore:options.ore[ore],smelt:options.smelt[smelt],
      nav:pair("nav","moved","blocked"),guard:pair("guard","recovered","danger"),
      food:pair("food","needed","gained"),action:last.action,
      repeat:last.count>=16?"16_plus":last.count>=4?"4_15":"short",...extra});
  }
  function recent(projectileMeta=false) {
    const t=active.get(bot);
    if (bad || t?.bad) return;
    const frame={last:last?.action??"unknown",pending:t?.action??"none"};
    if (projectileMeta===true && last?.action==="guard") frame.prior_guard=last.guard;
    if (!t && last?.action==="guard") {
      frame.guard=last.guard;
      if (last.guard==="emergency") frame.local=guardLocal(bot,guard,last.series);
    }
    return frame;
  }
  return {begin,complete,summary,recent,...(metalOwner?{portalMetal}:{})};
}

// Paper 1.21.1 only: exact top-level translation keys, never text or arguments.
// Distinguish the server's death category from observed action markers.
const keys={
  fall:"attack.fall attack.fall.player fell.accident.generic fell.accident.ladder fell.accident.vines fell.accident.scaffolding fell.accident.other_climbable fell.accident.twisting_vines fell.accident.weeping_vines",
  fire:"attack.inFire attack.inFire.player attack.onFire attack.onFire.player attack.onFire.item",
  lava:"attack.lava attack.lava.player", drown:"attack.drown attack.drown.player",
  starve:"attack.starve attack.starve.player", void:"attack.outOfWorld attack.outOfWorld.player",
  attack:"attack.mob attack.mob.item attack.player attack.player.item",
  projectile:"attack.arrow attack.arrow.item attack.trident attack.trident.item attack.fireball attack.fireball.item",
  blast:"attack.explosion attack.explosion.player attack.explosion.player.item",
  crush:"attack.inWall attack.inWall.player attack.cramming attack.cramming.player attack.fallingBlock attack.fallingBlock.player"
};
const causes=new Map(Object.entries(keys).flatMap(([k,v])=>v.split(" ").map(s=>["death."+s,k])));
const projectileOf=new Map(["arrow","trident","fireball"].flatMap(kind=>
  ["","item"].map(s=>["death.attack."+kind+(s?".item":""),kind])));
const projectileKinds=["arrow","trident","fireball"];
const guardKinds=["emergency","recovery","unknown"];
const guardCase=d=>d.cause==="attack" && d.last==="guard" && d.pending==="none";
export function fatalFields(d) {
  if (!d || typeof d!=="object" || Array.isArray(d) ||
      Object.keys(d).length!==3+Number(Object.hasOwn(d,"guard"))+Number(Object.hasOwn(d,"local"))+
        Number(Object.hasOwn(d,"projectile"))+Number(Object.hasOwn(d,"prior_guard")) ||
      !["cause","last","pending"].every(k=>Object.hasOwn(d,k)) ||
      !(d.cause==="unknown" || typeof d.cause==="string" && Object.hasOwn(keys,d.cause)) ||
      ![...options.action,"unknown"].includes(d.last) ||
      ![...options.action,"none","unknown"].includes(d.pending)) return;
  const fields={cause:d.cause,last:d.last,pending:d.pending};
  if (Object.hasOwn(d,"guard")) {
    if (!guardCase(fields) || !["emergency","recovery","unknown"].includes(d.guard)) return;
    fields.guard=d.guard;
  }
  if (Object.hasOwn(d,"local")) {
    const local=d.local;
    if (fields.guard!=="emergency" || !["input","released","unknown"].includes(local)) return;
    fields.local=local;
  }
  if (Object.hasOwn(d,"projectile") || Object.hasOwn(d,"prior_guard")) {
    if (d.cause!=="projectile" || d.last!=="guard" || d.pending!=="move" ||
        !projectileKinds.includes(d.projectile) || !guardKinds.includes(d.prior_guard)) return;
    fields.projectile=d.projectile;fields.prior_guard=d.prior_guard;
  }
  return fields;
}
export function observeFatal(bot,recent,projectileMeta=false) {
  const c=bot._client;
  let id,n=0,cause,kind,atDeath;
  const freeze=()=>{atDeath??=recent?.()??{};};
  c.once("login",p=>{id=p?.entityId;});
  bot.once("death",freeze);
  c.on("update_health",p=>{if(Number.isFinite(p?.health)&&p.health<=0) freeze();});
  c.on("death_combat_event",p=>{
    if (!Number.isInteger(id) || p?.playerId!==id || bot.entity?.id!==id) return;
    freeze();
    if (++n!==1) return;
    const m=p.message,v=m?.value;
    if (m?.type==="compound" && v && Object.hasOwn(v,"translate") && Object.keys(v).every(k=>k==="translate"||k==="with") &&
        v.translate?.type==="string") {
      cause=causes.get(v.translate.value);
      if(projectileMeta===true)kind=projectileOf.get(v.translate.value);
    }
  });
  return ()=>{
    const d={cause:n===1&&cause||"unknown",last:atDeath?.last??"unknown",
      pending:atDeath?.pending??"unknown"};
    if (guardCase(d)) d.guard=atDeath.guard??"unknown";
    if (d.guard==="emergency" && atDeath.local!==undefined) d.local=atDeath.local;
    if (projectileMeta===true && kind!==undefined && d.cause==="projectile" && d.last==="guard" && d.pending==="move") {
      d.projectile=kind;d.prior_guard=atDeath?.prior_guard??"unknown";
    }
    return fatalFields(d);
  };
}
