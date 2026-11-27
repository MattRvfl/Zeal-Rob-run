// scheduler.js
// lang: JS, file: src/services/scheduler.js
// rôle: poll Steam toutes les X minutes, poste les nouveaux patch notes

import cron from "node-cron";
import fs from "fs";
import config from "../../config.js";
import { fetchPatchNotes } from "./steam.js";
import { translateMany } from "./translator.js";
import { buildPatchEmbed } from "./embedBuilder.js";

// ── SEEN IDS ──────────────────────────────────────────────────────────────────
function loadLegacySeen() {
  if (!fs.existsSync(config.seenIdsFile)) return new Set();
  const raw = fs.readFileSync(config.seenIdsFile, "utf-8");
  return new Set(JSON.parse(raw));
}

function loadSeenByChannel(channelId, legacyChannelId) {
  if (fs.existsSync(config.seenIdsByChannelFile)) {
    try {
      const byChannel = JSON.parse(fs.readFileSync(config.seenIdsByChannelFile, "utf-8"));
      if (Array.isArray(byChannel[channelId])) return new Set(byChannel[channelId]);
    } catch (error) {
      console.error("[scheduler] état par salon illisible:", error.message);
    }
  }
  // Migre les IDs déjà publiés vers l'ancien salon, sans bloquer le nouveau.
  return channelId === legacyChannelId ? loadLegacySeen() : new Set();
}

function saveSeenByChannel(channelId, seen) {
  let byChannel = {};
  if (fs.existsSync(config.seenIdsByChannelFile)) {
    try {
      byChannel = JSON.parse(fs.readFileSync(config.seenIdsByChannelFile, "utf-8"));
    } catch {
      byChannel = {};
    }
  }
  byChannel[channelId] = [...seen];
  fs.writeFileSync(config.seenIdsByChannelFile, JSON.stringify(byChannel, null, 2), "utf-8");
}

// ── CORE CHECK ────────────────────────────────────────────────────────────────
export async function checkAndPost(channels) {
  const targets = Array.isArray(channels) ? channels : [channels];
  try {
    const patches = await fetchPatchNotes();
    for (const channel of targets) {
      const seen = loadSeenByChannel(channel.id, process.env.CHANNEL_ID);
      let hasNew = false;

      // Du plus vieux au plus récent, indépendamment pour chaque salon.
      for (const patch of [...patches].reverse()) {
        if (seen.has(patch.gid)) continue;

        const translated = await translateMany({ title: patch.title, body: patch.body });
        const embed = buildPatchEmbed(translated, patch);
        await channel.send({ embeds: [embed] });

        seen.add(patch.gid);
        hasNew = true;
        console.log(`[scheduler] posté dans #${channel.name}: ${patch.title}`);
        saveSeenByChannel(channel.id, seen);
      }

      if (!hasNew) console.log(`[scheduler] rien de nouveau dans #${channel.name}`);
    }
  } catch (err) {
    console.error("[scheduler] erreur lors du check:", err.message);
  }
}

// ── CRON JOB ──────────────────────────────────────────────────────────────────
export function startScheduler(channels) {
  const targets = Array.isArray(channels) ? channels : [channels];
  console.log(`[scheduler] démarré — interval: ${config.checkInterval}`);

  cron.schedule(config.checkInterval, () => {
    console.log("[scheduler] check en cours...");
    checkAndPost(targets);
  });

  // premier check immédiat au boot
  checkAndPost(targets);
}
