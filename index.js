require('dotenv').config();
const http   = require('http');
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const {
  Client, GatewayIntentBits, Events, EmbedBuilder, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent,
  MessageFlags, InteractionContextType, SlashCommandBuilder,
  GuildVerificationLevel
} = require('discord.js');

// ============================================================
// ENV
// ============================================================
const TOKEN          = process.env.DISCORD_TOKEN;
const LOG_CHANNEL    = process.env.LOG_CHANNEL_ID;
const VERIFY_ROLE    = process.env.VERIFY_ROLE_ID;
const OWNER_ID       = process.env.OWNER_ID;
const DATA_DIR       = process.env.DATA_DIR || path.join(__dirname, 'data');
const RAID_FILE      = path.join(DATA_DIR, 'raids.json');

// Verification website
const PORT           = process.env.PORT || 3000;
const PUBLIC_URL     = (process.env.PUBLIC_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/+$/, '');
const IMAGE_URL      = process.env.VERIFY_IMAGE_URL;
const LOGO           = path.join(__dirname, 'logo.png');
const GIF            = path.join(__dirname, 'banner.gif');
const WEB_BANNER     = process.env.WEB_BANNER_URL;
const TS_SITE        = process.env.TURNSTILE_SITE_KEY;
const TS_SECRET      = process.env.TURNSTILE_SECRET_KEY;

// Discord OAuth2
const OAUTH_CLIENT_ID     = process.env.DISCORD_CLIENT_ID;
const OAUTH_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;

if (!TOKEN) { console.error('[ERROR] DISCORD_TOKEN is missing in .env'); process.exit(1); }

// ============================================================
// APPLICATION EMOJIS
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
const loadedEmojis = new Set();
for (const [name, id] of Object.entries(EMOJI_IDS)) {
  E[name] = `<:${name}:${id}>`;
}

async function loadEmojis(app) {
  let list = null;
  try { list = await app.emojis.fetch(); }
  catch (err) { console.warn('[EMOJIS] Could not fetch app emojis:', err.message); }

  for (const [name, id] of Object.entries(EMOJI_IDS)) {
    const found = list?.get(id) || list?.find(e => e.name === name)
      || app.client.emojis.cache.get(id);
    if (!found) { console.warn(`[EMOJIS] Not found: ${name}`); continue; }
    E[name] = found.toString();
    loadedEmojis.add(name);
    if (!found.animated) console.warn(`[EMOJIS] Static (will not animate): ${name}`);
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
    action:            'kick',
    duration:          10 * 60 * 1000,
    minAccountAgeDays: 7,
  },
  nuke: {
    maxScore:   3,
    timeWindow: 30000,
    punishment: 'ban',
  },
  allowedDomains: [
    'discord.com',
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
const BRAND  = 0xe61e2d;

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
      'Anti-Spam: Sending messages too fast'
    );

    message.channel.send({
      content: `${message.author} ${E.warning} No spamming, please! You got a **${CONFIG.spam.muteDuration / 60000}-minute** timeout.`,
    }).then(m => setTimeout(() => m.delete().catch(() => {}), 5000)).catch(() => {});

    await sendLog(message.guild, secEmbed(
      `${E.angry} Anti-Spam Triggered`,
      [
        `${E.arrow} **User:** ${message.author} (\`${message.author.id}\`)`,
        `${E.arrow} **Channel:** ${message.channel}`,
        `${E.arrow} **Messages:** ${entry.count} in ${CONFIG.spam.timeWindow / 1000}s`,
        `${E.arrow} **Action:** ${muted
          ? `Timeout (${CONFIG.spam.muteDuration / 60000} min)`
          : 'Could not timeout (check permissions)'}`,
      ].join('\n'),
      RED
    ).setThumbnail(message.author.displayAvatarURL()));
  }
}

// ============================================================
// ANTI-RAID
// ============================================================
const joinMap = new Map();
const raids   = new Map();

const isRaid = guildId => raids.has(guildId);

let savedRaids = {};
try { savedRaids = JSON.parse(fs.readFileSync(RAID_FILE, 'utf8')); }
catch (err) { if (err.code !== 'ENOENT') console.error('[RAID] Could not read saved state:', err.message); }

function saveRaids() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${RAID_FILE}.tmp`, JSON.stringify(savedRaids));
    fs.renameSync(`${RAID_FILE}.tmp`, RAID_FILE);
  } catch (err) { console.error('[RAID] Could not save state:', err.message); }
}

const LOCK_PERMS = [
  'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads',
  'CreatePrivateThreads', 'AddReactions', 'CreateInstantInvite',
];

async function lockServer(guild, data) {
  const mask = LOCK_PERMS.reduce((bits, p) => bits | PermissionFlagsBits[p], 0n);
  let failed = 0;

  for (const roleId of [...new Set([guild.id, VERIFY_ROLE].filter(Boolean))]) {
    const role = await guild.roles.fetch(roleId).catch(() => null);
    if (!role) continue;

    const removed = role.permissions.bitfield & mask;
    if (removed) {
      try {
        await role.setPermissions(role.permissions.bitfield & ~mask, 'Anti-Raid lockdown');
        data.roles.push({ roleId, bits: String(removed) });
        saveRaids();
      } catch { failed++; }
    }

    for (const ch of guild.channels.cache.values()) {
      const ow = ch.permissionOverwrites?.cache.get(roleId);
      const allowed = LOCK_PERMS.filter(p => ow?.allow.has(PermissionFlagsBits[p], false));
      if (!allowed.length) continue;
      try {
        await ch.permissionOverwrites.edit(roleId, Object.fromEntries(allowed.map(p => [p, null])), { reason: 'Anti-Raid lockdown' });
        data.channels.push({ channelId: ch.id, roleId, allowed });
        saveRaids();
      } catch { failed++; }
    }
  }
  return failed;
}

async function unlockServer(guild, data) {
  for (const { roleId, bits } of data.roles) {
    const role = await guild.roles.fetch(roleId).catch(() => null);
    await role?.setPermissions(role.permissions.bitfield | BigInt(bits), 'Raid is over').catch(() => {});
  }
  for (const { channelId, roleId, allowed } of data.channels) {
    await guild.channels.cache.get(channelId)?.permissionOverwrites
      .edit(roleId, Object.fromEntries(allowed.map(p => [p, true])), { reason: 'Raid is over' }).catch(() => {});
  }
  if (data.oldLevel !== null) await guild.setVerificationLevel(data.oldLevel, 'Raid is over').catch(() => {});
  if (data.pausedInvites) await guild.disableInvites(false).catch(() => {});
}

function armRaidTimer(guild, state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => stopRaid(guild, 'No new mass joins. The server is safe.'), CONFIG.raid.duration);
}

async function startRaid(guild, reason) {
  if (isRaid(guild.id)) return;
  const data = { oldLevel: null, pausedInvites: false, roles: [], channels: [] };
  const state = { timer: null, data, locking: null };
  raids.set(guild.id, state);
  savedRaids[guild.id] = data;
  saveRaids();
  armRaidTimer(guild, state);

  state.locking = (async () => {
    const lock = lockServer(guild, data).catch(() => 1);
    const level = guild.verificationLevel;
    if (level !== GuildVerificationLevel.VeryHigh) {
      await guild.setVerificationLevel(GuildVerificationLevel.VeryHigh, 'Anti-Raid lockdown')
        .then(() => { data.oldLevel = level; saveRaids(); }).catch(() => {});
    }
    if (!guild.features.includes('INVITES_DISABLED')) {
      await guild.disableInvites(true)
        .then(() => { data.pausedInvites = true; saveRaids(); }).catch(() => {});
    }
    return lock;
  })();

  const failed = await state.locking;

  await sendLog(guild, secEmbed(
    `${E.warning} RAID MODE ON — SERVER LOCKDOWN`,
    [
      `${E.arrow} **Reason:** ${reason}`,
      `${data.oldLevel !== null ? E.Good : E.WRONG} **Verification level:** ${guild.verificationLevel === GuildVerificationLevel.VeryHigh || data.oldLevel !== null ? 'Highest' : 'Not changed'}`,
      `${data.pausedInvites ? E.Good : E.WRONG} **Invites:** ${data.pausedInvites ? 'Paused' : 'Not changed'}`,
      `${failed ? E.WRONG : E.Good} **Channels:** ${failed ? `${failed} could not be locked (check permissions)` : 'Locked'}`,
      `${E.angry} **New joins:** ${CONFIG.raid.action.toUpperCase()}`,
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

  await state.locking;
  await unlockServer(guild, state.data);
  if (savedRaids[guild.id] === state.data) {
    delete savedRaids[guild.id];
    saveRaids();
  }

  await sendLog(guild, secEmbed(
    `${E.Good} Raid Mode OFF`,
    `${E.arrow} ${reason}\n${E.Good} Lockdown lifted. Everything is back to normal.`,
    GREEN
  ));
}

function resumeRaids() {
  for (const [guildId, data] of Object.entries(savedRaids)) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;
    const state = { timer: null, data, locking: Promise.resolve(0) };
    raids.set(guildId, state);
    armRaidTimer(guild, state);
    console.log(`[RAID] Resumed lockdown for ${guild.name}`);
  }
}

async function removeRaider(member, reason) {
  const { guild } = member;
  await member.send({ embeds: [secEmbed(
    `${E.warning} ${guild.name} — Security`,
    `${E.arrow} ${reason}\n${E.arrow} Please try again later. Sorry!`,
    YELLOW
  )] }).catch(() => {});

  const ban = CONFIG.raid.action === 'ban';
  let ok = true;
  try {
    if (ban) await guild.members.ban(member.id, { reason: `Anti-Raid: ${reason}`, deleteMessageSeconds: 3600 });
    else await member.kick(`Anti-Raid: ${reason}`);
  } catch { ok = false; }

  await sendLog(guild, secEmbed(
    ok ? `${E.angry} Raider ${ban ? 'Banned' : 'Kicked'}` : `${E.WRONG} Failed to Remove Raider`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Account Age:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
      `${E.warning} **Reason:** ${reason}`,
    ].join('\n'),
    ok ? YELLOW : RED
  ));
  return ok;
}

async function handleAntiRaid(member) {
  const { guild } = member;
  if (member.id === OWNER_ID) return false;

  const now = Date.now();
  const joins = (joinMap.get(guild.id) || []).filter(j => now - j.time < CONFIG.raid.joinWindow);
  joins.push({ member, time: now });
  joinMap.set(guild.id, joins);

  if (isRaid(guild.id)) {
    armRaidTimer(guild, raids.get(guild.id));
    return removeRaider(member, 'The server is in raid mode.');
  }

  if (joins.length >= CONFIG.raid.joinThreshold) {
    joinMap.set(guild.id, []);
    await startRaid(guild, `${joins.length} joins within ${CONFIG.raid.joinWindow / 1000}s`);
    const results = await Promise.all(joins.map(j => removeRaider(j.member, 'Part of a mass join.')));
    return results[results.length - 1];
  }

  const ageDays = (now - member.user.createdTimestamp) / 86400000;
  if (ageDays < CONFIG.raid.minAccountAgeDays) {
    return removeRaider(member, `Your account is too new (less than ${CONFIG.raid.minAccountAgeDays} days old).`);
  }
  return false;
}

// ============================================================
// ANTI-NUKE
// ============================================================
const nukeMap         = new Map();
const sanctioned      = new Set();
const deletedChannels = new Map();
const deletedRoles    = new Map();
const restoredIds     = new Map();

const DANGEROUS = [
  'Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels',
  'ManageWebhooks', 'BanMembers', 'KickMembers', 'MentionEveryone',
].reduce((bits, p) => bits | PermissionFlagsBits[p], 0n);

const NUKE_RULES = {
  [AuditLogEvent.ChannelDelete]:          ['Channel Delete', 1.5],
  [AuditLogEvent.ChannelCreate]:          ['Channel Create', 1],
  [AuditLogEvent.ChannelUpdate]:          ['Channel Update', 0.5],
  [AuditLogEvent.ChannelOverwriteUpdate]: ['Channel Permission Update', 0.5],
  [AuditLogEvent.RoleDelete]:             ['Role Delete', 1.5],
  [AuditLogEvent.RoleCreate]:             ['Role Create', 1],
  [AuditLogEvent.RoleUpdate]:             ['Role Update', 0.5],
  [AuditLogEvent.MemberBanAdd]:           ['Member Ban', 1],
  [AuditLogEvent.MemberKick]:             ['Member Kick', 1],
  [AuditLogEvent.MemberPrune]:            ['Member Prune', 3],
  [AuditLogEvent.WebhookCreate]:          ['Webhook Create', 1.5],
  [AuditLogEvent.WebhookDelete]:          ['Webhook Delete', 1],
  [AuditLogEvent.EmojiDelete]:            ['Emoji Delete', 1],
  [AuditLogEvent.StickerDelete]:          ['Sticker Delete', 1],
  [AuditLogEvent.GuildUpdate]:            ['Server Settings Update', 1.5],
  [AuditLogEvent.BotAdd]:                 ['Unauthorized Bot Add', 3],
};

const isTrusted = (guild, id) =>
  id === guild.ownerId || id === OWNER_ID || id === client.user?.id;

async function checkEscalation(guild, entry) {
  if (entry.action === AuditLogEvent.RoleUpdate) {
    const change = entry.changes.find(c => c.key === 'permissions');
    if (!change) return null;
    const oldBits = BigInt(change.old ?? 0);
    if (!(BigInt(change.new ?? 0) & ~oldBits & DANGEROUS)) return null;
    const role = await guild.roles.fetch(entry.targetId).catch(() => null);
    await role?.setPermissions(oldBits, 'Anti-Nuke: permissions reverted').catch(() => {});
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
    for (const r of bad) await target?.roles.remove(r.id, 'Anti-Nuke: dangerous role').catch(() => {});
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
      return `${E.Good} **Punishment:** BANNED`;
    } catch {}
  }
  const ok = await stripPerms(guild, userId, reason);
  return ok
    ? `${E.warning} **Punishment:** Roles removed`
    : `${E.WRONG} **NOT PUNISHED** — move the bot role higher and check right away!`;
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

  const result = await punish(guild, userId, `Anti-Nuke: ${label}`);
  await sleep(1000);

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
      `${E.Good} **Restored:** ${reverted} of ${list.length} actions`,
      `${E.warning} Review the server right away!`,
    ].join('\n'),
    RED
  );
  await sendLog(guild, embed);
  const owner = await guild.fetchOwner().catch(() => null);
  await owner?.send({ embeds: [embed] }).catch(() => {});
}

function snapshot(map, id, value) {
  map.set(id, value);
  setTimeout(() => map.delete(id), 10 * 60 * 1000);
}

// ============================================================
// ANTI-LINK
// ============================================================
const URL_REGEX = /https?:\/\/[^\s]+|(?:discord\.gg|discord(?:app)?\.com\/invite)\/[^\s]+|www\.[^\s]+/gi;
const INVITE_REGEX = /discord\.gg\/|discord(?:app)?\.com\/+invite\//i;

async function handleAntiLink(message) {
  if (!message.guild || message.author.bot) return;
  if (isWhitelisted(message.member)) return;

  const matches = message.content.match(URL_REGEX);
  if (!matches) return;

  const blocked = matches.some(url => {
    if (INVITE_REGEX.test(url)) return true;
    try {
      const host = new URL(url.startsWith('http') ? url : `https://${url}`)
        .hostname.replace(/^www\./, '');
      return !CONFIG.allowedDomains.some(d => host === d || host.endsWith(`.${d}`));
    } catch {
      return false;
    }
  });

  if (!blocked) return;

  await message.delete().catch(() => {});

  message.channel.send({
    content: `${message.author} ${E.WRONG} Links are not allowed here.`,
  }).then(m => setTimeout(() => m.delete().catch(() => {}), 5000)).catch(() => {});

  await timeoutUser(message.member, 2 * 60 * 1000, 'Anti-Link: Sent a blocked link');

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
// VERIFY TOKEN
// ============================================================
const LINK_TTL = 10 * 60 * 1000;
const SIGN_KEY = crypto.createHash('sha256').update(`verify:${TOKEN}`).digest();

const sign = data => crypto.createHmac('sha256', SIGN_KEY).update(data).digest('base64url');

function makeToken(guildId, userId) {
  const data = `${guildId}.${userId}.${Date.now() + LINK_TTL}`;
  return `${data}.${sign(data)}`;
}

function readToken(token) {
  const [guildId, userId, expires, mac] = String(token || '').split('.');
  if (!mac) return null;
  const good  = Buffer.from(sign(`${guildId}.${userId}.${expires}`));
  const given = Buffer.from(mac);
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) return null;
  if (Date.now() > Number(expires)) return null;
  return { guildId, userId };
}

// ============================================================
// OAUTH2 STATE TOKENS
// ============================================================
const oauthStates = new Map();

function makeOAuthState(guildId, userId) {
  const state = crypto.randomBytes(16).toString('hex');
  oauthStates.set(state, { guildId, userId, expires: Date.now() + LINK_TTL });
  setTimeout(() => oauthStates.delete(state), LINK_TTL);
  return state;
}

function readOAuthState(state) {
  const data = oauthStates.get(state);
  if (!data) return null;
  if (Date.now() > data.expires) { oauthStates.delete(state); return null; }
  oauthStates.delete(state);
  return data;
}

// ============================================================
// VERIFY HELPERS
// ============================================================
function withEmoji(button, name, fallback) {
  return button.setEmoji(loadedEmojis.has(name) ? E[name] : fallback);
}

function verifyBlocker(guildId) {
  if (isRaid(guildId)) return 'Verification is temporarily closed because of a raid.';
  if (!VERIFY_ROLE)    return 'VERIFY_ROLE_ID is missing in the bot settings.';
  return null;
}

async function sendVerifyPanel(channel, image) {
  const role = VERIFY_ROLE ? `<@&${VERIFY_ROLE}>` : '**Verify**';
  const embed = new EmbedBuilder()
    .setColor(BRAND)
    .setTitle(`${E.Good} Verification`)
    .setDescription(
      `${E.arrow} Click the button below to get the ${role} role.\n` +
      `${E.warning} Press **Verify Now** to start.`
    );

  const files = [];
  if (image) {
    const name = `panel.${image.contentType.split('/')[1].split(/[+;]/)[0]}`;
    files.push({ attachment: image.url, name });
    embed.setImage(`attachment://${name}`);
  } else if (IMAGE_URL) {
    embed.setImage(IMAGE_URL);
  } else if (fs.existsSync(LOGO)) {
    files.push({ attachment: LOGO, name: 'logo.png' });
    embed.setImage('attachment://logo.png');
  }

  const row = new ActionRowBuilder().addComponents(
    withEmoji(
      new ButtonBuilder()
        .setCustomId('sec_verify')
        .setLabel('Verify Now')
        .setStyle(ButtonStyle.Secondary),
      'Good', '✅'
    ),
    withEmoji(
      new ButtonBuilder()
        .setCustomId('sec_rules')
        .setLabel('Rules')
        .setStyle(ButtonStyle.Secondary),
      'warning', '📜'
    )
  );

  await channel.send({ embeds: [embed], components: [row], files });
}

async function handleVerifyButton(interaction) {
  if (interaction.customId === 'sec_verify') {
    const blocker = verifyBlocker(interaction.guild.id);
    if (blocker) {
      return interaction.reply({
        embeds: [secEmbed(`${E.warning} Not Available`, `${E.arrow} ${blocker}`, RED)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (interaction.member.roles.cache.has(VERIFY_ROLE)) {
      return interaction.reply({
        embeds: [secEmbed(`${E.Good} Already Verified`, `${E.arrow} You're all set!`, GREEN)],
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!PUBLIC_URL) {
      return interaction.reply({
        embeds: [secEmbed(`${E.WRONG} No Website Yet`, `${E.arrow} Domain not set up. Tell an admin.`, RED)],
        flags: MessageFlags.Ephemeral,
      });
    }

    const verifyUrl = `${PUBLIC_URL}/verify?token=${makeToken(interaction.guild.id, interaction.user.id)}`;

    const linkBtn = new ButtonBuilder()
      .setLabel('✅ Verify Now')
      .setStyle(ButtonStyle.Link)
      .setURL(verifyUrl);

    return interaction.reply({
      content: `> ${E.arrow} Click the button to open the verification page. This link is only for you.`,
      components: [new ActionRowBuilder().addComponents(linkBtn)],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (interaction.customId === 'sec_rules') {
    return interaction.reply({
      embeds: [secEmbed(
        `${E.warning} Server Rules`,
        [
          `${E.arrow} 1. Be respectful to everyone.`,
          `${E.arrow} 2. No spamming or message flooding.`,
          `${E.arrow} 3. No unsolicited links or ads.`,
          `${E.arrow} 4. Follow the Discord Terms of Service.`,
          `${E.arrow} 5. Cooperate with the staff.`,
        ].join('\n'),
        BLUE
      )],
      flags: MessageFlags.Ephemeral,
    });
  }
}

// ============================================================
// GRANT VERIFY
// ============================================================
async function grantVerify({ guildId, userId }, oauthUser = null) {
  const blocker = verifyBlocker(guildId);
  if (blocker) return { ok: false, message: blocker };

  let guild = client.guilds.cache.get(guildId);
  if (!guild) guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return { ok: false, message: 'Server not found. Contact an admin.' };

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { ok: false, message: 'You are no longer in the server. Please join again.' };
  if (member.roles.cache.has(VERIFY_ROLE)) return { ok: true, message: 'You are already verified!' };

  try { await member.roles.add(VERIFY_ROLE, 'Website verification'); }
  catch (err) {
    console.error('[VERIFY] Failed to add role:', err.message);
    return { ok: false, message: 'Could not give you the role. Tell an admin.' };
  }

  const accountCreated = `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`;
  const logLines = [
    `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
    `${E.arrow} **Account Created:** ${accountCreated}`,
    `${E.arrow} **Global Name:** ${member.user.globalName ?? 'N/A'}`,
  ];

  if (oauthUser) {
    logLines.push(`${E.arrow} **Username:** ${oauthUser.username}${oauthUser.discriminator !== '0' ? `#${oauthUser.discriminator}` : ''}`);
    logLines.push(`${E.arrow} **User ID:** \`${oauthUser.id}\``);
    logLines.push(`${E.arrow} **MFA Enabled:** ${oauthUser.mfa_enabled ? 'Yes' : 'No'}`);
    logLines.push(`${E.arrow} **Locale:** ${oauthUser.locale ?? 'Unknown'}`);
    logLines.push(`${E.arrow} **Email:** ${oauthUser.email ?? 'Not provided'}${oauthUser.verified ? ' ✔' : ' *(unverified)*'}`);
    logLines.push(`${E.Good} **Verified via:** Discord OAuth2`);
  } else {
    logLines.push(`${E.Good} **Verified via:** Website`);
  }

  await sendLog(guild, secEmbed(
    `${E.Good} Member Verified`,
    logLines.join('\n'),
    GREEN
  ).setThumbnail(member.user.displayAvatarURL()));

  return { ok: true, message: 'You are verified! You can go back to Discord. 🎉' };
}

// ============================================================
// WEBSITE
// ============================================================
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(title, body, options = {}) {
  const { showAvatar = false, avatarUrl = '', username = '' } = options;
  const banner = WEB_BANNER || (fs.existsSync(GIF) ? '/banner.gif' : '');
  const image  = banner || IMAGE_URL || (fs.existsSync(LOGO) ? '/logo.png' : '');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
  <title>${esc(title)}</title>
  ${TS_SITE ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --red:        #e61e2d;
      --red-glow:   rgba(230, 30, 45, 0.45);
      --red-soft:   rgba(230, 30, 45, 0.12);
      --bg:         #070708;
      --card:       #0f0f12;
      --card-border:#1c1c22;
      --muted:      #71717a;
      --text:       #fafafa;
      --success:    #22c55e;
    }

    html, body {
      height: 100%;
    }

    body {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px 16px;
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      color: var(--text);
      background: var(--bg);
      background-image:
        radial-gradient(ellipse 90% 60% at 50% -20%, rgba(230, 30, 45, 0.22) 0%, transparent 65%),
        radial-gradient(ellipse 50% 40% at 80% 100%, rgba(230, 30, 45, 0.06) 0%, transparent 50%);
      -webkit-font-smoothing: antialiased;
    }

    main {
      width: 100%;
      max-width: 420px;
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 24px;
      overflow: hidden;
      text-align: center;
      position: relative;
      box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.03),
        0 25px 50px -12px rgba(0, 0, 0, 0.7),
        0 0 80px -20px var(--red-glow);
      animation: fadeUp 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    /* subtle top highlight line */
    main::before {
      content: '';
      position: absolute;
      top: 0;
      left: 20%;
      right: 20%;
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(230, 30, 45, 0.5), transparent);
      z-index: 2;
    }

    .banner-wrap {
      position: relative;
      overflow: hidden;
      height: 140px;
    }

    img.banner {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .banner-fade {
      position: absolute;
      inset: 0;
      background: linear-gradient(to bottom, transparent 30%, var(--card) 100%);
    }

    .logo-wrap {
      padding-top: 36px;
    }

    img.logo {
      width: 88px;
      height: 88px;
      border-radius: 22px;
      display: block;
      margin: 0 auto;
      border: 2px solid var(--card-border);
      object-fit: cover;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
    }

    section {
      padding: 28px 28px 32px;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: var(--red);
      background: var(--red-soft);
      border: 1px solid rgba(230, 30, 45, 0.25);
      padding: 5px 12px;
      border-radius: 999px;
      margin-bottom: 18px;
    }

    .badge::before {
      content: '';
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--red);
      box-shadow: 0 0 8px var(--red);
      animation: pulse 1.8s ease-in-out infinite;
    }

    img.avatar {
      width: 76px;
      height: 76px;
      border-radius: 50%;
      border: 3px solid var(--red);
      margin: 0 auto 16px;
      display: block;
      box-shadow:
        0 0 0 5px rgba(230, 30, 45, 0.15),
        0 8px 20px rgba(0, 0, 0, 0.35);
      object-fit: cover;
    }

    h1 {
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.4px;
      margin-bottom: 8px;
      line-height: 1.25;
    }

    .subtitle {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.6;
      margin-bottom: 24px;
    }

    .subtitle b {
      color: var(--text);
      font-weight: 600;
    }

    .divider {
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--card-border), transparent);
      margin: 0 0 24px;
    }

    .check-label {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      text-align: left;
      margin-bottom: 22px;
      cursor: pointer;
      font-size: 13.5px;
      color: var(--muted);
      line-height: 1.5;
      user-select: none;
      transition: color 0.15s;
    }

    .check-label:hover {
      color: #a1a1aa;
    }

    .check-label input[type="checkbox"] {
      appearance: none;
      -webkit-appearance: none;
      width: 20px;
      height: 20px;
      min-width: 20px;
      border-radius: 6px;
      border: 2px solid #2a2a32;
      background: #16161a;
      cursor: pointer;
      margin-top: 1px;
      transition: all 0.2s ease;
      position: relative;
    }

    .check-label input[type="checkbox"]:hover {
      border-color: #3f3f46;
    }

    .check-label input[type="checkbox"]:checked {
      background: var(--red);
      border-color: var(--red);
      box-shadow: 0 0 12px rgba(230, 30, 45, 0.4);
    }

    .check-label input[type="checkbox"]:checked::after {
      content: '';
      position: absolute;
      left: 5px;
      top: 2px;
      width: 6px;
      height: 11px;
      border: 2px solid #fff;
      border-top: none;
      border-left: none;
      transform: rotate(45deg);
    }

    .cf-turnstile {
      display: flex;
      justify-content: center;
      margin-bottom: 22px;
    }

    button[type="submit"], .action-btn {
      width: 100%;
      padding: 15px 20px;
      border: none;
      border-radius: 14px;
      background: linear-gradient(180deg, #f02a3a 0%, #c4101f 100%);
      color: #fff;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      letter-spacing: -0.1px;
      transition: all 0.2s ease;
      box-shadow:
        0 4px 16px rgba(230, 30, 45, 0.4),
        inset 0 1px 0 rgba(255, 255, 255, 0.15);
      position: relative;
      overflow: hidden;
    }

    button[type="submit"]::before {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(180deg, rgba(255,255,255,0.12) 0%, transparent 50%);
      pointer-events: none;
    }

    button[type="submit"]:hover {
      transform: translateY(-1px);
      box-shadow:
        0 6px 24px rgba(230, 30, 45, 0.5),
        inset 0 1px 0 rgba(255, 255, 255, 0.2);
    }

    button[type="submit"]:active {
      transform: translateY(0) scale(0.985);
    }

    .note {
      margin-top: 20px;
      font-size: 12px;
      color: #3f3f46;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
    }

    .note::before {
      content: '🔒';
      font-size: 11px;
    }

    /* Success / Error states */
    .status-icon {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      margin: 0 auto 18px;
      font-size: 28px;
    }

    .status-icon.success {
      background: rgba(34, 197, 94, 0.12);
      border: 1px solid rgba(34, 197, 94, 0.3);
      color: var(--success);
      box-shadow: 0 0 30px rgba(34, 197, 94, 0.15);
    }

    .status-icon.error {
      background: var(--red-soft);
      border: 1px solid rgba(230, 30, 45, 0.3);
      color: var(--red);
      box-shadow: 0 0 30px rgba(230, 30, 45, 0.15);
    }

    .status-icon.info {
      background: rgba(59, 130, 246, 0.1);
      border: 1px solid rgba(59, 130, 246, 0.25);
      color: #3b82f6;
    }

    @keyframes fadeUp {
      from {
        opacity: 0;
        transform: translateY(24px) scale(0.97);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }

    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50%      { opacity: 0.4; transform: scale(0.85); }
    }

    /* Mobile tweaks */
    @media (max-width: 420px) {
      body { padding: 16px 12px; }
      section { padding: 24px 22px 28px; }
      h1 { font-size: 20px; }
    }
  </style>
</head>
<body>
  <main>
    ${banner
      ? `<div class="banner-wrap">
           <img class="banner" src="${esc(banner)}" alt="">
           <div class="banner-fade"></div>
         </div>`
      : image
        ? `<div class="logo-wrap"><img class="logo" src="${esc(image)}" alt=""></div>`
        : ''}
    <section>
      ${body}
    </section>
  </main>
</body>
</html>`;
}

function send(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(html);
}

const msgPage = (title, text, type = 'info') => {
  const icons = {
    success: '✔',
    error:   '✕',
    info:    '🛡',
  };
  const iconClass = type === 'success' ? 'success' : type === 'error' ? 'error' : 'info';

  return page(title, `
    <div class="badge">HTRB Security</div>
    <div class="status-icon ${iconClass}">${icons[type] || '🛡'}</div>
    <h1>${esc(title)}</h1>
    <p class="subtitle">${esc(text)}</p>
  `);
};

const expiredR = res => send(res, 400, msgPage('Invalid or Expired Link', 'Go back to Discord and click Verify Now again.', 'error'));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 10000) req.destroy(new Error('Request body too large'));
    });
    req.on('end', () => resolve(new URLSearchParams(body)));
    req.on('error', err => reject(err));
    req.on('close', () => {
      if (!body && req.destroyed) resolve(new URLSearchParams());
    });
  });
}

async function passedCaptcha(response) {
  if (!TS_SITE || !TS_SECRET) return true;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: TS_SECRET, response: response || '' }),
  });
  return (await res.json()).success === true;
}

async function handleOAuthCallback(url, res) {
  const code  = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (!code || !state) {
    console.warn('[OAUTH] Missing code or state. code:', !!code, 'state:', !!state);
    return expiredR(res);
  }

  const stateData = readOAuthState(state);
  if (!stateData) {
    console.warn('[OAUTH] Invalid/expired state:', state?.slice(0, 8));
    return expiredR(res);
  }

  let tokenRes;
  try {
    tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id:     OAUTH_CLIENT_ID,
        client_secret: OAUTH_CLIENT_SECRET,
        grant_type:    'authorization_code',
        code,
        redirect_uri:  `${PUBLIC_URL}/oauth/callback`,
      }),
    });
  } catch {
    return send(res, 500, msgPage('Error', 'Could not reach Discord. Try again.', 'error'));
  }

  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    console.error('[OAUTH] No access_token in response:', JSON.stringify(tokenData));
    return send(res, 400, msgPage('OAuth Error', 'Discord did not return a token. Try again from Discord.', 'error'));
  }

  let discordUser = null;
  try {
    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    discordUser = await userRes.json();
    if (!discordUser?.id) {
      console.error('[OAUTH] Invalid user response:', JSON.stringify(discordUser));
      discordUser = null;
    }
  } catch (err) {
    console.error('[OAUTH] Failed to fetch user:', err.message);
  }

  // Revoke token after use
  fetch('https://discord.com/api/oauth2/token/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id:     OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      token:         tokenData.access_token,
    }),
  }).catch(() => {});

  if (discordUser?.id !== stateData.userId) {
    console.warn('[OAUTH] Account mismatch for user', stateData.userId);
    return send(res, 403, msgPage('Not Verified', 'Please log in with the same Discord account you used to click Verify Now.', 'error'));
  }

  const result = await grantVerify(stateData, discordUser);
  return send(res, result.ok ? 200 : 403, msgPage(
    result.ok ? 'Verified!' : 'Not Verified',
    result.message,
    result.ok ? 'success' : 'error'
  ));
}

async function handleWeb(req, res) {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/banner.gif' && fs.existsSync(GIF)) {
    res.writeHead(200, { 'Content-Type': 'image/gif' });
    return fs.createReadStream(GIF).pipe(res);
  }
  if (url.pathname === '/logo.png' && fs.existsSync(LOGO)) {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    return fs.createReadStream(LOGO).pipe(res);
  }

  if (url.pathname === '/') {
    return send(res, 200, msgPage('HTRB 24/7 Security', 'The verification site is online and ready.', 'info'));
  }

  if (url.pathname === '/oauth/callback') {
    return handleOAuthCallback(url, res);
  }

  if (url.pathname !== '/verify') {
    return send(res, 404, msgPage('404', 'This page does not exist.', 'error'));
  }

  // GET /verify
  if (req.method === 'GET') {
    const token = url.searchParams.get('token');
    const data  = readToken(token);
    if (!data) return expiredR(res);

    const guild  = client.guilds.cache.get(data.guildId);
    const member = await guild?.members.fetch(data.userId).catch(() => null);
    if (!member) return expiredR(res);

    return send(res, 200, page('Verification', `
      <div class="badge">HTRB Security</div>
      <img class="avatar" src="${esc(member.user.displayAvatarURL({ extension: 'png', size: 128 }))}" alt="">
      <h1>Hey, ${esc(member.user.username)}!</h1>
      <p class="subtitle">Complete verification to access <b>${esc(guild.name)}</b>.<br>It only takes a few seconds.</p>
      <div class="divider"></div>
      <form method="post" action="/verify">
        <input type="hidden" name="token" value="${esc(token)}">
        <label class="check-label">
          <input type="checkbox" name="agree" required>
          <span>I have read and agree to the server rules and Discord's Terms of Service.</span>
        </label>
        ${TS_SITE ? `<div class="cf-turnstile" data-sitekey="${esc(TS_SITE)}" data-theme="dark"></div>` : ''}
        <button type="submit">✔  Verify Me</button>
      </form>
      <p class="note">This link is personal — do not share it</p>
    `));
  }

  // POST /verify
  if (req.method === 'POST') {
    const form = await readBody(req);
    const data = readToken(form.get('token'));
    if (!data) return expiredR(res);

    if (!form.get('agree') || !(await passedCaptcha(form.get('cf-turnstile-response')))) {
      return send(res, 400, msgPage('Not Finished', 'Please check the box and complete the CAPTCHA first.', 'error'));
    }

    if (OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET) {
      const blocker = verifyBlocker(data.guildId);
      if (blocker) return send(res, 403, msgPage('Not Verified', blocker, 'error'));

      const params = new URLSearchParams({
        client_id:     OAUTH_CLIENT_ID,
        redirect_uri:  `${PUBLIC_URL}/oauth/callback`,
        response_type: 'code',
        scope: 'identify email',
        state:         makeOAuthState(data.guildId, data.userId),
      });
      res.writeHead(303, { Location: `https://discord.com/oauth2/authorize?${params}`, 'Cache-Control': 'no-store' });
      return res.end();
    }

    const result = await grantVerify(data, null);
    return send(res, result.ok ? 200 : 403, msgPage(
      result.ok ? 'Success!' : 'Not Verified',
      result.message,
      result.ok ? 'success' : 'error'
    ));
  }

  send(res, 405, msgPage('405', 'Method not allowed.', 'error'));
}

const web = http.createServer((req, res) =>
  handleWeb(req, res).catch(err => {
    console.error('[WEB ERROR]', err.message);
    if (!res.headersSent) send(res, 500, msgPage('Something Went Wrong', 'Please try again later.', 'error'));
  })
);
web.listen(PORT, () => console.log(`[WEB] Port ${PORT} | ${PUBLIC_URL || 'NO DOMAIN YET'}`));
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
  if (perm)  data.setDefaultMemberPermissions(perm);
  commands.set(name, { data, run });
}

addCmd('setup-verify', 'Send the verification panel here', async i => {
  const image = i.options.getAttachment('image');
  const reply = (title, desc, color) => i.editReply({ embeds: [secEmbed(title, desc, color)] });
  await i.deferReply({ flags: MessageFlags.Ephemeral });

  if (image && !/^image\/(png|jpe?g|gif|webp)/.test(image.contentType || '')) {
    return reply(`${E.WRONG} Invalid File`, `${E.arrow} Only PNG, JPG, GIF or WEBP is allowed.`, RED);
  }
  await sendVerifyPanel(i.channel, image);
  await reply(`${E.Good} Done`, `${E.arrow} Verify panel sent!`, GREEN);
}, c => c.addAttachmentOption(o => o.setName('image').setDescription('Optional image or GIF for the panel')),
PermissionFlagsBits.Administrator);

addCmd('raidmode', 'Toggle raid mode manually', async i => {
  const on = i.options.getString('action', true) === 'on';
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (on) await startRaid(i.guild, `Manually enabled by ${i.user}`);
  else    await stopRaid(i.guild, `Turned off by ${i.user}.`);
  await i.editReply({ embeds: [secEmbed(
    on ? `${E.warning} Raid Mode ON` : `${E.Good} Raid Mode OFF`,
    `${E.arrow} Raid mode is now **${on ? 'ON' : 'OFF'}**.`,
    on ? RED : GREEN
  )] });
}, c => c.addStringOption(o => o.setName('action').setDescription('on or off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
PermissionFlagsBits.Administrator);

addCmd('security-status', 'View the security status', async i => {
  const oauthConfigured = !!(OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET);
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${E.Good} Security Status`)
    .addFields(
      { name: `${E.warning} Raid Mode`,   value: isRaid(i.guild.id) ? `${E.angry} LOCKDOWN` : `${E.Good} Normal`, inline: true },
      { name: `${E.angry} Anti-Raid`,     value: `${E.Good} ${CONFIG.raid.joinThreshold} joins/${CONFIG.raid.joinWindow / 1000}s`, inline: true },
      { name: `${E.WRONG} Anti-Nuke`,     value: i.guild.members.me?.permissions.has(PermissionFlagsBits.Administrator)
        ? `${E.Good} Active` : `${E.warning} Missing permissions`, inline: true },
      { name: `${E.angry} Anti-Spam`,     value: `${E.Good} ${CONFIG.spam.maxMessages} msgs/${CONFIG.spam.timeWindow / 1000}s`, inline: true },
      { name: `${E.arrow} Anti-Link`,     value: `${E.Good} Active`, inline: true },
      { name: `${E.Good} Auto-Verify`,    value: VERIFY_ROLE ? `${E.Good} Configured` : `${E.WRONG} Not configured`, inline: true },
      { name: `${E.Good} OAuth2 Logging`, value: oauthConfigured ? `${E.Good} Enabled` : `${E.WRONG} Not configured`, inline: true },
      { name: `${E.weed} Monitored`,      value: `${E.arrow} ${spamMap.size} users`, inline: true },
    )
    .setTimestamp();
  await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}, null, PermissionFlagsBits.ManageGuild);

addCmd('unmute', 'Remove a user\'s timeout', async i => {
  const user   = i.options.getUser('user', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) return i.reply({ content: `${E.WRONG} User not found.`, flags: MessageFlags.Ephemeral });
  await member.timeout(null, `Manual unmute by ${i.user.tag}`);
  await i.reply({
    embeds: [secEmbed(`${E.Good} Unmuted`, `${E.arrow} ${user} has been unmuted and can chat again.`, GREEN)],
    flags: MessageFlags.Ephemeral,
  });
}, c => c.addUserOption(o => o.setName('user').setDescription('User to unmute').setRequired(true)),
PermissionFlagsBits.ModerateMembers);

// ============================================================
// EVENTS
// ============================================================
client.once(Events.ClientReady, async c => {
  console.log(`[SECURITY BOT] Online: ${c.user.tag}`);
  await loadEmojis(c.application);
  resumeRaids();
  try {
    await c.application.commands.set([...commands.values()].map(cmd => cmd.data.toJSON()));
    console.log(`[SECURITY BOT] ${commands.size} commands registered.`);
  } catch (err) { console.error('[CMD ERROR]', err.message); }
  c.user.setPresence({ status: 'online', activities: [{ name: '⛉ Protecting the server', type: 3 }] });
  if (!OAUTH_CLIENT_ID || !OAUTH_CLIENT_SECRET) {
    console.warn('[OAUTH2] DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET not set. OAuth2 logging disabled.');
  }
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
      const reply = { content: `${E.WRONG} Something went wrong.`, flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.editReply(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
    return;
  }

  if (interaction.isButton() && ['sec_verify', 'sec_rules'].includes(interaction.customId)) {
    await handleVerifyButton(interaction).catch(err => console.error('[BUTTON ERROR]', err.message));
  }
});

client.on(Events.Error, err => console.error('[CLIENT ERROR]', err));
process.on('unhandledRejection', err => console.error('[UNHANDLED]', err));
process.on('uncaughtException',  err => { console.error('[UNCAUGHT]', err); process.exit(1); });

client.login(TOKEN).catch(err => { console.error('[LOGIN ERROR]', err.message); process.exit(1); });
