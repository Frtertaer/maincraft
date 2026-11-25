import mineflayer from "mineflayer";
const bot = mineflayer.createBot({ host: "127.0.0.1", port: 25565, username: "PoolProbe", version: "1.21.1" });
bot.once("spawn", async () => {
  bot.chat("/gamemode spectator PoolProbe");
  await new Promise((r) => setTimeout(r, 800));
  bot.chat("/execute in minecraft:the_nether run tp OpusBot 177.5 111 -159.5");
  await new Promise((r) => setTimeout(r, 1500));
  bot.end(); process.exit(0);
});
setTimeout(() => process.exit(1), 30000);
