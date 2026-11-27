import opus from "@discordjs/opus";
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from "@discordjs/voice";
import { EmbedBuilder } from "discord.js";

const { OpusEncoder } = opus;

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
export const VOICE_THRESHOLDS = Object.freeze({
  warningDbfs: -20,
  muteDbfs: -12,
  warningHoldMs: 1_200,
  muteHoldMs: 1_200,
  muteSeconds: 2,
});
const WARNING_DBFS = VOICE_THRESHOLDS.warningDbfs;
const MUTE_DBFS = VOICE_THRESHOLDS.muteDbfs;
const WARNING_HOLD_MS = VOICE_THRESHOLDS.warningHoldMs;
const MUTE_HOLD_MS = VOICE_THRESHOLDS.muteHoldMs;
const WARNING_COOLDOWN_MS = 15_000;
const MUTE_COOLDOWN_MS = 30_000;
const AUTO_MUTE_MS = VOICE_THRESHOLDS.muteSeconds * 1_000;

const monitors = new Map();

function calculateDbfs(pcm) {
  const samples = pcm.length / 2;
  if (!samples) return -Infinity;

  let sumSquares = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    sumSquares += sample * sample;
  }

  const rms = Math.sqrt(sumSquares / samples);
  return rms === 0 ? -Infinity : 20 * Math.log10(rms / 32768);
}

async function sendNotice(client, session, { kind, userId, dbfs, detail }) {
  const isMute = kind === "mute";
  const embed = new EmbedBuilder()
    .setColor(isMute ? 0xed4245 : 0xfaa61a)
    .setTitle(isMute ? "🔇 Mute temporaire" : "🔊 Baisse un peu le volume")
    .setDescription(isMute
      ? `Le niveau sonore de <@${userId}> est resté très élevé (${dbfs.toFixed(1)} dBFS). Un mute serveur de 2 secondes a été appliqué.`
      : `Le niveau sonore de <@${userId}> est élevé (${dbfs.toFixed(1)} dBFS). Merci de baisser la voix.`)
    .setFooter({ text: detail || "Mesure numérique dBFS · aucun audio enregistré" })
    .setTimestamp();

  for (const board of session.boards) {
    try {
      const channel = await client.channels.fetch(board.channelId);
      await channel?.send({
        content: `<@${userId}>`,
        embeds: [embed],
        allowedMentions: { users: [userId] },
      });
    } catch (error) {
      console.warn(`[voice] notification impossible (${board.channelId}):`, error.message);
    }
  }
}

async function applyTemporaryMute(client, session, userId, state, dbfs) {
  const guild = await client.guilds.fetch(session.guildId);
  const member = await guild.members.fetch(userId);
  if (member.voice.serverMute) {
    state.muteInProgress = false;
    return;
  }

  await member.voice.setMute(true, "Niveau sonore très élevé dans le vocal privé de vente");
  await sendNotice(client, session, { kind: "mute", userId, dbfs });

  setTimeout(async () => {
    try {
      const currentMember = await guild.members.fetch(userId);
      if (currentMember.voice.serverMute) {
        await currentMember.voice.setMute(false, "Fin du mute automatique de 2 secondes");
      }
    } catch (error) {
      console.warn(`[voice] fin du mute impossible (${userId}):`, error.message);
    } finally {
      state.muteInProgress = false;
    }
  }, AUTO_MUTE_MS);
}

function subscribeSpeaker(client, session, monitor, userId) {
  if (userId === client.user.id || monitor.streams.has(userId)) return;

  const state = monitor.levels.get(userId) ?? {
    decoder: new OpusEncoder(SAMPLE_RATE, CHANNELS),
    warningDuration: 0,
    muteDuration: 0,
    lastWarningAt: 0,
    muteCooldownUntil: 0,
    muteInProgress: false,
  };
  monitor.levels.set(userId, state);

  const stream = monitor.connection.receiver.subscribe(userId, {
    end: { behavior: EndBehaviorType.AfterSilence, duration: 300 },
  });
  monitor.streams.set(userId, stream);

  stream.on("data", (opusPacket) => {
    try {
      const pcm = state.decoder.decode(opusPacket);
      const dbfs = calculateDbfs(pcm);
      const frameDurationMs = (pcm.length / (2 * CHANNELS * SAMPLE_RATE)) * 1000;

      if (dbfs >= WARNING_DBFS) {
        state.warningDuration += frameDurationMs;
        if (state.warningDuration >= WARNING_HOLD_MS && Date.now() - state.lastWarningAt >= WARNING_COOLDOWN_MS) {
          state.lastWarningAt = Date.now();
          void sendNotice(client, session, { kind: "warning", userId, dbfs });
        }
      } else {
        state.warningDuration = 0;
      }

      if (dbfs >= MUTE_DBFS) {
        state.muteDuration += frameDurationMs;
        if (state.muteDuration >= MUTE_HOLD_MS && !state.muteInProgress && Date.now() >= state.muteCooldownUntil) {
          state.muteDuration = 0;
          state.muteInProgress = true;
          state.muteCooldownUntil = Date.now() + MUTE_COOLDOWN_MS;
          void applyTemporaryMute(client, session, userId, state, dbfs).catch((error) => {
            state.muteInProgress = false;
            console.warn(`[voice] mute automatique impossible (${userId}):`, error.message);
            void sendNotice(client, session, {
              kind: "warning",
              userId,
              dbfs,
              detail: "Niveau très élevé · le mute a échoué; vérifier la permission Mute Members du bot.",
            });
          });
        }
      } else {
        state.muteDuration = 0;
      }
    } catch (error) {
      console.warn(`[voice] paquet audio ignoré (${userId}):`, error.message);
    }
  });

  stream.on("end", () => {
    monitor.streams.delete(userId);
    state.warningDuration = 0;
    state.muteDuration = 0;
  });
  stream.on("error", (error) => {
    monitor.streams.delete(userId);
    console.warn(`[voice] flux audio interrompu (${userId}):`, error.message);
  });
}

export async function startVocalMonitoring(client, session) {
  const guild = await client.guilds.fetch(session.guildId);
  const voiceChannel = await guild.channels.fetch(session.voiceChannelId);
  if (!voiceChannel?.permissionOverwrites) throw new Error("Le vocal de la session est introuvable.");
  await voiceChannel.permissionOverwrites.edit(session.roleId, {
    UseVAD: true,
  }, "Autoriser les membres de la session à utiliser l’activité vocale");
  if (monitors.has(session.id)) return;

  const monitor = { sessionId: session.id, connection: null, streams: new Map(), levels: new Map(), onSpeaking: null };
  const connection = joinVoiceChannel({
    channelId: session.voiceChannelId,
    guildId: session.guildId,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });
  monitor.connection = connection;
  monitors.set(session.id, monitor);

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    monitor.onSpeaking = (userId) => subscribeSpeaker(client, session, monitor, userId);
    connection.receiver.speaking.on("start", monitor.onSpeaking);
    connection.on("error", (error) => console.error("[voice] connexion vocale:", error.message));
  } catch (error) {
    monitors.delete(session.id);
    connection.destroy();
    throw error;
  }
}

export async function enableSessionVoiceActivity(client, session) {
  const guild = await client.guilds.fetch(session.guildId);
  const voiceChannel = await guild.channels.fetch(session.voiceChannelId);
  if (!voiceChannel?.permissionOverwrites) throw new Error("Le vocal de la session est introuvable.");
  await voiceChannel.permissionOverwrites.edit(session.roleId, {
    UseVAD: true,
  }, "Autoriser les membres de la session à utiliser l’activité vocale");
}

export function stopVocalMonitoring(sessionId) {
  const monitor = monitors.get(sessionId);
  if (!monitor) return;
  if (monitor.onSpeaking) monitor.connection.receiver.speaking.off("start", monitor.onSpeaking);
  for (const stream of monitor.streams.values()) stream.destroy();
  monitor.streams.clear();
  monitor.connection.destroy();
  monitors.delete(sessionId);
}
