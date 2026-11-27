import "dotenv/config";
import fs from "node:fs";
import { Client, GatewayIntentBits } from "discord.js";
import config from "../../config.js";
import { fetchPatchNotes } from "../services/steam.js";
import { translateMany } from "../services/translator.js";
import { buildPatchEmbed } from "../services/embedBuilder.js";

const channelIds = [...new Set([
  process.env.CHANNEL_ID,
  ...(process.env.CHANNEL_IDS || "").split(",").map((id) => id.trim()),
].filter(Boolean))];

if (!process.env.DISCORD_TOKEN) throw new Error("DISCORD_TOKEN absent du fichier .env");
if (!channelIds.length) throw new Error("Configure CHANNEL_ID ou CHANNEL_IDS dans .env");

const patch = (await fetchPatchNotes()).find((item) =>
  item.title.toLowerCase().includes("anti-cheat measures and servers"),
);
if (!patch) throw new Error("L’annonce Steam « Anti-Cheat Measures and Servers » est introuvable dans le flux.");

let byChannel = {};
if (fs.existsSync(config.seenIdsByChannelFile)) {
  try { byChannel = JSON.parse(fs.readFileSync(config.seenIdsByChannelFile, "utf8")); } catch {}
}
const legacySeen = channelIds.includes(process.env.CHANNEL_ID) && fs.existsSync(config.seenIdsFile)
  ? new Set(JSON.parse(fs.readFileSync(config.seenIdsFile, "utf8")))
  : new Set();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once("clientReady", async () => {
  try {
    const translated = await translateMany({ title: patch.title, body: patch.body });
    const embeds = [buildPatchEmbed(translated, patch)];
    for (const channelId of channelIds) {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased() || !channel.send) throw new Error(`Le salon configuré ${channelId} n’est pas textuel ou est inaccessible.`);
      const seen = new Set(Array.isArray(byChannel[channelId])
        ? byChannel[channelId]
        : channelId === process.env.CHANNEL_ID ? [...legacySeen] : []);
      if (seen.has(patch.gid)) {
        const recentMessages = await channel.messages.fetch({ limit: 100 });
        const messageExists = recentMessages.some((message) =>
          message.embeds.some((embed) =>
            (embed.url || "").includes(patch.gid)
              || (embed.title || "").toLowerCase().includes("anti-cheat measures and servers"),
          ),
        );
        if (messageExists) {
          console.log(`[patch] déjà publié dans #${channel.name}`);
          continue;
        }
        console.warn(`[patch] marqué comme publié mais absent de l’historique récent de #${channel.name}; nouvelle publication.`);
      }
      await channel.send({ embeds });
      seen.add(patch.gid);
      byChannel[channelId] = [...seen];
      fs.writeFileSync(config.seenIdsByChannelFile, JSON.stringify(byChannel, null, 2), "utf8");
      console.log(`[patch] annonce publiée dans #${channel.name}: ${patch.title}`);
    }
  } catch (error) {
    console.error("[patch] publication impossible:", error.message);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

await client.login(process.env.DISCORD_TOKEN);
