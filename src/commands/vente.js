import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import config from "../../config.js";
import {
  closeVenteSession,
  createVenteSession,
  finishVenteSession,
} from "../services/vente.js";

const commandData = new SlashCommandBuilder()
  .setName("vente")
  .setDescription("Organise une session de vente ROB RUN")
  .setDefaultMemberPermissions(null)
  .addSubcommand((subcommand) => subcommand
    .setName("ouvrir")
    .setDescription("Ouvre les inscriptions et crée le vocal privé")
    .addStringOption((option) => option
      .setName("district")
      .setDescription("Choisis le district affiché dans la session")
      .setRequired(true)
      .addChoices(
        { name: "District T1", value: "T1" },
        { name: "District T2", value: "T2" },
        { name: "District T3", value: "T3" },
        { name: "Tous les districts", value: "Tous les districts" },
      ))
    .addIntegerOption((option) => option
      .setName("duree")
      .setDescription("Durée des inscriptions, entre 2 et 10 minutes")
      .setMinValue(2)
      .setMaxValue(10)
      .setRequired(true))
    .addChannelOption((option) => option
      .setName("salon_suivi")
      .setDescription("Deuxième salon public où afficher les équipes")
      .addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option
      .setName("categorie_vocale")
      .setDescription("Catégorie où créer le vocal privé")
      .addChannelTypes(ChannelType.GuildCategory)))
  .addSubcommand((subcommand) => subcommand
    .setName("fermer")
    .setDescription("Ferme les inscriptions et garde le vocal ouvert"))
  .addSubcommand((subcommand) => subcommand
    .setName("terminer")
    .setDescription("Termine la session et supprime le vocal et son rôle"));

export default {
  data: commandData,

  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: "Cette commande doit être utilisée dans un serveur.", ephemeral: true });
      return;
    }

    const subcommand = interaction.options.getSubcommand();
    const isPriorityUser = config.priorityUserIds?.includes(interaction.user.id) ?? false;
    if (!isPriorityUser && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({
        content: "Seuls les membres ayant la permission « Gérer le serveur » peuvent gérer une session de vente.",
        ephemeral: true,
      });
      return;
    }
    await interaction.deferReply({ ephemeral: true });

    try {
      if (subcommand === "ouvrir") {
        const primaryChannel = interaction.channel;
        if (!primaryChannel?.isTextBased() || !primaryChannel.send) {
          await interaction.editReply("Lance `/vente ouvrir` depuis un salon textuel public.");
          return;
        }
        const publicChannels = [primaryChannel];
        const trackingChannel = interaction.options.getChannel("salon_suivi");
        if (trackingChannel && !publicChannels.some((channel) => channel.id === trackingChannel.id)) {
          publicChannels.push(trackingChannel);
        }
        const { session, voice } = await createVenteSession({
          guild: interaction.guild,
          district: interaction.options.getString("district"),
          duration: interaction.options.getInteger("duree"),
          publicChannels,
          voiceCategory: interaction.options.getChannel("categorie_vocale"),
          botUserId: interaction.client.user.id,
        });
        await interaction.editReply(
          `Session ouverte pour **${interaction.options.getInteger("duree")} min**. Les inscriptions sont publiées dans ${publicChannels.map((channel) => `<#${channel.id}>`).join(" et ")}.\nVocal privé : <#${voice.id}>. Il est caché aux non-inscrits.`,
        );
        console.log(`[vente] session ${session.id} ouverte sur ${interaction.guild.name}`);
        return;
      }

      if (subcommand === "fermer") {
        const session = await closeVenteSession(interaction.client, interaction.guildId);
        await interaction.editReply(session.status === "cancelled"
          ? `Session annulée : ${session.cancelReason} Le vocal et le rôle privés ont été supprimés.`
          : `Inscriptions fermées. Le vocal privé reste ouvert : <#${session.voiceChannelId}>.`);
        return;
      }

      if (subcommand === "terminer") {
        const session = await finishVenteSession(interaction.client, interaction.guildId);
        await interaction.editReply(`Session terminée. Le vocal et le rôle privés ont été supprimés. ${Object.keys(session.signups).length} personne(s) ont participé.`);
      }
    } catch (error) {
      await interaction.editReply(error.message || "La session n’a pas pu être mise à jour.");
    }
  },
};
