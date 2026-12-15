/**
 * Goal arbitration is independent of the skills. Replan from observable state
 * after each action instead of blindly advancing when an API returns success.
 */
import { markTurn } from "./hardcore-stall.js";
import { resupply } from "./hardcore-resupply.js";
import { verifiedClear } from "./hardcore-evidence.js";
import { countItem as count, hasAny } from "./hardcore-primitives.js";
import { phaseWood, phaseStone, phaseIron, phaseDiamond, ironStock } from "./hardcore-overworld.js";
export { countItem, hasAny } from "./hardcore-primitives.js";
export const PHASES = Object.freeze(["wood","stone","iron","diamond","portal","blaze","nether","pearls","eyes","stronghold","dragon","clear"]);

export function planNext(bot,state={}) {
  const phase = (name,need,amount=1) => ({phase:name,need,amount});
  const dim=String(bot.game?.dimension || "").replace(/^minecraft:/,"");
  if (verifiedClear(state.proof)) return phase("clear","verified credits",0);
  if (dim==="the_end") return phase("dragon",state.proof?.killAdvancement?"return portal":"dragon");
  const missing=Math.max(0,(state.eyesNeeded ?? 16)-count(bot,"ender_eye"));
  const powder=count(bot,"blaze_powder")+2*count(bot,"blaze_rod");
  const pearls=count(bot,"ender_pearl");
  if (dim==="the_nether" || dim==="nether") {
    return powder<missing ? phase("blaze","blaze_rod", Math.ceil((missing-powder)/2))
      : phase("nether","return to overworld");
  }
  if (state.tracking || !missing) return phase("stronghold","portal room");
  if (powder>=missing) return pearls<missing ? phase("pearls","ender_pearl",missing-pearls)
    : phase("eyes","ender_eye",missing);
  if (state.frame || state.portal || (count(bot,"obsidian")>=10 && hasAny(bot,["flint_and_steel","fire_charge"])))
    return phase("portal","enter nether");
  if (hasAny(bot,["diamond_pickaxe","netherite_pickaxe"])) return phase("portal","obsidian",Math.max(0,10-count(bot,"obsidian")));
  if (count(bot,"iron_pickaxe")) return phase("diamond","diamond",Math.max(0,3-count(bot,"diamond")));
  if (count(bot,"stone_pickaxe") || ironStock(bot)>=3 || state.smelting) return phase("iron","iron_pickaxe");
  if (count(bot,"wooden_pickaxe") || count(bot,"cobblestone")>=3 || count(bot,"cobbled_deepslate")>=3)
    return phase("stone","stone_pickaxe");
  return phase("wood","wooden_pickaxe");
}
export const detectPhase = (bot,state) => planNext(bot,state).phase;

const skills = Object.freeze({
  wood:phaseWood, stone:phaseStone, iron:phaseIron, diamond:phaseDiamond,
  portal:async (...args)=>(await import("./hardcore-nether.js")).phasePortal(...args),
  blaze:async (...args)=>(await import("./hardcore-nether.js")).phaseNetherBlaze(...args),
  nether:async (...args)=>(await import("./hardcore-nether.js")).phaseReturn(...args),
  pearls:async (...args)=>(await import("./hardcore-nether.js")).phasePearls(...args),
  eyes:async (...args)=>(await import("./hardcore-nether.js")).phaseEyes(...args),
  stronghold:async (...args)=>(await import("./hardcore-stronghold.js")).phaseStronghold(...args),
  dragon:async (...args)=>(await import("./hardcore-end.js")).phaseDragon(...args),
  clear:()=>({ok:true,message:"verified credits",milestone:"CLEAR"})
});

export async function progressionStep(bot,data,state={},log=()=>{}) {
  markTurn(bot,"turnEntered");
  if (!bot?.entity || bot.health<=0 || state.proof?.invalid) return {ok:false,phase:"stop",message:"run inactive"};
  const safety=state.guard?.status?.();
  if (safety?.emergency) return {ok:false,phase:"interrupt",message:"survival interrupt"};
  const goal=planNext(bot,state);
  if (goal.phase!==state.phase) {
    log("GOAL",JSON.stringify(goal));
    state.retries=0;
    if (goal.phase==="dragon") state.combat?.setMode("off");
  }
  state.steps=(state.steps||0)+1;
  state.phase=goal.phase;
  state.goal=goal;
  let result;
  if (bot.game.dimension!=="overworld") delete state.mineTrail;
  const hungry=safety?.needsFood && bot.game.dimension==="overworld" &&
    ["wood","stone","iron","diamond","portal"].includes(goal.phase);
  try {
    result=hungry ? await resupply(bot,data,state,"food") : await skills[goal.phase](bot,data,state,log);
  }
  catch(err) {
    markTurn(bot,"turnCaught");
    result={ok:false,message:err?.message || String(err)};
  }
  if (hungry) markTurn(bot,"food");
  state.retries=result.ok ? 0 : (state.retries||0)+1;
  return {...goal,...result,retries:state.retries};
}
