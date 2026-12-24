/** node bench/lab.mjs <port> <script.mjs>: joins the lab server and runs `export default async (c, op) => {}`; op("give Mole ...") goes to the console. */
import { writeFileSync, openSync, writeSync, closeSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { connect } from "../src/core/agent.js";
import { Journal } from "../src/core/journal.js";
const [port, file, ...rest] = process.argv.slice(2);
const op = (cmd) => { const fd = openSync(`/home/claude/srv/lab-${port}/console`, "w"); writeSync(fd, cmd + "\n"); closeSync(fd); };
for (const g of ["time set day", "gamerule doDaylightCycle false", "gamerule doMobSpawning false", "kill @e[type=!player]", "gamemode survival @a"]) op(g);
const c = await connect({ port: Number(port), version: "1.21.1", journal: new Journal() });
try {
  await (await import(pathToFileURL(resolve(file)).href)).default(c, op, rest);
  console.log("LAB done", JSON.stringify(c.spent));
} catch (e) { console.log("LAB error", e?.stack ?? e); }
process.exit(0);
