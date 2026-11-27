// interactionCreate.js
// lang: JS, file: src/events/interactionCreate.js
// rôle: gère les slash commands

import { handleVenteComponent } from "../services/vente.js";
import { handleRaidInteraction } from "../services/raidPanel.js";
import { handleClearConfirmation } from "../services/channelModeration.js";
import { handleTicketInteraction } from "../services/ticketSystem.js";

export default {
  name: "interactionCreate",
  once: false,

  async execute(interaction) {
    if (interaction.customId?.startsWith("ticket:")) {
      await handleTicketInteraction(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId?.startsWith("clear:")) {
      try {
        await handleClearConfirmation(interaction);
      } catch (err) {
        console.error("[clear] erreur lors de la confirmation:", err.message);
        const reply = { content: "Une erreur est survenue pendant la confirmation de /clear.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
        else await interaction.reply(reply);
      }
      return;
    }

    if (interaction.customId?.startsWith("raid:")) {
      try {
        await handleRaidInteraction(interaction);
      } catch (err) {
        console.error("[raid] erreur sur une interaction:", err.message);
        const reply = { content: "Une erreur est survenue avec le panneau raid.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
        else await interaction.reply(reply);
      }
      return;
    }

    if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && interaction.customId?.startsWith("vente:")) {
      try {
        await handleVenteComponent(interaction);
      } catch (err) {
        console.error("[vente] erreur sur une interaction:", err.message);
        const reply = { content: "Une erreur est survenue pendant l’inscription.", ephemeral: true };
        if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
        else await interaction.reply(reply);
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
      console.warn(`[interaction] commande inconnue: ${interaction.commandName}`);
      return;
    }

    try {
      await command.execute(interaction);
    } catch (err) {
      console.error(`[interaction] erreur sur /${interaction.commandName}:`, err.message);
      const reply = {
        content: "une erreur est survenue.",
        ephemeral: true,
      };
      if (interaction.deferred || interaction.replied) await interaction.followUp(reply);
      else await interaction.reply(reply);
    }
  },
};
