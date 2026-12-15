/** Renewable tools, stations, and controlled stair/branch mining. */
import { markTurn } from "./hardcore-stall.js";
import { setTimeout as sleep } from "node:timers/promises";
import { noteMineStep, resupply } from "./hardcore-resupply.js";
import { executeAction } from "./actions.js";
import {
  countItem as n, hasAny, craft, dirs, fit, floor, hazard, air, seen, available, explore,
  visible, eyes, center, go, place, mine, gather, pickup, tableInReach, tableRejected, movableTable, diamondTop
} from "./hardcore-primitives.js";

const logs = ["oak","spruce","birch","jungle","dark_oak","acacia","cherry","mangrove"].map(x=>x+"_log");
const isLog = i => logs.includes(i.name);
const isPlank = i => i.name.endsWith("_planks");
const woodValue = b => 4*n(b,isLog)+n(b,isPlank);
const handleStock = b => n(b,"stick")+4*Math.floor(woodValue(b)/2);
const pick = ["netherite_pickaxe","diamond_pickaxe","iron_pickaxe","stone_pickaxe","wooden_pickaxe"];
const iron = ["iron_ore","deepslate_iron_ore"];
const ores = ["raw_iron",...iron];
const coal = ["coal_ore","deepslate_coal_ore"];
const diamonds = ["diamond_ore","deepslate_diamond_ore"];
const stone = ["stone","cobblestone","deepslate","cobbled_deepslate"];
const usableRock = i => i.name==="cobblestone" || i.name==="cobbled_deepslate";

async function wood(bot,data,state) {
  markTurn(bot,"earlySite","pickup");
  if (await pickup(bot,data,isLog,5)) {
    markTurn(bot,"earlySite");
    return {ok:true,message:"recovered fallen log"};
  }
  markTurn(bot,"earlySite","survey");
  const tree = seen(bot,data,logs,36,128).filter(b=>available(state,b))
    .find(b=>b.position.y - bot.entity.position.y <= 5);
  if (!tree) {
    markTurn(bot,"earlySite","route");
    if (state.mineTrail?.length) return resupply(bot,data,state,"trees");
    return explore(bot,data,state,"search for visible trees");
  }
  markTurn(bot,"earlySite");
  const r = await gather(bot,data,state,tree,isLog,"logs");
  if (r.ok && n(bot,isLog)>=3) r.milestone="WOOD_GATHER";
  return r;
}

export async function planks(bot,data,min) {
  for (const log of bot.inventory.items().filter(isLog).sort((a,b)=>b.count-a.count)) {
    if (n(bot,isPlank)>=min) break;
    const howMany=Math.min(16, log.count, Math.ceil((min-n(bot,isPlank))/4));
    const r=await craft(bot,data,log.name.replace(/_log$/,"_planks"),howMany*4);
    if (!r.ok) return r;
  }
  return {ok:n(bot,isPlank)>=min,message:"planks="+n(bot,isPlank)};
}

async function sticks(bot,data,count=2) {
  if (n(bot,"stick")>=count) return {ok:true};
  const batches=Math.ceil((count-n(bot,"stick"))/4);
  const wood=await planks(bot,data,2*batches);
  if (!wood.ok) return wood;
  return craft(bot,data,"stick",4*batches);
}

export async function station(bot,data,name) {
  const isTable=name==="crafting_table";
  const block=isTable ? tableInReach(bot,data) : seen(bot,data,[name],4)[0];
  if (block) return {ok:true,block};
  if (isTable && !n(bot,name)) {
    const retry=seen(bot,data,[name],4).find(b=>movableTable(bot,b.position));
    if (retry) {
      // Only move a station placed by this bot, never a furnace with items.
      await packStation(bot,data,name,retry);
      if (!n(bot,name)) return {ok:false,message:"recovering rejected crafting table"};
    }
  }
  if (!n(bot,name)) {
    if (name==="crafting_table") await planks(bot,data,4);
    const r=await craft(bot,data,name);
    if (!r.ok) return r;
  }
  const feet=bot.entity.position.floored();
  for (const [x,z] of [...dirs, [1,1],[1,-1],[-1,1],[-1,-1],[2,0],[0,2],[-2,0],[0,-2]]) {
    for (const dy of [0,1,-1]) {
      const p=feet.offset(x,dy,z);
      if (isTable && tableRejected(bot,p)) continue;
      const support=bot.blockAt(p.offset(0,-1,0));
      if (!floor(support) || !air(bot.blockAt(p)) || !visible(bot,support) ||
          ["crafting_table","furnace"].includes(support.name)) continue;
      const r=await place(bot,data,name,p);
      if (r.ok) return {ok:true,block:bot.blockAt(p)};
      if (!n(bot,name)) return r;
    }
  }
  // A 1-wide staircase has no spare floor at hand. Open a shallow
  // side niche, but only if both its support and side walls are safe.
  for (const [x,z] of dirs) {
    const p=feet.offset(x,0,z), b=bot.blockAt(p);
    if (isTable && tableRejected(bot,p)) continue;
    if (!b || !floor(bot.blockAt(p.offset(0,-1,0))) || !visible(bot,b) ||
        !/^(?:stone|deepslate|dirt|short_grass|tall_grass|grass_block|tuff|andesite|granite|diorite)$/.test(b.name)) continue;
    if (!(await mine(bot,data,b)).ok) continue;
    const r=await place(bot,data,name,p);
    if (r.ok) return {ok:true,block:bot.blockAt(p)};
  }
  return {ok:false,message:"no stable site for "+name};
}

async function packStation(bot,data,name,selected=null) {
  const block=selected || (name==="crafting_table"?tableInReach(bot,data):seen(bot,data,[name],4)[0]);
  if (!block) return;
  if ((await mine(bot,data,block)).ok) {
    await sleep(600);
    if (!n(bot,name)) await pickup(bot,data,i=>i.name===name);
  }
}

export async function phaseWood(bot,data,state) {
  // Keep enough wood with us for repeated pick replacement underground.
  if (woodValue(bot)<24 && !n(bot,"crafting_table")) {
    markTurn(bot,"earlySite","station");
    if (!seen(bot,data,["crafting_table"],4).length) return wood(bot,data,state);
    markTurn(bot,"earlySite");
  }
  if (woodValue(bot)<5) return wood(bot,data,state);
  const stock=await planks(bot,data,Math.min(16,woodValue(bot)));
  if (!stock.ok) return stock;
  const r=await sticks(bot,data,4);
  if (!r.ok) return r;
  markTurn(bot,"earlySite","station");
  const table=await station(bot,data,"crafting_table");
  markTurn(bot,"earlySite");
  if (!table.ok) return table;
  const made=await craft(bot,data,"wooden_pickaxe");
  if (!made.ok || !hasAny(bot,pick)) return made;
  await packStation(bot,data,"crafting_table");
  return {ok:true,message:"wooden pick acquired",milestone:"WOOD_TOOLS"};
}

// Progress is a new high-water mark of actual iron, not an API success,
// coal pickup, tool replacement, newly exposed rock, or linear travel.
const ironLeg=16;
function ironSurvey(bot,state) {
  const stock=n(bot,i=>ores.includes(i.name)||i.name==="iron_ingot");
  const s=state.ironSurvey ??= {best:stock,dry:0,next:ironLeg,side:1,recent:[]};
  if (stock>s.best) {
    s.best=stock;
    s.dry=0;
    s.next=ironLeg;
  }
  return s;
}

function rememberCell(survey,p) {
  survey.recent.push(p.toString());
  if (survey.recent.length>64) survey.recent.shift();
}

function openGallery(bot,p) {
  const b=bot.blockAt(p.offset(0,-1,0)), head=bot.blockAt(p.offset(0,1,0));
  return floor(b) && !b.getProperties?.().waterlogged &&
    b.shapes?.some(([x,y,z,X,Y,Z])=>x===0 && y===0 && z===0 && X===1 && Y===1 && Z===1) &&
    air(bot.blockAt(p)) && air(head) && visible(bot,head);
}

// One step descends just one block in the adjacent column. The landing and
// overhead are checked before digging, then checked again before walking.
export async function tunnel(bot,data,state,targetY,survey=null) {
  const here=bot.entity.position.floored();
  noteMineStep(bot,state,data);
  const down=here.y > targetY ? 1 : 0;
  const heading=state.tunnelDir ?? 0;
  if (down) survey=null;
  const branch=survey && survey.dry>=survey.next;
  // Alternate left/right for a staircase in the horizontal plane rather
  // than four successive right turns that would close into a square.
  const turns=branch ? [survey.side,4-survey.side,0] : [0,1,3,2];
  const exclusions=/^(?:bedrock|obsidian|crafting_table|furnace|chest|sand|red_sand|gravel|.*portal.*|spawner|.*_log)$/;
  for (const turn of turns) {
    const dir=(heading+turn)%4, [x,z]=dirs[dir];
    const goal=here.offset(x,-down,z);
    if (survey?.recent.includes(goal.toString())) continue;
    if (!floor(bot.blockAt(goal.offset(0,-1,0)))) continue;
    const cells=Array.from({length:2+down},(_,i)=>here.offset(x,1-i,z));
    if (cells.some(p=>{
      const b=bot.blockAt(p);
      return hazard(b) || exclusions.test(b.name) ||
        dirs.some(([a,c])=>hazard(bot.blockAt(p.offset(a,0,c))));
    })) continue;
    if (/^(?:gravel|red_sand|sand|water|lava)$/.test(bot.blockAt(cells[0].offset(0,1,0))?.name)) continue;
    let failed=false;
    for (const p of cells) {
      const b=bot.blockAt(p);
      if (air(b)) continue;
      if (!visible(bot,b) || !(await mine(bot,data,b)).ok) {failed=true;break;}
    }
    if (failed || !fit(bot,goal)) continue;
    const r=await go(bot,data,goal,0.5,3000);
    state.tunnelDir=r.ok ? dir : survey ? heading : (dir+1)%4;
    let note="";
    if (survey && r.ok && bot.entity.position.floored().equals(goal)) {
      rememberCell(survey,here);
      const best=survey.best;
      if (ironSurvey(bot,state).best===best) {
        survey.dry++;
        if (branch && turn!==0) {
          survey.side=4-turn;
          survey.next=survey.dry+ironLeg-1;
          note=" branch="+dir;
        }
      }
      note+=" ironDry="+survey.dry;
    }
    return {...r,message:"tunnel y="+bot.entity.position.floored().y+note+" "+r.message};
  }
  // A recent stand is not a new destination, but can be the only passage
  // to a fresh gallery. Retry the normal survey first, then step back just
  // one recorded, adjacent cell. Never reward a return as survey progress.
  if (survey && state.phase==="iron" && state.retries>0) {
    const fork=state.mineTrail?.at(-2);
    const back=fork ? dirs.findIndex(([x,z])=>here.offset(x,0,z).equals(fork)) : -1;
    if (back>=0 && survey.recent.includes(fork.toString()) && dirs.some(([x,z])=>{
      const side=fork.offset(x,0,z);
      return !side.equals(here) && !survey.recent.includes(side.toString()) && openGallery(bot,side);
    })) {
      const r=await ironRetreat(bot,data,state,survey,true);
      if (r.ok) {rememberCell(survey,here);state.tunnelDir=back;}
      return r;
    }
  }
  if (!survey) state.tunnelDir=(heading+1)%4;
  markTurn(bot,"blocked");
  return {ok:false,message:"no safe tunnel landing"};
}

async function rock(bot,data,state) {
  const before=n(bot,usableRock);
  const feet=bot.entity.position.floored();
  const b=seen(bot,data,stone,10,140).find(b=>available(state,b) &&
    b.position.y>=feet.y-1 && (b.position.x!==feet.x||b.position.z!==feet.z) &&
    floor(bot.blockAt(b.position.offset(0,-1,0))));
  const r=b ? await gather(bot,data,state,b,usableRock,"rock") : await tunnel(bot,data,state,16);
  if (n(bot,usableRock)>before) r.milestone="STONE_GATHER";
  return r;
}

// A broken pick does not mean returning to the surface. Reuse an existing
// furnace, sword and axe rather than budgeting the entire first kit again.
export function stoneBudget(bot) {
  const extras=[];
  if (!n(bot,"furnace")) extras.push(["furnace",8,0]);
  if (!hasAny(bot,["stone_sword","iron_sword","diamond_sword"])) extras.push(["stone_sword",2,1]);
  // At an advanced pick, two remaining sticks belong to the diamond pick.
  if (!hasAny(bot,["stone_axe","iron_axe","diamond_axe"]) &&
      (!hasAny(bot,pick.slice(0,3)) || n(bot,"stick")>=6)) extras.push(["stone_axe",3,2]);
  return {
    rocks:3+extras.reduce((s,[,cost])=>s+cost,0),
    handles:2+extras.reduce((s,[,,cost])=>s+cost,0),
    extras:extras.map(([name])=>name)
  };
}

export async function phaseStone(bot,data,state) {
  const {rocks,handles,extras}=stoneBudget(bot);
  const reserves=Math.max(n(bot,"cobblestone"),n(bot,"cobbled_deepslate"));
  const bare=!hasAny(bot,pick);
  if (bare && reserves<3) return phaseWood(bot,data,state);
  if (!bare && reserves<rocks) return rock(bot,data,state);
  const minimum=bare && reserves<rocks?2:handles;
  if (handleStock(bot)<minimum) return wood(bot,data,state);
  const r=await sticks(bot,data,minimum);
  if (!r.ok) return r;
  const table=await station(bot,data,"crafting_table");
  if (!table.ok) return table;
  const made=await craft(bot,data,"stone_pickaxe");
  if (!made.ok) return made;
  for (const item of extras) await craft(bot,data,item);
  await packStation(bot,data,"crafting_table");
  return {ok:true,message:"stone pick acquired",milestone:"STONE_TOOLS"};
}

export const ironStock = bot => n(bot,i=>i.name==="iron_ingot" || ores.includes(i.name));

// Do not budget a second bucket or igniter, or a bucket for an already
// collected frame. Stock can include ore; only ingots count when crafting.
function portalIron(bot) {
  const bucket=n(bot,"obsidian")<10 && !hasAny(bot,["bucket","water_bucket"]);
  const lighter=!hasAny(bot,["flint_and_steel","fire_charge"]);
  return {bucket,need:(bucket?3:0)+(lighter?1:0)};
}

async function collectIron(bot,data,state,ore) {
  const r=await gather(bot,data,state,ore,i=>ores.includes(i.name),"raw iron");
  if (r.ok) {ironSurvey(bot,state);r.milestone="IRON_ORE";}
  return r;
}

// Either one flat step to a confirmed junction, or retrace the observed
// descent below the latest Y16 stand to buy back a portal metal shortfall.
async function ironRetreat(bot,data,state,survey,oneStep=false) {
  const trail=state.mineTrail;
  const start=oneStep ? trail.length-2 : trail?.findLastIndex(p=>p.y===16) ?? -1;
  const from=bot.entity.position.floored();
  const stable=p=>bot.game.dimension==="overworld" && bot.health>0 &&
    !state.guard?.status?.().emergency && (oneStep ?
      bot.entity.onGround===true && openGallery(bot,p) : bot.entity.onGround!==false && fit(bot,p));
  if (start<0 || !stable(from) || (oneStep && !stable(trail[start])) || !bot.pathfinder.movements)
    return {ok:false,message:"no confirmed mine return for iron"};
  if (!survey.retreat?.from.equals(from)) survey.retreat={from,tries:0};
  if (survey.retreat.tries>=3) return {ok:false,message:"blocked mine return for iron"};
  survey.retreat.tries++;
  // resupply consumes a copy. Do not lose any breadcrumbs on a failed walk
  // or if the support changed between requesting the route and arrival.
  const leg=trail.slice(start);
  const r=await resupply(bot,data,state,"iron",leg);
  const to=bot.entity.position.floored();
  if (!r.ok || !r.trailStep?.to.equals(to) || !stable(to) || to.equals(from))
    return {ok:false,message:r.ok?"unconfirmed mine return for iron":r.message};
  trail.length=start+leg.length;
  delete survey.retreat;
  return r;
}

// Vanilla uses plank tags per slot; the pinned Mineflayer registry lists
// same-ID variants. Only prepare wood if no available recipe covers the job.
// One log gives enough of one ID for a table or a batch of four sticks.
async function ironPlanks(bot,data,state,item,count=1) {
  if (bot.recipesFor(data.itemsByName[item].id,null,count,null).length) return null;
  const log=bot.inventory.items().find(isLog);
  if (!log) return wood(bot,data,state);
  const made=await craft(bot,data,log.name.replace(/_log$/,"_planks"),4);
  return made.ok ? null : made;
}

// Portal preparation can leave the smelting table behind while seeking
// flint. A supply trip (even a successful one) takes the whole turn.
export async function ironTableSupply(bot,data,state) {
  if (n(bot,"crafting_table") || tableInReach(bot,data) ||
      seen(bot,data,["crafting_table"],4).some(b=>movableTable(bot,b.position))) return null;
  return ironPlanks(bot,data,state,"crafting_table");
}

export async function phaseIron(bot,data,state) {
  const ingots=n(bot,"iron_ingot"), raw=n(bot,i=>ores.includes(i.name));
  const hasPick=hasAny(bot,pick.slice(0,3));
  // Upgrade immediately. Portal preparation calls this skill separately
  // with an existing pick, so the bucket and igniter can wait until then.
  const reserve=portalIron(bot);
  const need=hasPick ? reserve.need : 3;
  if (ingots+raw<need && !state.smelting) {
    const survey=ironSurvey(bot,state);
    const tools=bot.inventory.items().filter(i=>i.name==="stone_pickaxe");
    if (tools.length===1 && tools[0].maxDurability-tools[0].durabilityUsed<=4 &&
        n(bot,usableRock)>=3 && (n(bot,"stick")>=2 || woodValue(bot)>=2) && n(bot,"furnace"))
      return phaseStone(bot,data,state);
    const ore=seen(bot,data,iron,20).find(b=>available(state,b));
    if (ore) return collectIron(bot,data,state,ore);
    if (n(bot,"coal")<3) {
      const fuel=seen(bot,data,coal,12).find(b=>available(state,b));
      if (fuel) return gather(bot,data,state,fuel,i=>i.name==="coal","coal");
    }
    if (!hasPick && !n(bot,"stone_pickaxe")) return phaseStone(bot,data,state);
    if (hasPick && Math.floor(bot.entity.position.y)<16) return ironRetreat(bot,data,state,survey);
    return tunnel(bot,data,state,16,survey);
  }
  delete state.ironSurvey;
  if (ingots<need && !n(bot,"furnace") && !seen(bot,data,["furnace"],4).length &&
      Math.max(n(bot,"cobblestone"),n(bot,"cobbled_deepslate"),n(bot,"blackstone"))<8)
    return rock(bot,data,state);
  if (!hasPick && n(bot,"stick")<2) {
    // Reserve the handle before wood is offered as fuel.
    const prep=await ironPlanks(bot,data,state,"stick",4);
    if (prep) return prep;
    const handle=await craft(bot,data,"stick",4);
    if (!handle.ok) return handle;
  }
  const supply=await ironTableSupply(bot,data,state);
  if (supply) return supply;
  const table=await station(bot,data,"crafting_table");
  if (!table.ok) return table;
  if (ingots<need) {
    const stove=await station(bot,data,"furnace");
    if (!stove.ok) return stove;
    const input=state.smelting ?? ores.find(name=>n(bot,name)>0);
    if (!input) return {ok:false,message:"iron lost"};
    const fuel=bot.inventory.items().filter(i=>isPlank(i)||isLog(i)).sort((a,b)=>b.count-a.count)[0];
    const action={type:"smelt",input,output:"iron_ingot",count:Math.min(8,need-ingots),
      // Never let generic fuel fallback burn the last sticks. An absent
      // coal stack is fine if a retry finds enough heat/output in the stove.
      fuel:n(bot,"coal") ? "coal" : n(bot,"charcoal") ? "charcoal" : fuel?.name ?? "coal",
      ...stove.block.position};
    state.smelting=input;
    markTurn(bot,"smelt",stove.block.position);
    const r=await executeAction(bot,action,data);
    if (n(bot,"iron_ingot")>ingots) {
      if (r.ok) markTurn(bot,"ironOutput");
      state.smelting=null; r.milestone="IRON_SMELT";
    }
    if (!r.ok && /fuel|no .*smelt/.test(r.message)) {
      state.smelting=null;
      if (woodValue(bot)>5) await planks(bot,data,5);
      else return wood(bot,data,state);
    }
    return r;
  }
  if (!hasPick) {
    const made=await craft(bot,data,"iron_pickaxe");
    if (!made.ok) return made;
  }
  if (hasPick && reserve.bucket) {
    const made=await craft(bot,data,"bucket");
    if (!made.ok) return made;
  }
  if (hasPick && !n(bot,"shield") && n(bot,"iron_ingot")>=2 && (await planks(bot,data,6)).ok) await craft(bot,data,"shield");
  await packStation(bot,data,"furnace");
  await packStation(bot,data,"crafting_table");
  return hasPick ? {ok:true,message:"portal iron ready"} : {ok:true,message:"iron pick acquired",milestone:"IRON_GEAR"};
}

export async function phaseDiamond(bot,data,state) {
  if (n(bot,"diamond")<3) {
    let top;
    const ore=seen(bot,data,diamonds,20,96,(b,target)=>{
      if (visible(b,target)) return true;
      if (!top && diamondTop(b,target) && available(state,target)) top=target;
      return false;
    }).find(b=>available(state,b));
    if (!ore && !top) {
      // One optional leg for the whole run, after the first pick. Visible
      // diamonds win. A denied action also spends its attempt; never try
      // to "ascend" with the horizontal tunnel routine below Y16.
      const attempts=state.portalReserveAttempts ?? 0;
      if (attempts<ironLeg && ironStock(bot)<portalIron(bot).need) {
        const exposed=seen(bot,data,iron,4).find(b=>available(state,b) &&
          center(b.position).distanceTo(eyes(bot))<=4);
        if (exposed || Math.floor(bot.entity.position.y)===16) {
          state.portalReserveAttempts=attempts+1;
          const r=exposed ? await collectIron(bot,data,state,exposed)
            : await tunnel(bot,data,state,16,ironSurvey(bot,state));
          return {...r,message:"portal reserve "+(attempts+1)+"/"+ironLeg+": "+r.message};
        }
      }
      // Preserve the iron pick for diamond ore by replacing a spent stone
      // tool, provided materials for the diamond pick will remain.
      if (!n(bot,"stone_pickaxe") && hasAny(bot,["stone_sword","iron_sword"]) &&
          n(bot,"furnace") && n(bot,usableRock)>=3 &&
          handleStock(bot)>=4)
        return phaseStone(bot,data,state);
      markTurn(bot,"oreWork","seek");
      return tunnel(bot,data,state,-53);
    }
    markTurn(bot,"oreWork","target");
    const r=await gather(bot,data,state,ore??top,i=>i.name==="diamond","diamonds",ore ? undefined : {
      diamondTop:true,interrupted:()=>{
        const status=state.guard?.status?.();
        return state.proof?.invalid || status?.emergency || status?.needsFood;
      }
    });
    if (r.ok) r.milestone="DIAMOND_ORE";
    return r;
  }
  if (handleStock(bot)<2) {
    markTurn(bot,"oreWork","handles");
    return wood(bot,data,state);
  }
  const handle=await sticks(bot,data);
  if (!handle.ok) return handle;
  const table=await station(bot,data,"crafting_table");
  if (!table.ok) return table;
  const made=await craft(bot,data,"diamond_pickaxe");
  if (!made.ok) return made;
  await packStation(bot,data,"crafting_table");
  return {ok:true,message:"diamond pick acquired",milestone:"DIAMOND_GEAR"};
}
