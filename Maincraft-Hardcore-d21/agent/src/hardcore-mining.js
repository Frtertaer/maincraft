/** Keep Mineflayer's standard dig lifecycle. No packet writes or world edits. */
import { markTurn } from "./hardcore-stall.js";
import { setTimeout as sleep } from "node:timers/promises";
import nativeDig from "./hardcore-digging.cjs";

const pickaxeBlocks=new WeakMap();
const resources=new Map([
  ["obsidian","obsidian"],["iron_ore","raw_iron"],["deepslate_iron_ore","raw_iron"],
  ["diamond_ore","diamond"],["deepslate_diamond_ore","diamond"],
  ["copper_ore","raw_copper"],["deepslate_copper_ore","raw_copper"]
]);

// Attach before configuration; a new server tag list replaces the old one.
export function observeMiningTags(bot) {
  function tags(packet) {
    const group=packet.tags?.find(g=>g.tagType==="minecraft:block");
    const ids=group?.tags?.find(t=>t.tagName==="minecraft:mineable/pickaxe")?.entries;
    pickaxeBlocks.set(bot,new Set(Array.isArray(ids)?ids:[]));
  }
  bot._client.on("tags",tags);
  return ()=>{
    bot._client.off("tags",tags);
    pickaxeBlocks.delete(bot);
  };
}

// The 1.21.1 registry can place the *minimum tier* exclusion in the
// *effective material* field. A per-action copy restores only that field,
// only when the server itself supplies the matching mineable/pickaxe tag.
// Hardness, harvestTools, held item, status effects and player pose stay real.
export function miningTarget(bot,block) {
  if (bot.version!=="1.21.1" || !resources.has(block.name) ||
      block.material!=="incorrect_for_wooden_tool" || !pickaxeBlocks.get(bot)?.has(block.type))
    return block;
  return Object.assign(Object.create(Object.getPrototypeOf(block)),block,{material:"mineable/pickaxe"});
}

// Mineflayer 4.37 predicts local air after its own timer fires. For a
// resource, require the server's block update or an actual matching gain,
// not that prediction alone. Normal gather() still requires an inventory gain.
export async function digResource(bot,data,target,{reportAir=false,lookedAtTop=false}={}) {
  const pos=target.position, drop=resources.get(target.name);
  const stack=()=>bot.inventory.items().reduce((s,i)=>s+(i.name===drop?i.count:0),0);
  const before=drop?stack():0;
  let observed=false, timer, lease;
  const air=id=>["air","cave_air","void_air"].includes(data.blocksByStateId?.[id]?.name);
  const single=({location,type})=>{ if (location && pos.equals(location)) observed=air(type); };
  const batch=({chunkCoordinates:c,records})=>{
    if (!c || (pos.x>>4)!==c.x || (pos.y>>4)!==c.y || (pos.z>>4)!==c.z) return;
    const local=((pos.x&15)<<8)|((pos.z&15)<<4)|(pos.y&15);
    for(const entry of records) if ((entry&4095)===local) observed=air(entry>>>12);
  };
  const watch=(drop || (reportAir && bot._client)) && bot.version==="1.21.1";
  // A missing tag can mean an ordinary 75 s library estimate for obsidian.
  // Never send completion ourselves or stop the native dig early to speed up.
  const estimate=watch && drop ? bot.digTime(target) : 0;
  if (!Number.isFinite(estimate) || estimate>85000)
    return {ok:false,message:"wait for safe mining conditions: "+target.name};
  if (watch) {
    bot._client.on("block_change",single);
    bot._client.on("multi_block_change",batch);
  }
  try {
    // The guard forwards this opaque lease through the ordinary dig method.
    // The module refuses a client where its native plugin was not installed.
    if (typeof nativeDig.createDigLease!=="function" || typeof nativeDig.retireDigLease!=="function")
      return {ok:false,message:"owned native digging unavailable"};
    lease=nativeDig.createDigLease(bot);
    if (!lease) return {ok:false,message:"owned native digging unavailable"};
    const work=bot.dig(target,lookedAtTop?"ignore":undefined,undefined,lease);
    await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("dig timeout")),Math.max(15000,estimate+5000));
    })]);
    clearTimeout(timer);
    if (watch) {
      // Non-resource portal cuts may report progress, never substitute a drop
      // or local prediction. If silent, preserve the normal terrain fallback.
      for (let i=0;i<(drop?24:4) && !observed && (!drop || stack()<=before) && bot.health>0;i++) await sleep(50);
      if (drop && !observed && stack()<=before) return {ok:false,message:"unconfirmed break: "+target.name};
    }
    const now=bot.blockAt(pos);
    if (!now || now.type===target.type) return {ok:false,message:"block still present or unloaded: "+target.name};
    if (observed && drop==="raw_iron" && air(now.stateId)) markTurn(bot,"ironBreak",before);
    const result={ok:true,message:"mined "+target.name};
    if (reportAir && observed && air(now.stateId)) result.airAt=pos;
    return result;
  } catch(err) {
    if (lease) {
      // The timeout can occur before look finishes; this retires that invocation
      // without sampling or stopping a different dig that now owns the client.
      try { nativeDig.retireDigLease(bot,lease); }
      catch { return {ok:false,message:"owned dig retirement failed"}; }
    }
    return {ok:false,message:err.message};
  } finally {
    clearTimeout(timer);
    if (watch) {
      bot._client.off("block_change",single);
      bot._client.off("multi_block_change",batch);
    }
  }
}
