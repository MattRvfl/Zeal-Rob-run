import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { startVocalMonitoring, stopVocalMonitoring, VOICE_THRESHOLDS } from "./voiceMonitor.js";
import {
  ActionRowBuilder,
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

const STATE_FILE = fileURLToPath(new URL("../../vente_sessions.json", import.meta.url));
const MAX_SIGNUPS = 20;
const MAX_SELLERS_PER_TRANSPORTER = 6;
const MAX_SELLERS_PER_SESSION = 2 * MAX_SELLERS_PER_TRANSPORTER;
const activeTimers = new Map();

function readSessions() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[vente] lecture de l'état impossible:", error.message);
    return {};
  }
}

function writeSessions(sessions) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(sessions, null, 2), "utf8");
}

function getSession(guildId) {
  return readSessions()[guildId] ?? null;
}

function signupsFor(session, predicate) {
  return Object.entries(session.signups).filter(([, signup]) => predicate(signup));
}

function newestFirst(entries) {
  return entries.sort((a, b) => b[1].joinedAt - a[1].joinedAt || b[0].localeCompare(a[0]));
}

function assignTeamsBySignupTime(session) {
  const transporters = newestFirst(signupsFor(session, (signup) => signup.role === "transporter"));
  const sellers = newestFirst(signupsFor(session, (signup) => signup.role === "seller"));
  transporters.forEach(([, signup], index) => { signup.team = index === 0 ? "TEAM_1" : "TEAM_2"; });
  const transporterByTeam = Object.fromEntries(transporters.map(([userId, signup]) => [signup.team, userId]));
  session.salesOrder = sellers.map(([userId, signup], index) => {
    signup.team = index % 2 === 0 ? "TEAM_1" : "TEAM_2";
    return {
      order: index + 1,
      clientId: userId,
      transporterId: transporterByTeam[signup.team],
      status: "pending",
    };
  });
  session.currentSaleIndex = 0;
}

function formatRoster(members, details) {
  if (!members.length) return "*Personne pour le moment.*";

  const lines = members.map(([userId, signup]) => details(userId, signup));
  let value = "";
  let count = 0;
  for (const line of lines) {
    if (value.length + line.length + 1 > 800) break;
    value += `${value ? "\n" : ""}${line}`;
    count += 1;
  }
  if (count < members.length) value += `\n… et ${members.length - count} autre(s)`;
  return value;
}

function transporterFor(session, team) {
  const entry = signupsFor(session, (signup) => signup.role === "transporter" && signup.team === team)[0];
  if (!entry) return session.status === "open" ? "*Team attribuée à la fermeture des inscriptions.*" : "*Transporteur à inscrire.*";
  const [userId, signup] = entry;
  return `**${signup.pseudo}** (<@${userId}>) · ${signup.truckCapacity} places max · ${signup.vehicle}`;
}

function makeSalesOrderField(session) {
  const order = session.salesOrder ?? [];
  const rows = order.map((sale) => [sale.clientId, sale]);
  const text = (clientId, sale) => {
    const client = session.signups[clientId];
    const transporter = session.signups[sale.transporterId];
    const marker = sale.status === "completed" ? "✅" : sale.order - 1 === session.currentSaleIndex ? "▶️" : "⏳";
    const cargo = (client?.saleDetails || "Cargaison à préciser").slice(0, 40);
    return `${marker} **${sale.order}.** ${(client?.pseudo || "Client").slice(0, 16)} (<@${clientId}>) → ${(transporter?.pseudo || "Transporteur").slice(0, 16)} (<@${sale.transporterId}>) · ${cargo}`;
  };
  return formatRoster(rows, text);
}

function makeBoard(session) {
  const open = session.status === "open";
  const signupCount = Object.keys(session.signups).length;
  const canSignup = open && signupCount < MAX_SIGNUPS;
  const transporters = signupsFor(session, (signup) => signup.role === "transporter");
  const leader = signupsFor(session, (signup) => signup.role === "defenseLeader");
  const defense = signupsFor(session, (signup) => signup.role === "defender");
  const teamOne = newestFirst(signupsFor(session, (signup) => signup.team === "TEAM_1" && signup.role === "seller"));
  const teamTwo = newestFirst(signupsFor(session, (signup) => signup.team === "TEAM_2" && signup.role === "seller"));
  const pendingSellers = newestFirst(signupsFor(session, (signup) => signup.role === "seller" && !signup.team));
  const pendingTransporters = newestFirst(signupsFor(session, (signup) => signup.role === "transporter" && !signup.team));
  const salesOrder = session.salesOrder ?? [];
  const currentSale = salesOrder[session.currentSaleIndex ?? 0] ?? null;
  const salesComplete = salesOrder.length > 0 && !currentSale;
  const warningHoldSeconds = (VOICE_THRESHOLDS.warningHoldMs / 1000).toLocaleString("fr-FR");
  const muteHoldSeconds = (VOICE_THRESHOLDS.muteHoldMs / 1000).toLocaleString("fr-FR");
  const rosterLine = (userId, signup) => `• <@${userId}> · **${signup.pseudo}**${signup.vehicle ? ` · ${signup.vehicle}` : ""}${signup.saleDetails ? `\n  ↳ ${signup.saleDetails}` : ""}`;
  const embed = new EmbedBuilder()
    .setColor(open ? 0x5865f2 : 0x95a5a6)
    .setTitle(`🛒 Session ROB RUN · ${session.district || "District non précisé"}`)
    .setDescription(canSignup
      ? `Inscriptions ouvertes jusqu’à <t:${Math.floor(session.endsAt / 1000)}:F> (<t:${Math.floor(session.endsAt / 1000)}:R>).\n\nChoisis ton rôle dans le menu. **${MAX_SIGNUPS} personnes maximum, rôles obligatoires compris. Il n’est pas nécessaire d’être ${MAX_SIGNUPS} : la session démarre avec les inscrits à la fin du délai si les rôles obligatoires sont présents.** Les Teams seront attribuées du plus récent inscrit au plus ancien. Elle s’annule uniquement s’il manque deux transporteurs, un chef défense ou au moins un défenseur.`
      : open
        ? `Limite atteinte : ${MAX_SIGNUPS} inscrits maximum. Les membres inscrits peuvent encore modifier ou annuler leur inscription.`
      : session.status === "finished"
        ? `Session terminée. **${signupCount}** personne(s) ont participé.`
        : session.status === "cancelled"
          ? `Session annulée : ${session.cancelReason || "les conditions requises n’ont pas été remplies."}`
          : currentSale
            ? `Inscriptions terminées. **Passage ${currentSale.order}/${salesOrder.length}** en cours. Seul le transporteur associé ou le chef défense peut valider la vente.`
            : salesComplete
              ? `Toutes les ventes planifiées sont validées. Le vocal privé reste ouvert jusqu’à la fin de la session.`
              : `Inscriptions terminées. **${signupCount}** personne(s) inscrite(s). Le vocal privé reste réservé à l’équipe.`)
    .addFields(
      { name: "🚚 Team 1 · Transporteur", value: `${transporterFor(session, "TEAM_1")}\n\n${formatRoster(teamOne, rosterLine)}`, inline: true },
      { name: "🚚 Team 2 · Transporteur", value: `${transporterFor(session, "TEAM_2")}\n\n${formatRoster(teamTwo, rosterLine)}`, inline: true },
      { name: "🛡️ Groupe défense · Chef", value: `${formatRoster(leader, rosterLine)}\n\n**Défenseurs · défense uniquement**\n${formatRoster(defense, rosterLine)}`, inline: true },
      ...(["open", "cancelled"].includes(session.status) ? [{ name: "📝 Inscriptions vendeurs", value: formatRoster(pendingSellers, rosterLine), inline: false }] : []),
      ...(["open", "cancelled"].includes(session.status) ? [{ name: "🚛 Transporteurs inscrits", value: formatRoster(pendingTransporters, rosterLine), inline: false }] : []),
      ...(salesOrder.length ? [{ name: "📦 Ordre de passage · client → transporteur", value: makeSalesOrderField(session), inline: false }] : []),
      { name: "👥 Inscrits", value: `${signupCount}/${MAX_SIGNUPS}`, inline: true },
      { name: "🔊 Vocal privé", value: "Réservé aux inscrits", inline: true },
      { name: "🚛 Capacité véhicule", value: "Chaque transporteur indique lui-même le nombre maximal de places de son véhicule. Aucun plafond n’est imposé.", inline: true },
      { name: "✅ Conditions de lancement", value: `Transporteurs : **${transporters.length}/2**\nChef défense : **${leader.length}/1**\nDéfenseurs : **${defense.length}/1 minimum**`, inline: false },
      { name: "🔴 RÈGLE DÉFENSE · STRICTE", value: "**Les défenseurs sont exclusivement défenseurs : ils restent en défense et ne participent jamais aux ventes.** Le roulement vente / défense concerne uniquement les clients vendeurs.", inline: false },
      { name: "📋 Directives du convoi", value: "Chaque transporteur prend en charge sa cargaison et ses clients attribués, dirige son convoi, briefe ses vendeurs et organise le roulement de ses clients entre vente et défense. Les défenseurs restent exclusivement en défense. Les deux transporteurs se coordonnent sur les départs, la sécurité et le point de vente. Le chef défense donne les directives de défense et gère placement, stratégie et communication.", inline: false },
      { name: "⚠️ Consignes", value: "Cargaison safe : aucun fight pendant le transport. Seuls les transporteurs déplacent la cargaison ; les véhicules personnels des clients ne la transportent pas. Ce qui reste sur zone est confié à la défense. Dans le suivi Discord, seuls les transporteurs et le chef défense peuvent valider les ventes.", inline: false },
      { name: "🎙️ Suivi du vocal", value: session.monitoringStatus === "active"
        ? `Mesure dBFS active : avertissement au-dessus de ${VOICE_THRESHOLDS.warningDbfs} dBFS pendant ${warningHoldSeconds} s; mute serveur de ${VOICE_THRESHOLDS.muteSeconds} s au-dessus de ${VOICE_THRESHOLDS.muteDbfs} dBFS pendant ${muteHoldSeconds} s. Aucun audio n’est enregistré.`
        : session.monitoringStatus === "unavailable"
          ? "Mesure indisponible : le bot n’a pas pu rejoindre le vocal ou n’a pas les permissions requises."
          : `Activation du suivi sonore en cours (avertissement à ${VOICE_THRESHOLDS.warningDbfs} dBFS; mute ${VOICE_THRESHOLDS.muteSeconds} s à ${VOICE_THRESHOLDS.muteDbfs} dBFS). Aucun audio ne sera enregistré.`, inline: false },
    )
    .setFooter({ text: canSignup ? "Choisis un rôle dans le menu pour t’inscrire" : session.status === "finished" ? "Session terminée" : "Conditions et consignes dans ce tableau" })
    .setTimestamp(new Date(session.createdAt));

  const components = [];
  if (open) {
    const roleMenu = new StringSelectMenuBuilder()
      .setCustomId(`vente:role:${session.id}`)
      .setPlaceholder("Choisir un rôle pour s’inscrire…")
      .addOptions(
        { label: "Transporteur · chef d’une Team", value: "transporter", emoji: "🚚", description: `${Math.max(0, 2 - transporters.length)} place(s) transporteur disponible(s)` },
        { label: "Chef défense · placement et stratégie", value: "defenseLeader", emoji: "🛡️", description: leader.length ? "Rôle déjà attribué" : "1 chef défense obligatoire" },
        { label: "Client · cargaison à vendre / défense", value: "seller", emoji: "🔄", description: `${MAX_SELLERS_PER_SESSION} clients maximum, répartis entre les Teams` },
        { label: "Défenseur · défense uniquement", value: "defender", emoji: "🛡️", description: "Reste en défense ; ne participe pas aux ventes" },
        { label: "Annuler mon inscription", value: "cancel", emoji: "❌", description: "Libère ta place et ton rôle privé" },
      );
    components.push(new ActionRowBuilder().addComponents(roleMenu));
  } else if (session.status === "closed" && currentSale) {
    const confirmSale = new ButtonBuilder()
      .setCustomId(`vente:sale_done:${session.id}`)
      .setLabel(`Valider le passage ${currentSale.order}`)
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success);
    components.push(new ActionRowBuilder().addComponents(confirmSale));
  }
  return { embeds: [embed], components };
}

async function updateBoards(client, session) {
  const payload = makeBoard(session);
  for (const board of session.boards) {
    try {
      const channel = await client.channels.fetch(board.channelId);
      const message = await channel?.messages.fetch(board.messageId);
      if (message) await message.edit(payload);
    } catch (error) {
      console.warn(`[vente] mise à jour du tableau impossible (${board.channelId}):`, error.message);
    }
  }
}

export async function refreshVenteSessionBoard(client, guildId) {
  const session = getSession(guildId);
  if (!session) return false;
  await updateBoards(client, session);
  return true;
}

async function closeSession(client, session) {
  if (session.status !== "open") return;
  session.closedAt = Date.now();
  const transporterCount = signupsFor(session, (signup) => signup.role === "transporter").length;
  const hasDefenseLeader = signupsFor(session, (signup) => signup.role === "defenseLeader").length > 0;
  const defenderCount = signupsFor(session, (signup) => signup.role === "defender").length;
  if (transporterCount !== 2 || !hasDefenseLeader || defenderCount < 1) {
    session.status = "cancelled";
    session.cancelReason = `conditions manquantes : ${transporterCount}/2 transporteurs, ${hasDefenseLeader ? "1/1" : "0/1"} chef défense et ${defenderCount} défenseur(s) (1 minimum).`;
  } else {
    assignTeamsBySignupTime(session);
    session.status = "closed";
  }
  const sessions = readSessions();
  sessions[session.guildId] = session;
  writeSessions(sessions);
  const timer = activeTimers.get(session.guildId);
  if (timer) clearTimeout(timer);
  activeTimers.delete(session.guildId);
  await updateBoards(client, session);
  if (session.status === "cancelled") {
    stopVocalMonitoring(session.id);
    const guild = await client.guilds.fetch(session.guildId).catch(() => null);
    const voice = await guild?.channels.fetch(session.voiceChannelId).catch(() => null);
    const role = await guild?.roles.fetch(session.roleId).catch(() => null);
    if (voice) await voice.delete("Session de vente annulée : rôles obligatoires manquants").catch(() => {});
    if (role) await role.delete("Session de vente annulée : rôles obligatoires manquants").catch(() => {});
  }
}

function scheduleClose(client, session) {
  const remaining = Math.max(0, session.endsAt - Date.now());
  const timer = setTimeout(async () => {
    try {
      const latest = getSession(session.guildId);
      if (latest?.id === session.id) await closeSession(client, latest);
    } catch (error) {
      console.error("[vente] fermeture automatique impossible:", error.message);
    }
  }, remaining);
  activeTimers.set(session.guildId, timer);
}

export async function createVenteSession({ guild, district, duration, publicChannels, voiceCategory, botUserId }) {
  const previous = getSession(guild.id);
  if (previous?.status === "open") throw new Error("Une session de vente est déjà ouverte dans ce serveur.");
  if (previous?.status === "closed") throw new Error("La session précédente est encore en cours. Termine-la avec /vente terminer avant d’en ouvrir une autre.");

  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();
  const role = await guild.roles.create({
    name: `Vente ROB RUN ${new Date(createdAt).toLocaleDateString("fr-FR")}`,
    color: 0xffffff,
    hoist: false,
    mentionable: false,
    reason: "Rôle privé pour une session de vente ROB RUN",
  });

  let voice;
  try {
    voice = await guild.channels.create({
      name: `vente-rob-run-${new Date(createdAt).toISOString().slice(5, 10)}`,
      type: ChannelType.GuildVoice,
      parent: voiceCategory?.id ?? null,
      permissionOverwrites: [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
        { id: role.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak, PermissionFlagsBits.UseVAD] },
        { id: botUserId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers] },
      ],
      reason: "Vocal privé pour une session de vente ROB RUN",
    });
  } catch (error) {
    if (voice) await voice.delete().catch(() => {});
    await role.delete().catch(() => {});
    throw error;
  }

  const session = {
    id,
    guildId: guild.id,
    district: district.trim().slice(0, 60),
    roleId: role.id,
    voiceChannelId: voice.id,
    status: "open",
    monitoringStatus: "starting",
    createdAt,
    endsAt: createdAt + duration * 60_000,
    boards: [],
    signups: {},
  };

  try {
    saveSession(session);
    const payload = makeBoard(session);
    for (const channel of publicChannels) {
      const message = await channel.send(payload);
      session.boards.push({ channelId: channel.id, messageId: message.id });
      saveSession(session);
    }
    try {
      await startVocalMonitoring(guild.client, session);
      session.monitoringStatus = "active";
    } catch (error) {
      session.monitoringStatus = "unavailable";
      console.error("[voice] démarrage du suivi sonore impossible:", error.message);
    }
    saveSession(session);
    await updateBoards(guild.client, session);
    scheduleClose(guild.client, session);
    return { session, voice };
  } catch (error) {
    for (const board of session.boards) {
      const channel = await guild.channels.fetch(board.channelId).catch(() => null);
      if (channel) await channel.messages.delete(board.messageId).catch(() => {});
    }
    const sessions = readSessions();
    if (sessions[guild.id]?.id === id) delete sessions[guild.id];
    writeSessions(sessions);
    await voice.delete().catch(() => {});
    await role.delete().catch(() => {});
    throw error;
  }
}

export async function closeVenteSession(client, guildId) {
  const session = getSession(guildId);
  if (!session || session.status !== "open") throw new Error("Aucune inscription n’est actuellement ouverte.");
  await closeSession(client, session);
  return session;
}

export async function finishVenteSession(client, guildId) {
  const session = getSession(guildId);
  if (!session || session.status !== "closed") throw new Error("Ferme d’abord les inscriptions avec /vente fermer.");
  const pendingSales = (session.salesOrder ?? []).filter((sale) => sale.status !== "completed");
  if (pendingSales.length) throw new Error(`Il reste ${pendingSales.length} passage(s) à valider avant de terminer la session.`);

  const guild = await client.guilds.fetch(guildId);
  stopVocalMonitoring(session.id);
  const voice = await guild.channels.fetch(session.voiceChannelId).catch(() => null);
  const role = await guild.roles.fetch(session.roleId).catch(() => null);
  if (voice) await voice.delete("Fin de la session de vente");
  if (role) await role.delete("Fin de la session de vente");

  session.status = "finished";
  session.finishedAt = Date.now();
  const sessions = readSessions();
  sessions[guildId] = session;
  writeSessions(sessions);
  await updateBoards(client, session);
  return session;
}

function textInput(id, label, placeholder, required = true, maxLength = 100) {
  return new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setPlaceholder(placeholder)
    .setStyle(TextInputStyle.Short)
    .setMaxLength(maxLength)
    .setRequired(required);
}

function roleModal(session, role) {
  const modal = new ModalBuilder()
    .setCustomId(`vente:signup:${session.id}:${role}`)
    .setTitle(role === "transporter" ? "Inscription · Transporteur" : role === "defenseLeader" ? "Candidature · Chef défense" : role === "seller" ? "Inscription · Vente / défense" : "Inscription · Défense");
  const inputs = [textInput("pseudo", "Ton pseudo ROB RUN", "Pseudo affiché à l’équipe", true, 32)];

  if (role === "transporter") {
    inputs.push(
      textInput("vehicle", "Catégorie et véhicule", "Ex. camion gros coffre", true, 60),
      textInput("capacity", "Places max de ton véhicule", "Ex. 42 · chiffres uniquement", true, 100),
      textInput("safe", "Confirme la règle cargo safe", "Tape SAFE : aucun fight pendant le transport", true, 5),
    );
  } else if (role === "seller") {
    inputs.push(
      textInput("vehicle", "Ton véhicule personnel", "Véhicule choisi (il ne transporte pas la cargaison)", true, 60),
      textInput("cargo", "Ce que tu confies + somme attendue", "Ex. objet / quantité / montant", true, 100),
    );
  } else if (role === "defenseLeader") {
    inputs.push(textInput("briefing", "Briefing / informations utiles (facultatif)", "Placement, stratégie, communication", false, 100));
  } else {
    inputs.push(textInput("vehicle", "Véhicule personnel (facultatif)", "Pas de véhicule obligatoire", false, 60));
  }

  for (const input of inputs) modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

function roleCount(session, role, excludingUserId = null) {
  return Object.entries(session.signups)
    .filter(([userId, signup]) => userId !== excludingUserId && signup.role === role).length;
}

function saveSession(session) {
  const sessions = readSessions();
  sessions[session.guildId] = session;
  writeSessions(sessions);
}

export async function handleVenteComponent(interaction) {
  const isButton = interaction.isButton();
  const isMenu = interaction.isStringSelectMenu();
  const isModal = interaction.isModalSubmit();
  if (!isButton && !isMenu && !isModal) return false;
  const parts = interaction.customId.split(":");
  if (parts[0] !== "vente") return false;

  const session = getSession(interaction.guildId);
  if (!session || session.id !== parts[2]) {
    await interaction.reply({ content: "Cette session n’est plus disponible.", ephemeral: true });
    return true;
  }
  if (isButton && parts[1] === "sale_done") {
    const sale = session.salesOrder?.[session.currentSaleIndex ?? 0];
    if (session.status !== "closed" || !sale) {
      await interaction.reply({ content: "Il n’y a pas de passage en attente de validation.", ephemeral: true });
      return true;
    }
    const signup = session.signups[interaction.user.id];
    const isAssignedTransporter = signup?.role === "transporter" && interaction.user.id === sale.transporterId;
    const isDefenseLeader = signup?.role === "defenseLeader";
    if (!isAssignedTransporter && !isDefenseLeader) {
      await interaction.reply({ content: "Seul le transporteur associé à ce passage ou le chef défense peut valider la vente.", ephemeral: true });
      return true;
    }
    await interaction.deferReply({ ephemeral: true });
    sale.status = "completed";
    sale.completedBy = interaction.user.id;
    sale.completedAt = Date.now();
    session.currentSaleIndex += 1;
    saveSession(session);
    await updateBoards(interaction.client, session);
    await interaction.editReply(`Passage ${sale.order} validé. ${session.salesOrder[session.currentSaleIndex] ? `Prochain passage : **${session.salesOrder[session.currentSaleIndex].order}**.` : "Toutes les ventes prévues sont validées."}`);
    return true;
  }
  if (session.status !== "open" || Date.now() >= session.endsAt) {
    await closeSession(interaction.client, session);
    await interaction.reply({ content: "Les inscriptions sont fermées.", ephemeral: true });
    return true;
  }

  if (isMenu && parts[1] === "role") {
    const role = interaction.values[0];
    if (role === "cancel") {
      if (!session.signups[interaction.user.id]) {
        await interaction.reply({ content: "Tu n’as pas d’inscription à annuler.", ephemeral: true });
        return true;
      }
      await interaction.deferReply({ ephemeral: true });
      try {
        const latest = getSession(interaction.guildId);
        if (!latest || latest.id !== session.id || latest.status !== "open") {
          await interaction.editReply("Les inscriptions sont déjà fermées.");
          return true;
        }
        const member = await interaction.guild.members.fetch(interaction.user.id);
        await member.roles.remove(latest.roleId, "Annulation de l’inscription à la session de vente");
        const current = getSession(interaction.guildId);
        if (!current || current.id !== session.id || current.status !== "open") {
          await interaction.editReply("La session a été fermée avant la fin de l’annulation.");
          return true;
        }
        delete current.signups[interaction.user.id];
        saveSession(current);
        await updateBoards(interaction.client, current);
        await interaction.editReply("Ton inscription est annulée et ta place est libérée.");
      } catch (error) {
        console.error("[vente] annulation impossible:", error.message);
        await interaction.editReply("Je n’ai pas pu annuler l’inscription. Vérifie les permissions du bot.");
      }
      return true;
    }
    if (!session.signups[interaction.user.id] && Object.keys(session.signups).length >= MAX_SIGNUPS) {
      await interaction.reply({ content: `La session est complète : ${MAX_SIGNUPS} personnes maximum.`, ephemeral: true });
      return true;
    }
    if (role === "transporter" && roleCount(session, role, interaction.user.id) >= 2) {
      await interaction.reply({ content: "Les deux places de transporteur sont déjà prises.", ephemeral: true });
      return true;
    }
    if (role === "defenseLeader" && roleCount(session, role, interaction.user.id) >= 1) {
      await interaction.reply({ content: "Le chef défense est déjà désigné.", ephemeral: true });
      return true;
    }
    if (role === "seller" && roleCount(session, "seller", interaction.user.id) >= MAX_SELLERS_PER_SESSION) {
      await interaction.reply({ content: `La session est complète pour les clients : ${MAX_SELLERS_PER_SESSION} maximum, soit ${MAX_SELLERS_PER_TRANSPORTER} par transporteur.`, ephemeral: true });
      return true;
    }
    await interaction.showModal(roleModal(session, role));
    return true;
  }

  if (isModal && parts[1] === "signup") {
    const role = parts[3];
    const pseudo = interaction.fields.getTextInputValue("pseudo").trim();
    const existing = session.signups[interaction.user.id];
    const signup = { role, pseudo, joinedAt: existing?.joinedAt ?? Date.now() };

    if (role === "transporter") {
      const capacity = interaction.fields.getTextInputValue("capacity").trim();
      const safe = interaction.fields.getTextInputValue("safe").trim().toUpperCase();
      signup.vehicle = interaction.fields.getTextInputValue("vehicle").trim();
      signup.truckCapacity = capacity;
      if (!/^\d+$/.test(capacity) || BigInt(capacity) <= 0n) {
        await interaction.reply({ content: "Indique un nombre entier positif pour la capacité maximale du véhicule.", ephemeral: true });
        return true;
      }
      if (safe !== "SAFE") {
        await interaction.reply({ content: "Confirme la règle cargo safe en saisissant SAFE.", ephemeral: true });
        return true;
      }
    } else if (role === "defenseLeader") {
      signup.briefing = interaction.fields.getTextInputValue("briefing").trim();
    } else if (role === "seller") {
      signup.vehicle = interaction.fields.getTextInputValue("vehicle").trim();
      signup.saleDetails = interaction.fields.getTextInputValue("cargo").trim();
    } else if (role === "defender") {
      signup.vehicle = interaction.fields.getTextInputValue("vehicle").trim();
    }

    if (!pseudo) {
      await interaction.reply({ content: "Ton pseudo ROB RUN est obligatoire.", ephemeral: true });
      return true;
    }

    await interaction.deferReply({ ephemeral: true });
    try {
      const member = await interaction.guild.members.fetch(interaction.user.id);
      await member.roles.add(session.roleId, "Inscription à une session de vente ROB RUN");
      const latest = getSession(interaction.guildId);
      if (!latest || latest.id !== session.id || latest.status !== "open" || Date.now() >= latest.endsAt) {
        if (!latest?.signups?.[interaction.user.id]) await member.roles.remove(session.roleId).catch(() => {});
        if (latest?.id === session.id && latest.status === "open") await closeSession(interaction.client, latest);
        await interaction.editReply("Les inscriptions viennent de fermer. Ton inscription n’a pas été ajoutée.");
        return true;
      }
      if (!latest.signups[interaction.user.id] && Object.keys(latest.signups).length >= MAX_SIGNUPS) {
        await member.roles.remove(session.roleId, "Session complète").catch(() => {});
        await interaction.editReply(`La session est complète : ${MAX_SIGNUPS} personnes maximum.`);
        return true;
      }
      if (role === "seller" && roleCount(latest, "seller", interaction.user.id) >= MAX_SELLERS_PER_SESSION) {
        await member.roles.remove(session.roleId, "Limite de clients atteinte").catch(() => {});
        await interaction.editReply(`La session est complète pour les clients : ${MAX_SELLERS_PER_SESSION} maximum, soit ${MAX_SELLERS_PER_TRANSPORTER} par transporteur.`);
        return true;
      }
      if (role === "transporter" && roleCount(latest, role, interaction.user.id) >= 2) {
        await member.roles.remove(session.roleId, "Deux transporteurs déjà inscrits").catch(() => {});
        await interaction.editReply("Les deux places de transporteur viennent d’être prises.");
        return true;
      }
      if (role === "defenseLeader" && roleCount(latest, role, interaction.user.id) >= 1) {
        await member.roles.remove(session.roleId, "Chef défense déjà inscrit").catch(() => {});
        await interaction.editReply("Le chef défense vient d’être désigné par un autre membre.");
        return true;
      }
      latest.signups[interaction.user.id] = signup;
      saveSession(latest);
      await updateBoards(interaction.client, latest);
      await interaction.editReply(`Inscription enregistrée pour **${signup.role === "transporter" ? "transporteur" : signup.role === "defenseLeader" ? "chef défense" : signup.role === "seller" ? "client · cargaison à vendre / défense" : "défense"}**. Ta Team sera attribuée à la fermeture, du plus récent inscrit au plus ancien. Vocal privé : <#${latest.voiceChannelId}>.`);

      if (Object.keys(latest.signups).length >= MAX_SIGNUPS && roleCount(latest, "transporter") === 2 && roleCount(latest, "defenseLeader") === 1 && roleCount(latest, "defender") >= 1) {
        await closeSession(interaction.client, latest);
      }
    } catch (error) {
      console.error("[vente] inscription impossible:", error.message);
      await interaction.editReply("Je n’ai pas pu terminer l’inscription. Vérifie que le bot peut gérer le rôle de la session.");
    }
    return true;
  }
  return false;
}

export async function resumeVenteSessions(client) {
  const sessions = readSessions();
  for (const session of Object.values(sessions)) {
    if (session.status === "open") scheduleClose(client, session);
    if (["open", "closed"].includes(session.status) && ["active", "starting"].includes(session.monitoringStatus)) {
      try {
        await startVocalMonitoring(client, session);
        session.monitoringStatus = "active";
      } catch (error) {
        session.monitoringStatus = "unavailable";
        console.error("[voice] reprise du suivi sonore impossible:", error.message);
      }
      saveSession(session);
      await updateBoards(client, session);
    }
  }
}
