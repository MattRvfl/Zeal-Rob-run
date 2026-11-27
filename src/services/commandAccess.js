import { PermissionFlagsBits } from "discord.js";

export function isOwnerOrAdministrator(interaction) {
  const ownerIds = new Set([
    process.env.OWNER_ID,
    ...(process.env.OWNER_IDS || "").split(",").map((id) => id.trim()),
  ].filter(Boolean));
  return ownerIds.has(interaction.user.id)
    || Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
}

export const MODERATION_ACCESS_DENIED = "Cette commande est réservée au propriétaire du bot et aux administrateurs du serveur.";
