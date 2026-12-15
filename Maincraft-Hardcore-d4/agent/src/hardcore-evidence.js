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
    if (packet.reason !== 4 && packet.reason !== "win_game") return;
    if (packet.gameMode !== 1 || !inEnd() || !proof.killAdvancement) return invalidate("unverified credits");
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
