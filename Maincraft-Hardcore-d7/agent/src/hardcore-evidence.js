import timers from "node:timers/promises";

/**
 * A clear is not inferred from client entity visibility.  Track only server
 * events after joining a fresh world.  No reads of the world or its seed.
 */
// Separate from win evidence: play login and the first high-level spawn are
// earlier than LOGIN validation and the later empty-inventory SPAWN record.
// Keep only booleans and exact native codes, never a server's text or IDs.
export function observeClientStart(bot) {
  let login=false, spawn=false;
  bot._client.prependOnceListener("login",()=>{login=true;});
  bot.prependOnceListener("spawn",()=>{spawn=true;});
  return (reason,error,stage)=>{
    if (!["error","run error","kicked","disconnected","spawn timeout"].includes(reason)) return;
    let code=null;
    if (reason==="error"||reason==="run error") {
      try {
        const c=error?.code;
        if (["ECONNREFUSED","ECONNRESET","ETIMEDOUT"].includes(c)) code=c;
      } catch { /* An unexpected error object must not hide the first exit. */ }
    }
    return {login,spawn,code,stage:["chunks","setup","running"].includes(stage)?stage:"joining"};
  };
}

export function observeRun(bot, log = () => {}) {
  const proof = { hardcore: false, survival: false, hard: false, deaths: 0,
    wentToEnd: false, killAdvancement: false, credits: false, invalid: null,
    commandsBlocked: 0 };
  const inEnd = () => /^(?:minecraft:)?the_end$/.test(bot.game?.dimension || "");
  const invalidate = reason => {
    if (!proof.invalid) { proof.invalid = reason; log("INVALID " + reason); }
  };
  const record = key => { if (!proof[key]) { proof[key] = true; log("EVIDENCE " + key); } };
  const client = bot._client;
  const startedAt = Date.now(); // The isolated Paper JVM and this client share a host clock.
  let loggedIn = false;
  // 1.21.1 stores isHardcore on Login, NOT inside SpawnInfo; reading
  // bot.game.hardcore alone yields false with mineflayer 4.37.1.
  client.on("login", packet => {
    if (loggedIn) return invalidate("second play login");
    loggedIn = true;
    proof.hardcore = packet.isHardcore === true;
    proof.survival = ["survival", 0].includes(packet.worldState?.gamemode);
    if (!proof.hardcore || !proof.survival) invalidate("requires hardcore + survival login");
    if (packet.worldState?.isFlat || packet.worldState?.isDebug) invalidate("requires normal terrain");
  });
  client.on("difficulty", packet => {
    proof.hard = packet.difficulty === 3 || packet.difficulty === "hard";
    if (!proof.hard) invalidate("requires hard difficulty");
  });
  bot.on("game", () => {
    if (bot.game?.gameMode && bot.game.gameMode !== "survival") invalidate("left survival mode");
    if (inEnd()) record("wentToEnd");
  });
  // One life. A single death can fire all three notifications. Mineflayer can
  // suppress the high-level event just after a dimension respawn.
  const died = () => { proof.deaths = 1; invalidate("death"); };
  bot.on("death", died);
  client.on("update_health", p => { if (Number.isFinite(p?.health) && p.health <= 0) died(); });
  client.on("death_combat_event", p => { if (Number.isInteger(p?.playerId) && p.playerId === bot.entity?.id) died(); });
  const uuid = id => id?.replaceAll("-", "").toLowerCase();
  bot.on("playerJoined", player => {
    if ((player?.username && player.username !== bot.username) ||
        (player?.uuid && client.uuid && uuid(player.uuid) !== uuid(client.uuid))) invalidate("another player joined");
  });
  client.on("advancements", packet => {
    const kill = packet.progressMapping?.find(x => x.key === "minecraft:end/kill_dragon");
    if (!kill?.value?.some(c => c.criterionProgress != null)) return;
    if (packet.reset || !proof.wentToEnd || !inEnd()) return invalidate("preexisting dragon advancement");
    // Vanilla 1.21.1 end/kill_dragon has exactly one player_killed_entity
    // criterion. The wire value is the grant time (epoch milliseconds, i64).
    const [criterion] = kill.value;
    const at = Number(criterion?.criterionProgress);
    if (kill.value.length !== 1 || criterion?.criterionIdentifier !== "killed_dragon" ||
        !Number.isSafeInteger(at) || at < startedAt || at > Date.now())
      return invalidate("unexpected dragon criterion or grant time");
    record("killAdvancement");
  });
  client.on("game_state_change", packet => {
    // Paper 1.21.1 #133: ServerPlayer.showEndCredits sends WIN_GAME, 0.0F
    // while still in the End. The protocol calls this float "gameMode".
    if (packet.reason !== 4) return;
    if (!Object.is(packet.gameMode, 0) || !inEnd() || !proof.killAdvancement) return invalidate("unverified credits");
    record("credits");
  });
  // This entrypoint never needs a chat message, a slash command or a command
  // block. Fail the trial if any legacy or plugin code tries to send one.
  const write = client.write.bind(client);
  client.write = (name, packet, ...args) => {
    if (/^(?:chat|chat_message|chat_command|chat_command_signed|signed_chat_command|update_command_block|update_command_block_minecart)$/.test(name)) {
      proof.commandsBlocked++;
      invalidate("outbound chat/command blocked");
      return;
    }
    return write(name, packet, ...args);
  };
  return proof;
}

export function verifiedClear(proof) {
  return !!(proof?.hardcore && proof.survival && proof.hard && proof.deaths === 0 &&
    proof.commandsBlocked === 0 && !proof.invalid && proof.wentToEnd &&
    proof.killAdvancement && proof.credits);
}

// Passive telemetry, sampled in the bot's current field of view. No head turns,
// routing decisions, coordinates, names of other players or hidden entities.
export function observeEncounters(bot,data,log=()=>{}) {
  const reported=new WeakSet();
  const counts=Object.create(null);
  const kinds=new Set(["animal","hostile","mob","passive","ambient","water_creature"]);
  let next=0;
  function sample() {
    const me=bot.entity;
    if (!me?.position || !Number.isFinite(me.yaw) || !Number.isFinite(me.pitch)) return;
    const origin=me.position.offset(0,me.eyeHeight||1.62,0);
    const horizontal=Math.cos(me.pitch);
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e===me || e.isValid===false || reported.has(e)) continue;
      const def=data.entitiesByName[e.name];
      if (!def || !kinds.has(def.type)) continue;
      const delta=e.position.offset(0,Math.min((e.height||def.height||1)/2,1.3),0).minus(origin);
      const distance=delta.norm();
      if (distance<0.05 || distance>20) continue;
      const u=delta.unit();
      const dot=-u.x*Math.sin(me.yaw)*horizontal + u.y*Math.sin(me.pitch) - u.z*Math.cos(me.yaw)*horizontal;
      if (dot<Math.cos(35*Math.PI/180) || bot.world.raycast(origin,u,distance)) continue;
      reported.add(e);
      const key=bot.game.dimension+":"+def.name;
      counts[key]=(counts[key]||0)+1;
      if (counts[key]===1) log("SIGHTING",key,"category="+def.type,"distance="+distance.toFixed(1));
    }
  }
  const onTick=()=>{
    if (Date.now()<next) return;
    next=Date.now()+500;
    sample();
  };
  bot.on("physicsTick",onTick);
  return {counts,sample,stop:()=>bot.off("physicsTick",onTick)};
}

// Mineflayer 4.37.1 emits spawn on update_health. Only forcedMove follows
// the server's position; login already sets entity.height at the default origin.
// Use live columns and real collision shapes, never a remembered load event.
export function observeLanding(bot) {
  const cancel=new AbortController();
  let world, tick=false, reset=false, until;
  const move=()=>{world??=bot.world; tick=false;};
  const stepped=()=>{tick=true;};
  // update_light alone can allocate an all-air column. Observe real 1.21.1
  // terrain before spawn, even if our listener runs before the blocks plugin.
  const terrain=new Map();
  const key=(x,z)=>x+":"+z;
  let pending;
  const clear=()=>{pending=null;};
  function request({x,z,chunkData}) {
    clear();
    if (!Number.isInteger(x) || !Number.isInteger(z)) return;
    terrain.delete(key(x,z));
    if (Buffer.isBuffer(chunkData) && chunkData.length) pending=key(x,z);
  }
  function mapped(corner) {
    if (!pending || !corner) return;
    const x=Math.floor(corner.x/16), z=Math.floor(corner.z/16);
    if (pending!==key(x,z)) return;
    const column=bot.world?.getColumn(x,z);
    if (column) terrain.set(pending,column);
    clear();
    const p=bot.entity?.position;
    if (p && Math.abs(x-Math.floor(p.x/16))<=1 && Math.abs(z-Math.floor(p.z/16))<=1)
      tick=false;
  }
  function forget({chunkX,chunkZ}) {
    clear();terrain.delete(key(chunkX,chunkZ));
    tick=false;
  }
  function unload(corner) {
    clear();
    if (!corner) terrain.clear();
    else terrain.delete(key(Math.floor(corner.x/16),Math.floor(corner.z/16)));
    tick=false;
  }
  const respawn=()=>{reset=true;};
  bot.on("forcedMove",move);
  bot.on("physicsTick",stepped);
  bot.on("chunkColumnUnload",unload);
  bot._client.prependListener("map_chunk",request);
  bot._client.prependListener("update_light",clear);
  bot.on("chunkColumnLoad",mapped);
  bot.on("error",clear);
  bot._client.on("unload_chunk",forget);
  bot._client.on("respawn",respawn);
  function stop() {
    cancel.abort();
    bot.off("forcedMove",move);
    bot.off("physicsTick",stepped);
    bot.off("chunkColumnUnload",unload);
    bot._client.off("map_chunk",request);
    bot._client.off("update_light",clear);
    bot.off("chunkColumnLoad",mapped);
    bot.off("error",clear);
    bot._client.off("unload_chunk",forget);
    bot._client.off("respawn",respawn);
    clear();terrain.clear();
  }
  function ready() {
    if (cancel.signal.aborted || reset || (world && world!==bot.world) ||
        bot.game.dimension!=="overworld" || performance.now()>=until)
      throw Error("landing unavailable");
    const e=bot.entity, p=e?.position;
    if (!world || !tick || !bot.isAlive || !(bot.health>0) ||
        !p || ![p.x,p.y,p.z].every(v=>Number.isFinite(v) && Math.abs(v)<=30000000)) return false;
    const cx=Math.floor(p.x/16), cz=Math.floor(p.z/16);
    for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) {
      const col=terrain.get(key(cx+i,cz+j));
      if (!col || world.getColumn(cx+i,cz+j)!==col) return false;
    }
    // 1.21.1 standing player. Include both sides of edges, slabs and tall
    // shapes such as fences. No solid floor is required while actually swimming.
    const eps=1e-6, x0=p.x-.3+eps, x1=p.x+.3-eps, z0=p.z-.3+eps, z1=p.z+.3-eps;
    const cursor=p.floored(); // fresh Vec3; never move the player
    let support=false;
    for(let x=Math.floor(x0);x<=Math.floor(x1);x++)
      for(let z=Math.floor(z0);z<=Math.floor(z1);z++)
        for(let y=Math.floor(p.y)-1;y<=Math.floor(p.y+1.8-eps);y++) {
          const b=bot.blockAt(cursor.set(x,y,z),false);
          if (!Array.isArray(b?.shapes)) return false;
          if (y+1>p.y+eps && ((e.isInWater && (b.isWaterlogged ||
              ["water","seagrass","tall_seagrass","kelp","kelp_plant","bubble_column"].includes(b.name))) ||
              (e.isInLava && b.name==="lava"))) support=true;
          for(const [minX,minY,minZ,maxX,maxY,maxZ] of b.shapes) {
            if (x+maxX<=x0 || x+minX>=x1 || z+maxZ<=z0 || z+minZ>=z1) continue;
            if (y+maxY>p.y+eps && y+minY<p.y+1.8-eps) return false;
            if (e.onGround && Math.abs(y+maxY-p.y)<=eps) support=true;
          }
        }
    return support;
  }
  async function wait() {
    until??=performance.now()+20000;
    while (!ready()) await timers.setTimeout(Math.min(100,Math.max(1,until-performance.now())),undefined,{signal:cancel.signal});
  }
  return {wait,ready,stop};
}
