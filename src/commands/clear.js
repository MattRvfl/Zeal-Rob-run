import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { isOwnerOrAdministrator, MODERATION_ACCESS_DENIED } from "../services/commandAccess.js";

export default {
  data: new SlashCommandBuilder()
    .setName("clear")
    .setDescription("Efface tous les messages d’un salon après confirmation")
    .setDefaultMemberPermissions(null)
    .addChannelOption((option) => option
      .setName("salon")
      .setDescription("Salon à vider (par défaut : le salon actuel)")
      .addChannelTypes(ChannelType.GuildText)
      .setRequired(false)),

  async execute(interaction) {
    if (!isOwnerOrAdministrator(interaction)) {
      await interaction.reply({ content: MODERATION_ACCESS_DENIED, ephemeral: true });
      return;
    }

    const channel = interaction.options.getChannel("salon") ?? interaction.channel;
    if (!channel?.isTextBased() || !channel.messages || !channel.bulkDelete) {
      await interaction.reply({ content: "Choisis un salon textuel que je peux vider.", ephemeral: true });
      return;
    }
    if (!channel.permissionsFor(interaction.client.user)?.has(PermissionFlagsBits.ManageMessages)) {
      await interaction.reply({ content: `Il me manque la permission **Gérer les messages** dans <#${channel.id}>.`, ephemeral: true });
      return;
    }

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`clear:confirm:${interaction.user.id}:${channel.id}`)
        .setLabel("Confirmer la suppression totale")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`clear:cancel:${interaction.user.id}`)
        .setLabel("Annuler")
        .setStyle(ButtonStyle.Secondary),
    );

    await interaction.reply({
      content: `⚠️ Confirme la suppression de **tous les messages** dans <#${channel.id}>. Cette action est irréversible et supprimera aussi les messages épinglés.`,
      components: [row],
      ephemeral: true,
    });
  },
};
