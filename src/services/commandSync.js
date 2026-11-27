export async function syncGuildCommands(client, guild) {
  const registered = await guild.commands.fetch();
  for (const command of client.commands.values()) {
    const data = command.data.toJSON();
    const existing = registered.find((entry) => entry.name === data.name);
    if (existing) await existing.edit(data);
    else await guild.commands.create(data);
  }
  console.log(`[commands] commandes synchronisées sur ${guild.name}`);
}
