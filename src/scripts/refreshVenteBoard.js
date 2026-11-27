import "dotenv/config";
import { Client, GatewayIntentBits } from "discord.js";
import { refreshVenteSessionBoard } from "../services/vente.js";

const guildId = process.argv[2];
if (!guildId) throw new Error("Usage : node src/scripts/refreshVenteBoard.js <ID_SERVEUR>");
if (!process.env.DISCORD_TOKEN) throw new Error("DISCORD_TOKEN absent du fichier .env");

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once("clientReady", async () => {
  try {
    const updated = await refreshVenteSessionBoard(client, guildId);
    if (!updated) throw new Error("Aucune session enregistrée pour ce serveur.");
    console.log("[vente] embed de la session active actualisé.");
  } catch (error) {
    console.error("[vente] actualisation impossible:", error.message);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

await client.login(process.env.DISCORD_TOKEN);
