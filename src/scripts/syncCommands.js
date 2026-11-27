import "dotenv/config";
import { Client, Collection, GatewayIntentBits } from "discord.js";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { syncGuildCommands } from "../services/commandSync.js";

if (!process.env.DISCORD_TOKEN) {
  throw new Error("DISCORD_TOKEN est absent du fichier .env");
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const commandsDir = join(scriptDir, "..", "commands");
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.commands = new Collection();

for (const file of readdirSync(commandsDir).filter((entry) => entry.endsWith(".js"))) {
  const loaded = await import(pathToFileURL(join(commandsDir, file)).href);
  if (loaded.default?.data && loaded.default?.execute) {
    client.commands.set(loaded.default.data.name, loaded.default);
  }
}

client.once("clientReady", async () => {
  try {
    const guilds = [...client.guilds.cache.values()];
    console.log(`[commands] bot présent sur ${guilds.length} serveur(s)`);
    for (const guild of guilds) {
      try {
        await syncGuildCommands(client, guild);
      } catch (error) {
        console.error(`[commands] échec sur ${guild.name}: ${error.message}`);
      }
    }
  } finally {
    client.destroy();
  }
});

await client.login(process.env.DISCORD_TOKEN);
