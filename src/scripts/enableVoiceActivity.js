import "dotenv/config";
import fs from "node:fs";
import { Client, GatewayIntentBits } from "discord.js";
import { enableSessionVoiceActivity } from "../services/voiceMonitor.js";

const guildId = process.argv[2];
if (!guildId) throw new Error("Usage : node src/scripts/enableVoiceActivity.js <ID_SERVEUR>");
if (!process.env.DISCORD_TOKEN) throw new Error("DISCORD_TOKEN absent du fichier .env");

const sessionsFile = new URL("../../vente_sessions.json", import.meta.url);
const sessions = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
const session = sessions[guildId];
if (!session || !["open", "closed"].includes(session.status)) {
  throw new Error("Aucune session vocale active pour ce serveur.");
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once("clientReady", async () => {
  try {
    await enableSessionVoiceActivity(client, session);
    console.log("[voice] activité vocale activée pour le rôle de la session.");
  } catch (error) {
    console.error("[voice] modification impossible:", error.message);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

await client.login(process.env.DISCORD_TOKEN);
