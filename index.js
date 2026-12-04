require('dotenv').config();
const {
  Client, GatewayIntentBits, Events, EmbedBuilder, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent,
  MessageFlags, InteractionContextType, SlashCommandBuilder,
  GuildVerificationLevel
} = require('discord.js');

// ============================================================
// ENV
// ============================================================
const TOKEN       = process.env.DISCORD_TOKEN;
const LOG_CHANNEL = process.env.LOG_CHANNEL_ID;
const VERIFY_ROLE = process.env.VERIFY_ROLE_ID;
const OWNER_ID    = process.env.OWNER_ID;
// Mga pinagkakatiwalaang user/bot ID (comma-separated). Sila lang at ang owner ang exempt sa Anti-Nuke.
const WHITELIST   = (process.env.WHITELIST_IDS || '').split(',').map(x => x.trim()).filter(Boolean);

if (!TOKEN) { console.error('[ERROR] Walang DISCORD_TOKEN sa .env'); process.exit(1); }

// ============================================================
// APPLICATION EMOJIS
// Kinukuha ang tamang format (static/animated) pagka-online ng bot.
// Ang IDs sa ibaba ay backup lang.
// ============================================================
const EMOJI_IDS = {
  WRONG:   '1578306285001252934',
  weed:    '1578305454226931712',
  Good:    '1578305355719376937',
  warning: '1578305329253327019',
  arrow:   '1578305303865462884',
  angry:   '1578305267504779314',
};

const E = {};
for (const [name, id] of Object.entries(EMOJI_IDS)) {
  E[name] = `<:${name}:${id}>`;
}

async function loadEmojis(app) {
  let list = null;
  try { list = await app.emojis.fetch(); }
  catch (err) { console.warn('[EMOJIS] Hindi ma-fetch ang app emojis:', err.message); }

  for (const [name, id] of Object.entries(EMOJI_IDS)) {
    // Hanapin sa app emojis, tapos sa mga server emojis
    const found = list?.get(id) || list?.find(e => e.name === name)
      || app.client.emojis.cache.get(id);
    if (!found) { console.warn(`[EMOJIS] Hindi mahanap: ${name}`); continue; }
    E[name] = found.toString(); // automatic <a:name:id> kung animated
    if (!found.animated) console.warn(`[EMOJIS] Static (hindi gagalaw): ${name}`);
  }
}

// ============================================================
// CONFIG
// ============================================================
const CONFIG = {
  spam: {
    maxMessages:  5,
    timeWindow:   4000,
    muteDuration: 5 * 60 * 1000,
  },
  raid: {
    joinThreshold:     5,
    joinWindow:        10000,
    action:            'kick',            // 'kick' o 'ban'
    duration:          10 * 60 * 1000,    // humahaba habang may sumasali pa
    minAccountAgeDays: 7,                 // 0 para i-off
  },
  nuke: {
    maxScore:   3,                        // puntos bago parusahan
    timeWindow: 30000,
    punishment: 'ban',                    // 'ban' o 'strip'
  },
  allowedDomains: [
    'discord.com',
    'discord.gg',
    'tenor.com',
    'giphy.com',
    'imgur.com',
  ],
};

// ============================================================
// CLIENT
// ============================================================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
  ],
});

// ============================================================
// HELPERS
// ============================================================
const sleep = ms => new Promise(r => setTimeout(r, ms));

const GREEN  = 0x22c55e;
const RED    = 0xef4444;
const YELLOW = 0xf59e0b;
const PURPLE = 0x9333ea;
const BLUE   = 0x3b82f6;

function secEmbed(title, desc, color = PURPLE) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(desc)
    .setTimestamp();
}

async function sendLog(guild, embed) {
  if (!LOG_CHANNEL) return;
  try {
    const ch = await guild.channels.fetch(LOG_CHANNEL).catch(() => null);
    if (ch?.isTextBased()) await ch.send({ embeds: [embed] });
  } catch {}
}

function isWhitelisted(member) {
  if (!member) return false;
  if (member.id === OWNER_ID) return true;
  if (member.id === member.guild.ownerId) return true;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  return false;
}

async function timeoutUser(member, duration, reason) {
  try {
    if (!member.moderatable) return false;
    await member.timeout(duration, reason);
    return true;
  } catch { return false; }
}

async function stripPerms(guild, userId, reason) {
  try {
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member || !member.manageable) return false;
    const roles = member.roles.cache.filter(r => r.id !== guild.id && !r.managed);
    for (const [, role] of roles) await member.roles.remove(role, reason).catch(() => {});
    await member.timeout(28 * 24 * 60 * 60 * 1000, reason).catch(() => {});
    return !member.roles.cache.some(r => r.permissions.any(
      [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles]));
  } catch { return false; }
}

// ============================================================
// ANTI-SPAM
// ============================================================
const spamMap = new Map();

async function handleAntiSpam(message) {
  if (!message.guild || message.author.bot) return;
  const member = message.member;
  if (isWhitelisted(member)) return;

  const key = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();

  if (!spamMap.has(key)) {
    spamMap.set(key, { count: 1, firstMsg: now, messages: [message] });
    setTimeout(() => spamMap.delete(key), CONFIG.spam.timeWindow);
    return;
  }

  const entry = spamMap.get(key);
  if (now - entry.firstMsg > CONFIG.spam.timeWindow) {
    spamMap.set(key, { count: 1, firstMsg: now, messages: [message] });
    return;
  }

  entry.count++;
  entry.messages.push(message);

  if (entry.count >= CONFIG.spam.maxMessages) {
    spamMap.delete(key);

    const toDelete = entry.messages.filter(
      m => m.deletable && now - m.createdTimestamp < 14 * 24 * 60 * 60 * 1000
    );
    if (toDelete.length) await message.channel.bulkDelete(toDelete, true).catch(() => {});

    const muted = await timeoutUser(
      member,
      CONFIG.spam.muteDuration,
      'Anti-Spam: Sobrang bilis mag-send ng messages'
    );

    message.channel.send({
      content: `${message.author} ${E.warning} Huwag mag-spam! Na-timeout ka ng **${CONFIG.spam.muteDuration / 60000} minuto**.`,
    }).then(m => setTimeout(() => m.delete().catch(() => {}), 5000)).catch(() => {});

    await sendLog(message.guild, secEmbed(
      `${E.angry} Anti-Spam Triggered`,
      [
        `${E.arrow} **User:** ${message.author} (\`${message.author.id}\`)`,
        `${E.arrow} **Channel:** ${message.channel}`,
        `${E.arrow} **Messages:** ${entry.count} in ${CONFIG.spam.timeWindow / 1000}s`,
        `${E.arrow} **Action:** ${muted
          ? `Timeout (${CONFIG.spam.muteDuration / 60000} min)`
          : 'Hindi ma-timeout (check permissions)'}`,
      ].join('\n'),
      RED
    ).setThumbnail(message.author.displayAvatarURL()));
  }
}

// ============================================================
// ANTI-RAID
// ============================================================
const joinMap = new Map(); // guildId -> [{ member, time }]
const raids   = new Map(); // guildId -> { timer, oldLevel, pausedInvites }

const isRaid = guildId => raids.has(guildId);

function armRaidTimer(guild, state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => stopRaid(guild, 'Walang bagong mass join.'), CONFIG.raid.duration);
}

async function startRaid(guild, reason) {
  if (isRaid(guild.id)) return;
  const state = { timer: null, oldLevel: null, pausedInvites: false };
  raids.set(guild.id, state);
  armRaidTimer(guild, state);

  const level = guild.verificationLevel;
  if (level !== GuildVerificationLevel.VeryHigh) {
    await guild.setVerificationLevel(GuildVerificationLevel.VeryHigh, 'Anti-Raid lockdown')
      .then(() => { state.oldLevel = level; }).catch(() => {});
  }
  if (!guild.features.includes('INVITES_DISABLED')) {
    await guild.disableInvites(true)
      .then(() => { state.pausedInvites = true; }).catch(() => {});
  }

  await sendLog(guild, secEmbed(
    `${E.warning} RAID MODE ON — SERVER LOCKDOWN`,
    [
      `${E.arrow} **Dahilan:** ${reason}`,
      `${state.oldLevel !== null ? E.Good : E.WRONG} **Verification level:** ${guild.verificationLevel === GuildVerificationLevel.VeryHigh || state.oldLevel !== null ? 'Highest' : 'Hindi nabago'}`,
      `${state.pausedInvites ? E.Good : E.WRONG} **Invites:** ${state.pausedInvites ? 'Naka-pause' : 'Hindi nabago'}`,
      `${E.angry} **Bagong sasali:** ${CONFIG.raid.action.toUpperCase()}`,
    ].join('\n'),
    RED
  ));
}

async function stopRaid(guild, reason) {
  const state = raids.get(guild.id);
  if (!state) return;
  raids.delete(guild.id);
  joinMap.delete(guild.id);
  clearTimeout(state.timer);

  if (state.oldLevel !== null) await guild.setVerificationLevel(state.oldLevel, 'Tapos na ang raid').catch(() => {});
  if (state.pausedInvites) await guild.disableInvites(false).catch(() => {});

  await sendLog(guild, secEmbed(
    `${E.Good} Raid Mode OFF`,
    `${E.arrow} ${reason}\n${E.Good} Tinanggal na ang lockdown.`,
    GREEN
  ));
}

async function removeRaider(member, reason) {
  const { guild } = member;
  await member.send({ embeds: [secEmbed(
    `${E.warning} ${guild.name} — Security`,
    `${E.arrow} ${reason}\n${E.arrow} Subukan ulit mamaya.`,
    YELLOW
  )] }).catch(() => {});

  const ban = CONFIG.raid.action === 'ban';
  let ok = true;
  try {
    if (ban) await guild.members.ban(member.id, { reason: `Anti-Raid: ${reason}`, deleteMessageSeconds: 3600 });
    else await member.kick(`Anti-Raid: ${reason}`);
  } catch { ok = false; }

  await sendLog(guild, secEmbed(
    ok ? `${E.angry} Raider ${ban ? 'Banned' : 'Kicked'}` : `${E.WRONG} Hindi Natanggal ang Raider`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Account Age:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
      `${E.warning} **Dahilan:** ${reason}`,
    ].join('\n'),
    ok ? YELLOW : RED
  ));
  return ok;
}

// Returns true kung natanggal ang member
async function handleAntiRaid(member) {
  const { guild } = member;
  if (member.id === OWNER_ID || WHITELIST.includes(member.id)) return false;

  const now = Date.now();
  const joins = (joinMap.get(guild.id) || []).filter(j => now - j.time < CONFIG.raid.joinWindow);
  joins.push({ member, time: now });
  joinMap.set(guild.id, joins);

  if (isRaid(guild.id)) {
    armRaidTimer(guild, raids.get(guild.id));
    return removeRaider(member, 'Naka-raid mode ang server.');
  }

  if (joins.length >= CONFIG.raid.joinThreshold) {
    joinMap.set(guild.id, []);
    await startRaid(guild, `${joins.length} joins sa loob ng ${CONFIG.raid.joinWindow / 1000}s`);
    // Pati ang mga naunang sumali sa parehong wave ay tatanggalin
    const results = await Promise.all(joins.map(j => removeRaider(j.member, 'Kasama sa mass join.')));
    return results[results.length - 1];
  }

  const ageDays = (now - member.user.createdTimestamp) / 86400000;
  if (ageDays < CONFIG.raid.minAccountAgeDays) {
    return removeRaider(member, `Masyadong bago ang account (kulang sa ${CONFIG.raid.minAccountAgeDays} araw).`);
  }
  return false;
}

// ============================================================
// ANTI-NUKE
// Real-time gamit ang audit log events (kailangan: View Audit Log).
// Kahit Administrator ay HINDI exempt.
// ============================================================
const nukeMap    = new Map(); // key -> [{ entry, label, score, time }]
const sanctioned = new Set();
const deletedChannels = new Map();
const deletedRoles    = new Map();
const restoredIds     = new Map(); // lumang category ID -> bago

const DANGEROUS = [
  'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels',
  'ManageWebhooks', 'BanMembers', 'KickMembers', 'MentionEveryone',
].reduce((bits, p) => bits | PermissionFlagsBits[p], 0n);

// score >= maxScore = parusa agad
const NUKE_RULES = {
  [AuditLogEvent.ChannelDelete]: ['Channel Delete', 1.5],
  [AuditLogEvent.ChannelCreate]: ['Channel Create', 1],
  [AuditLogEvent.ChannelUpdate]: ['Channel Update', 0.5],
  [AuditLogEvent.ChannelOverwriteUpdate]: ['Channel Permission Update', 0.5],
  [AuditLogEvent.RoleDelete]:    ['Role Delete', 1.5],
  [AuditLogEvent.RoleCreate]:    ['Role Create', 1],
  [AuditLogEvent.RoleUpdate]:    ['Role Update', 0.5],
  [AuditLogEvent.MemberBanAdd]:  ['Member Ban', 1],
  [AuditLogEvent.MemberKick]:    ['Member Kick', 1],
  [AuditLogEvent.MemberPrune]:   ['Member Prune', 3],
  [AuditLogEvent.WebhookCreate]: ['Webhook Create', 1.5],
  [AuditLogEvent.WebhookDelete]: ['Webhook Delete', 1],
  [AuditLogEvent.EmojiDelete]:   ['Emoji Delete', 1],
  [AuditLogEvent.StickerDelete]: ['Sticker Delete', 1],
  [AuditLogEvent.GuildUpdate]:   ['Server Settings Update', 1.5],
  [AuditLogEvent.BotAdd]:        ['Unauthorized Bot Add', 3],
};

const isTrusted = (guild, id) =>
  id === guild.ownerId || id === OWNER_ID || id === client.user?.id || WHITELIST.includes(id);

// Kung nagbigay ng delikadong permission, ibalik agad
async function checkEscalation(guild, entry) {
  if (entry.action === AuditLogEvent.RoleUpdate) {
    const change = entry.changes.find(c => c.key === 'permissions');
    if (!change) return null;
    const oldBits = BigInt(change.old ?? 0);
    if (!(BigInt(change.new ?? 0) & ~oldBits & DANGEROUS)) return null;
    const role = await guild.roles.fetch(entry.targetId).catch(() => null);
    await role?.setPermissions(oldBits, 'Anti-Nuke: ibinalik ang permissions').catch(() => {});
    return 'Dangerous Permission Grant';
  }
  if (entry.action === AuditLogEvent.MemberRoleUpdate) {
    const added = entry.changes.find(c => c.key === '$add')?.new ?? [];
    const bad = added.filter(r => {
      const role = guild.roles.cache.get(r.id);
      return role && (role.permissions.bitfield & DANGEROUS);
    });
    if (!bad.length) return null;
    const target = await guild.members.fetch(entry.targetId).catch(() => null);
    for (const r of bad) await target?.roles.remove(r.id, 'Anti-Nuke: delikadong role').catch(() => {});
    return 'Dangerous Role Given';
  }
  return null;
}

async function restoreChannel(guild, id) {
  const ch = deletedChannels.get(id);
  if (!ch) return false;
  deletedChannels.delete(id);
  const made = await guild.channels.create({
    name: ch.name, type: ch.type,
    topic: ch.topic ?? undefined, nsfw: ch.nsfw,
    bitrate: ch.bitrate, userLimit: ch.userLimit,
    rateLimitPerUser: ch.rateLimitPerUser,
    parent: restoredIds.get(ch.parentId) ?? (guild.channels.cache.has(ch.parentId) ? ch.parentId : null),
    permissionOverwrites: [...ch.permissionOverwrites.cache.values()],
    position: ch.rawPosition,
    reason: 'Anti-Nuke: restore',
  });
  restoredIds.set(id, made.id);
  // Ibalik sa category ang mga channel na naiwan
  for (const childId of ch.childIds ?? []) {
    await guild.channels.cache.get(childId)?.setParent(made.id, { lockPermissions: false }).catch(() => {});
  }
  return true;
}

async function restoreRole(guild, id) {
  const role = deletedRoles.get(id);
  if (!role) return false;
  deletedRoles.delete(id);
  await guild.roles.create({
    name: role.name, color: role.color, hoist: role.hoist,
    mentionable: role.mentionable, permissions: role.permissions,
    reason: 'Anti-Nuke: restore',
  });
  return true;
}

// Binabawi ang ginawa ng attacker. Returns true kung may nabawi.
async function revert(guild, entry) {
  const id = entry.targetId;
  const reason = 'Anti-Nuke: revert';
  try {
    switch (entry.action) {
      case AuditLogEvent.ChannelDelete: return await restoreChannel(guild, id);
      case AuditLogEvent.RoleDelete:    return await restoreRole(guild, id);
      case AuditLogEvent.ChannelCreate: {
        const ch = await guild.channels.fetch(id);
        await ch.delete(reason); return true;
      }
      case AuditLogEvent.RoleCreate:    await guild.roles.delete(id, reason); return true;
      case AuditLogEvent.MemberBanAdd:  await guild.members.unban(id, reason); return true;
      case AuditLogEvent.WebhookCreate: {
        const hooks = await guild.fetchWebhooks();
        const hook = hooks.get(id);
        if (!hook) return false;
        await hook.delete(reason); return true;
      }
      case AuditLogEvent.BotAdd:        await guild.members.kick(id, reason); return true;
      default: return false;
    }
  } catch { return false; }
}

async function punish(guild, userId, reason) {
  if (CONFIG.nuke.punishment === 'ban') {
    try {
      await guild.members.ban(userId, { reason });
      return `${E.Good} **Parusa:** BANNED`;
    } catch {}
  }
  const ok = await stripPerms(guild, userId, reason);
  return ok
    ? `${E.warning} **Parusa:** Tinanggalan ng roles`
    : `${E.WRONG} **HINDI NAPARUSAHAN** — itaas ang role ng bot at i-check agad!`;
}

async function handleAuditEntry(entry, guild) {
  const userId = entry.executorId;
  if (!userId || isTrusted(guild, userId)) return;

  const escalation = await checkEscalation(guild, entry);
  const rule = escalation ? [escalation, CONFIG.nuke.maxScore] : NUKE_RULES[entry.action];
  if (!rule) return;
  const [label, score] = rule;

  const key = `${guild.id}:${userId}`;
  const now = Date.now();

  // Naparusahan na: bawiin agad ang mga humahabol na action
  if (sanctioned.has(key)) {
    await sleep(1000);
    await revert(guild, entry);
    return;
  }

  const list = (nukeMap.get(key) || []).filter(a => now - a.time < CONFIG.nuke.timeWindow);
  list.push({ entry, label, score, time: now });
  nukeMap.set(key, list);

  const total = list.reduce((sum, a) => sum + a.score, 0);
  if (total < CONFIG.nuke.maxScore) return;

  sanctioned.add(key);
  nukeMap.delete(key);
  setTimeout(() => sanctioned.delete(key), 60 * 60 * 1000);

  // Parusa muna bago mag-restore para tumigil agad ang attacker
  const result = await punish(guild, userId, `Anti-Nuke: ${label}`);
  await sleep(1000);

  // Unahin ang categories para maibalik ang mga channel sa loob
  const rank = a => deletedChannels.get(a.entry.targetId)?.type === 4 ? 0 : 1;
  let reverted = 0;
  for (const a of [...list].sort((x, y) => rank(x) - rank(y))) {
    if (await revert(guild, a.entry)) reverted++;
  }

  const embed = secEmbed(
    `${E.warning} NUKE ATTEMPT BLOCKED`,
    [
      `${E.angry} **Suspect:** <@${userId}> (\`${userId}\`)`,
      `${E.arrow} **Actions:** ${list.map(a => a.label).join(', ').slice(0, 1000)}`,
      result,
      `${E.Good} **Nabawi:** ${reverted} sa ${list.length} action`,
      `${E.warning} I-review agad ang server!`,
    ].join('\n'),
    RED
  );
  await sendLog(guild, embed);
  const owner = await guild.fetchOwner().catch(() => null);
  await owner?.send({ embeds: [embed] }).catch(() => {});
}

// I-save ang kopya ng nabura para maibalik (10 minuto)
function snapshot(map, id, value) {
  map.set(id, value);
  setTimeout(() => map.delete(id), 10 * 60 * 1000);
}

// ============================================================
// ANTI-LINK
// ============================================================
const URL_REGEX = /https?:\/\/[^\s]+|discord\.gg\/[^\s]+|www\.[^\s]+/gi;

async function handleAntiLink(message) {
  if (!message.guild || message.author.bot) return;
  if (isWhitelisted(message.member)) return;

  const matches = message.content.match(URL_REGEX);
  if (!matches) return;

  const blocked = matches.some(url => {
    try {
      const host = new URL(url.startsWith('http') ? url : `https://${url}`)
        .hostname.replace(/^www\./, '');
      return !CONFIG.allowedDomains.some(d => host === d || host.endsWith(`.${d}`));
    } catch {
      return url.toLowerCase().includes('discord.gg/');
    }
  });

  if (!blocked) return;

  await message.delete().catch(() => {});

  message.channel.send({
    content: `${message.author} ${E.WRONG} Hindi allowed ang mag-send ng links dito!`,
  }).then(m => setTimeout(() => m.delete().catch(() => {}), 5000)).catch(() => {});

  await timeoutUser(message.member, 2 * 60 * 1000, 'Anti-Link: Nagpadala ng hindi allowed na link');

  await sendLog(message.guild, secEmbed(
    `${E.WRONG} Link Blocked`,
    [
      `${E.arrow} **User:** ${message.author} (\`${message.author.id}\`)`,
      `${E.arrow} **Channel:** ${message.channel}`,
      `${E.arrow} **Link(s):** ${matches.slice(0, 3).join(', ')}`,
      `${E.warning} **Action:** Message deleted + 2 min timeout`,
    ].join('\n'),
    YELLOW
  ).setThumbnail(message.author.displayAvatarURL()));
}

// ============================================================
// AUTO-VERIFY
// ============================================================
async function sendVerifyPanel(channel) {
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${E.Good} Server Verification`)
    .setDescription([
      `**${E.arrow} Pindutin ang button sa ibaba para ma-verify at ma-access ang server.**`,
      '',
      `${E.warning} Sa pag-verify, sumasang-ayon ka sa mga rules ng server.`,
      `${E.Good} Para maprotektahan ang server laban sa mga bot at raiders.`,
    ].join('\n'))
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('sec_verify')
      .setLabel('✅ Verify Me')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('sec_rules')
      .setLabel('📋 View Rules')
      .setStyle(ButtonStyle.Secondary)
  );

  await channel.send({ embeds: [embed], components: [row] });
}

async function handleVerifyButton(interaction) {
  if (interaction.customId === 'sec_verify') {
    if (isRaid(interaction.guild.id)) {
      return interaction.reply({
        embeds: [secEmbed(`${E.warning} Naka-Lockdown`, `${E.arrow} Pansamantalang sarado ang verification dahil sa raid.`, RED)],
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!VERIFY_ROLE) {
      return interaction.reply({ content: `${E.warning} Walang VERIFY_ROLE_ID sa .env.`, flags: MessageFlags.Ephemeral });
    }

    const role = await interaction.guild.roles.fetch(VERIFY_ROLE).catch(() => null);
    if (!role) {
      return interaction.reply({ content: `${E.WRONG} Hindi mahanap ang verify role.`, flags: MessageFlags.Ephemeral });
    }

    const member = interaction.member;
    if (member.roles.cache.has(role.id)) {
      return interaction.reply({ content: `${E.Good} Verified ka na!`, flags: MessageFlags.Ephemeral });
    }

    await member.roles.add(role, 'Self-verified').catch(() => {});

    await interaction.reply({
      embeds: [secEmbed(
        `${E.Good} Verified!`,
        `${E.arrow} Maligayang pagdating sa **${interaction.guild.name}**!\n${E.Good} Na-verify ka na at puwede ka nang mag-access ng server.`,
        GREEN
      )],
      flags: MessageFlags.Ephemeral,
    });

    await sendLog(interaction.guild, secEmbed(
      `${E.Good} Member Verified`,
      [
        `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
        `${E.arrow} **Account Age:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
      ].join('\n'),
      GREEN
    ).setThumbnail(member.user.displayAvatarURL()));
  }

  if (interaction.customId === 'sec_rules') {
    await interaction.reply({
      embeds: [secEmbed(
        `${E.warning} Server Rules`,
        [
          `${E.arrow} 1. Maging respectful sa lahat.`,
          `${E.arrow} 2. Walang spam o flood ng messages.`,
          `${E.arrow} 3. Walang unsolicited links o advertisements.`,
          `${E.arrow} 4. Sundin ang Discord Terms of Service.`,
          `${E.arrow} 5. Makipagtulungan sa staff.`,
        ].join('\n'),
        BLUE
      )],
      flags: MessageFlags.Ephemeral,
    });
  }
}

// ============================================================
// SLASH COMMANDS
// ============================================================
const commands = new Map();

function addCmd(name, desc, run, build, perm) {
  const data = new SlashCommandBuilder()
    .setName(name)
    .setDescription(desc)
    .setContexts(InteractionContextType.Guild);
  if (build) build(data);
  if (perm) data.setDefaultMemberPermissions(perm);
  commands.set(name, { data, run });
}

addCmd('setup-verify', 'Mag-send ng verification panel dito', async i => {
  await sendVerifyPanel(i.channel);
  await i.reply({ content: `${E.Good} Naka-send na ang verify panel.`, flags: MessageFlags.Ephemeral });
}, null, PermissionFlagsBits.Administrator);

addCmd('raidmode', 'I-toggle ang raid mode manually', async i => {
  const on = i.options.getString('action', true) === 'on';
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (on) await startRaid(i.guild, `Manual ni ${i.user}`);
  else await stopRaid(i.guild, `In-off ni ${i.user}.`);
  await i.editReply({ embeds: [secEmbed(
    on ? `${E.warning} Raid Mode ON` : `${E.Good} Raid Mode OFF`,
    `${E.arrow} Raid mode ay **${on ? 'naka-on' : 'naka-off'}** na.`,
    on ? RED : GREEN
  )] });
}, c => c.addStringOption(o => o.setName('action').setDescription('on o off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
PermissionFlagsBits.Administrator);

addCmd('security-status', 'Tingnan ang security status', async i => {
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${E.Good} Security Status`)
    .addFields(
      { name: `${E.warning} Raid Mode`, value: isRaid(i.guild.id) ? `${E.angry} LOCKDOWN` : `${E.Good} Normal`, inline: true },
      { name: `${E.angry} Anti-Raid`,   value: `${E.Good} ${CONFIG.raid.joinThreshold} joins/${CONFIG.raid.joinWindow / 1000}s`, inline: true },
      { name: `${E.WRONG} Anti-Nuke`,   value: i.guild.members.me?.permissions.has(PermissionFlagsBits.Administrator)
        ? `${E.Good} Active` : `${E.warning} Kulang ang permission ng bot`, inline: true },
      { name: `${E.angry} Anti-Spam`,   value: `${E.Good} ${CONFIG.spam.maxMessages} msgs/${CONFIG.spam.timeWindow / 1000}s`, inline: true },
      { name: `${E.arrow} Anti-Link`,   value: `${E.Good} Active`, inline: true },
      { name: `${E.Good} Auto-Verify`,  value: VERIFY_ROLE ? `${E.Good} Configured` : `${E.WRONG} Not configured`, inline: true },
      { name: `${E.weed} Monitored`,    value: `${E.arrow} ${spamMap.size} users`, inline: true },
    )
    .setTimestamp();
  await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}, null, PermissionFlagsBits.ManageGuild);

addCmd('unmute', 'Alisin ang timeout ng isang user', async i => {
  const user   = i.options.getUser('user', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) return i.reply({ content: `${E.WRONG} Hindi mahanap ang user.`, flags: MessageFlags.Ephemeral });
  await member.timeout(null, `Manual unmute ni ${i.user.tag}`);
  await i.reply({
    embeds: [secEmbed(
      `${E.Good} Unmuted`,
      `${E.arrow} ${user} ay na-unmute na.`,
      GREEN
    )],
    flags: MessageFlags.Ephemeral,
  });
}, c => c.addUserOption(o => o.setName('user').setDescription('User na ia-unmute').setRequired(true)),
PermissionFlagsBits.ModerateMembers);

// ============================================================
// EVENTS
// ============================================================
client.once(Events.ClientReady, async c => {
  console.log(`[SECURITY BOT] Online: ${c.user.tag}`);
  await loadEmojis(c.application);
  try {
    await c.application.commands.set([...commands.values()].map(cmd => cmd.data.toJSON()));
    console.log(`[SECURITY BOT] ${commands.size} commands registered.`);
  } catch (err) { console.error('[CMD ERROR]', err.message); }
  c.user.setPresence({ status: 'online', activities: [{ name: '⛉ Protecting the server', type: 3 }] });
});

client.on(Events.MessageCreate, async message => {
  if (message.author.bot || !message.guild) return;
  await handleAntiLink(message);
  await handleAntiSpam(message);
});

client.on(Events.GuildMemberAdd, async member => {
  if (member.user.bot) return;
  if (await handleAntiRaid(member)) return;
  await sendLog(member.guild, secEmbed(
    `${E.Good} Member Joined`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Account Created:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
      `${E.arrow} **Member #:** ${member.guild.memberCount}`,
    ].join('\n'),
    BLUE
  ).setThumbnail(member.user.displayAvatarURL()));
});

client.on(Events.GuildMemberRemove, async member => {
  await sendLog(member.guild, secEmbed(
    `${E.angry} Member Left`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Joined:** ${member.joinedAt ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'Unknown'}`,
    ].join('\n'),
    YELLOW
  ).setThumbnail(member.user.displayAvatarURL()));
});

// Anti-Nuke watchers
client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => handleAuditEntry(entry, guild));
client.on(Events.ChannelDelete, ch => {
  if (!ch.guild) return;
  const childIds = ch.guild.channels.cache.filter(c => c.parentId === ch.id).map(c => c.id);
  snapshot(deletedChannels, ch.id, Object.assign(ch, { childIds }));
});
client.on(Events.GuildRoleDelete, role => snapshot(deletedRoles, role.id, role));

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.inCachedGuild()) return;

  if (interaction.isChatInputCommand()) {
    const cmd = commands.get(interaction.commandName);
    if (!cmd) return;
    try {
      await cmd.run(interaction);
    } catch (err) {
      console.error(`[CMD ERROR] /${interaction.commandName}:`, err.message);
      const reply = { content: `${E.WRONG} May error. Tingnan ang console.`, flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.editReply(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
    return;
  }

  if (interaction.isButton() && ['sec_verify', 'sec_rules'].includes(interaction.customId)) {
    await handleVerifyButton(interaction);
  }
});

client.on(Events.Error, err => console.error('[CLIENT ERROR]', err));
process.on('unhandledRejection', err => console.error('[UNHANDLED]', err));
process.on('uncaughtException',  err => { console.error('[UNCAUGHT]', err); process.exit(1); });

client.login(TOKEN).catch(err => { console.error('[LOGIN ERROR]', err.message); process.exit(1); });
