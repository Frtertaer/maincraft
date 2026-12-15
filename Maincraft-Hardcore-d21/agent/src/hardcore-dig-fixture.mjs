/** Test support only: admit pre-existing simulated terrain clients to the
 * production digResource wrapper. Keep their modeled dig, tool, wire and
 * world callbacks; authoritative owner/timing checks use the real plugin in
 * the native comparator, never these mocked callbacks. Not snapshotted. */
import nativeDig from "./hardcore-digging.cjs";

export function prepareDigFixture(bot) {
  const keys=["targetDigBlock","targetDigFace","lastDigTime","_getBlockAtEyeLevel",
    "dig","stopDigging","canDigBlock","digTime"];
  const saved=keys.map(k=>[k,Object.getOwnPropertyDescriptor(bot,k)]);
  const death=bot.rawListeners("death");
  nativeDig(bot);
  for(const [k,d] of saved) {
    if(d) Object.defineProperty(bot,k,d);
    else delete bot[k];
  }
  for(const listener of bot.rawListeners("death")) if(!death.includes(listener)) bot.off("death",listener);
}
