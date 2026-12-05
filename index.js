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
const TOKEN       = process.env.DISCORD_TOKEN;
const LOG_CHANNEL = process.env.LOG_CHANNEL_ID;
const VERIFY_ROLE = process.env.VERIFY_ROLE_ID;
const OWNER_ID    = process.env.OWNER_ID;
// Mga pinagkakatiwalaang user/bot ID (comma-separated). Sila lang at ang owner ang exempt sa Anti-Nuke.
const WHITELIST   = (process.env.WHITELIST_IDS || '').split(',').map(x => x.trim()).filter(Boolean);

// Verification website
const PORT       = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/+$/, '');
const IMAGE_URL  = process.env.VERIFY_IMAGE_URL;          // optional: sariling image/GIF link
const LOGO       = path.join(__dirname, 'logo.png');      // default na logo ng panel at website
const GIF        = path.join(__dirname, 'banner.gif');    // GIF banner ng website
const WEB_BANNER = process.env.WEB_BANNER_URL;            // optional: direct link ng GIF
const TS_SITE    = process.env.TURNSTILE_SITE_KEY;        // optional: Cloudflare Turnstile CAPTCHA
const TS_SECRET  = process.env.TURNSTILE_SECRET_KEY;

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
const loadedEmojis = new Set();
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
    loadedEmojis.add(name);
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
      content: `${message.author} ${E.warning} No spamming, please! You got a **${CONFIG.spam.muteDuration / 60000}-minute** timeout. Chill muna!`,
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
const joinMap = new Map(); // guildId -> [{ member, time }]
const raids   = new Map(); // guildId -> { timer, oldLevel, pausedInvites }

const isRaid = guildId => raids.has(guildId);

// Mga permission na pinapatay habang naka-lockdown
const LOCK_PERMS = [
  'SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads',
  'CreatePrivateThreads', 'AddReactions', 'CreateInstantInvite',
];

// Ni-lo-lock ang @everyone at verify role. Naka-save sa state.undo ang pagbalik.
async function lockServer(guild, state) {
  const mask = LOCK_PERMS.reduce((bits, p) => bits | PermissionFlagsBits[p], 0n);
  let failed = 0;

  for (const roleId of [...new Set([guild.id, VERIFY_ROLE].filter(Boolean))]) {
    const role = await guild.roles.fetch(roleId).catch(() => null);
    if (!role) continue;

    // 1. Server-wide permissions ng role
    const removed = role.permissions.bitfield & mask;
    if (removed) {
      try {
        await role.setPermissions(role.permissions.bitfield & ~mask, 'Anti-Raid lockdown');
        state.undo.push(() => role.setPermissions(role.permissions.bitfield | removed, 'Raid is over'));
      } catch { failed++; }
    }

    // 2. Mga channel na may sariling "allow" para sa role
    for (const ch of guild.channels.cache.values()) {
      const ow = ch.permissionOverwrites?.cache.get(roleId);
      const allowed = LOCK_PERMS.filter(p => ow?.allow.has(PermissionFlagsBits[p], false));
      if (!allowed.length) continue;
      const set = value => Object.fromEntries(allowed.map(p => [p, value]));
      try {
        await ch.permissionOverwrites.edit(roleId, set(null), { reason: 'Anti-Raid lockdown' });
        state.undo.push(() => ch.permissionOverwrites.edit(roleId, set(true), { reason: 'Raid is over' }));
      } catch { failed++; }
    }
  }
  return failed;
}

function armRaidTimer(guild, state) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => stopRaid(guild, 'No new mass joins. Safe na!'), CONFIG.raid.duration);
}

async function startRaid(guild, reason) {
  if (isRaid(guild.id)) return;
  const state = { timer: null, oldLevel: null, pausedInvites: false, undo: [], locking: null };
  raids.set(guild.id, state);
  armRaidTimer(guild, state);
  state.locking = lockServer(guild, state).catch(() => 1);

  const level = guild.verificationLevel;
  if (level !== GuildVerificationLevel.VeryHigh) {
    await guild.setVerificationLevel(GuildVerificationLevel.VeryHigh, 'Anti-Raid lockdown')
      .then(() => { state.oldLevel = level; }).catch(() => {});
  }
  if (!guild.features.includes('INVITES_DISABLED')) {
    await guild.disableInvites(true)
      .then(() => { state.pausedInvites = true; }).catch(() => {});
  }

  const failed = await state.locking;

  await sendLog(guild, secEmbed(
    `${E.warning} RAID MODE ON — SERVER LOCKDOWN`,
    [
      `${E.arrow} **Reason:** ${reason}`,
      `${state.oldLevel !== null ? E.Good : E.WRONG} **Verification level:** ${guild.verificationLevel === GuildVerificationLevel.VeryHigh || state.oldLevel !== null ? 'Highest' : 'Not changed'}`,
      `${state.pausedInvites ? E.Good : E.WRONG} **Invites:** ${state.pausedInvites ? 'Paused' : 'Not changed'}`,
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

  // Hintaying matapos ang pag-lock bago ibalik
  await state.locking;
  for (const undo of state.undo) await undo().catch(() => {});

  if (state.oldLevel !== null) await guild.setVerificationLevel(state.oldLevel, 'Raid is over').catch(() => {});
  if (state.pausedInvites) await guild.disableInvites(false).catch(() => {});

  await sendLog(guild, secEmbed(
    `${E.Good} Raid Mode OFF`,
    `${E.arrow} ${reason}\n${E.Good} Lockdown lifted. Balik na sa normal!`,
    GREEN
  ));
}

async function removeRaider(member, reason) {
  const { guild } = member;
  await member.send({ embeds: [secEmbed(
    `${E.warning} ${guild.name} — Security`,
    `${E.arrow} ${reason}\n${E.arrow} Please try again later. Pasensya na!`,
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
    return removeRaider(member, 'The server is in raid mode.');
  }

  if (joins.length >= CONFIG.raid.joinThreshold) {
    joinMap.set(guild.id, []);
    await startRaid(guild, `${joins.length} joins within ${CONFIG.raid.joinWindow / 1000}s`);
    // Pati ang mga naunang sumali sa parehong wave ay tatanggalin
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
      return `${E.Good} **Punishment:** BANNED. Paalam!`;
    } catch {}
  }
  const ok = await stripPerms(guild, userId, reason);
  return ok
    ? `${E.warning} **Punishment:** Roles removed`
    : `${E.WRONG} **NOT PUNISHED** — move the bot role higher and check agad!`;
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
      `${E.Good} **Restored:** ${reverted} of ${list.length} actions`,
      `${E.warning} Review the server agad!`,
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
    content: `${message.author} ${E.WRONG} Links are not allowed here, bawal po!`,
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
// AUTO-VERIFY (sa website)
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
  const good = Buffer.from(sign(`${guildId}.${userId}.${expires}`));
  const given = Buffer.from(mac);
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) return null;
  if (Date.now() > Number(expires)) return null;
  return { guildId, userId };
}

// Naglalagay lang ng emoji sa button kung na-load talaga ito
function withEmoji(button, name, fallback) {
  return button.setEmoji(loadedEmojis.has(name) ? E[name] : fallback);
}

// image: optional na file na in-attach sa /setup-verify
async function sendVerifyPanel(channel, image) {
  const role = VERIFY_ROLE ? `<@&${VERIFY_ROLE}>` : '**Verify**';
  const embed = new EmbedBuilder()
    .setColor(BRAND)
    .setTitle(`${E.Good} Verification`)
    .setDescription(`${E.arrow} Click the button to get the ${role} role. Tara na!`);

  // Naka-upload kasama ng message ang image para hindi mag-expire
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
    withEmoji(new ButtonBuilder().setCustomId('sec_verify').setLabel('Verify').setStyle(ButtonStyle.Success), 'Good', '✅')
  );

  await channel.send({ embeds: [embed], components: [row], files });
}

// Dahilan kung bakit hindi puwedeng mag-verify, o null kung puwede
function verifyBlocker(guildId) {
  if (isRaid(guildId)) return 'Verification is temporarily closed because of a raid.';
  if (!VERIFY_ROLE) return 'VERIFY_ROLE_ID is missing in the bot settings.';
  return null;
}

async function handleVerifyButton(interaction) {
  const reply = (title, desc, color, components = []) => interaction.reply({
    embeds: [secEmbed(title, desc, color)], components, flags: MessageFlags.Ephemeral,
  });

  if (interaction.customId === 'sec_verify') {
    const blocker = verifyBlocker(interaction.guild.id);
    if (blocker) return reply(`${E.warning} Not Available, Teka Muna`, `${E.arrow} ${blocker}`, RED);
    if (interaction.member.roles.cache.has(VERIFY_ROLE)) {
      return reply(`${E.Good} Already Verified`, `${E.arrow} You're all set, wala ka nang gagawin.`, GREEN);
    }
    if (!PUBLIC_URL) {
      return reply(`${E.WRONG} No Website Yet`, `${E.arrow} The bot domain is not set up yet. Please tell an admin.`, RED);
    }
    const link = new ButtonBuilder()
      .setLabel('Open Verification Site')
      .setStyle(ButtonStyle.Link)
      .setURL(`${PUBLIC_URL}/verify?token=${makeToken(interaction.guild.id, interaction.user.id)}`);
    return reply(
      `${E.Good} One More Step, Lodi`,
      [
        `${E.arrow} Click the button below to verify on the website.`,
        `${E.warning} This link is for you only (sa'yo lang) and expires in **10 minutes**.`,
      ].join('\n'),
      PURPLE,
      [new ActionRowBuilder().addComponents(withEmoji(link, 'arrow', '🔗'))]
    );
  }

  if (interaction.customId === 'sec_rules') {
    return reply(
      `${E.warning} Server Rules`,
      [
        `${E.arrow} 1. Be respectful to everyone. Respeto lang!`,
        `${E.arrow} 2. No spamming or message flooding.`,
        `${E.arrow} 3. No unsolicited links or ads.`,
        `${E.arrow} 4. Follow the Discord Terms of Service.`,
        `${E.arrow} 5. Cooperate with the staff.`,
      ].join('\n'),
      BLUE
    );
  }
}

async function grantVerify({ guildId, userId }) {
  const blocker = verifyBlocker(guildId);
  if (blocker) return { ok: false, message: blocker };
  const guild = client.guilds.cache.get(guildId);
  const member = await guild?.members.fetch(userId).catch(() => null);
  if (!member) return { ok: false, message: 'You are no longer in the server. Join ulit, then verify.' };
  if (member.roles.cache.has(VERIFY_ROLE)) return { ok: true, message: 'You are already verified.' };
  try { await member.roles.add(VERIFY_ROLE, 'Website verification'); }
  catch { return { ok: false, message: 'Could not give you the role. Please tell an admin.' }; }

  await sendLog(guild, secEmbed(
    `${E.Good} Member Verified (Website)`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Account Age:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
    ].join('\n'),
    GREEN
  ).setThumbnail(member.user.displayAvatarURL()));

  return { ok: true, message: 'You are verified! Balik ka na sa Discord.' };
}

// ------------------------------------------------------------
// WEBSITE
// ------------------------------------------------------------
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(title, body) {
  // Banner ng website: WEB_BANNER_URL, tapos banner.gif, kung wala ay logo
  const banner = WEB_BANNER || (fs.existsSync(GIF) ? '/banner.gif' : '');
  const image = banner || IMAGE_URL || (fs.existsSync(LOGO) ? '/logo.png' : '');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
${TS_SITE ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
<style>
*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:grid;place-items:center;padding:16px;font-family:system-ui,sans-serif;color:#fff;
 background:#000}
main{width:100%;max-width:420px;background:#000;border:1px solid #26262b;border-top:4px solid #e61e2d;border-radius:18px;overflow:hidden;
 text-align:center;animation:up .5s ease}
img.logo{width:220px;max-width:70%;display:block;margin:24px auto 0}
img.banner{width:100%;display:block}
section{padding:24px}
img.avatar{width:80px;height:80px;border-radius:50%;border:3px solid #e61e2d}
h1{font-size:22px;margin:14px 0 8px}
p{color:#a1a1aa;line-height:1.5;margin-bottom:16px}
label{display:flex;gap:10px;justify-content:center;margin-bottom:16px;cursor:pointer}
button{width:100%;padding:14px;border:0;border-radius:10px;background:#e61e2d;color:#fff;font-size:16px;font-weight:700;cursor:pointer}
button:hover{background:#c4101f}
.cf-turnstile{display:flex;justify-content:center;margin-bottom:16px}
@keyframes up{from{opacity:0;transform:translateY(20px)}}
</style></head><body><main>
${image ? `<img class="${banner ? 'banner' : 'logo'}" src="${esc(image)}" alt="">` : ''}
<section>${body}</section></main></body></html>`;
}

function send(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

const message = (title, text) => page(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>`);
const expired = res => send(res, 400, message('❌ Invalid or Expired Link', 'Go back to Discord and click Verify Me ulit.'));

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 10000) req.destroy(); });
    req.on('end', () => resolve(new URLSearchParams(body)));
    req.on('error', reject);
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
  if (url.pathname === '/') return send(res, 200, message('🛡️ HTRB 24/7 Security', 'The verification site is online. Gising kami!'));
  if (url.pathname !== '/verify') return send(res, 404, message('404', 'There is no page here, wala po.'));

  if (req.method === 'GET') {
    const token = url.searchParams.get('token');
    const data = readToken(token);
    if (!data) return expired(res);
    const guild = client.guilds.cache.get(data.guildId);
    const member = await guild?.members.fetch(data.userId).catch(() => null);
    if (!member) return expired(res);
    return send(res, 200, page('Verification', `
<img class="avatar" src="${esc(member.user.displayAvatarURL({ extension: 'png', size: 128 }))}" alt="">
<h1>Hi, ${esc(member.user.username)}!</h1>
<p>Verify to access <b>${esc(guild.name)}</b>. Mabilis lang!</p>
<form method="post" action="/verify">
<input type="hidden" name="token" value="${esc(token)}">
<label><input type="checkbox" name="agree" required> I agree to the rules</label>
${TS_SITE ? `<div class="cf-turnstile" data-sitekey="${esc(TS_SITE)}" data-theme="dark"></div>` : ''}
<button type="submit">✅ Verify Me</button>
</form>`));
  }

  if (req.method === 'POST') {
    const form = await readBody(req);
    const data = readToken(form.get('token'));
    if (!data) return expired(res);
    if (!form.get('agree') || !(await passedCaptcha(form.get('cf-turnstile-response')))) {
      return send(res, 400, message('❌ Not Finished', 'Go back, check the box, and complete the CAPTCHA muna.'));
    }
    const result = await grantVerify(data);
    return send(res, result.ok ? 200 : 403, message(result.ok ? '✅ Success, Ayos!' : '❌ Not Verified', result.message));
  }

  send(res, 405, message('405', 'Not allowed, bawal.'));
}

const web = http.createServer((req, res) => handleWeb(req, res).catch(err => {
  console.error('[WEB ERROR]', err.message);
  if (!res.headersSent) send(res, 500, message('❌ Something Went Wrong', 'Please try again later, saglit lang.'));
}));
web.listen(PORT, () => console.log(`[WEB] Port ${PORT} | ${PUBLIC_URL || 'WALA PANG DOMAIN'}`));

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

addCmd('setup-verify', 'Send the verification panel here', async i => {
  const image = i.options.getAttachment('image');
  const reply = (title, desc, color) => i.editReply({ embeds: [secEmbed(title, desc, color)] });
  await i.deferReply({ flags: MessageFlags.Ephemeral });

  if (image && !/^image\/(png|jpe?g|gif|webp)/.test(image.contentType || '')) {
    return reply(`${E.WRONG} Invalid File`, `${E.arrow} PNG, JPG, GIF, or WEBP lang po.`, RED);
  }
  await sendVerifyPanel(i.channel, image);
  await reply(`${E.Good} Done Na`, `${E.arrow} The verify panel has been sent.`, GREEN);
}, c => c.addAttachmentOption(o => o.setName('image').setDescription('Optional image or GIF for the panel')),
PermissionFlagsBits.Administrator);

addCmd('raidmode', 'Toggle raid mode manually', async i => {
  const on = i.options.getString('action', true) === 'on';
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  if (on) await startRaid(i.guild, `Manually enabled by ${i.user}`);
  else await stopRaid(i.guild, `Turned off by ${i.user}.`);
  await i.editReply({ embeds: [secEmbed(
    on ? `${E.warning} Raid Mode ON` : `${E.Good} Raid Mode OFF`,
    `${E.arrow} Raid mode is now **${on ? 'ON' : 'OFF'}** na.`,
    on ? RED : GREEN
  )] });
}, c => c.addStringOption(o => o.setName('action').setDescription('on or off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
PermissionFlagsBits.Administrator);

addCmd('security-status', 'View the security status', async i => {
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${E.Good} Security Status`)
    .addFields(
      { name: `${E.warning} Raid Mode`, value: isRaid(i.guild.id) ? `${E.angry} LOCKDOWN` : `${E.Good} Normal`, inline: true },
      { name: `${E.angry} Anti-Raid`,   value: `${E.Good} ${CONFIG.raid.joinThreshold} joins/${CONFIG.raid.joinWindow / 1000}s`, inline: true },
      { name: `${E.WRONG} Anti-Nuke`,   value: i.guild.members.me?.permissions.has(PermissionFlagsBits.Administrator)
        ? `${E.Good} Active` : `${E.warning} Bot is missing permissions`, inline: true },
      { name: `${E.angry} Anti-Spam`,   value: `${E.Good} ${CONFIG.spam.maxMessages} msgs/${CONFIG.spam.timeWindow / 1000}s`, inline: true },
      { name: `${E.arrow} Anti-Link`,   value: `${E.Good} Active`, inline: true },
      { name: `${E.Good} Auto-Verify`,  value: VERIFY_ROLE ? `${E.Good} Configured` : `${E.WRONG} Not configured`, inline: true },
      { name: `${E.weed} Monitored`,    value: `${E.arrow} ${spamMap.size} users`, inline: true },
    )
    .setTimestamp();
  await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}, null, PermissionFlagsBits.ManageGuild);

addCmd('unmute', 'Remove a user\'s timeout', async i => {
  const user   = i.options.getUser('user', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) return i.reply({ content: `${E.WRONG} User not found, wala siya.`, flags: MessageFlags.Ephemeral });
  await member.timeout(null, `Manual unmute by ${i.user.tag}`);
  await i.reply({
    embeds: [secEmbed(
      `${E.Good} Unmuted`,
      `${E.arrow} ${user} has been unmuted. Pwede na ulit mag-chat!`,
      GREEN
    )],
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
      const reply = { content: `${E.WRONG} Something went wrong, check the console.`, flags: MessageFlags.Ephemeral };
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
