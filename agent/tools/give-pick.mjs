import mineflayer from "mineflayer";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  await new Promise(r => setTimeout(r, 1500));
  bot.chat("/give OpusBot minecraft:diamond_pickaxe 1");
  setTimeout(() => { console.log("sent give"); bot.quit(); process.exit(0); }, 4000);
});
bot.on("error", e => { console.log("ERR", e.message); process.exit(1); });
