// config.js
// constantes non-sensibles, tout ce qui peut être modifié facilement

export default {
  priorityUserIds: ["378835905521385472"],
  raidPanelChannelId: "1572227951024406538",
  steamAppId: 4262460,
  checkInterval: "*/10 * * * *", // toutes les 10 minutes — syntaxe cron
  seenIdsFile: "./seen_ids.json",
  seenIdsByChannelFile: "./seen_ids_by_channel.json",
  embedColor: 0x17a2b8,
  maxDescriptionLength: 4000,
  steam: {
    newsUrl: (appId) =>
      `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=5&maxlength=10000&format=json`,
  },
};
