import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PermissionFlagsBits } from "discord.js";
import { isOwnerOrAdministrator, MODERATION_ACCESS_DENIED } from "./commandAccess.js";

const LOCKS_FILE = fileURLToPath(new URL("../../channel_locks.json", import.meta.url));
const LOCK_PERMISSION = PermissionFlagsBits.SendMessages;
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

function readLocks() {
  try { return JSON.parse(fs.readFileSync(LOCKS_FILE, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") console.error("[channel] lecture des verrous impossible:", error.message);
    return {};
  }
}

function saveLocks(locks) {
  fs.writeFileSync(LOCKS_FILE, JSON.stringify(locks, null, 2), "utf8");
}

function originalSendPermission(overwrite) {
  if (overwrite.allow.has(LOCK_PERMISSION)) return true;
  if (overwrite.deny.has(LOCK_PERMISSION)) return false;
  return null;
}

export async function lockTextChannel(channel, botUserId) {
  const locks = readLocks();
  if (locks[channel.id]) return { alreadyLocked: true };

  const previous = new Map();
  for (const overwrite of channel.permissionOverwrites.cache.values()) {
    previous.set(overwrite.id, {
      existed: true,
      sendMessages: originalSendPermission(overwrite),
    });
  }

  const everyoneId = channel.guild.id;
  if (!previous.has(everyoneId)) previous.set(everyoneId, { existed: false, sendMessages: null });
  if (!previous.has(botUserId)) previous.set(botUserId, { existed: false, sendMessages: null });

  const snapshot = {
    guildId: channel.guild.id,
    channelId: channel.id,
    lockedAt: Date.now(),
    previous: Object.fromEntries(previous),
  };
  locks[channel.id] = snapshot;
  saveLocks(locks);

  try {
    for (const [targetId, old] of previous) {
      await channel.permissionOverwrites.edit(targetId, {
        SendMessages: targetId === botUserId ? true : false,
      }, "Verrouillage du salon : seuls les administrateurs et le bot peuvent écrire");
      old.applied = true;
      saveLocks(locks);
    }
  } catch (error) {
    console.error(`[channel] verrouillage partiel de ${channel.id}; /unlock peut restaurer les permissions:`, error.message);
    throw new Error(`Le verrouillage n’a été appliqué qu’en partie. Lance /unlock dans ce salon pour restaurer les permissions. Détail : ${error.message}`);
  }

  return { alreadyLocked: false };
}

export async function unlockTextChannel(channel) {
  const locks = readLocks();
  const snapshot = locks[channel.id];
  if (!snapshot) return { wasLocked: false };

  const errors = [];
  for (const [targetId, old] of Object.entries(snapshot.previous)) {
    try {
      if (old.existed) {
        await channel.permissionOverwrites.edit(targetId, {
          SendMessages: old.sendMessages,
        }, "Restauration des permissions précédant /lock");
      } else {
        const overwrite = channel.permissionOverwrites.cache.get(targetId);
        if (overwrite) await overwrite.delete("Suppression de la permission temporaire de /lock");
      }
    } catch (error) {
      errors.push(`${targetId}: ${error.message}`);
    }
  }

  if (errors.length) {
    throw new Error(`Certaines permissions n’ont pas pu être restaurées : ${errors.slice(0, 3).join("; ")}`);
  }

  delete locks[channel.id];
  saveLocks(locks);
  return { wasLocked: true };
}

export async function clearTextChannel(channel) {
  if (!channel?.messages || !channel.bulkDelete) throw new Error("Le salon n’est pas un salon textuel compatible.");
  if (!channel.permissionsFor(channel.client.user)?.has(PermissionFlagsBits.ManageMessages)) {
    throw new Error("Il me manque la permission « Gérer les messages » dans ce salon.");
  }

  let deleted = 0;
  let before;
  while (true) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;

    const oldestMessage = batch.reduce((oldest, message) =>
      message.createdTimestamp < oldest.createdTimestamp ? message : oldest,
    batch.first());
    const cursor = oldestMessage.id;
    const cutoff = Date.now() - FOURTEEN_DAYS_MS;
    const recent = batch.filter((message) => message.createdTimestamp > cutoff);
    const old = batch.filter((message) => message.createdTimestamp <= cutoff);

    if (recent.size) {
      const removed = await channel.bulkDelete(recent, true);
      deleted += removed.size;
    }
    for (const message of old.values()) {
      await message.delete();
      deleted += 1;
    }

    before = cursor;
    if (batch.size < 100) break;
  }
  return deleted;
}

export async function handleClearConfirmation(interaction) {
  if (!interaction.isButton() || !interaction.customId?.startsWith("clear:")) return false;
  const [, action, ownerId, channelId] = interaction.customId.split(":");

  if (interaction.user.id !== ownerId) {
    await interaction.reply({ content: "Seule la personne qui a lancé /clear peut confirmer ou annuler.", ephemeral: true });
    return true;
  }
  if (!isOwnerOrAdministrator(interaction)) {
    await interaction.update({ content: MODERATION_ACCESS_DENIED, components: [] });
    return true;
  }
  if (action === "cancel") {
    await interaction.update({ content: "Suppression annulée.", components: [] });
    return true;
  }
  if (action !== "confirm" || !channelId) return true;

  await interaction.update({ content: "🧹 Suppression des messages en cours…", components: [] });
  try {
    const channel = await interaction.client.channels.fetch(channelId);
    if (!channel || channel.guildId !== interaction.guildId) throw new Error("Le salon demandé n’appartient pas à ce serveur.");
    const deleted = await clearTextChannel(channel);
    await interaction.editReply(`✅ Suppression terminée : **${deleted} message(s)** supprimé(s) dans <#${channelId}>.`);
  } catch (error) {
    await interaction.editReply(`❌ Suppression interrompue : ${error.message}`);
  }
  return true;
}
