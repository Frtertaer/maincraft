/**
 * Only the End stage, for its own bench: the stand (tools/live, --stage end) hands out the kit and the place.
 *   node ../tools/live/run.mjs --stage end --cmd "node bot/src/end.js" --seeds 1,2 --lanes 2 --hardcore
 */
import { connect } from "./core/agent.js";
import { Journal } from "./core/journal.js";
import { Runner } from "./core/stage.js";
import { wall } from "./core/warp.js";
import dragon from "./stages/dragon.js";

process.env.END_DEBUG ??= "1"; // the full log: every death is read from it
const env = process.env;
const out = env.LIVE_OUT ?? null;
const journal = new Journal({ file: out ? `${out}/journal.jsonl` : null });
process.on("SIGINT", () => process.exit(0));
process.on("unhandledRejection", (e) => journal.log("lib", { what: "unhandled", error: String(e?.stack ?? e).slice(0, 400) }));
const c = await connect({ host: env.MC_HOST ?? "127.0.0.1", port: Number(env.MC_PORT ?? 25565), username: env.MC_USERNAME ?? "Mole", version: env.MC_VERSION ?? "1.21.1", journal, hardcore: !!env.MC_HARDCORE });
c.exitEnd = env.END_EXIT === "1";
const r = await new Runner(c, [dragon]).run();
console.log(`RESULT ${JSON.stringify(r)}`);
wall.setTimeout(() => process.exit(r.ok ? 0 : 2), r.ok ? 20000 : 300);
