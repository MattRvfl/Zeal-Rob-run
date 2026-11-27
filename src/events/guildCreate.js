import { syncGuildCommands } from "../services/commandSync.js";

export default {
  name: "guildCreate",
  once: false,

  async execute(guild, client) {
    try {
      await syncGuildCommands(client, guild);
    } catch (error) {
      console.error(`[commands] synchronisation impossible sur ${guild.name}:`, error.message);
    }
  },
};
