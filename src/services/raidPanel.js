import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import config from "../../config.js";

const REGISTRATIONS_FILE = fileURLToPath(new URL("../../raid_registrations.json", import.meta.url));
const PANEL_STATE_FILE = fileURLToPath(new URL("../../raid_panel.json", import.meta.url));
const ALERTS_FILE = fileURLToPath(new URL("../../raid_alerts.json", import.meta.url));
const PANEL_MARKER = "rob-run-raid-panel-v1";
const DISTRICTS = ["T1", "T2", "T3"];
const ALERT_LIFETIME_MS = 20 * 60 * 1000;
const alertCooldowns = new Map();
const alertDeletionTimers = new Map();

function readJson(path, fallback) {
  try { return JSON.parse(fs.readFileSync(path, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") console.error(`[raid] lecture impossible (${path}):`, error.message);
    return fallback;
  }
}

function readRegistrations() {
  return readJson(REGISTRATIONS_FILE, {});
}

function buildComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("raid:alert:T1").setLabel("Raid T1").setEmoji("🚨").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("raid:alert:T2").setLabel("Raid T2").setEmoji("🚨").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("raid:alert:T3").setLabel("Raid T3").setEmoji("🚨").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("raid:register").setLabel("S’enregistrer").setEmoji("📝").setStyle(ButtonStyle.Success),
    ),
  ];
}

function districtCount(registrations, district) {
  return Object.values(registrations).filter((entry) => entry.district === district).length;
}

function buildPanelPayload() {
  const registrations = readRegistrations();
  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle("🏠 ROB RUN · Accueil des raids de parcelles")
    .setDescription([
      "Enregistre une parcelle pour que les joueurs sachent où se rendre, puis utilise le bouton du district pour signaler un raid.",
      "",
      "**Comment ça marche**",
      "1. Clique sur **S’enregistrer** et renseigne ton district, le nom de ta parcelle et une position approximative.",
      "2. Tes informations restent privées et ne figurent pas sur ce panneau. Tu peux te réenregistrer pour les modifier.",
      "3. Quand un raid est réellement prêt, clique sur **Raid T1**, **Raid T2** ou **Raid T3** selon le district.",
      "4. Le bot envoie **@here** avec les parcelles du district. L’alerte et les positions sont supprimées après **20 minutes**.",
      "",
      "**Règles**",
      "• Choisis le bon district et donne une position suffisamment précise pour retrouver la maison.",
      "• Les positions ne sont publiées que dans une alerte du district concerné, puis supprimées automatiquement.",
      "• N’utilise les boutons Raid que pour une alerte utile et réelle ; évite les faux appels et les répétitions.",
    ].join("\n"))
    .addFields(DISTRICTS.map((district) => ({
      name: `📍 District ${district}`,
      value: `${districtCount(registrations, district)} parcelle(s) enregistrée(s) · détails non affichés`,
      inline: true,
    })))
    .setFooter({ text: PANEL_MARKER });

  return { embeds: [embed], components: buildComponents() };
}

function savePanelState(channelId, messageId) {
  fs.writeFileSync(PANEL_STATE_FILE, JSON.stringify({ channelId, messageId }, null, 2), "utf8");
}

async function findPanelMessage(channel) {
  const state = readJson(PANEL_STATE_FILE, {});
  if (state.channelId === channel.id && state.messageId) {
    const saved = await channel.messages.fetch(state.messageId).catch(() => null);
    if (saved) return saved;
  }

  const recentMessages = await channel.messages.fetch({ limit: 100 });
  return recentMessages.find((message) => message.author.id === channel.client.user.id
    && message.embeds.some((embed) => embed.footer?.text === PANEL_MARKER)) ?? null;
}

async function refreshPanel(channel) {
  const payload = buildPanelPayload();
  const existing = await findPanelMessage(channel);
  const message = existing
    ? await existing.edit(payload)
    : await channel.send(payload);
  savePanelState(channel.id, message.id);
  if (!message.pinned) await message.pin("Panneau permanent des raids de parcelles");
  return message;
}

export async function ensureRaidPanel(client) {
  const channelId = config.raidPanelChannelId;
  if (!channelId) return;
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !channel.send || !channel.messages) {
    throw new Error("Le salon du panneau raid n’est pas un salon textuel accessible.");
  }

  const permissions = channel.permissionsFor(client.user);
  const required = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages];
  if (permissions && !permissions.has(required)) {
    throw new Error("Pour gérer le panneau épinglé, le bot doit avoir Voir le salon, Envoyer des messages, Intégrer des liens, Voir l’historique et Gérer les messages dans le salon raid.");
  }
  const message = await refreshPanel(channel);
  if (permissions && !permissions.has(PermissionFlagsBits.MentionEveryone)) {
    console.warn("[raid] le panneau est publié, mais le bot a besoin de Mentionner @everyone pour que @here alerte le salon.");
  }
  console.log(`[raid] panneau prêt dans #${channel.name} (message ${message.id})`);
}

async function showRegistrationModal(interaction) {
  const modal = new ModalBuilder()
    .setCustomId("raid:register:submit")
    .setTitle("Enregistrer une parcelle")
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId("district")
        .setLabel("District : T1, T2 ou T3")
        .setPlaceholder("T1")
        .setStyle(TextInputStyle.Short)
        .setMinLength(2)
        .setMaxLength(2)
        .setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId("parcel")
        .setLabel("Nom de la parcelle")
        .setPlaceholder("Ex. Parcelle du garage")
        .setStyle(TextInputStyle.Short)
        .setMaxLength(80)
        .setRequired(true)),
      new ActionRowBuilder().addComponents(new TextInputBuilder()
        .setCustomId("location")
        .setLabel("Position approximative de la maison")
        .setPlaceholder("Repère, rue ou zone proche")
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(400)
        .setRequired(true)),
    );
  await interaction.showModal(modal);
}

async function saveRegistration(interaction) {
  const district = interaction.fields.getTextInputValue("district").trim().toUpperCase();
  if (!DISTRICTS.includes(district)) {
    await interaction.reply({ content: "District invalide : indique T1, T2 ou T3.", ephemeral: true });
    return;
  }

  const registrations = readRegistrations();
  registrations[interaction.user.id] = {
    district,
    parcel: interaction.fields.getTextInputValue("parcel").trim(),
    location: interaction.fields.getTextInputValue("location").trim(),
    updatedAt: Date.now(),
  };
  fs.writeFileSync(REGISTRATIONS_FILE, JSON.stringify(registrations, null, 2), "utf8");

  const channel = await interaction.client.channels.fetch(config.raidPanelChannelId);
  await refreshPanel(channel);
  await interaction.reply({
    content: `Ta parcelle est enregistrée dans le district **${district}**. Ses détails restent invisibles jusqu’à une alerte Raid ${district}.`,
    ephemeral: true,
  });
}

async function sendRaidAlert(interaction, district) {
  if (!DISTRICTS.includes(district)) return;
  const channel = interaction.channel;
  const permissions = channel?.permissionsFor(interaction.client.user);
  if (!permissions?.has(PermissionFlagsBits.MentionEveryone)) {
    await interaction.reply({ content: "Je ne peux pas envoyer l’alerte @here : le bot doit avoir la permission « Mentionner @everyone » dans ce salon.", ephemeral: true });
    return;
  }

  const key = `${channel.id}:${district}:${interaction.user.id}`;
  const now = Date.now();
  const cooldownUntil = alertCooldowns.get(key) ?? 0;
  if (cooldownUntil > now) {
    await interaction.reply({ content: `Tu pourras relancer une alerte ${district} dans ${Math.ceil((cooldownUntil - now) / 1000)} s.`, ephemeral: true });
    return;
  }

  alertCooldowns.set(key, now + 30_000);
  const entries = Object.entries(readRegistrations()).filter(([, entry]) => entry.district === district);
  const lines = entries.map(([, entry]) => `• **${entry.parcel}** — ${entry.location}`);
  let details = "";
  let included = 0;
  for (const line of lines) {
    if (details.length + line.length + 1 > 3_700) break;
    details += `${details ? "\n" : ""}${line}`;
    included += 1;
  }
  if (included < entries.length) details += `\n… ${entries.length - included} autre(s) parcelle(s) masquée(s) pour tenir dans l’embed.`;

  const alertEmbed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(`📍 Parcelles du raid ${district}`)
    .setDescription(details || "Aucune parcelle enregistrée pour ce district.")
    .setFooter({ text: "Cette alerte et ses positions seront supprimées dans 20 minutes." })
    .setTimestamp();
  const message = await channel.send({
    content: `@here 🚨 **RAID ${district}** demandé par <@${interaction.user.id}>. Les joueurs concernés, coordonnez-vous ici.`,
    embeds: [alertEmbed],
    allowedMentions: { parse: ["everyone"], users: [interaction.user.id] },
  });
  const pendingAlerts = readJson(ALERTS_FILE, []);
  const alert = { channelId: channel.id, messageId: message.id, deleteAt: Date.now() + ALERT_LIFETIME_MS };
  pendingAlerts.push(alert);
  fs.writeFileSync(ALERTS_FILE, JSON.stringify(pendingAlerts, null, 2), "utf8");
  scheduleAlertDeletion(interaction.client, alert);
  await interaction.reply({ content: `Alerte **Raid ${district}** envoyée avec @here.`, ephemeral: true });
}

function scheduleAlertDeletion(client, alert) {
  const key = `${alert.channelId}:${alert.messageId}`;
  const previous = alertDeletionTimers.get(key);
  if (previous) clearTimeout(previous);

  const timer = setTimeout(async () => {
    alertDeletionTimers.delete(key);
    const pendingAlerts = readJson(ALERTS_FILE, []);
    fs.writeFileSync(ALERTS_FILE, JSON.stringify(
      pendingAlerts.filter((entry) => entry.channelId !== alert.channelId || entry.messageId !== alert.messageId),
      null,
      2,
    ), "utf8");
    try {
      const channel = await client.channels.fetch(alert.channelId);
      const message = await channel?.messages.fetch(alert.messageId);
      await message?.delete();
      console.log(`[raid] alerte supprimée après 20 minutes (${alert.messageId})`);
    } catch (error) {
      if (error.code !== 10008) console.warn(`[raid] suppression de l’alerte impossible (${alert.messageId}):`, error.message);
    }
  }, Math.max(0, alert.deleteAt - Date.now()));
  timer.unref?.();
  alertDeletionTimers.set(key, timer);
}

export function resumeRaidAlertCleanup(client) {
  const alerts = readJson(ALERTS_FILE, []);
  for (const alert of alerts) scheduleAlertDeletion(client, alert);
}

export async function handleRaidInteraction(interaction) {
  if (!interaction.customId?.startsWith("raid:")) return false;

  if (interaction.isButton() && interaction.customId === "raid:register") {
    await showRegistrationModal(interaction);
    return true;
  }
  if (interaction.isButton() && interaction.customId.startsWith("raid:alert:")) {
    await sendRaidAlert(interaction, interaction.customId.split(":")[2]);
    return true;
  }
  if (interaction.isModalSubmit() && interaction.customId === "raid:register:submit") {
    await saveRegistration(interaction);
    return true;
  }
  return true;
}
