import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { isOwnerOrAdministrator } from "./commandAccess.js";

import { validateTicketBackup } from "./ticketBackupSecurity.js";

import { createSerialQueue } from "./serialQueue.js";

// The JSON file contains every guild: serialize across guilds as well.
const ticketOperations = createSerialQueue();

const STATE_FILE = fileURLToPath(new URL("../../ticket_system.json", import.meta.url));
const CLOSE_CONFIRM_MS = 30_000;
const autoCloseTimers = new Map();

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw new Error("Données tickets illisibles : opérations suspendues pour éviter leur écrasement.");
    return { guilds: {} };
  }
}

function saveState(state) {
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

function saveGuildData(guildId, guildData) {
  const state = readState();
  state.guilds[guildId] = guildData;
  saveState(state);
}

function emptyGuildData() {
  return {
    settings: {
      supportRoleIds: [],
      limitBypassRoleIds: [],
      openCategoryId: null,
      closedCategoryId: null,
      logChannelId: null,
      transcriptChannelId: null,
      maxOpenPerUser: 3,
      maxOpenGlobal: 50,
      autoCloseMinutes: 0,
      autoTranscript: false,
      dmOnOpen: false,
      dmOnClose: false,
      closeConfirmation: true,
      pinTicketMessage: false,
    },
    panels: {},
    tickets: {},
    macros: {},
    nextNumber: 1,
    stats: { created: 0, closed: 0, deleted: 0 },
  };
}

function getGuildData(guildId, state = readState()) {
  if (!state.guilds[guildId]) state.guilds[guildId] = emptyGuildData();
  return state.guilds[guildId];
}

function sanitizeChannelName(text) {
  return text.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-")
    .replace(/^-|-$/g, "").slice(0, 80) || "ticket";
}

function escapeHtml(text = "") {
  return String(text).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);
}

function isSupport(interaction, guildData) {
  return isOwnerOrAdministrator(interaction)
    || (interaction.member?.roles?.cache && guildData.settings.supportRoleIds.some((id) => interaction.member.roles.cache.has(id)));
}

function isTicketOwner(interaction, ticket) {
  return ticket.openerId === interaction.user.id;
}

function panelIdExists(guildData, panelId) {
  return Boolean(guildData.panels[panelId]);
}

function panelEmbed(panel) {
  return new EmbedBuilder()
    .setColor(panel.color ?? 0x5865f2)
    .setTitle(panel.title || panel.name)
    .setDescription(panel.description || "Clique sur le bouton ci-dessous pour contacter l’équipe.")
    .setFooter({ text: `Panneau tickets · ${panel.name}` });
}

function panelComponents(panel) {
  if (panel.menuOptions?.length) {
    return [new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`ticket:select:${panel.id}`)
        .setPlaceholder(panel.menuPlaceholder || "Choisis le motif de ta demande")
        .addOptions(panel.menuOptions.slice(0, 25).map((item) => ({
          label: item.label,
          value: item.id,
          ...(item.description ? { description: item.description } : {}),
          ...(item.emoji ? { emoji: item.emoji } : {}),
        }))),
    )];
  }
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`ticket:open:${panel.id}`)
      .setLabel(panel.buttonLabel || "Ouvrir un ticket")
      .setEmoji(panel.buttonEmoji || "🎫")
      .setStyle(panel.buttonStyle ?? ButtonStyle.Primary),
  )];
}

function ticketEmbed(ticket, guildData) {
  const panel = guildData.panels[ticket.panelId];
  const selectedOption = panel?.menuOptions?.find((item) => item.id === ticket.menuOptionId);
  const closed = ticket.status === "closed";
  const embed = new EmbedBuilder()
    .setColor(closed ? 0x95a5a6 : (panel?.color ?? 0x5865f2))
    .setTitle(`${closed ? "🔒" : "🎫"} ${panel?.name || "Ticket"} · #${ticket.number}`)
    .setDescription([
      `**Demandeur :** <@${ticket.openerId}>`,
      `**État :** ${closed ? "Fermé" : "Ouvert"}`,
      `**Pris en charge par :** ${ticket.claimedBy ? `<@${ticket.claimedBy}>` : "Personne"}`,
      ...(selectedOption ? [`**Sujet :** ${selectedOption.label}`] : []),
      ticket.createdAt ? `**Créé :** <t:${Math.floor(ticket.createdAt / 1000)}:F>` : "",
    ].filter(Boolean).join("\n"))
    .setTimestamp(ticket.createdAt ?? Date.now());

  if (ticket.answers?.length) {
    embed.addFields(ticket.answers.slice(0, 5).map((answer, index) => ({
      name: (guildData.panels[ticket.panelId]?.questions?.[index]?.label || `Réponse ${index + 1}`).slice(0, 256),
      value: (answer || "*Sans réponse*").slice(0, 1024),
      inline: false,
    })));
  }
  if (ticket.closeReason) embed.addFields({ name: "Motif de fermeture", value: ticket.closeReason.slice(0, 1024) });
  return embed;
}

function ticketComponents(ticket) {
  if (ticket.status === "closed") {
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("ticket:action:reopen").setLabel("Rouvrir").setEmoji("🔓").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("ticket:action:transcript").setLabel("Transcription").setEmoji("📄").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("ticket:action:delete").setLabel("Supprimer").setEmoji("🗑️").setStyle(ButtonStyle.Danger),
    )];
  }
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket:action:close").setLabel("Fermer").setEmoji("🔒").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("ticket:action:claim").setLabel(ticket.claimedBy ? "Réattribuer" : "Prendre").setEmoji("🙋").setStyle(ButtonStyle.Primary),
    ...(ticket.claimedBy ? [new ButtonBuilder().setCustomId("ticket:action:unclaim").setLabel("Libérer").setEmoji("↩️").setStyle(ButtonStyle.Secondary)] : []),
    new ButtonBuilder().setCustomId("ticket:action:transcript").setLabel("Transcription").setEmoji("📄").setStyle(ButtonStyle.Secondary),
  )];
}

async function refreshTicketMessage(client, ticket, guildData) {
  if (!ticket.ticketMessageId) return;
  try {
    const channel = await client.channels.fetch(ticket.channelId);
    const message = await channel?.messages.fetch(ticket.ticketMessageId);
    await message?.edit({ embeds: [ticketEmbed(ticket, guildData)], components: ticketComponents(ticket) });
  } catch (error) {
    console.warn(`[ticket] mise à jour du ticket ${ticket.channelId} impossible:`, error.message);
  }
}

async function sendLog(client, guildData, { title, description, color = 0x5865f2 }) {
  const channelId = guildData.settings.logChannelId;
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    await channel?.send({ embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp()] });
  } catch (error) {
    console.warn("[ticket] journal impossible:", error.message);
  }
}

function clearAutoClose(channelId) {
  const timer = autoCloseTimers.get(channelId);
  if (timer) clearTimeout(timer);
  autoCloseTimers.delete(channelId);
}

function scheduleAutoClose(client, guildId, channelId) {
  clearAutoClose(channelId);
  const state = readState();
  const guildData = getGuildData(guildId, state);
  const ticket = guildData.tickets[channelId];
  const minutes = guildData.settings.autoCloseMinutes;
  if (!ticket || ticket.status !== "open" || !minutes) return;

  const remaining = Math.max(0, ticket.lastActivityAt + minutes * 60_000 - Date.now());
  const timer = setTimeout(async () => {
    autoCloseTimers.delete(channelId);
    try {
      await ticketOperations.run(async () => {
      const latestState = readState();
      const latestData = getGuildData(guildId, latestState);
      const latest = latestData.tickets[channelId];
      if (!latest || latest.status !== "open" || !latestData.settings.autoCloseMinutes) return;
      if (Date.now() - latest.lastActivityAt < latestData.settings.autoCloseMinutes * 60_000) {
        scheduleAutoClose(client, guildId, channelId);
        return;
      }
      await closeTicket(client, latestData, latest, "Fermeture automatique après inactivité.");
      saveState(latestState);
      await sendLog(client, latestData, { title: "⏰ Ticket fermé automatiquement", description: `Salon <#${channelId}> · demandeur <@${latest.openerId}>`, color: 0xfaa61a });
      });
    } catch (error) {
      console.error(`[ticket] fermeture automatique impossible (${channelId}):`, error.message);
    }
  }, remaining);
  timer.unref?.();
  autoCloseTimers.set(channelId, timer);
}

async function makeTranscript(channel) {
  const messages = [];
  let before;
  while (messages.length < 1000) {
    const batch = await channel.messages.fetch({ limit: Math.min(100, 1000 - messages.length), ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }

  messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const rows = messages.map((message) => {
    const attachments = [...message.attachments.values()].map((file) =>
      `<a href="${escapeHtml(file.url)}">${escapeHtml(file.name || "pièce jointe")}</a>`,
    ).join(" · ");
    const content = escapeHtml(message.content || "").replace(/\n/g, "<br>");
    return `<article><header><strong>${escapeHtml(message.author?.tag || "Utilisateur")}</strong> · ${new Date(message.createdTimestamp).toLocaleString("fr-FR")}</header><div>${content || ""}</div>${attachments ? `<small>${attachments}</small>` : ""}</article>`;
  }).join("\n");
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Transcription ${escapeHtml(channel.name)}</title><style>body{font:15px system-ui;background:#313338;color:#dbdee1;max-width:900px;margin:2rem auto;padding:0 1rem}article{padding:12px 0;border-bottom:1px solid #4e5058}header{font-size:13px;color:#aaa}article div{white-space:normal;margin-top:4px}a{color:#00a8fc}</style><h1>Transcription · #${escapeHtml(channel.name)}</h1><p>${messages.length} message(s)</p>${rows}</html>`;
  return new AttachmentBuilder(Buffer.from(html, "utf8"), { name: `transcription-${sanitizeChannelName(channel.name)}.html` });
}

async function deliverTranscript(interaction, channel, guildData) {
  const file = await makeTranscript(channel);
  const targetId = guildData.settings.transcriptChannelId;
  if (targetId) {
    const target = await interaction.client.channels.fetch(targetId);
    if (!target?.isTextBased() || !target.send) throw new Error("Le salon de transcription configuré est inaccessible.");
    await target.send({ content: `📄 Transcription de <#${channel.id}> · demandée par <@${interaction.user.id}>`, files: [file] });
    return { sentToChannel: true, channelId: target.id };
  }
  await interaction.editReply({ content: "📄 Transcription générée.", files: [file] });
  return { sentToChannel: false };
}

async function notifyDm(client, userId, message) {
  try {
    const user = await client.users.fetch(userId);
    await user.send(message);
  } catch (error) {
    console.warn(`[ticket] DM impossible (${userId}):`, error.message);
  }
}

async function createTicket(interaction, guildData, panel, answers = [], menuOptionId = null) {
  const openerId = interaction.user.id;
  const bypassLimits = (guildData.settings.limitBypassRoleIds || []).some((id) => interaction.member?.roles?.cache?.has(id));
  const openTickets = Object.values(guildData.tickets).filter((ticket) => ticket.openerId === openerId && ticket.status === "open");
  if (!bypassLimits && openTickets.length >= guildData.settings.maxOpenPerUser) throw new Error(`Tu as déjà atteint la limite de ${guildData.settings.maxOpenPerUser} ticket(s) ouvert(s).`);
  const globalOpen = Object.values(guildData.tickets).filter((ticket) => ticket.status === "open").length;
  if (!bypassLimits && globalOpen >= guildData.settings.maxOpenGlobal) throw new Error(`La limite globale de ${guildData.settings.maxOpenGlobal} tickets ouverts est atteinte.`);

  const number = guildData.nextNumber++;
  const channelName = sanitizeChannelName(`ticket-${number}-${interaction.user.username}`);
  const permissionOverwrites = [
    { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: openerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    ...guildData.settings.supportRoleIds.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] })),
  ];
  const channel = await interaction.guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: panel.categoryId || guildData.settings.openCategoryId || undefined,
    permissionOverwrites,
    reason: `Ticket ${number} ouvert par ${interaction.user.tag}`,
  });

  const now = Date.now();
  const ticket = {
    guildId: interaction.guildId,
    channelId: channel.id,
    openerId,
    panelId: panel.id,
    menuOptionId,
    number,
    status: "open",
    claimedBy: null,
    createdAt: now,
    lastActivityAt: now,
    answers,
    additionalUserIds: [],
  };
  guildData.tickets[channel.id] = ticket;
  guildData.stats.created += 1;

  const message = await channel.send({
    content: `<@${openerId}>${guildData.settings.supportRoleIds.map((id) => ` <@&${id}>`).join("")}`,
    embeds: [ticketEmbed(ticket, guildData)],
    components: ticketComponents(ticket),
    allowedMentions: { users: [openerId], roles: guildData.settings.supportRoleIds },
  });
  ticket.ticketMessageId = message.id;
  if (guildData.settings.pinTicketMessage) await message.pin("Message principal du ticket").catch((error) => console.warn("[ticket] épinglage impossible:", error.message));
  if (guildData.settings.dmOnOpen) void notifyDm(interaction.client, openerId, `Ton ticket **#${number}** a été créé dans **${interaction.guild.name}** : ${channel.toString()}`);
  await sendLog(interaction.client, guildData, { title: "🎫 Ticket créé", description: `Salon <#${channel.id}> · demandeur <@${openerId}> · panneau **${panel.name}**` });
  saveGuildData(interaction.guildId, guildData);
  scheduleAutoClose(interaction.client, interaction.guildId, channel.id);
  return channel;
}

async function openPanelButton(interaction, panelId, menuOptionId = null) {
  const state = readState();
  const guildData = getGuildData(interaction.guildId, state);
  const panel = guildData.panels[panelId];
  if (!panel) throw new Error("Ce panneau n’existe plus. Demande au staff de le republier.");
  if (menuOptionId && !panel.menuOptions?.some((item) => item.id === menuOptionId)) throw new Error("Cette option de ticket n’est plus disponible.");

  if (panel.questions?.length) {
    const modal = new ModalBuilder().setCustomId(`ticket:form:${panelId}:${interaction.user.id}:${menuOptionId || "none"}`).setTitle(`Nouveau ticket · ${panel.name}`.slice(0, 45));
    const rows = panel.questions.slice(0, 5).map((question, index) => new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId(`answer_${index}`)
        .setLabel(question.label.slice(0, 45))
        .setStyle(question.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(question.required !== false)
        .setMaxLength(1000),
    ));
    modal.addComponents(...rows);
    await interaction.showModal(modal);
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const channel = await createTicket(interaction, guildData, panel, [], menuOptionId);
  saveState(state);
  await interaction.editReply(`Ton ticket est ouvert : <#${channel.id}>`);
}

async function submitTicketForm(interaction, panelId, userId, menuOptionId = null) {
  if (interaction.user.id !== userId) throw new Error("Ce formulaire appartient à une autre personne.");
  await interaction.deferReply({ ephemeral: true });
  const state = readState();
  const guildData = getGuildData(interaction.guildId, state);
  const panel = guildData.panels[panelId];
  if (!panel) throw new Error("Ce panneau n’existe plus.");
  const answers = panel.questions.slice(0, 5).map((_, index) => interaction.fields.getTextInputValue(`answer_${index}`));
  const channel = await createTicket(interaction, guildData, panel, answers, menuOptionId === "none" ? null : menuOptionId);
  saveState(state);
  await interaction.editReply(`Ton ticket est ouvert : <#${channel.id}>`);
}

async function closeTicket(client, guildData, ticket, reason = "Fermé par le demandeur ou le support.") {
  if (ticket.status !== "open") return false;
  const guild = await client.guilds.fetch(ticket.guildId);
  const channel = await guild.channels.fetch(ticket.channelId);
  ticket.status = "closed";
  ticket.closedAt = Date.now();
  ticket.closeReason = reason;
  guildData.stats.closed += 1;
  clearAutoClose(ticket.channelId);
  for (const userId of [ticket.openerId, ...(ticket.additionalUserIds || [])]) {
    await channel.permissionOverwrites.edit(userId, { SendMessages: false }, "Ticket fermé : lecture seule pour les demandeurs").catch((error) => console.warn(`[ticket] fermeture en lecture seule impossible (${userId}):`, error.message));
  }
  if (guildData.settings.closedCategoryId && channel.setParent) {
    await channel.setParent(guildData.settings.closedCategoryId, { lockPermissions: false, reason: "Ticket fermé" }).catch((error) => console.warn("[ticket] déplacement du ticket fermé impossible:", error.message));
  }
  await refreshTicketMessage(client, ticket, guildData);
  await channel.send({ embeds: [new EmbedBuilder().setColor(0x95a5a6).setDescription(`🔒 Ticket fermé. ${reason}`).setTimestamp() ] });
  if (guildData.settings.autoTranscript) {
    const file = await makeTranscript(channel);
    const target = guildData.settings.transcriptChannelId ? await client.channels.fetch(guildData.settings.transcriptChannelId).catch(() => null) : null;
    await (target?.send ? target.send({ content: `Transcription automatique · <#${channel.id}>`, files: [file] }) : channel.send({ content: "📄 Transcription automatique", files: [file] }))
      .catch((error) => console.warn("[ticket] transcription automatique impossible:", error.message));
  }
  if (guildData.settings.dmOnClose) void notifyDm(client, ticket.openerId, `Ton ticket **#${ticket.number}** dans **${guild.name}** a été fermé.`);
  await sendLog(client, guildData, { title: "🔒 Ticket fermé", description: `Salon <#${channel.id}> · demandeur <@${ticket.openerId}>`, color: 0x95a5a6 });
  return true;
}

async function reopenTicket(client, guildData, ticket) {
  if (ticket.status !== "closed") return false;
  const guild = await client.guilds.fetch(ticket.guildId);
  const channel = await guild.channels.fetch(ticket.channelId);
  ticket.status = "open";
  ticket.closedAt = null;
  ticket.lastActivityAt = Date.now();
  ticket.closeReason = null;
  for (const userId of [ticket.openerId, ...(ticket.additionalUserIds || [])]) {
    await channel.permissionOverwrites.edit(userId, { SendMessages: true }, "Ticket rouvert : écriture restaurée pour les demandeurs").catch((error) => console.warn(`[ticket] restauration d’écriture impossible (${userId}):`, error.message));
  }
  const panel = guildData.panels[ticket.panelId];
  const openCategoryId = panel?.categoryId || guildData.settings.openCategoryId;
  if (openCategoryId && channel.setParent) {
    await channel.setParent(openCategoryId, { lockPermissions: false, reason: "Ticket rouvert" }).catch((error) => console.warn("[ticket] déplacement du ticket rouvert impossible:", error.message));
  }
  await refreshTicketMessage(client, ticket, guildData);
  await channel.send({ content: `🔓 Ticket rouvert par <@${ticket.claimedBy || client.user.id}>.` });
  saveGuildData(ticket.guildId, guildData);
  scheduleAutoClose(client, ticket.guildId, ticket.channelId);
  await sendLog(client, guildData, { title: "🔓 Ticket rouvert", description: `Salon <#${channel.id}> · demandeur <@${ticket.openerId}>` });
  return true;
}

async function deleteTicket(client, guildData, ticket, { transcript = false } = {}) {
  const channel = await client.channels.fetch(ticket.channelId);
  if (!channel) throw new Error("Salon du ticket introuvable.");
  if (transcript) {
    const file = await makeTranscript(channel);
    const target = guildData.settings.transcriptChannelId ? await client.channels.fetch(guildData.settings.transcriptChannelId).catch(() => null) : null;
    if (target?.send) await target.send({ content: `Transcription avant suppression · ticket #${ticket.number}`, files: [file] });
  }
  clearAutoClose(ticket.channelId);
  await sendLog(client, guildData, { title: "🗑️ Ticket supprimé", description: `#${ticket.number} · demandeur <@${ticket.openerId}>` , color: 0xed4245 });
  guildData.stats.deleted += 1;
  delete guildData.tickets[ticket.channelId];
  saveGuildData(ticket.guildId, guildData);
  await channel.delete("Ticket supprimé par le support");
}

async function claimTicket(client, guildData, ticket, userId) {
  ticket.claimedBy = userId;
  const channel = await client.channels.fetch(ticket.channelId);
  await channel.send(`🙋 Ticket pris en charge par <@${userId}>.`);
  await refreshTicketMessage(client, ticket, guildData);
  await sendLog(client, guildData, { title: "🙋 Ticket attribué", description: `Salon <#${ticket.channelId}> · responsable <@${userId}>` });
}

function requireTicket(guildData, channelId) {
  const ticket = guildData.tickets[channelId];
  if (!ticket) throw new Error("Cette commande doit être utilisée dans un salon ticket.");
  return ticket;
}

function requireAdmin(interaction) {
  if (!isOwnerOrAdministrator(interaction)) throw new Error("Cette configuration est réservée au propriétaire du bot ou aux administrateurs du serveur.");
}

function requireSupport(interaction, guildData) {
  if (!isSupport(interaction, guildData)) throw new Error("Cette action est réservée à l’équipe support et aux administrateurs.");
}

async function editPanelMessages(client, guildId, panel) {
  for (const entry of panel.messages || []) {
    try {
      const channel = await client.channels.fetch(entry.channelId);
      const message = await channel?.messages.fetch(entry.messageId);
      await message?.edit({ embeds: [panelEmbed(panel)], components: panelComponents(panel) });
    } catch (error) {
      console.warn(`[ticket] panneau ${panel.id} dans ${entry.channelId} non actualisé:`, error.message);
    }
  }
}

async function runConfigCommand(interaction, guildData, subcommand) {
  requireAdmin(interaction);
  const settings = guildData.settings;
  if (subcommand === "role-add" || subcommand === "role-remove") {
    const role = interaction.options.getRole("role");
    if (role.id === interaction.guildId) throw new Error("Le rôle @everyone ne peut pas être un rôle de support.");
    if (subcommand === "role-add") {
      if (!settings.supportRoleIds.includes(role.id)) settings.supportRoleIds.push(role.id);
    } else {
      settings.supportRoleIds = settings.supportRoleIds.filter((id) => id !== role.id);
    }
    return `Rôles support : ${settings.supportRoleIds.length ? settings.supportRoleIds.map((id) => `<@&${id}>`).join(", ") : "aucun"}.`;
  }
  if (subcommand === "limit-role-add" || subcommand === "limit-role-remove") {
    const role = interaction.options.getRole("role");
    settings.limitBypassRoleIds ??= [];
    if (role.id === interaction.guildId) throw new Error("Le rôle @everyone ne peut pas contourner les limites.");
    if (subcommand === "limit-role-add") {
      if (!settings.limitBypassRoleIds.includes(role.id)) settings.limitBypassRoleIds.push(role.id);
    } else {
      settings.limitBypassRoleIds = settings.limitBypassRoleIds.filter((id) => id !== role.id);
    }
    return `Rôles qui ignorent les limites : ${settings.limitBypassRoleIds.map((id) => `<@&${id}>`).join(", ") || "aucun"}.`;
  }
  if (subcommand === "category-open" || subcommand === "category-closed") {
    const category = interaction.options.getChannel("categorie");
    if (category.type !== ChannelType.GuildCategory) throw new Error("Choisis une catégorie Discord.");
    settings[subcommand === "category-open" ? "openCategoryId" : "closedCategoryId"] = category.id;
    return `Catégorie ${subcommand === "category-open" ? "des tickets ouverts" : "des tickets fermés"} : ${category}.`;
  }
  if (subcommand === "log-channel" || subcommand === "transcript-channel") {
    const channel = interaction.options.getChannel("salon");
    settings[subcommand === "log-channel" ? "logChannelId" : "transcriptChannelId"] = channel.id;
    return `${subcommand === "log-channel" ? "Journal" : "Transcriptions"} configuré dans ${channel}.`;
  }
  if (subcommand === "limit-user" || subcommand === "limit-global") {
    const value = interaction.options.getInteger("nombre");
    settings[subcommand === "limit-user" ? "maxOpenPerUser" : "maxOpenGlobal"] = value;
    return `Limite mise à jour : ${value} ticket(s) ouvert(s) ${subcommand === "limit-user" ? "par membre" : "sur le serveur"}.`;
  }
  if (subcommand === "auto-close") {
    settings.autoCloseMinutes = interaction.options.getInteger("minutes");
    return settings.autoCloseMinutes ? `Fermeture automatique après ${settings.autoCloseMinutes} min sans message.` : "Fermeture automatique désactivée.";
  }
  if (subcommand === "auto-transcript") {
    settings.autoTranscript = interaction.options.getBoolean("active");
    return `Transcription automatique à la fermeture ${settings.autoTranscript ? "activée" : "désactivée"}.`;
  }
  if (subcommand === "dm-open" || subcommand === "dm-close" || subcommand === "close-confirm" || subcommand === "pin-message") {
    const key = subcommand === "dm-open" ? "dmOnOpen" : subcommand === "dm-close" ? "dmOnClose" : subcommand === "close-confirm" ? "closeConfirmation" : "pinTicketMessage";
    settings[key] = interaction.options.getBoolean("active");
    return `Option ${key} ${settings[key] ? "activée" : "désactivée"}.`;
  }
  if (subcommand === "settings") {
    return [
      `**Rôles support :** ${settings.supportRoleIds.map((id) => `<@&${id}>`).join(", ") || "aucun"}`,
      `**Rôles qui ignorent les limites :** ${(settings.limitBypassRoleIds || []).map((id) => `<@&${id}>`).join(", ") || "aucun"}`,
      `**Catégorie ouverte :** ${settings.openCategoryId ? `<#${settings.openCategoryId}>` : "aucune"}`,
      `**Catégorie fermée :** ${settings.closedCategoryId ? `<#${settings.closedCategoryId}>` : "aucune"}`,
      `**Journaux :** ${settings.logChannelId ? `<#${settings.logChannelId}>` : "aucun"}`,
      `**Transcriptions :** ${settings.transcriptChannelId ? `<#${settings.transcriptChannelId}>` : "réponse éphémère"}`,
      `**Limite par membre :** ${settings.maxOpenPerUser}`,
      `**Limite globale :** ${settings.maxOpenGlobal}`,
      `**Auto-fermeture :** ${settings.autoCloseMinutes ? `${settings.autoCloseMinutes} min` : "désactivée"}`,
      `**Transcription automatique :** ${settings.autoTranscript ? "oui" : "non"}`,
      `**DM à l’ouverture / fermeture :** ${settings.dmOnOpen ? "oui" : "non"} / ${settings.dmOnClose ? "oui" : "non"}`,
      `**Confirmation de fermeture :** ${settings.closeConfirmation ? "oui" : "non"}`,
      `**Épingler le message principal :** ${settings.pinTicketMessage ? "oui" : "non"}`,
    ].join("\n");
  }
  if (subcommand === "backup") {
    const backup = { version: 1, exportedAt: new Date().toISOString(), settings, panels: guildData.panels, macros: guildData.macros || {} };
    return new AttachmentBuilder(Buffer.from(JSON.stringify(backup, null, 2), "utf8"), { name: `tickets-${interaction.guildId}.json` });
  }
  if (subcommand === "restore") {
    const attachment = interaction.options.getAttachment("fichier");
    if (!attachment.name.toLowerCase().endsWith(".json") || attachment.size > 1_000_000) throw new Error("Joins un fichier JSON de moins de 1 Mo.");
    const url = new URL(attachment.url);
    if (url.protocol !== "https:" || !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname)) throw new Error("Pièce jointe Discord attendue.");
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("Impossible de lire le fichier joint.");
    let imported;
    try {
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1_000_000) throw new Error("Fichier trop volumineux.");
        chunks.push(chunk);
      }
      imported = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }
    catch { throw new Error("Le fichier n’est pas un JSON valide."); }
    const validated = await validateTicketBackup(imported, interaction.guild, emptyGuildData().settings);
    Object.assign(guildData, validated);
    return "Configuration et panneaux restaurés. Les tickets en cours et les statistiques n’ont pas été remplacés.";
  }
  return "Sous-commande de configuration inconnue.";
}

async function runPanelCommand(interaction, guildData, subcommand) {
  requireAdmin(interaction);
  if (subcommand === "create") {
    const name = interaction.options.getString("nom").trim().slice(0, 50);
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    guildData.panels[id] = {
      id,
      name,
      title: name,
      description: "Clique sur le bouton ci-dessous pour contacter notre équipe.",
      buttonLabel: "Ouvrir un ticket",
      buttonEmoji: "🎫",
      buttonStyle: ButtonStyle.Primary,
      color: 0x5865f2,
      questions: [],
      messages: [],
    };
    return `Panneau **${name}** créé. Identifiant : \`${id}\`. Configure-le avec /ticket panel edit, puis publie-le avec /ticket panel send.`;
  }
  if (subcommand === "list") {
    const panels = Object.values(guildData.panels);
    return panels.length
      ? panels.map((panel) => `• **${panel.name}** · ID \`${panel.id}\` · ${panel.questions.length}/5 question(s)`).join("\n")
      : "Aucun panneau. Crée le premier avec /ticket panel create.";
  }

  const panelId = interaction.options.getString("panneau");
  const panel = guildData.panels[panelId];
  if (!panel) throw new Error("Panneau introuvable. Utilise /ticket panel list pour voir ses identifiants.");

  if (subcommand === "edit") {
    const title = interaction.options.getString("titre");
    const description = interaction.options.getString("description");
    const label = interaction.options.getString("bouton");
    const color = interaction.options.getInteger("couleur");
    const emoji = interaction.options.getString("emoji");
    const style = interaction.options.getString("style");
    if (title !== null) panel.title = title;
    if (description !== null) panel.description = description;
    if (label !== null) panel.buttonLabel = label;
    if (color !== null) panel.color = color;
    if (emoji !== null) panel.buttonEmoji = emoji;
    if (style !== null) panel.buttonStyle = style === "vert" ? ButtonStyle.Success : style === "rouge" ? ButtonStyle.Danger : style === "gris" ? ButtonStyle.Secondary : ButtonStyle.Primary;
    await editPanelMessages(interaction.client, interaction.guildId, panel);
    return `Panneau **${panel.name}** modifié et republié sur ses anciens messages.`;
  }
  if (subcommand === "category") {
    const category = interaction.options.getChannel("categorie");
    if (category.type !== ChannelType.GuildCategory) throw new Error("Choisis une catégorie Discord.");
    panel.categoryId = category.id;
    return `Les tickets du panneau **${panel.name}** seront créés dans ${category}.`;
  }
  if (subcommand === "choice-add") {
    panel.menuOptions ??= [];
    if (panel.menuOptions.length >= 25) throw new Error("Un menu Discord accepte au maximum 25 choix.");
    const label = interaction.options.getString("libelle").trim();
    if (panel.menuOptions.some((item) => item.label.toLowerCase() === label.toLowerCase())) throw new Error("Ce choix existe déjà sur ce panneau.");
    panel.menuOptions.push({
      id: Math.random().toString(36).slice(2, 9),
      label,
      description: interaction.options.getString("description"),
      emoji: interaction.options.getString("emoji"),
    });
    await editPanelMessages(interaction.client, interaction.guildId, panel);
    return `Choix **${label}** ajouté. Le panneau utilise maintenant un menu déroulant.`;
  }
  if (subcommand === "choice-remove") {
    const number = interaction.options.getInteger("numero");
    if (!panel.menuOptions?.[number - 1]) throw new Error("Ce numéro de choix n’existe pas.");
    const [removed] = panel.menuOptions.splice(number - 1, 1);
    await editPanelMessages(interaction.client, interaction.guildId, panel);
    return `Choix **${removed.label}** retiré.`;
  }
  if (subcommand === "send") {
    const channel = interaction.options.getChannel("salon");
    const message = await channel.send({ embeds: [panelEmbed(panel)], components: panelComponents(panel) });
    panel.messages ??= [];
    panel.messages.push({ channelId: channel.id, messageId: message.id });
    return `Panneau **${panel.name}** publié dans ${channel}.`;
  }
  if (subcommand === "delete") {
    delete guildData.panels[panelId];
    return `Panneau **${panel.name}** supprimé de la configuration. Les anciens messages deviennent inactifs.`;
  }
  if (subcommand === "form-add") {
    if (panel.questions.length >= 5) throw new Error("Un formulaire Discord accepte au maximum 5 questions.");
    panel.questions.push({
      label: interaction.options.getString("question").trim(),
      required: interaction.options.getBoolean("obligatoire"),
      paragraph: interaction.options.getBoolean("paragraphe"),
    });
    return `Question ajoutée au panneau **${panel.name}** (${panel.questions.length}/5).`;
  }
  if (subcommand === "form-remove") {
    const number = interaction.options.getInteger("numero");
    if (!panel.questions[number - 1]) throw new Error("Ce numéro de question n’existe pas.");
    panel.questions.splice(number - 1, 1);
    return `Question ${number} supprimée du panneau **${panel.name}**.`;
  }
  if (subcommand === "form-list") {
    return panel.questions.length
      ? panel.questions.map((question, index) => `${index + 1}. ${question.label} · ${question.required ? "obligatoire" : "facultative"}`).join("\n")
      : "Aucune question configurée.";
  }
  if (subcommand === "choice-list") {
    return panel.menuOptions?.length
      ? panel.menuOptions.map((choice, index) => `${index + 1}. ${choice.emoji ? `${choice.emoji} ` : ""}**${choice.label}**${choice.description ? ` · ${choice.description}` : ""}`).join("\n")
      : "Aucun choix. Ce panneau utilise son bouton unique.";
  }
  throw new Error("Sous-commande de panneau inconnue.");
}

async function runActionCommand(interaction, guildData, subcommand) {
  const ticket = requireTicket(guildData, interaction.channelId);
  const support = isSupport(interaction, guildData);

  if (subcommand === "close") {
    if (!support && !isTicketOwner(interaction, ticket)) throw new Error("Seul le demandeur ou l’équipe support peut fermer ce ticket.");
    if (guildData.settings.closeConfirmation) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ticket:confirm-close:${interaction.user.id}:${ticket.channelId}`).setLabel("Confirmer la fermeture").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`ticket:cancel-close:${interaction.user.id}`).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
      );
      await interaction.reply({ content: "Confirmer la fermeture de ce ticket ?", components: [row], ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    await closeTicket(interaction.client, guildData, ticket);
    saveGuildData(ticket.guildId, guildData);
    await interaction.editReply("🔒 Ticket fermé.");
    return;
  }
  if (subcommand === "reopen") {
    requireSupport(interaction, guildData);
    await interaction.deferReply({ ephemeral: true });
    await reopenTicket(interaction.client, guildData, ticket);
    saveGuildData(interaction.guildId, guildData);
    await interaction.editReply("🔓 Ticket rouvert.");
    return;
  }
  if (subcommand === "claim" || subcommand === "unclaim") {
    requireSupport(interaction, guildData);
    ticket.claimedBy = subcommand === "claim" ? interaction.user.id : null;
    await interaction.channel.send(subcommand === "claim" ? `🙋 Ticket pris en charge par <@${interaction.user.id}>.` : `Ticket libéré par <@${interaction.user.id}>.`);
    await refreshTicketMessage(interaction.client, ticket, guildData);
    saveGuildData(interaction.guildId, guildData);
    await interaction.reply({ content: subcommand === "claim" ? "Ticket attribué." : "Attribution retirée.", ephemeral: true });
    return;
  }
  if (subcommand === "transcript") {
    if (!support && !isTicketOwner(interaction, ticket)) throw new Error("Seul le demandeur ou l’équipe support peut générer la transcription.");
    await interaction.deferReply({ ephemeral: true });
    const result = await deliverTranscript(interaction, interaction.channel, guildData);
    if (result.sentToChannel) await interaction.editReply(`Transcription publiée dans <#${result.channelId}>.`);
    return;
  }
  if (subcommand === "add-user" || subcommand === "remove-user") {
    requireSupport(interaction, guildData);
    const user = interaction.options.getUser("membre");
    if (user.id === interaction.client.user.id) throw new Error("Les accès du bot ne peuvent pas être modifiés ici.");
    if (subcommand === "remove-user" && user.id === ticket.openerId) throw new Error("Le demandeur ne peut pas être retiré de son ticket.");
    if (subcommand === "add-user") {
      await interaction.channel.permissionOverwrites.edit(user.id, {
        ViewChannel: true, SendMessages: ticket.status === "open", ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
      });
      if (!ticket.additionalUserIds.includes(user.id)) ticket.additionalUserIds.push(user.id);
    } else {
      await interaction.channel.permissionOverwrites.delete(user.id);
      ticket.additionalUserIds = ticket.additionalUserIds.filter((id) => id !== user.id);
    }
    saveGuildData(interaction.guildId, guildData);
    await interaction.reply({ content: subcommand === "add-user" ? `${user} ajouté au ticket.` : `${user} retiré du ticket.`, ephemeral: true });
    return;
  }
  if (subcommand === "rename") {
    requireSupport(interaction, guildData);
    const name = sanitizeChannelName(interaction.options.getString("nom"));
    await interaction.channel.setName(name, "Ticket renommé par le support");
    await interaction.reply({ content: `Salon renommé en **#${name}**.`, ephemeral: true });
    return;
  }
  if (subcommand === "escalate") {
    requireSupport(interaction, guildData);
    const targetPanelId = interaction.options.getString("panneau");
    const targetPanel = guildData.panels[targetPanelId];
    if (!targetPanel) throw new Error("Panneau cible introuvable.");
    ticket.panelId = targetPanelId;
    const channel = interaction.channel;
    const targetCategoryId = targetPanel.categoryId || guildData.settings.openCategoryId;
    if (targetCategoryId) await channel.setParent(targetCategoryId, { lockPermissions: false, reason: `Ticket transféré vers ${targetPanel.name}` });
    await refreshTicketMessage(interaction.client, ticket, guildData);
    await channel.send(`↗️ Ticket transféré vers **${targetPanel.name}** par <@${interaction.user.id}>.`);
    saveGuildData(interaction.guildId, guildData);
    await interaction.reply({ content: `Ticket transféré vers **${targetPanel.name}**.`, ephemeral: true });
    return;
  }
  if (subcommand === "delete") {
    requireSupport(interaction, guildData);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket:confirm-delete:${interaction.user.id}:${ticket.channelId}`).setLabel("Supprimer le ticket").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ticket:cancel-delete:${interaction.user.id}`).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
    );
    await interaction.reply({ content: "Confirme la suppression définitive de ce ticket. Une transcription sera conservée si un salon de transcriptions est configuré.", components: [row], ephemeral: true });
    return;
  }
  throw new Error("Action ticket inconnue.");
}

async function runStats(interaction, guildData) {
  requireSupport(interaction, guildData);
  const open = Object.values(guildData.tickets).filter((ticket) => ticket.status === "open").length;
  const closed = Object.values(guildData.tickets).filter((ticket) => ticket.status === "closed").length;
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("📊 Statistiques des tickets")
    .addFields(
      { name: "Créés", value: `${guildData.stats.created}`, inline: true },
      { name: "Ouverts", value: `${open}`, inline: true },
      { name: "Fermés", value: `${closed}`, inline: true },
      { name: "Supprimés", value: `${guildData.stats.deleted}`, inline: true },
      { name: "Panneaux actifs", value: `${Object.keys(guildData.panels).length}`, inline: true },
    );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function runMacroCommand(interaction, guildData, subcommand) {
  guildData.macros ??= {};
  if (subcommand === "creer") {
    requireAdmin(interaction);
    const name = interaction.options.getString("nom").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
    const content = interaction.options.getString("texte").trim();
    if (!name) throw new Error("Choisis un nom contenant des lettres ou des chiffres.");
    guildData.macros[name] = content;
    saveGuildData(interaction.guildId, guildData);
    await interaction.reply({ content: `Réponse rapide **${name}** enregistrée. Variables : {user}, {ticket}, {channel}.`, ephemeral: true });
    return;
  }
  if (subcommand === "supprimer") {
    requireAdmin(interaction);
    const name = interaction.options.getString("nom").toLowerCase();
    if (!guildData.macros[name]) throw new Error("Réponse rapide introuvable.");
    delete guildData.macros[name];
    saveGuildData(interaction.guildId, guildData);
    await interaction.reply({ content: `Réponse rapide **${name}** supprimée.`, ephemeral: true });
    return;
  }
  if (subcommand === "liste") {
    requireSupport(interaction, guildData);
    const names = Object.keys(guildData.macros);
    await interaction.reply({ content: names.length ? names.map((name) => `• \`${name}\``).join("\n") : "Aucune réponse rapide configurée.", ephemeral: true });
    return;
  }
  if (subcommand === "utiliser") {
    requireSupport(interaction, guildData);
    const name = interaction.options.getString("nom").toLowerCase();
    const template = guildData.macros[name];
    if (!template) throw new Error("Réponse rapide introuvable.");
    const ticket = guildData.tickets[interaction.channelId];
    if (!ticket) throw new Error("Utilise cette réponse dans un salon ticket.");
    const content = template
      .replaceAll("{user}", `<@${ticket.openerId}>`)
      .replaceAll("{ticket}", `#${ticket.number}`)
      .replaceAll("{channel}", `<#${ticket.channelId}>`);
    await interaction.channel.send({ content, allowedMentions: { users: [ticket.openerId] } });
    await interaction.reply({ content: `Réponse **${name}** envoyée.`, ephemeral: true });
    return;
  }
  throw new Error("Action de réponse rapide inconnue.");
}

async function executeTicketCommandUnlocked(interaction) {
  if (!interaction.inGuild()) throw new Error("La commande tickets s’utilise dans un serveur.");
  const state = readState();
  const guildData = getGuildData(interaction.guildId, state);
  const rawGroup = interaction.options.getSubcommandGroup(false);
  const group = rawGroup === "panneau" ? "panel" : rawGroup;
  const rawSubcommand = interaction.options.getSubcommand();
  if (rawGroup === "macro") return runMacroCommand(interaction, guildData, rawSubcommand);
  const aliases = {
    "role-ajouter": "role-add", "role-retirer": "role-remove",
    "role-limite-ajouter": "limit-role-add", "role-limite-retirer": "limit-role-remove",
    "categorie-ouverte": "category-open", "categorie-fermee": "category-closed",
    "journal": "log-channel", "transcriptions": "transcript-channel",
    "limite-membre": "limit-user", "limite-serveur": "limit-global",
    "fermeture-auto": "auto-close", "transcription-auto": "auto-transcript",
    "dm-ouverture": "dm-open", "dm-fermeture": "dm-close",
    "confirmation-fermeture": "close-confirm", "epingler-message": "pin-message",
    "parametres": "settings", "creer": "create", "liste": "list",
    "modifier": "edit", "envoyer": "send", "supprimer": "delete",
    "question-ajouter": "form-add", "question-retirer": "form-remove",
    "questions": "form-list", "fermer": "close", "rouvrir": "reopen",
    "transcription": "transcript", "prendre": "claim", "liberer": "unclaim",
    "ajouter-membre": "add-user", "retirer-membre": "remove-user",
    "renommer": "rename", "transferer": "escalate", "stats": "stats",
    "sauvegarder": "backup", "restaurer": "restore", "categorie": "category",
    "choix-ajouter": "choice-add", "choix-retirer": "choice-remove", "choix": "choice-list",
  };
  const subcommand = aliases[rawSubcommand] || rawSubcommand;

  if (group === "config") {
    const response = await runConfigCommand(interaction, guildData, subcommand);
    saveState(state);
    if (subcommand === "auto-close" || subcommand === "restore") resumeTicketAutomation(interaction.client);
    await interaction.reply(response instanceof AttachmentBuilder
      ? { content: "Sauvegarde des réglages et panneaux (sans les tickets en cours).", files: [response], ephemeral: true }
      : { content: response, ephemeral: true });
    return;
  }
  if (group === "panel") {
    const response = await runPanelCommand(interaction, guildData, subcommand);
    saveState(state);
    await interaction.reply(response instanceof AttachmentBuilder
      ? { content: "Sauvegarde créée.", files: [response], ephemeral: true }
      : { content: response, ephemeral: true });
    return;
  }
  if (group === "action") {
    if (subcommand === "stats") return runStats(interaction, guildData);
    await runActionCommand(interaction, guildData, subcommand);
    return;
  }
  throw new Error("Sous-commande inconnue. Consulte /ticket pour voir les options.");
}

async function handleTicketInteractionUnlocked(interaction) {
  if (!interaction.customId?.startsWith("ticket:")) return false;
  const parts = interaction.customId.split(":");
  try {
    if (!interaction.inGuild()) throw new Error("Action disponible uniquement sur un serveur.");
    if (["confirm-close", "confirm-delete"].includes(parts[1])) {
      if (parts[3] !== interaction.channelId || !interaction.message?.createdTimestamp || Date.now() - interaction.message.createdTimestamp > CLOSE_CONFIRM_MS) throw new Error("Confirmation expirée ou salon incorrect. Relance la commande.");
    }
    if (interaction.isButton() && parts[1] === "open") {
      await openPanelButton(interaction, parts[2]);
      return true;
    }
    if (interaction.isStringSelectMenu() && parts[1] === "select") {
      await openPanelButton(interaction, parts[2], interaction.values[0]);
      return true;
    }
    if (interaction.isModalSubmit() && parts[1] === "form") {
      await submitTicketForm(interaction, parts[2], parts[3], parts[4] || null);
      return true;
    }
    if (interaction.isButton() && parts[1] === "confirm-delete") {
      const [, , ownerId, channelId] = parts;
      const state = readState();
      const guildData = getGuildData(interaction.guildId, state);
      if (interaction.user.id !== ownerId || !isSupport(interaction, guildData)) {
        await interaction.update({ content: "Action réservée au membre qui l’a lancée et à l’équipe autorisée.", components: [] });
        return true;
      }
      await interaction.update({ content: "Suppression du ticket en cours…", components: [] });
      const ticket = guildData.tickets[channelId];
      if (!ticket) throw new Error("Ticket introuvable.");
      await deleteTicket(interaction.client, guildData, ticket, { transcript: Boolean(guildData.settings.transcriptChannelId) });
      saveState(state);
      await interaction.editReply("Ticket supprimé.");
      return true;
    }
    if (interaction.isButton() && parts[1] === "cancel-delete") {
      if (interaction.user.id !== parts[2]) {
        await interaction.reply({ content: "Seule la personne qui a lancé la suppression peut l’annuler.", ephemeral: true });
      } else {
        await interaction.update({ content: "Suppression annulée.", components: [] });
      }
      return true;
    }
    if (interaction.isButton() && parts[1] === "action") {
      const state = readState();
      const guildData = getGuildData(interaction.guildId, state);
      const ticket = requireTicket(guildData, interaction.channelId);
      const support = isSupport(interaction, guildData);
      const action = parts[2];

      if (action === "close") {
        if (!support && !isTicketOwner(interaction, ticket)) throw new Error("Seul le demandeur ou le support peut fermer ce ticket.");
        if (guildData.settings.closeConfirmation) {
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`ticket:confirm-close:${interaction.user.id}:${ticket.channelId}`).setLabel("Confirmer la fermeture").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`ticket:cancel-close:${interaction.user.id}`).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
          );
          await interaction.reply({ content: "Confirmer la fermeture de ce ticket ?", components: [row], ephemeral: true });
        } else {
          await interaction.deferReply({ ephemeral: true });
          await closeTicket(interaction.client, guildData, ticket);
          saveState(state);
          await interaction.editReply("Ticket fermé.");
        }
        return true;
      }
      if (action === "reopen") {
        requireSupport(interaction, guildData);
        await interaction.deferReply({ ephemeral: true });
        await reopenTicket(interaction.client, guildData, ticket);
        saveState(state);
        await interaction.editReply("Ticket rouvert.");
        return true;
      }
      if (action === "claim") {
        requireSupport(interaction, guildData);
        await interaction.deferReply({ ephemeral: true });
        await claimTicket(interaction.client, guildData, ticket, interaction.user.id);
        saveState(state);
        await interaction.editReply("Ticket attribué à toi.");
        return true;
      }
      if (action === "unclaim") {
        requireSupport(interaction, guildData);
        if (!ticket.claimedBy) throw new Error("Ce ticket n’est attribué à personne.");
        ticket.claimedBy = null;
        await interaction.channel.send(`↩️ Attribution retirée par <@${interaction.user.id}>.`);
        await refreshTicketMessage(interaction.client, ticket, guildData);
        saveGuildData(interaction.guildId, guildData);
        await interaction.reply({ content: "Attribution retirée.", ephemeral: true });
        return true;
      }
      if (action === "transcript") {
        if (!support && !isTicketOwner(interaction, ticket)) throw new Error("Seul le demandeur ou le support peut générer une transcription.");
        await interaction.deferReply({ ephemeral: true });
        const result = await deliverTranscript(interaction, interaction.channel, guildData);
        if (result.sentToChannel) await interaction.editReply(`Transcription publiée dans <#${result.channelId}>.`);
        return true;
      }
      if (action === "delete") {
        requireSupport(interaction, guildData);
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ticket:confirm-delete:${interaction.user.id}:${ticket.channelId}`).setLabel("Supprimer le ticket").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`ticket:cancel-delete:${interaction.user.id}`).setLabel("Annuler").setStyle(ButtonStyle.Secondary),
        );
        await interaction.reply({ content: "Confirme la suppression définitive. La transcription sera conservée si un salon est configuré.", components: [row], ephemeral: true });
        return true;
      }
    }
    if (interaction.isButton() && (parts[1] === "confirm-close" || parts[1] === "cancel-close")) {
      const [, action, ownerId, channelId] = parts;
      if (interaction.user.id !== ownerId) {
        await interaction.reply({ content: "Seule la personne qui a demandé la fermeture peut confirmer.", ephemeral: true });
        return true;
      }
      if (action === "cancel-close") {
        await interaction.update({ content: "Fermeture annulée.", components: [] });
        return true;
      }
      const state = readState();
      const guildData = getGuildData(interaction.guildId, state);
      const ticket = requireTicket(guildData, channelId);
      if (!isSupport(interaction, guildData) && !isTicketOwner(interaction, ticket)) {
        await interaction.reply({ content: "Tu n’as pas accès à la fermeture de ce ticket.", ephemeral: true });
        return true;
      }
      await interaction.update({ content: "Fermeture du ticket en cours…", components: [] });
      await closeTicket(interaction.client, guildData, ticket, "Fermé à la demande du membre.");
      saveGuildData(interaction.guildId, guildData);
      await interaction.editReply("Ticket fermé.");
      return true;
    }
  } catch (error) {
    const response = { content: error.message || "Action ticket impossible.", ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(response);
    else await interaction.reply(response);
    return true;
  }
  return true;
}

function trackTicketActivityUnlocked(message) {
  if (!message.guildId || message.author?.bot) return;
  const state = readState();
  const guildData = state.guilds[message.guildId];
  const ticket = guildData?.tickets?.[message.channelId];
  if (!ticket || ticket.status !== "open") return;
  ticket.lastActivityAt = Date.now();
  saveState(state);
  scheduleAutoClose(message.client, message.guildId, message.channelId);
}

export function resumeTicketAutomation(client) {
  const state = readState();
  for (const [guildId, guildData] of Object.entries(state.guilds)) {
    for (const ticket of Object.values(guildData.tickets)) {
      if (ticket.status === "open") scheduleAutoClose(client, guildId, ticket.channelId);
    }
  }
}

// Do not defer opening buttons: Discord requires a fresh interaction to show a modal.
// Reject competing UI actions promptly instead of letting their 3-second token expire.
async function withTicketInteraction(interaction, operation) {
  if (ticketOperations.busy) {
    await interaction.reply({ content: "Une opération sur les tickets est en cours. Réessaie dans quelques secondes.", ephemeral: true });
    return true;
  }
  return ticketOperations.run(() => operation(interaction));
}

export function executeTicketCommand(interaction) {
  return withTicketInteraction(interaction, executeTicketCommandUnlocked);
}

export function handleTicketInteraction(interaction) {
  if (!interaction.customId?.startsWith("ticket:")) return false;
  return withTicketInteraction(interaction, handleTicketInteractionUnlocked);
}

export function trackTicketActivity(message) {
  if (!message.guildId || message.author?.bot) return Promise.resolve();
  if (!readState().guilds[message.guildId]?.tickets?.[message.channelId]) return Promise.resolve();
  return ticketOperations.run(() => trackTicketActivityUnlocked(message));
}
