import "dotenv/config";
import { Client, GatewayIntentBits } from "discord.js";
import { ensureRaidPanel } from "../services/raidPanel.js";

if (!process.env.DISCORD_TOKEN) throw new Error("DISCORD_TOKEN absent du fichier .env");

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once("clientReady", async () => {
  try {
    await ensureRaidPanel(client);
  } catch (error) {
    console.error("[raid] publication impossible:", error.message);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

await client.login(process.env.DISCORD_TOKEN);
