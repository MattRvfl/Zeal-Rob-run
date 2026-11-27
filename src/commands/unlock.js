import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { unlockTextChannel } from "../services/channelModeration.js";
import { isOwnerOrAdministrator, MODERATION_ACCESS_DENIED } from "../services/commandAccess.js";

export default {
  data: new SlashCommandBuilder()
    .setName("unlock")
    .setDescription("Restaure les permissions précédentes d’un salon verrouillé")
    .setDefaultMemberPermissions(null)
    .addChannelOption((option) => option
      .setName("salon")
      .setDescription("Salon à déverrouiller (par défaut : le salon actuel)")
      .addChannelTypes(ChannelType.GuildText)
      .setRequired(false)),

  async execute(interaction) {
    if (!isOwnerOrAdministrator(interaction)) {
      await interaction.reply({ content: MODERATION_ACCESS_DENIED, ephemeral: true });
      return;
    }

    const channel = interaction.options.getChannel("salon") ?? interaction.channel;
    if (!channel?.isTextBased() || !channel.permissionOverwrites) {
      await interaction.reply({ content: "Choisis un salon textuel à déverrouiller.", ephemeral: true });
      return;
    }
    if (!channel.permissionsFor(interaction.client.user)?.has(PermissionFlagsBits.ManageChannels)) {
      await interaction.reply({ content: `Il me manque la permission **Gérer les salons** dans <#${channel.id}>.`, ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    try {
      const result = await unlockTextChannel(channel);
      await interaction.editReply(result.wasLocked
        ? `🔓 Les permissions précédentes de <#${channel.id}> sont restaurées.`
        : `<#${channel.id}> n’a pas de verrou créé avec /lock.`);
    } catch (error) {
      await interaction.editReply(error.message || "Je n’ai pas réussi à restaurer les permissions du salon.");
    }
  },
};
