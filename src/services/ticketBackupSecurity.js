import { ChannelType } from 'discord.js';

export async function validateTicketBackup(data, guild, defaults) {
  const fail = () => { throw new Error('Sauvegarde invalide ou contenant des références étrangères au serveur.'); };
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
  function inspect(value, depth = 0) {
    if (depth > 12) fail();
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail();
      inspect(entry, depth + 1);
    }
  }
  inspect(data);
  if (!object(data) || data.version !== 1 || !object(data.settings) || !object(data.panels)) fail();
  const settings = { ...defaults };
  const roles = await guild.roles.fetch();
  const channels = await guild.channels.fetch();
  function channel(id, type) {
    if (id === null) return;
    if (typeof id !== 'string' || !channels.has(id) || channels.get(id).guildId !== guild.id || channels.get(id).type !== type) fail();
  }
  for (const [key, value] of Object.entries(data.settings)) {
    if (!Object.hasOwn(defaults, key)) fail();
    if (Array.isArray(defaults[key])) {
      if (!Array.isArray(value) || value.length > 100 || value.some(id => typeof id !== 'string' || id === guild.id || !roles.has(id))) fail();
    } else if (typeof defaults[key] === 'boolean') {
      if (typeof value !== 'boolean') fail();
    } else if (typeof defaults[key] === 'number') {
      const max = key === 'autoCloseMinutes' ? 10080 : key === 'maxOpenGlobal' ? 500 : 25;
      if (!Number.isInteger(value) || value < (key === 'autoCloseMinutes' ? 0 : 1) || value > max) fail();
    } else channel(value, key.includes('Category') ? ChannelType.GuildCategory : ChannelType.GuildText);
    settings[key] = value;
  }
  const panels = {};
  if (Object.keys(data.panels).length > 100) fail();
  const string = (value, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) fail(); };
  for (const [id, panel] of Object.entries(data.panels)) {
    if (!/^[a-z0-9_-]{1,24}$/i.test(id) || !object(panel) || panel.id !== id) fail();
    string(panel.name, 50); string(panel.title, 256); string(panel.description, 4000);
    string(panel.buttonLabel, 80); string(panel.buttonEmoji, 50);
    if (![1, 2, 3, 4].includes(panel.buttonStyle) || !Number.isInteger(panel.color) || panel.color < 0 || panel.color > 0xffffff) fail();
    if (panel.categoryId != null) channel(panel.categoryId, ChannelType.GuildCategory);
    if (!Array.isArray(panel.questions) || panel.questions.length > 5) fail();
    for (const q of panel.questions) {
      if (!object(q)) fail();
      string(q.label, 45);
      if (typeof q.required !== 'boolean' || typeof q.paragraph !== 'boolean') fail();
    }
    if (panel.menuOptions !== undefined) {
      if (!Array.isArray(panel.menuOptions) || panel.menuOptions.length > 25) fail();
      const ids = new Set();
      for (const option of panel.menuOptions) {
        if (!object(option)) fail();
        string(option.id, 24); string(option.label, 100);
        if (!/^[a-z0-9_-]+$/i.test(option.id) || ids.has(option.id)) fail();
        ids.add(option.id);
        if (option.description != null) string(option.description, 100);
        if (option.emoji != null) string(option.emoji, 50);
      }
    }
    if (panel.menuPlaceholder !== undefined) string(panel.menuPlaceholder, 150);
    // Never edit message IDs supplied by a backup, even on the same server.
    panels[id] = { ...panel, messages: [] };
  }
  const macros = data.macros ?? {};
  if (!object(macros) || Object.keys(macros).length > 100) fail();
  for (const [key, value] of Object.entries(macros)) {
    if (!/^[a-z0-9_-]{1,32}$/.test(key)) fail();
    string(value, 1900);
  }
  return { settings, panels, macros };
}
