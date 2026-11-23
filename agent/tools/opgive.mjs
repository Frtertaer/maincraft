// One-shot op helper: joins as OpGiver (ops.json level 4), runs the given
// server commands via chat, prints results, and leaves.
// Usage: node tools/opgive.mjs "cmd1" "cmd2" ...
import mineflayer from "mineflayer";

const cmds = process.argv.slice(2);
if (!cmds.length) {
  console.log("usage: node tools/opgive.mjs \"cmd1\" ...");
  process.exit(1);
}

const bot = mineflayer.createBot({
  host: "127.0.0.1",
  port: 25565,
  username: "OpGiver",
  auth: "offline",
  version: "1.21.1",
});

const out = [];
bot.once("spawn", () => {
  console.log("OpGiver spawned");
  let i = 0;
  const next = () => {
    if (i >= cmds.length) {
      setTimeout(() => {
        console.log("done");
        bot.end();
        process.exit(0);
      }, 1500);
      return;
    }
    const c = cmds[i++];
    console.log(">", c);
    bot.chat("/" + c.replace(/^\/+/, ""));
    setTimeout(next, 700);
  };
  next();
});
bot.on("error", (e) => {
  console.log("err", e.message);
  process.exit(1);
});
bot.on("kicked", (r) => {
  console.log("kicked", r);
  process.exit(1);
});
setTimeout(() => {
  console.log("timeout");
  process.exit(1);
}, 30000);
