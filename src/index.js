// index.js
// lang: JS, file: src/index.js
// rôle: entry point, charge les events et démarre le bot

import "dotenv/config";
import { Client, GatewayIntentBits, Collection } from "discord.js";
import { readdirSync } from "fs";
import { fileURLToPath, pathToFileURL } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── CLIENT ────────────────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

// ── COMMANDS COLLECTION ───────────────────────────────────────────────────────
client.commands = new Collection();

// ── LOAD COMMANDS ─────────────────────────────────────────────────────────────
const commandsPath = join(__dirname, "commands");
const commandFiles = readdirSync(commandsPath).filter((f) => f.endsWith(".js"));

for (const file of commandFiles) {
  const command = await import(pathToFileURL(join(commandsPath, file)).href);
  if (command.default?.data && command.default?.execute) {
    client.commands.set(command.default.data.name, command.default);
    console.log(`[commands] chargé: /${command.default.data.name}`);
  }
}

// ── LOAD EVENTS ───────────────────────────────────────────────────────────────
const eventsPath = join(__dirname, "events");
const eventFiles = readdirSync(eventsPath).filter((f) => f.endsWith(".js"));

for (const file of eventFiles) {
  const event = await import(pathToFileURL(join(eventsPath, file)).href);
  if (event.default.once) {
    client.once(event.default.name, (...args) => event.default.execute(...args, client));
  } else {
    client.on(event.default.name, (...args) => event.default.execute(...args, client));
  }
  console.log(`[events] chargé: ${event.default.name}`);
}

// ── LOGIN ─────────────────────────────────────────────────────────────────────
client.login(process.env.DISCORD_TOKEN);
