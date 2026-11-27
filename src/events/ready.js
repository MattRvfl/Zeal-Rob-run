// ready.js
// lang: JS, file: src/events/ready.js
// rôle: fired quand le bot est connecté et prêt

import { startScheduler } from "../services/scheduler.js";
import { resumeVenteSessions } from "../services/vente.js";
import { syncGuildCommands } from "../services/commandSync.js";
import { ensureRaidPanel, resumeRaidAlertCleanup } from "../services/raidPanel.js";
import { resumeTicketAutomation } from "../services/ticketSystem.js";

export default {
  name: "clientReady",
  once: true, // se déclenche une seule fois au démarrage

  async execute(client) {
    console.log(`[ready] connecté en tant que ${client.user.tag}`);

    try {
      await ensureRaidPanel(client);
    } catch (error) {
      console.error("[raid] impossible de préparer le panneau:", error.message);
    }
    resumeRaidAlertCleanup(client);
    resumeTicketAutomation(client);

    const commandGuilds = new Map(client.guilds.cache);
    for (const guildId of [
      ...(process.env.GUILD_IDS || "").split(",").map((id) => id.trim()).filter(Boolean),
      process.env.GUILD_ID,
    ].filter(Boolean)) {
      try {
        const guild = await client.guilds.fetch(guildId);
        commandGuilds.set(guild.id, guild);
      } catch (error) {
        console.error(`[commands] serveur configuré introuvable (${guildId}):`, error.message);
      }
    }

    for (const guild of commandGuilds.values()) {
      try {
        await syncGuildCommands(client, guild);
      } catch (error) {
        console.error(`[commands] synchronisation impossible (${guild.id}):`, error.message);
      }
    }

    await resumeVenteSessions(client);

    // CHANNEL_ID conserve la configuration historique; CHANNEL_IDS permet d'ajouter plusieurs serveurs.
    const patchChannelIds = new Set([
      process.env.CHANNEL_ID,
      ...(process.env.CHANNEL_IDS || "").split(",").map((id) => id.trim()).filter(Boolean),
    ].filter(Boolean));
    const patchChannels = [];
    for (const channelId of patchChannelIds) {
      try {
        const channel = await client.channels.fetch(channelId);
        if (channel?.isTextBased() && channel.send) patchChannels.push(channel);
        else console.error(`[ready] salon de patch notes invalide: ${channelId}`);
      } catch (error) {
        console.error(`[ready] salon de patch notes introuvable (${channelId}):`, error.message);
      }
    }

    if (!patchChannels.length) {
      console.error("[ready] aucun salon de patch notes configuré — utilise CHANNEL_ID ou CHANNEL_IDS dans .env");
      return;
    }

    console.log(`[ready] salons de patch notes: ${patchChannels.map((channel) => `#${channel.name}`).join(", ")}`);
    startScheduler(patchChannels);
  },
};
