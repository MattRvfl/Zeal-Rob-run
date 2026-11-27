// steam.js
// lang: JS, file: src/services/steam.js
// rôle: fetch les patch notes depuis l'API Steam ISteamNews

import fetch from "node-fetch";
import config from "../../config.js";

// tags qui indiquent un vrai patch note
const PATCH_TAGS = ["patchnotes", "patch_notes", "update"];
const PATCH_TITLE_HINTS = ["anti-cheat measures and servers"];
const STEAM_ANNOUNCEMENT_IMAGE =
  /\{STEAM_CLAN_IMAGE\}[\\/"\s]*?(\d+)[\\/]+([a-z0-9_-]+\.(?:jpg|jpeg|png|webp))/i;

async function fetchAnnouncementImage(appId, gid) {
  try {
    const url = `https://steamcommunity.com/games/${appId}/announcements/detail/${gid}`;
    const response = await fetch(url);
    if (!response.ok) return null;

    const html = await response.text();
    const match = STEAM_ANNOUNCEMENT_IMAGE.exec(html);
    return match
      ? `https://clan.akamai.steamstatic.com/images/${match[1]}/${match[2]}`
      : null;
  } catch (error) {
    console.warn(`[steam] image d'annonce indisponible (${gid}):`, error.message);
    return null;
  }
}

// remplace isPatchNote par ça
function isPatchNote(item) {
  const title = (item.title || "").toLowerCase();
  const tags = Array.isArray(item.tags)
    ? item.tags.join(" ").toLowerCase()
    : (item.tags || "").toLowerCase();

  const feed = (item.feedname || "").toLowerCase();
  return PATCH_TAGS.some((tag) => tags.includes(tag) || feed.includes(tag) || title.includes(tag))
    || PATCH_TITLE_HINTS.some((hint) => title.includes(hint));
}

function restoreConcatenatedList(text) {
  // Certains billets Steam livrent la liste sans balises ni sauts de ligne.
  // On repère son introduction, puis les débuts de phrase collés aux mots précédents.
  const intro = /(?:here(?:'|’)s the full list of changes:|here(?:'|’)s what changed:|changes include:)/i;
  const match = intro.exec(text);
  if (!match) return text;

  const listStart = match.index + match[0].length;
  const remainder = text.slice(listStart);
  const outro = /(?:we(?:'|’)re continuing|we continue working|thank you for (?:sharing|reporting)|thanks for (?:sharing|reporting))/i;
  const outroMatch = outro.exec(remainder);
  if (!outroMatch) return text;

  const listText = remainder.slice(0, outroMatch.index).trim();
  const closingText = remainder.slice(outroMatch.index).trim();
  if (!listText) return text;

  const bullets = listText
    .replace(/(?<=[a-z0-9])(?=[A-Z])/g, "\n\n• ")
    .replace(/^/, "• ")
    .trim();
  const introText = match[0];
  const preamble = text
    .slice(0, match.index)
    // Les notes Steam collent parfois plusieurs phrases du même paragraphe.
    .replace(/([.!?])\s+(?=[A-Z])/g, "$1\n\n")
    .trim();

  return `${preamble}\n\n${introText}\n\n${bullets}\n\n${closingText}`;
}

function formatSteamText(text = "") {
  return restoreConcatenatedList(text)
    .replace(/\r/g, "")
    // Conserve la structure des notes Steam en Markdown lisible dans Discord.
    .replace(/\[\/?(?:list|olist)\]/gi, "\n")
    .replace(/\[\*\]/gi, "\n• ")
    .replace(/\[h[1-6]\](.*?)\[\/h[1-6]\]/gis, "\n### $1\n")
    .replace(/\[b\](.*?)\[\/b\]/gis, "**$1**")
    .replace(/\[i\](.*?)\[\/i\]/gis, "*$1*")
    .replace(/\[u\](.*?)\[\/u\]/gis, "__$1__")
    .replace(/\[strike\](.*?)\[\/strike\]/gis, "~~$1~~")
    .replace(/\[url=(https?:\/\/[^\]]+)\](.*?)\[\/url\]/gis, "[$2]($1)")
    .replace(/\[url\](https?:\/\/.*?)\[\/url\]/gis, "$1")
    .replace(/\[quote\](.*?)\[\/quote\]/gis, (_, quote) =>
      quote.trim().split("\n").map((line) => `> ${line}`).join("\n"),
    )
    .replace(/\[\/??(?:img|previewyoutube)[^\]]*\]/gi, "")
    // Retire les balises restantes sans supprimer le texte qu'elles entourent.
    .replace(/\[[^\]]+\]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function fetchPatchNotes() {
  const url = config.steam.newsUrl(config.steamAppId);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Steam API erreur: ${res.status}`);

  const data = await res.json();
  const items = data?.appnews?.newsitems ?? [];

  const patchNotes = items.filter(isPatchNote);
  return Promise.all(patchNotes.map(async (item) => ({
    gid: item.gid,
    title: item.title,
    body: formatSteamText(item.contents),
    url: item.url,
    date: item.date,
    imageUrl: await fetchAnnouncementImage(config.steamAppId, item.gid),
  })));
}
