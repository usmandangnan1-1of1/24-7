// ============================================================
// KuyaGuard Premium Features — loaded by index.js
// ============================================================
const fs   = require('fs');
const path = require('path');
const {
  Events, PermissionFlagsBits: P, ChannelType, AuditLogEvent, MessageFlags, Routes,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');

module.exports = function premium(core) {
  const {
    client, cfg, saveStore, addCmd, commands, replyCard, secEmbed, sendLog, logConfig, toContainer, edit,
    E, toggle, isOwner, isTrusted, DANGEROUS, DATA_DIR, DEFER_FLAGS,
  } = core;

  const BACKUP_DIR = path.join(DATA_DIR, 'backups');
  const LEVEL_FILE = path.join(DATA_DIR, 'levels.json');
  const OWNER = P.Administrator;

  const card = (ok, title, text) => secEmbed(`${ok ? E.Good : E.WRONG} ${title}`, `${E.arrow} ${text}`);
  const say  = (i, ok, title, text) => replyCard(i, card(ok, title, text));
  const done = (i, ok, title, text) => i.editReply(edit(card(ok, title, text)));
  const defer = i => i.deferReply({ flags: DEFER_FLAGS });

  // A role the bot is able to give or edit
  const usableRole = role => role.id !== role.guild.id && !role.managed && role.editable;

  async function download(attachment, maxBytes) {
    if (attachment.size > maxBytes) throw new Error(`File is too big (max ${Math.floor(maxBytes / 1024 / 1024)} MB).`);
    const res = await fetch(attachment.url);
    if (!res.ok) throw new Error('Could not download the file.');
    return Buffer.from(await res.arrayBuffer());
  }

  // Files are sent by DM so they never show up in a public channel
  const dmFile = (user, name, data, note) => user.send({
    content: note,
    files: [{ attachment: Buffer.from(JSON.stringify(data, null, 2)), name }],
  }).then(() => true, () => false);

  /* ========================================================
   * PREVENTIVE ANTI-NUKE
   * Discord cannot let a bot stop an action before it happens. What CAN be done
   * is to remove the dangerous permissions from roles, so nobody can do it.
   * ======================================================== */
  addCmd('premiummode', 'Turn premium hard security on or off (owner only)', async i => {
  const on = i.options.getString('state', true) === 'on';
  const g = cfg(i.guildId);
  g.premium = on;
  saveStore();
  await logConfig(i, `**Premium hard mode** turned ${toggle(on)} **${on ? 'ON' : 'OFF'}**`);
  return say(i, true, 'Premium Hard Mode',
    `${toggle(on)} Anti-nuke, anti-spam, anti-raid, and anti-link are now ${on ? 'STRICT' : 'normal'}.`);
}, c => c.addStringOption(o => o.setName('state').setDescription('Turn on or off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
OWNER, true);
  
  addCmd('preventive', 'Remove dangerous permissions from all roles until turned off (owner only)', async i => {
    const on = i.options.getString('state', true) === 'on';
    const file = i.options.getAttachment('file');
    const g = cfg(i.guildId);
    await defer(i);
    const roles = await i.guild.roles.fetch();

    if (on) {
      const saved = { ...(g.preventive ?? {}) };
      let changed = 0, skipped = 0;
      for (const role of roles.values()) {
        const bits = role.permissions.bitfield & DANGEROUS;
        if (!bits || role.managed) continue;
        if (role.id !== i.guild.id && !role.editable) { skipped++; continue; }
        try {
          await role.setPermissions(role.permissions.bitfield & ~DANGEROUS, 'Preventive Anti-Nuke');
          saved[role.id] = String(BigInt(saved[role.id] ?? 0) | bits);
          g.preventive = saved;
          saveStore();
          changed++;
        } catch { skipped++; }
      }
      const sent = Object.keys(saved).length
        && await dmFile(i.user, 'preventive-restore.json', { guildId: i.guildId, roles: saved },
          'Keep this file. If the bot loses its data, use `/preventive state:Off file:<this file>`.');
      await logConfig(i, `${toggle(true)} **Preventive Anti-Nuke** turned **ON** (${changed} roles)`);
      return done(i, true, 'Preventive Mode ON',
        `${toggle(true)} Removed dangerous permissions from **${changed}** role(s).` +
        (skipped ? `\n${E.warning} ${skipped} role(s) are above the bot and were NOT changed.` : '') +
        (sent ? `\n${E.arrow} A restore file was sent to your DM.` : ''));
    }

    let saved = g.preventive;
    if (file) {
      try {
        const data = JSON.parse((await download(file, 1024 * 1024)).toString('utf8'));
        if (data.guildId !== i.guildId) throw new Error('This file belongs to another server.');
        saved = data.roles;
      } catch (err) { return done(i, false, 'Invalid File', err.message); }
    }
    if (!saved || !Object.keys(saved).length) {
      return done(i, false, 'Nothing To Restore', 'No saved permissions. Attach the `preventive-restore.json` from your DM.');
    }
    let restored = 0;
    const left = {};
    for (const [id, bits] of Object.entries(saved)) {
      const role = roles.get(id);
      if (!role) continue;
      try {
        await role.setPermissions(role.permissions.bitfield | (BigInt(bits) & DANGEROUS), 'Preventive Anti-Nuke off');
        restored++;
      } catch { left[id] = bits; }
    }
    g.preventive = Object.keys(left).length ? left : null;
    saveStore();
    await logConfig(i, `${toggle(false)} **Preventive Anti-Nuke** turned **OFF** (${restored} roles restored)`);
    return done(i, true, 'Preventive Mode OFF', `${toggle(false)} Restored **${restored}** role(s).` +
      (Object.keys(left).length ? `\n${E.warning} ${Object.keys(left).length} could not be restored. Move the bot role higher and try again.` : ''));
  }, c => c
    .addStringOption(o => o.setName('state').setDescription('Turn on or off').setRequired(true)
      .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }))
    .addAttachmentOption(o => o.setName('file').setDescription('Restore file (only if the bot lost its data)')),
  OWNER, true);

  /* ========================================================
   * CUSTOM BOT PROFILE (per server)
   * ======================================================== */
  addCmd('profile', 'Customize the bot profile in this server (owner only)', async i => {
    const sub = i.options.getSubcommand();
    const body = {};
    await defer(i);
    try {
      if (sub === 'reset') Object.assign(body, { nick: null, avatar: null, banner: null, bio: null });
      else {
        const nick = i.options.getString('nickname');
        const bio = i.options.getString('bio');
        if (nick) body.nick = nick.slice(0, 32);
        if (bio) body.bio = bio.slice(0, 190);
        for (const key of ['avatar', 'banner']) {
          const file = i.options.getAttachment(key);
          if (!file) continue;
          const type = (file.contentType || '').split(';')[0];
          if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) throw new Error('Only PNG, JPG, GIF or WEBP images.');
          body[key] = `data:${type};base64,${(await download(file, 8 * 1024 * 1024)).toString('base64')}`;
        }
      }
      if (!Object.keys(body).length) return done(i, false, 'Nothing To Change', 'Add a nickname, bio, avatar or banner.');
      await client.rest.patch(Routes.guildMember(i.guildId, '@me'), { body });
    } catch (err) { return done(i, false, 'Profile Not Changed', err.message.slice(0, 300)); }
    await logConfig(i, `**Bot profile** ${sub === 'reset' ? 'reset' : 'updated'}`);
    return done(i, true, 'Bot Profile', sub === 'reset' ? 'Back to the default profile.' : 'Updated for this server.');
  }, c => c
    .addSubcommand(s => s.setName('set').setDescription('Change nickname, bio, avatar or banner')
      .addStringOption(o => o.setName('nickname').setDescription('New nickname').setMaxLength(32))
      .addStringOption(o => o.setName('bio').setDescription('New bio').setMaxLength(190))
      .addAttachmentOption(o => o.setName('avatar').setDescription('New avatar'))
      .addAttachmentOption(o => o.setName('banner').setDescription('New banner')))
    .addSubcommand(s => s.setName('reset').setDescription('Go back to the default profile')),
  OWNER, true);

  /* ========================================================
   * VOICEMASTER (Join to Create)
   * ======================================================== */
  const roomCooldown = new Map();

  function panelPayload() {
    const box = toContainer(secEmbed(`${E.ON} Voice Control Panel`,
      `${E.arrow} Join **➕ Join to Create** to get your own room.\n${E.arrow} Use the buttons to control your room.`));
    const btn = (id, label) => new ButtonBuilder().setCustomId(`vm_${id}`).setLabel(label).setStyle(ButtonStyle.Secondary);
    box.addActionRowComponents(
      new ActionRowBuilder().addComponents(btn('lock', '🔒 Lock'), btn('unlock', '🔓 Unlock'), btn('hide', '🙈 Hide'), btn('show', '👁️ Show')),
      new ActionRowBuilder().addComponents(btn('rename', '✏️ Rename'), btn('limit', '👥 Limit'), btn('claim', '👑 Claim')),
    );
    return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }

  addCmd('j2c', 'Set up Join-to-Create voice rooms (owner only)', async i => {
    const sub = i.options.getSubcommand();
    const g = cfg(i.guildId);
    await defer(i);
    if (sub === 'off') {
      g.j2c = null;
      saveStore();
      await logConfig(i, `${toggle(false)} **VoiceMaster** turned **OFF**`);
      return done(i, true, 'VoiceMaster', `${toggle(false)} Join to Create is now **OFF**.`);
    }
    const category = await i.guild.channels.create({ name: 'KuyaGuard Voice', type: ChannelType.GuildCategory });
    const hub = await i.guild.channels.create({ name: '➕ Join to Create', type: ChannelType.GuildVoice, parent: category.id });
    const panel = await i.guild.channels.create({
      name: 'voice-control', type: ChannelType.GuildText, parent: category.id,
      permissionOverwrites: [
        { id: i.guild.id, deny: [P.SendMessages] },
        { id: client.user.id, allow: [P.ViewChannel, P.SendMessages] },
      ],
    });
    await panel.send(panelPayload());
    g.j2c = { hubId: hub.id, categoryId: category.id };
    saveStore();
    await logConfig(i, `${toggle(true)} **VoiceMaster** turned **ON**`);
    return done(i, true, 'VoiceMaster', `${toggle(true)} Ready! Join ${hub} and control it from ${panel}.`);
  }, c => c
    .addSubcommand(s => s.setName('setup').setDescription('Create the voice channels and control panel'))
    .addSubcommand(s => s.setName('off').setDescription('Turn off Join to Create')),
  OWNER, true);

  async function deleteIfEmpty(guild, channelId) {
    const g = cfg(guild.id);
    if (!g.rooms?.[channelId]) return;
    const ch = guild.channels.cache.get(channelId);
    if (ch && ch.members.size) return;
    if (ch) await ch.delete('Empty temporary room').catch(() => {});
    delete g.rooms[channelId];
    saveStore();
  }

  client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
    try {
      if (oldState.channelId === newState.channelId) return;
      const { guild, member } = newState;
      const g = cfg(guild.id);
      if (oldState.channelId) await deleteIfEmpty(guild, oldState.channelId);
      if (!g.j2c || newState.channelId !== g.j2c.hubId || !member || member.user.bot) return;

      const key = `${guild.id}:${member.id}`;
      if (Date.now() - (roomCooldown.get(key) ?? 0) < 10000) return;
      roomCooldown.set(key, Date.now());

      const room = await guild.channels.create({
        name: `${member.displayName}'s room`.slice(0, 100),
        type: ChannelType.GuildVoice,
        parent: guild.channels.cache.has(g.j2c.categoryId) ? g.j2c.categoryId : null,
      });
      (g.rooms ??= {})[room.id] = member.id;
      saveStore();
      await member.voice.setChannel(room).catch(() => deleteIfEmpty(guild, room.id));
    } catch (err) { console.error('[J2C]', err.message); }
  });

  async function handlePanel(i) {
    const action = i.customId.slice(3).replace('_modal', '');
    const g = cfg(i.guildId);
    const room = i.member.voice.channel;
    const reply = (ok, text) => (i.deferred ? done(i, ok, 'Voice Room', text) : say(i, ok, 'Voice Room', text));
    if (!room || !g.rooms?.[room.id]) return reply(false, 'Join your temporary room first.');
    const ownerId = g.rooms[room.id];

    if (action === 'claim') {
      if (room.members.has(ownerId)) return reply(false, 'The room owner is still here.');
      g.rooms[room.id] = i.user.id;
      saveStore();
      return reply(true, 'You now own this room.');
    }
    if (ownerId !== i.user.id) return reply(false, 'Only the room owner can do that.');

    if ((action === 'rename' || action === 'limit') && !i.isModalSubmit()) {
      const input = new TextInputBuilder().setCustomId('value').setStyle(TextInputStyle.Short).setRequired(true)
        .setLabel(action === 'rename' ? 'New room name' : 'User limit (0 = no limit)')
        .setMaxLength(action === 'rename' ? 90 : 2);
      return i.showModal(new ModalBuilder().setCustomId(`vm_${action}_modal`).setTitle('Voice Room')
        .addComponents(new ActionRowBuilder().addComponents(input)));
    }

    await defer(i);
    if (action === 'rename') {
      await room.setName(i.fields.getTextInputValue('value'));
    } else if (action === 'limit') {
      const n = Number(i.fields.getTextInputValue('value'));
      if (!Number.isInteger(n) || n < 0 || n > 99) return reply(false, 'Enter a number from 0 to 99.');
      await room.setUserLimit(n);
    } else {
      // keep the owner and the bot inside before closing the room
      await room.permissionOverwrites.edit(i.user.id, { ViewChannel: true, Connect: true });
      await room.permissionOverwrites.edit(client.user.id, { ViewChannel: true, Connect: true });
      const change = { lock: { Connect: false }, unlock: { Connect: null }, hide: { ViewChannel: false }, show: { ViewChannel: null } }[action];
      await room.permissionOverwrites.edit(i.guild.id, change);
    }
    return reply(true, 'Done.');
  }

  client.on(Events.InteractionCreate, async i => {
    if (!(i.isButton() || i.isModalSubmit()) || !i.customId.startsWith('vm_')) return;
    try { await handlePanel(i); }
    catch (err) {
      console.error('[J2C]', err.message);
      const msg = card(false, 'Voice Room', 'Could not do that. Check the bot permissions.');
      await (i.deferred ? i.editReply(edit(msg)) : replyCard(i, msg)).catch(() => {});
    }
  });

  /* ========================================================
   * SERVER BACKUPS
   * ======================================================== */
  function snapshotGuild(guild) {
    return {
      version: 1, guildId: guild.id, name: guild.name, createdAt: Date.now(),
      roles: guild.roles.cache.filter(r => !r.managed).map(r => ({
        id: r.id, name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable,
        permissions: String(r.permissions.bitfield), position: r.position,
      })),
      channels: guild.channels.cache.filter(c => !c.isThread()).map(c => ({
        id: c.id, name: c.name, type: c.type, parentId: c.parentId, position: c.rawPosition,
        topic: c.topic ?? null, nsfw: Boolean(c.nsfw), rateLimitPerUser: c.rateLimitPerUser ?? 0,
        bitrate: c.bitrate ?? null, userLimit: c.userLimit ?? 0,
        overwrites: [...c.permissionOverwrites.cache.values()].map(o => ({
          id: o.id, type: o.type, allow: String(o.allow.bitfield), deny: String(o.deny.bitfield),
        })),
      })),
    };
  }

  // Only creates what is missing. Nothing is deleted or overwritten.
  async function restoreBackup(guild, data) {
    await guild.roles.fetch();
    await guild.channels.fetch();
    const roleMap = new Map([[data.guildId, guild.id]]);
    const channelMap = new Map();
    const result = { roles: 0, channels: 0, failed: 0 };
    const reason = 'Backup restore';

    for (const r of [...data.roles].sort((a, b) => b.position - a.position)) {
      if (r.id === data.guildId) continue;
      const have = guild.roles.cache.get(r.id) ?? guild.roles.cache.find(x => x.name === r.name);
      if (have) { roleMap.set(r.id, have.id); continue; }
      try {
        const made = await guild.roles.create({
          name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable,
          permissions: BigInt(r.permissions), reason,
        });
        roleMap.set(r.id, made.id);
        result.roles++;
      } catch { result.failed++; }
    }

    const isCategory = c => (c.type === ChannelType.GuildCategory ? 0 : 1);
    for (const c of [...data.channels].sort((a, b) => isCategory(a) - isCategory(b) || a.position - b.position)) {
      const parent = c.parentId ? channelMap.get(c.parentId) ?? null : null;
      const have = guild.channels.cache.get(c.id)
        ?? guild.channels.cache.find(x => x.name === c.name && x.type === c.type && x.parentId === parent);
      if (have) { channelMap.set(c.id, have.id); continue; }
      const permissionOverwrites = c.overwrites
        .map(o => ({ id: o.type === 0 ? roleMap.get(o.id) : (guild.members.cache.has(o.id) ? o.id : null),
          type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) }))
        .filter(o => o.id);
      try {
        const made = await guild.channels.create({
          name: c.name, type: c.type, parent, permissionOverwrites, reason,
          topic: c.topic ?? undefined, nsfw: c.nsfw, rateLimitPerUser: c.rateLimitPerUser || undefined,
          userLimit: c.userLimit || undefined,
          bitrate: c.bitrate ? Math.min(c.bitrate, guild.maximumBitrate) : undefined,
        });
        channelMap.set(c.id, made.id);
        result.channels++;
      } catch { result.failed++; }
    }
    return result;
  }

  const backupFile = (guildId, id) => path.join(BACKUP_DIR, `${guildId}-${id}.json`);
  const listBackups = guildId => {
    try {
      return fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(`${guildId}-`) && f.endsWith('.json'))
        .map(f => f.slice(guildId.length + 1, -5)).sort().reverse();
    } catch { return []; }
  };
  const restoring = new Set();

  addCmd('backup', 'Server backups: create, list, load, delete (owner only)', async i => {
    const sub = i.options.getSubcommand();
    const id = (i.options.getString('id') || '').toLowerCase();
    if (id && !/^[a-z0-9]+$/.test(id)) return say(i, false, 'Backup', 'Invalid backup ID.');
    await defer(i);

    if (sub === 'create') {
      await i.guild.roles.fetch();
      await i.guild.channels.fetch();
      const data = snapshotGuild(i.guild);
      const newId = Date.now().toString(36);
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(backupFile(i.guildId, newId), JSON.stringify(data));
      for (const old of listBackups(i.guildId).slice(10)) fs.unlinkSync(backupFile(i.guildId, old));
      const sent = await dmFile(i.user, `backup-${newId}.json`, data, 'Server backup. Keep this file safe.');
      return done(i, true, 'Backup Created', `ID: \`${newId}\` (${data.roles.length} roles, ${data.channels.length} channels)\n` +
        (sent ? `${E.arrow} A copy was sent to your DM.` : `${E.warning} Could not DM you the copy. Open your DMs and create again.`));
    }
    if (sub === 'list') {
      const list = listBackups(i.guildId);
      return done(i, true, 'Backups', list.length
        ? list.map(x => `\`${x}\` — <t:${Math.floor(parseInt(x, 36) / 1000)}:f>`).join('\n')
        : 'No backups yet. Use `/backup create`.');
    }
    if (sub === 'delete') {
      try { fs.unlinkSync(backupFile(i.guildId, id)); } catch { return done(i, false, 'Backup', 'Backup not found.'); }
      return done(i, true, 'Backup', 'Deleted.');
    }

    // load
    const file = i.options.getAttachment('file');
    let data;
    try {
      if (file) data = JSON.parse((await download(file, 5 * 1024 * 1024)).toString('utf8'));
      else if (id) data = JSON.parse(fs.readFileSync(backupFile(i.guildId, id), 'utf8'));
      else return done(i, false, 'Backup', 'Give a backup ID or attach a backup file.');
      if (data.version !== 1 || data.guildId !== i.guildId || !Array.isArray(data.roles) || !Array.isArray(data.channels)) {
        throw new Error('not a backup of this server');
      }
    } catch { return done(i, false, 'Backup', 'Backup not found, or it is not a valid backup of this server.'); }

    if (restoring.has(i.guildId)) return done(i, false, 'Backup', 'A restore is already running.');
    restoring.add(i.guildId);
    try {
      const r = await restoreBackup(i.guild, data);
      await logConfig(i, `**Backup restored:** ${r.roles} roles, ${r.channels} channels`);
      await done(i, true, 'Backup Restored', `Created ${r.roles} roles and ${r.channels} channels.` +
        (r.failed ? `\n${E.warning} ${r.failed} item(s) failed.` : ''));
    } finally { restoring.delete(i.guildId); }
  }, c => c
    .addSubcommand(s => s.setName('create').setDescription('Save a snapshot of roles and channels'))
    .addSubcommand(s => s.setName('list').setDescription('Show saved backups'))
    .addSubcommand(s => s.setName('load').setDescription('Re-create missing roles and channels')
      .addStringOption(o => o.setName('id').setDescription('Backup ID'))
      .addAttachmentOption(o => o.setName('file').setDescription('Or a backup file')))
    .addSubcommand(s => s.setName('delete').setDescription('Delete a saved backup')
      .addStringOption(o => o.setName('id').setDescription('Backup ID').setRequired(true))),
  OWNER, true);

  /* ========================================================
   * MASSROLE / MASSUNBAN
   * ======================================================== */
  const busy = new Set();

  async function massJob(i, title, items, work) {
    if (busy.has(i.guildId)) return done(i, false, title, 'Another mass action is still running.');
    busy.add(i.guildId);
    try {
      await done(i, true, title, `Working on **${items.length}** user(s). This can take a while.`);
      let ok = 0, failed = 0;
      for (const item of items) await work(item).then(() => ok++, () => failed++);
      const result = card(true, `${title} Done`, `Success: **${ok}** • Failed: **${failed}**`);
      await sendLog(i.guild, result, 'nuke');
      await i.editReply(edit(result)).catch(() => {});   // the reply expires after 15 minutes
    } finally { busy.delete(i.guildId); }
  }

  addCmd('massrole', 'Add or remove a role for all members (owner only)', async i => {
    const add = i.options.getString('action', true) === 'add';
    const role = await i.guild.roles.fetch(i.options.getRole('role', true).id);
    await defer(i);
    if (!usableRole(role)) return done(i, false, 'Massrole', 'I cannot manage that role. Move my role above it.');
    if (add && (role.permissions.bitfield & DANGEROUS)) {
      return done(i, false, 'Massrole', 'That role has dangerous permissions. Refused for safety.');
    }
    const members = await i.guild.members.fetch();
    const targets = [...members.filter(m => !m.user.bot && m.roles.cache.has(role.id) !== add).values()];
    await logConfig(i, `**Massrole ${add ? 'add' : 'remove'}:** ${role} (${targets.length} members)`);
    return massJob(i, 'Massrole', targets, m => (add ? m.roles.add(role, 'Massrole') : m.roles.remove(role, 'Massrole')));
  }, c => c
    .addStringOption(o => o.setName('action').setDescription('Add or remove').setRequired(true)
      .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
    .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)),
  OWNER, true);

  addCmd('massunban', 'Unban everyone (owner only)', async i => {
    if (i.options.getString('confirm', true) !== 'yes') return say(i, false, 'Massunban', 'Cancelled.');
    await defer(i);
    const ids = [];
    let after;
    for (;;) {
      const page = await i.guild.bans.fetch({ limit: 1000, after, cache: false });
      ids.push(...page.keys());
      if (page.size < 1000) break;
      after = [...page.keys()].reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));
    }
    await logConfig(i, `**Massunban** started (${ids.length} users)`);
    return massJob(i, 'Massunban', ids, id => i.guild.members.unban(id, 'Massunban'));
  }, c => c.addStringOption(o => o.setName('confirm').setDescription('Are you sure?').setRequired(true)
    .addChoices({ name: 'Yes, unban everyone', value: 'yes' }, { name: 'Cancel', value: 'no' })),
  OWNER, true);

  /* ========================================================
   * LOCKROLE / UNLOCKROLE
   * ======================================================== */
  addCmd('lockrole', 'Only the owner and whitelisted users can give this role (owner only)', async i => {
    const role = i.options.getRole('role', true);
    const g = cfg(i.guildId);
    g.lockedRoles = [...new Set([...(g.lockedRoles ?? []), role.id])];
    saveStore();
    await logConfig(i, `**Lockrole:** ${role}`);
    return say(i, true, 'Role Locked', `${toggle(true)} ${role} is now protected.`);
  }, c => c.addRoleOption(o => o.setName('role').setDescription('Role to protect').setRequired(true)), OWNER, true);

  addCmd('unlockrole', 'Remove the protection from a role (owner only)', async i => {
    const role = i.options.getRole('role', true);
    const g = cfg(i.guildId);
    g.lockedRoles = (g.lockedRoles ?? []).filter(id => id !== role.id);
    saveStore();
    await logConfig(i, `**Unlockrole:** ${role}`);
    return say(i, true, 'Role Unlocked', `${toggle(false)} ${role} is no longer protected.`);
  }, c => c.addRoleOption(o => o.setName('role').setDescription('Role to unprotect').setRequired(true)), OWNER, true);

  client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
    try {
      if (entry.action !== AuditLogEvent.MemberRoleUpdate) return;
      if (!entry.executorId || isTrusted(guild, entry.executorId)) return;
      const locked = cfg(guild.id).lockedRoles ?? [];
      const added = (entry.changes.find(c => c.key === '$add')?.new ?? []).filter(r => locked.includes(r.id));
      if (!added.length) return;
      const target = await guild.members.fetch(entry.targetId);
      for (const r of added) await target.roles.remove(r.id, 'Lockrole: unauthorized assignment');
      await sendLog(guild, card(false, 'Locked Role Removed',
        `<@${entry.executorId}> tried to give ${added.map(r => `<@&${r.id}>`).join(', ')} to <@${entry.targetId}>.`), 'nuke');
    } catch (err) { console.error('[LOCKROLE]', err.message); }
  });

  /* ========================================================
   * LEVELS
   * Level L needs 100 × L² total XP.
   * ======================================================== */
  const MAX_LEVEL = 1000;
  let levels = {};
  try { levels = JSON.parse(fs.readFileSync(LEVEL_FILE, 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') { console.error('[LEVELS] Cannot read levels file:', err.message); process.exit(1); } }

  let dirty = false;
  function saveLevels() {
    if (!dirty) return;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(`${LEVEL_FILE}.tmp`, JSON.stringify(levels));
      fs.renameSync(`${LEVEL_FILE}.tmp`, LEVEL_FILE);
      dirty = false;
    } catch (err) { console.error('[LEVELS] Could not save:', err.message); }
  }
  setInterval(saveLevels, 30000).unref();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { saveLevels(); process.exit(0); });

  const levelOf = xp => Math.floor(Math.sqrt(xp / 100));
  const xpCooldown = new Map();

  function setXp(guildId, userId, xp) {
    (levels[guildId] ??= {})[userId] = Math.max(0, Math.min(xp, 100 * MAX_LEVEL ** 2));
    dirty = true;
    return levels[guildId][userId];
  }
  const getXp = (guildId, userId) => levels[guildId]?.[userId] ?? 0;

  client.on(Events.MessageCreate, async message => {
    try {
      if (!message.guild || message.author.bot) return;
      const key = `${message.guild.id}:${message.author.id}`;
      if (Date.now() - (xpCooldown.get(key) ?? 0) < 60000) return;
      xpCooldown.set(key, Date.now());
      const before = getXp(message.guild.id, message.author.id);
      const after = setXp(message.guild.id, message.author.id, before + 15 + Math.floor(Math.random() * 11));
      if (levelOf(after) > levelOf(before)) {
        await message.channel.send({
          content: `${E.Good} ${message.author} reached **level ${levelOf(after)}**!`,
          allowedMentions: { users: [message.author.id] },
        });
      }
    } catch {}
  });

  const rankText = (guildId, user) => {
    const xp = getXp(guildId, user.id);
    return `${user} • Level **${levelOf(xp)}** • **${xp}** XP (next level at ${100 * (levelOf(xp) + 1) ** 2})`;
  };

  addCmd('rank', 'See your level and XP', i => say(i, true, 'Rank', rankText(i.guildId, i.options.getUser('user') ?? i.user)),
    c => c.addUserOption(o => o.setName('user').setDescription('Member')));

  addCmd('leaderboard', 'Top 10 members by XP', i => {
    const top = Object.entries(levels[i.guildId] ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
    return say(i, true, 'Leaderboard', top.length
      ? top.map(([id, xp], n) => `**${n + 1}.** <@${id}> — Level ${levelOf(xp)} (${xp} XP)`).join('\n')
      : 'No XP yet.');
  });

  const userOpt = o => o.setName('user').setDescription('Member').setRequired(true);

  addCmd('setlevel', "Set a member's level (owner only)", async i => {
    const user = i.options.getUser('user', true);
    setXp(i.guildId, user.id, 100 * i.options.getInteger('level', true) ** 2);
    saveLevels();
    return say(i, true, 'Level Updated', rankText(i.guildId, user));
  }, c => c.addUserOption(userOpt)
    .addIntegerOption(o => o.setName('level').setDescription('New level').setRequired(true).setMinValue(0).setMaxValue(MAX_LEVEL)),
  OWNER, true);

  addCmd('setxp', "Set a member's XP (owner only)", async i => {
    const user = i.options.getUser('user', true);
    setXp(i.guildId, user.id, i.options.getInteger('xp', true));
    saveLevels();
    return say(i, true, 'XP Updated', rankText(i.guildId, user));
  }, c => c.addUserOption(userOpt)
    .addIntegerOption(o => o.setName('xp').setDescription('New total XP').setRequired(true).setMinValue(0).setMaxValue(100 * MAX_LEVEL ** 2)),
  OWNER, true);

  /* ========================================================
   * PREFIXLESS COMMANDS
   * Authorized users can type "rank" or "antilink off" without "/".
   * Permission and owner-only checks still apply.
   * ======================================================== */
  addCmd('prefixless', 'Manage who can use commands without "/" (owner only)', async i => {
    const sub = i.options.getSubcommand();
    const g = cfg(i.guildId);
    g.prefixless ??= [];
    if (sub === 'list') {
      return say(i, true, 'Prefixless', g.prefixless.length ? g.prefixless.map(id => `<@${id}>`).join(', ') : 'Nobody yet.');
    }
    const user = i.options.getUser('user', true);
    g.prefixless = g.prefixless.filter(id => id !== user.id);
    if (sub === 'add') g.prefixless.push(user.id);
    saveStore();
    await logConfig(i, `**Prefixless:** ${sub === 'add' ? 'added' : 'removed'} ${user}`);
    return say(i, true, 'Prefixless', `${toggle(sub === 'add')} ${user}`);
  }, c => c
    .addSubcommand(s => s.setName('add').setDescription('Allow a user').addUserOption(userOpt))
    .addSubcommand(s => s.setName('remove').setDescription('Remove a user').addUserOption(userOpt))
    .addSubcommand(s => s.setName('list').setDescription('Show allowed users')),
  OWNER, true);

  // Turns "massrole add @Role" into the same option values a slash command gives.
  // Returns null when the message is not an exact command, so normal chat is ignored.
  async function parseText(message, command) {
    const words = message.content.trim().split(/\s+/).slice(1);
    let defs = command.data.toJSON().options ?? [];
    let sub = null;
    if (defs.some(d => d.type === 1)) {
      const found = defs.find(d => d.name === words[0]?.toLowerCase());
      if (!found) return null;
      words.shift();
      sub = found.name;
      defs = found.options ?? [];
    }
    const values = {};
    const attachments = [...message.attachments.values()];
    for (const [index, d] of defs.entries()) {
      let value = null;
      if (d.type === 11) value = attachments.shift() ?? null;
      else if (words.length) {
        const word = words[0];
        const id = word.match(/^(?:<(?:@[!&]?|#))?(\d{17,20})>?$/)?.[1];
        if (d.type === 3 && d.choices) value = d.choices.find(c => [c.value, c.name.toLowerCase()].includes(word.toLowerCase()))?.value ?? null;
        else if (d.type === 3) value = index === defs.length - 1 ? words.splice(0).join(' ') : word;
        else if (d.type === 4) {
          const n = Number(word);
          if (Number.isInteger(n) && n >= (d.min_value ?? n) && n <= (d.max_value ?? n)) value = n;
        }
        else if (d.type === 6 && id) value = await client.users.fetch(id).catch(() => null);
        else if (d.type === 7 && id) value = message.guild.channels.cache.get(id) ?? null;
        else if (d.type === 8 && id) value = message.guild.roles.cache.get(id) ?? null;
        if (value !== null && words.length) words.shift();
      }
      if (value === null && d.required) return null;
      values[d.name] = value;
    }
    return words.length ? null : { sub, values };
  }

  function textInteraction(message, { sub, values }) {
    let sent = null;
    const clean = p => ({ ...p, flags: (p.flags ?? 0) & ~MessageFlags.Ephemeral, allowedMentions: { parse: [], repliedUser: false } });
    const i = {
      guild: message.guild, guildId: message.guild.id, channel: message.channel,
      user: message.author, member: message.member, memberPermissions: message.member.permissions,
      deferred: false, replied: false,
      options: {
        getSubcommand: () => sub,
        getString: n => values[n] ?? null, getInteger: n => values[n] ?? null, getUser: n => values[n] ?? null,
        getRole: n => values[n] ?? null, getChannel: n => values[n] ?? null, getAttachment: n => values[n] ?? null,
      },
      deferReply: async () => { i.deferred = true; },
      reply: async p => { sent = await message.reply(clean(p)); i.replied = true; },
      editReply: async p => {
        const payload = { ...p, flags: MessageFlags.IsComponentsV2 };
        sent = sent ? await sent.edit(payload) : await message.reply(clean(payload));
      },
      followUp: async p => { await message.reply(clean(p)); },
    };
    return i;
  }

  client.on(Events.MessageCreate, async message => {
    try {
      if (!message.guild || message.author.bot || !message.member) return;
      if (!cfg(message.guild.id).prefixless?.includes(message.author.id)) return;
      const name = message.content.trim().split(/\s+/)[0]?.toLowerCase();
      const command = commands.get(name);
      if (!command) return;
      const parsed = await parseText(message, command);
      if (!parsed) return;
      const i = textInteraction(message, parsed);
      if (command.perm && !i.memberPermissions.has(command.perm)) return say(i, false, 'No Permission', 'You cannot use this command.');
      if (command.ownerOnly && !isOwner(i)) return say(i, false, 'Owner Only', 'Only the **server owner** can use this.');
      await command.run(i);
    } catch (err) {
      console.error('[PREFIXLESS]', err.message);
      await message.reply(`${E.WRONG} Something went wrong.`).catch(() => {});
    }
  });

  // Remove temporary rooms that emptied while the bot was offline
  client.once(Events.ClientReady, async () => {
    for (const guild of client.guilds.cache.values()) {
      for (const id of Object.keys(cfg(guild.id).rooms ?? {})) await deleteIfEmpty(guild, id);
    }
  });
};
