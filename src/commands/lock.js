import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { lockTextChannel } from "../services/channelModeration.js";
import { isOwnerOrAdministrator, MODERATION_ACCESS_DENIED } from "../services/commandAccess.js";

export default {
  data: new SlashCommandBuilder()
    .setName("lock")
    .setDescription("Empêche les membres d’écrire dans le salon actuel")
    .setDefaultMemberPermissions(null)
    .addChannelOption((option) => option
      .setName("salon")
      .setDescription("Salon à verrouiller (par défaut : le salon actuel)")
      .addChannelTypes(ChannelType.GuildText)
      .setRequired(false)),

  async execute(interaction) {
    if (!isOwnerOrAdministrator(interaction)) {
      await interaction.reply({ content: MODERATION_ACCESS_DENIED, ephemeral: true });
      return;
    }

    const channel = interaction.options.getChannel("salon") ?? interaction.channel;
    if (!channel?.isTextBased() || !channel.permissionOverwrites) {
      await interaction.reply({ content: "Choisis un salon textuel à verrouiller.", ephemeral: true });
      return;
    }
    if (!channel.permissionsFor(interaction.client.user)?.has(PermissionFlagsBits.ManageChannels)) {
      await interaction.reply({ content: `Il me manque la permission **Gérer les salons** dans <#${channel.id}>.`, ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    try {
      const result = await lockTextChannel(channel, interaction.client.user.id);
      await interaction.editReply(result.alreadyLocked
        ? `<#${channel.id}> est déjà verrouillé. Seuls les administrateurs et le bot peuvent écrire. Utilise /unlock pour restaurer les permissions précédentes.`
        : `🔒 <#${channel.id}> est verrouillé. Seuls les administrateurs du serveur et le bot peuvent écrire. Utilise /unlock pour restaurer les permissions précédentes.`);
    } catch (error) {
      await interaction.editReply(error.message || "Je n’ai pas réussi à verrouiller le salon.");
    }
  },
};
