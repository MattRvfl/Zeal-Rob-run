// embedBuilder.js
// lang: JS, file: src/services/embedBuilder.js
// rôle: construit l'embed discord à partir d'un patch note traduit

import { EmbedBuilder } from "discord.js";
import config from "../../config.js";

const GAME_ART =
  "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/4262460/eb2c70e5d9af9f4d74f36f0a60487e84b4911a39/capsule_616x353.jpg?t=1793811654";
const DISCORD_DESCRIPTION_LIMIT = 4096;

export function buildPatchEmbed(translated, original) {
  const title = (translated.title || original.title || "Nouvelle mise à jour").trim();
  const body = (translated.body || "Les notes de mise à jour sont disponibles sur Steam.").trim();
  const updateDate = new Date(original.date * 1000).toLocaleString("fr-FR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Europe/Paris",
  });

  // Garde une marge pour le lien, dont l'URL compte aussi dans la limite Discord.
  const configuredLimit = Number(config.maxDescriptionLength) || DISCORD_DESCRIPTION_LIMIT;
  const suffix = original.url
    ? `\n\n*[Notes complètes sur Steam ↗](${original.url})*`
    : "";
  const bodyLimit = Math.max(
    0,
    Math.min(configuredLimit, DISCORD_DESCRIPTION_LIMIT - suffix.length),
  );
  const truncated = body.length > bodyLimit;
  const lineBreak = body.lastIndexOf("\n", Math.max(0, bodyLimit - 1));
  const excerptLength = lineBreak > bodyLimit * 0.65 ? lineBreak : bodyLimit - 1;
  const excerpt = truncated
    ? `${body.slice(0, Math.max(0, excerptLength)).trimEnd()}…`
    : body;
  const description = `${excerpt}${suffix}`;

  return new EmbedBuilder()
    .setTitle(`🛠️ ${title.slice(0, 245)}`)
    .setDescription(description)
    .setColor(0xffffff)
    .setURL(original.url)
    .setTimestamp(new Date(original.date * 1000))
    .setAuthor({ name: "📰 Steam News · Notes de mise à jour" })
    .addFields({
      name: "📦 Détails de la mise à jour",
      value: `\`\`\`\n🎮 Jeu : ROB RUN\n📅 Publiée le : ${updateDate}\n\`\`\``,
    })
    .setThumbnail(GAME_ART)
    .setImage(original.imageUrl || GAME_ART)
    .setFooter({
      text: "🤖 Rob Ron • Suivi des mises à jour",
    });
}
