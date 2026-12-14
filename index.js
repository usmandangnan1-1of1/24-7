require('dotenv').config();
const http   = require('http');
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const {
  Client, GatewayIntentBits, Partials, Events, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent,
  MessageFlags, InteractionContextType, SlashCommandBuilder, ChannelType,
  GuildVerificationLevel,
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder, MediaGalleryBuilder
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
const GCONF_FILE     = path.join(DATA_DIR, 'guild-config.json');

// Verification website
const PORT           = process.env.PORT || 3000;
const PUBLIC_URL     = (process.env.PUBLIC_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/+$/, '');
const IMAGE_URL      = process.env.VERIFY_IMAGE_URL;
const LOGO           = path.join(__dirname, 'logo.png');
const GIF            = path.join(__dirname, 'banner.jpg');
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
  arrow:   '1581508230105014272',
  angry:   '1578305267504779314',
  ON:      '1581519027346604174',
  OFF:     '1581518899931910225',
  Logo:    '1581515322970873866',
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
    const found = list?.find(e => e.name === name) || list?.get(id)
      || app.client.emojis.cache.get(id);
    if (!found) { console.warn(`[EMOJIS] Not found: ${name}`); continue; }
    E[name] = found.toString();
    loadedEmojis.add(name);
    if (!found.animated) console.warn(`[EMOJIS] Static (will not animate): ${name}`);
  }
}

// ============================================================
// CONFIG (defaults — per-server settings are saved in data/guild-config.json)
// ============================================================
// Sa CONFIG (palitan o dagdagan)
const CONFIG = {
  spam: {
    maxMessages:  5,
    timeWindow:   4000,
    muteDuration: 5 * 60 * 1000,
    premium: {
      maxMessages: 3,
      timeWindow: 3000,
      muteDuration: 15 * 60 * 1000,
    }
  },
  raid: {
    joinThreshold:     5,
    joinWindow:        10000,
    action:            'kick',
    duration:          10 * 60 * 1000,
    minAccountAgeDays: 7,
    premium: {
      joinThreshold: 3,
      joinWindow: 8000,
      action: 'ban',
      minAccountAgeDays: 14,
    }
  },
  nuke: {
    maxScore:   3,
    timeWindow: 30000,
    punishment: 'ban',
    premium: {
      maxScore: 1.5,
      timeWindow: 15000,
      punishment: 'ban',
    }
  },
  // ✅ ADD link SECTION HERE — INSIDE the CONFIG object
  link: {
    allowedDomains: [
      'youtube.com', 'youtu.be', 'discord.com', 'discord.gg',
      'twitch.tv', 'twitter.com', 'x.com', 'reddit.com'
    ]
  }
}; // ✅ Close CONFIG object HERE



const MAX_WHITELIST = 25;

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
    GatewayIntentBits.GuildVoiceStates,
  ],
  // Needed so deleted/edited messages that are not cached can still be logged
  partials: [Partials.Message, Partials.Channel],
});

// ============================================================
// PER-SERVER SETTINGS (modules, whitelist, log channels)
// ============================================================
// nuke: true  = part of the Anti-Nuke system (also needs Anti-Nuke mode ON)
const MODULES = {
  roledelete:    { cmd: 'antiroledelete',    label: 'Anti Role Delete',    nuke: true  },
  rolecreate:    { cmd: 'antirolecreate',    label: 'Anti Role Create',    nuke: true  },
  roleupdate:    { cmd: 'antiroleupdate',    label: 'Anti Role Update',    nuke: true  },
  channeldelete: { cmd: 'antichanneldelete', label: 'Anti Channel Delete', nuke: true  },
  channelcreate: { cmd: 'antichannelcreate', label: 'Anti Channel Create', nuke: true  },
  channelupdate: { cmd: 'antichannelupdate', label: 'Anti Channel Update', nuke: true  },
  guildupdate:   { cmd: 'antiguildupdate',   label: 'Anti Guild Update',   nuke: true  },
  memberupdate:  { cmd: 'antimemberupdate',  label: 'Anti Member Update',  nuke: true  },
  ban:           { cmd: 'antiban',           label: 'Anti Ban',            nuke: true  },
  kick:          { cmd: 'antikick',          label: 'Anti Kick',           nuke: true  },
  webhook:       { cmd: 'antiwebhook',       label: 'Anti Webhook',        nuke: true  },
  bot:           { cmd: 'antibot',           label: 'Anti Bot',            nuke: true  },
  link:          { cmd: 'antilink',          label: 'Anti Link',           nuke: false },
  raid:          { cmd: 'antiraid',          label: 'Anti Raid',           nuke: false },
  spam:          { cmd: 'antispam',          label: 'Anti Spam',           nuke: false },
};

let store = {};
try { store = JSON.parse(fs.readFileSync(GCONF_FILE, 'utf8')); }
catch (err) {
  if (err.code !== 'ENOENT') {
    // Never silently fall back to defaults when the security settings are unreadable
    console.error(`[CONFIG] Cannot read ${GCONF_FILE}: ${err.message}\nFix or restore the file, then start the bot again.`);
    process.exit(1);
  }
}

console.log(`[CONFIG] ${GCONF_FILE} | ${Object.keys(store).length ? `loaded settings for ${Object.keys(store).length} server(s)` : 'NO SAVED SETTINGS (new install, or the data folder was wiped)'}`);

function saveStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(`${GCONF_FILE}.tmp`, JSON.stringify(store, null, 2));
    fs.renameSync(`${GCONF_FILE}.tmp`, GCONF_FILE);
  } catch (err) { console.error('[CONFIG] Could not save settings:', err.message); }
}

function cfg(guildId) {
  const g = (store[guildId] ??= {});
  g.nukeMode   ??= true;
  g.punishment ??= CONFIG.nuke.punishment;
  g.modules    ??= {};
  for (const key of Object.keys(MODULES)) g.modules[key] ??= true;
  g.whitelist  ??= [];
  g.logs       ??= {};
  for (const type of ['nuke', 'vc', 'msg']) g.logs[type] ??= null;
  g.premium    ??= false;          // ← important
  return g;
}
function getConfig(guildId, section) {
  const g = cfg(guildId);
  const base = CONFIG[section];
  if (g.premium && base.premium) {
    return { ...base, ...base.premium };
  }
  return base;
}

// A module works only if it is ON (and, for Anti-Nuke modules, Anti-Nuke mode is ON too)
function moduleOn(guildId, key) {
  const g = cfg(guildId);
  return Boolean(g.modules[key]) && (!MODULES[key].nuke || g.nukeMode);
}

const isWhitelistedId = (guildId, id) => cfg(guildId).whitelist.includes(id);

// ============================================================
// HELPERS
// ============================================================
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ON / OFF toggle emoji
const toggle = on => (on ? E.ON : E.OFF);

// Card = simple description of a message. It is turned into a Components V2
// container, which has no color strip on the side.
class Card {
  constructor(title, text) {
    this.title = title;
    this.text = text;
    this.image = null;
    this.thumb = null;
    this.stamp = false;
  }
  setImage(url) { this.image = url; return this; }
  setThumbnail(url) { this.thumb = url; return this; }
  setTimestamp() { this.stamp = true; return this; }
}

function toContainer(card) {
  const box = new ContainerBuilder();
  const lines = [];
  // The Logo emoji is always at the top of every card
  lines.push(`### ${E.Logo}${card.title ? ` ${card.title}` : ''}`);
  if (card.text) lines.push(card.text);
  if (card.stamp) lines.push(`-# <t:${Math.floor(Date.now() / 1000)}:f>`);
  // Components V2 allows 4000 characters of text per message
  const body = (lines.join('\n') || '\u200b').slice(0, 3900);

  if (card.thumb) {
    box.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(card.thumb)));
  } else {
    box.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  }
  if (card.image) {
    box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: card.image } }));
  }
  return box;
}

// Payload for send / reply. Mentions inside the card never ping.
function v2(card, { row, ephemeral = false, files } = {}) {
  const box = toContainer(card);
  if (row) box.addActionRowComponents(row);
  const payload = {
    components: [box],
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    allowedMentions: { parse: [] },
  };
  if (files) payload.files = files;
  return payload;
}

// Payload for editReply (the flags were already set when replying/deferring)
const edit = card => ({ components: [toContainer(card)] });

const DEFER_FLAGS = MessageFlags.Ephemeral | MessageFlags.IsComponentsV2;

function secEmbed(title, desc) {
  return new Card(title, desc).setTimestamp();
}

// type: 'general' (LOG_CHANNEL), 'nuke' (antinukelog, falls back to LOG_CHANNEL),
//       'vc' and 'msg' (only sent when a channel is set or auto-detected)

// Order: /set command -> .env -> a PRIVATE channel with the usual name.
// g.logs[type] === false means the owner turned it off.
const LOG_DEFAULTS = {
  nuke: { env: 'NUKE_LOG_CHANNEL_ID', name: 'antinuke-log' },
  vc:   { env: 'VC_LOG_CHANNEL_ID',   name: 'voice-log' },
  msg:  { env: 'MSG_LOG_CHANNEL_ID',  name: 'message-log' },
};
function logChannelId(guild, type) {
  const saved = cfg(guild.id).logs[type];
  if (saved === false) return null;
  if (saved) return saved;
  const d = LOG_DEFAULTS[type];
  const fromEnv = process.env[d.env];
  if (fromEnv && guild.channels.cache.has(fromEnv)) return fromEnv;
  const found = guild.channels.cache.find(c => c.type === ChannelType.GuildText && c.name === d.name
    && !c.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel));
  return found?.id ?? null;
}
async function sendLog(guild, card, type = 'general') {
  const channelId = type === 'vc' || type === 'msg'
    ? logChannelId(guild, type)
    : (type === 'nuke' ? logChannelId(guild, 'nuke') : null) || LOG_CHANNEL;
  if (!channelId) return;
  try {
    const ch = await guild.channels.fetch(channelId).catch(() => null);
    if (ch?.isTextBased()) await ch.send(v2(card));
    else console.warn(`[LOG:${type}] Cannot open channel ${channelId} (deleted, or the bot cannot view it)`);
  } catch (err) { console.error(`[LOG:${type}] Could not send:`, err.message); }
}

// Anyone who is trusted can never be punished by Anti-Nuke / Anti-Raid
function isTrusted(guild, id) {
  return id === guild.ownerId || id === OWNER_ID || id === client.user?.id
    || isWhitelistedId(guild.id, id);
}

// Used by Anti-Spam / Anti-Link (admins are skipped there too)
function isWhitelisted(member) {
  if (!member) return false;
  if (isTrusted(member.guild, member.id)) return true;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  return false;
}

// Only the server owner (or OWNER_ID) may change security settings.
// Administrators can NOT, so a hijacked admin cannot switch protections off.
const isOwner = i => i.user.id === i.guild.ownerId || i.user.id === OWNER_ID;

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
  if (!moduleOn(message.guild.id, 'spam')) return;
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
    for (const m of toDelete) await m.delete().catch(() => {});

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
      ].join('\n')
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
  if (state.data.manual) return;   // /raidmode on stays until /raidmode off
  state.timer = setTimeout(() => stopRaid(guild, 'No new mass joins. The server is safe.'), CONFIG.raid.duration);
}

async function startRaid(guild, reason, manual = false) {
  if (isRaid(guild.id)) {
    const current = raids.get(guild.id);
    if (manual) { current.data.manual = true; clearTimeout(current.timer); saveRaids(); }
    return;
  }
  const data = { oldLevel: null, pausedInvites: false, roles: [], channels: [], manual };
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
    `${E.ON} RAID MODE ON — SERVER LOCKDOWN`,
    [
      `${E.arrow} **Reason:** ${reason}`,
      `${data.oldLevel !== null ? E.Good : E.WRONG} **Verification level:** ${guild.verificationLevel === GuildVerificationLevel.VeryHigh || data.oldLevel !== null ? 'Highest' : 'Not changed'}`,
      `${data.pausedInvites ? E.Good : E.WRONG} **Invites:** ${data.pausedInvites ? 'Paused' : 'Not changed'}`,
      `${failed ? E.WRONG : E.Good} **Channels:** ${failed ? `${failed} could not be locked (check permissions)` : 'Locked'}`,
      `${E.angry} **New joins:** ${CONFIG.raid.action.toUpperCase()}`,
    ].join('\n')
  ), 'nuke');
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
    `${E.OFF} Raid Mode OFF`,
    `${E.arrow} ${reason}\n${E.Good} Lockdown lifted. Everything is back to normal.`
  ), 'nuke');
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
  await member.send(v2(secEmbed(
    `${E.warning} ${guild.name} — Security`,
    `${E.arrow} ${reason}\n${E.arrow} Please try again later. Sorry!`
  ))).catch(() => {});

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
    ].join('\n')
  ), 'nuke');
  return ok;
}

async function handleAntiRaid(member) {
  const { guild } = member;
  if (isTrusted(guild, member.id)) return false;

  // Manual raid mode (/raidmode on) always removes new joins
  if (isRaid(guild.id)) {
    armRaidTimer(guild, raids.get(guild.id));
    return removeRaider(member, 'The server is in raid mode.');
  }
  if (!moduleOn(guild.id, 'raid')) return false;

  const now = Date.now();
  const joins = (joinMap.get(guild.id) || []).filter(j => now - j.time < CONFIG.raid.joinWindow);
  joins.push({ member, time: now });
  joinMap.set(guild.id, joins);

  if (joins.length >= CONFIG.raid.joinThreshold) {
    joinMap.set(guild.id, []);
    await startRaid(guild, `${joins.length} joins within ${CONFIG.raid.joinWindow / 1000}s`);
    const results = await Promise.all(joins.filter(j => !j.removed).map(j => removeRaider(j.member, 'Part of a mass join.')));
    return results[results.length - 1];
  }

  const ageDays = (now - member.user.createdTimestamp) / 86400000;
  if (ageDays < CONFIG.raid.minAccountAgeDays) {
    joins[joins.length - 1].removed = true;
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

// audit action -> [module, label, score]. Reaching CONFIG.nuke.maxScore inside the time window = punishment.
const NUKE_RULES = {
  [AuditLogEvent.ChannelDelete]:          ['channeldelete', 'Channel Delete', 1.5],
  [AuditLogEvent.ChannelCreate]:          ['channelcreate', 'Channel Create', 1],
  [AuditLogEvent.ChannelUpdate]:          ['channelupdate', 'Channel Update', 0.5],
  [AuditLogEvent.ChannelOverwriteCreate]: ['channelupdate', 'Channel Permission Create', 0.5],
  [AuditLogEvent.ChannelOverwriteUpdate]: ['channelupdate', 'Channel Permission Update', 0.5],
  [AuditLogEvent.ChannelOverwriteDelete]: ['channelupdate', 'Channel Permission Delete', 0.5],
  [AuditLogEvent.RoleDelete]:             ['roledelete',    'Role Delete', 1.5],
  [AuditLogEvent.RoleCreate]:             ['rolecreate',    'Role Create', 1],
  [AuditLogEvent.RoleUpdate]:             ['roleupdate',    'Role Update', 0.5],
  [AuditLogEvent.MemberBanAdd]:           ['ban',           'Member Ban', 1],
  [AuditLogEvent.MemberKick]:             ['kick',          'Member Kick', 1],
  [AuditLogEvent.MemberPrune]:            ['kick',          'Member Prune', 3],
  [AuditLogEvent.WebhookCreate]:          ['webhook',       'Webhook Create', 1.5],
  [AuditLogEvent.WebhookUpdate]:          ['webhook',       'Webhook Update', 1],
  [AuditLogEvent.WebhookDelete]:          ['webhook',       'Webhook Delete', 1],
  [AuditLogEvent.EmojiDelete]:            ['guildupdate',   'Emoji Delete', 1],
  [AuditLogEvent.StickerDelete]:          ['guildupdate',   'Sticker Delete', 1],
  [AuditLogEvent.GuildUpdate]:            ['guildupdate',   'Server Settings Update', 1.5],
  [AuditLogEvent.BotAdd]:                 ['bot',           'Unauthorized Bot Add', 3],
};

// Instant-punishment checks (not score based)
const ESCALATION_MODULE = {
  [AuditLogEvent.RoleUpdate]:       'roleupdate',
  [AuditLogEvent.MemberRoleUpdate]: 'memberupdate',
};

async function checkEscalation(guild, entry) {
  const mod = ESCALATION_MODULE[entry.action];
  if (!mod || !moduleOn(guild.id, mod)) return null;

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

// Audit-log key -> discord.js option, used to undo edits
const CHANNEL_KEYS = {
  name: 'name', topic: 'topic', nsfw: 'nsfw', bitrate: 'bitrate',
  user_limit: 'userLimit', rate_limit_per_user: 'rateLimitPerUser',
};
const ROLE_KEYS = { name: 'name', color: 'color', hoist: 'hoist', mentionable: 'mentionable' };
const GUILD_KEYS = {
  name: 'name', verification_level: 'verificationLevel',
  explicit_content_filter: 'explicitContentFilter',
  default_message_notifications: 'defaultMessageNotifications',
};

function oldValues(entry, keyMap) {
  const patch = {};
  for (const c of entry.changes ?? []) {
    if (keyMap[c.key] && c.old !== undefined && c.old !== null) patch[keyMap[c.key]] = c.old;
  }
  return patch;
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
      case AuditLogEvent.ChannelUpdate: {
        const ch = guild.channels.cache.get(id);
        const patch = oldValues(entry, CHANNEL_KEYS);
        if (!ch || !Object.keys(patch).length) return false;
        await ch.edit({ ...patch, reason }); return true;
      }
      case AuditLogEvent.RoleUpdate: {
        const role = await guild.roles.fetch(id).catch(() => null);
        const patch = oldValues(entry, ROLE_KEYS);
        const perm = entry.changes?.find(c => c.key === 'permissions');
        if (perm?.old !== undefined) patch.permissions = BigInt(perm.old);
        if (!role || !Object.keys(patch).length) return false;
        await role.edit({ ...patch, reason }); return true;
      }
      case AuditLogEvent.GuildUpdate: {
        const patch = oldValues(entry, GUILD_KEYS);
        if (!Object.keys(patch).length) return false;
        await guild.edit({ ...patch, reason }); return true;
      }
      default: return false;
    }
  } catch { return false; }
}

async function punish(guild, userId, reason) {
  const mode = cfg(guild.id).punishment;
  if (mode === 'ban') {
    try {
      await guild.members.ban(userId, { reason });
      return `${E.Good} **Punishment:** BANNED`;
    } catch {}
  }
  if (mode === 'kick') {
    try {
      await guild.members.kick(userId, reason);
      return `${E.Good} **Punishment:** KICKED`;
    } catch {}
  }
  const ok = await stripPerms(guild, userId, reason);
  return ok
    ? `${E.warning} **Punishment:** Roles removed + 28-day timeout`
    : `${E.WRONG} **NOT PUNISHED** — move the bot role higher and check right away!`;
}

async function handleAuditEntry(entry, guild) {
  const userId = entry.executorId;
  if (!userId || isTrusted(guild, userId)) return;
  if (!cfg(guild.id).nukeMode) return;

  let mod, label, score;
  const escalation = await checkEscalation(guild, entry);
  if (escalation) {
    mod = ESCALATION_MODULE[entry.action];
    label = escalation;
    score = CONFIG.nuke.maxScore;          // instant punishment
  } else {
    const rule = NUKE_RULES[entry.action];
    if (!rule) return;
    [mod, label, score] = rule;
  }
  if (!moduleOn(guild.id, mod)) return;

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

  const card = secEmbed(
    `${E.warning} NUKE ATTEMPT BLOCKED`,
    [
      `${E.angry} **Suspect:** <@${userId}> (\`${userId}\`)`,
      `${E.arrow} **Actions:** ${list.map(a => a.label).join(', ').slice(0, 1000)}`,
      result,
      `${E.Good} **Restored:** ${reverted} of ${list.length} actions`,
      `${E.warning} Review the server right away!`,
    ].join('\n')
  );
  await sendLog(guild, card, 'nuke');
  const owner = await guild.fetchOwner().catch(() => null);
  await owner?.send(v2(card)).catch(() => {});
}

function snapshot(map, id, value) {
  map.set(id, value);
  setTimeout(() => map.delete(id), 10 * 60 * 1000);
}

// ============================================================
// ANTI-LINK
// ============================================================
const URL_REGEX = /https?:\/\/[^\s<>|()\[\]`*~"]+|(?:discord\.gg|discord(?:app)?\.com\/invite)\/[^\s<>|()\[\]`*~"]+|www\.[^\s<>|()\[\]`*~"]+/gi;
const INVITE_REGEX = /discord\.gg\/|discord(?:app)?\.com\/+invite\//i;

async function handleAntiLink(message) {
  if (!message.guild || message.author.bot) return;
  if (!moduleOn(message.guild.id, 'link')) return;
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
    ].join('\n')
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
  const card = new Card(
    `${E.Good} Verification`,
    `${E.arrow} Click the button below to get the ${role} role.\n` +
    `${E.warning} Press **Verify Now** to start.`
  );

  const files = [];
  if (image) {
    const name = `panel.${image.contentType.split('/')[1].split(/[+;]/)[0]}`;
    files.push({ attachment: image.url, name });
    card.setImage(`attachment://${name}`);
  } else if (IMAGE_URL) {
    card.setImage(IMAGE_URL);
  } else if (fs.existsSync(LOGO)) {
    files.push({ attachment: LOGO, name: 'logo.png' });
    card.setImage('attachment://logo.png');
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

  await channel.send(v2(card, { row, files }));
}

async function handleVerifyButton(interaction) {
  if (interaction.customId === 'sec_verify') {
    const blocker = verifyBlocker(interaction.guild.id);
    if (blocker) {
      return interaction.reply(v2(
        secEmbed(`${E.warning} Not Available`, `${E.arrow} ${blocker}`),
        { ephemeral: true }
      ));
    }

    if (interaction.member.roles.cache.has(VERIFY_ROLE)) {
      return interaction.reply(v2(
        secEmbed(`${E.Good} Already Verified`, `${E.arrow} You're all set!`),
        { ephemeral: true }
      ));
    }

    if (!PUBLIC_URL) {
      return interaction.reply(v2(
        secEmbed(`${E.WRONG} No Website Yet`, `${E.arrow} Domain not set up. Tell an admin.`),
        { ephemeral: true }
      ));
    }

    const verifyUrl = `${PUBLIC_URL}/verify?token=${makeToken(interaction.guild.id, interaction.user.id)}`;

    const linkBtn = new ButtonBuilder()
      .setLabel('✔ Verify Now')
      .setStyle(ButtonStyle.Link)
      .setURL(verifyUrl);

    return interaction.reply(v2(
      new Card(null, `${E.arrow} Click the button to open the verification page. This link is only for you.`),
      { row: new ActionRowBuilder().addComponents(linkBtn), ephemeral: true }
    ));
  }

  if (interaction.customId === 'sec_rules') {
    return interaction.reply(v2(
      secEmbed(
        `${E.warning} Server Rules`,
        [
          `${E.arrow} 1. Be respectful to everyone.`,
          `${E.arrow} 2. No spamming or message flooding.`,
          `${E.arrow} 3. No unsolicited links or ads.`,
          `${E.arrow} 4. Follow the Discord Terms of Service.`,
          `${E.arrow} 5. Cooperate with the staff.`,
        ].join('\n')
      ),
      { ephemeral: true }
    ));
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
    logLines.join('\n')
  ).setThumbnail(member.user.displayAvatarURL()));

  return { ok: true, message: 'You are verified! You can go back to Discord. 🎉' };
}

// ============================================================
// WEBSITE
// ============================================================
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(title, body) {
  const banner = WEB_BANNER || (fs.existsSync(GIF) ? '/banner.gif' : '');
  const image  = banner || IMAGE_URL || (fs.existsSync(LOGO) ? '/logo.png' : '');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${esc(title)}</title>
${TS_SITE ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
<style>
  @import url('https://fonts.googleapis.com/css2?family=Orbitron:wght@700;900&family=Rajdhani:wght@500;600;700&display=swap');
  @property --spin { syntax: '<angle>'; initial-value: 0deg; inherits: false; }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root { --red: #ff1f3d; --red-dim: #8f0618; --text: #f4f4f5; --muted: #9a9aa5; }
  body {
    min-height: 100vh; min-height: 100dvh;
    display: flex; padding: 28px 16px; overflow-x: hidden;
    font-family: 'Rajdhani', system-ui, sans-serif; font-weight: 500;
    color: var(--text); background: #000;
  }
  /* moving red grid + glow */
  body::before {
    content: ''; position: fixed; inset: -44px; z-index: -2;
    background-image:
      linear-gradient(rgba(255,31,61,.13) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,31,61,.13) 1px, transparent 1px);
    background-size: 44px 44px;
    -webkit-mask-image: radial-gradient(circle at 50% 40%, #000 0%, transparent 70%);
            mask-image: radial-gradient(circle at 50% 40%, #000 0%, transparent 70%);
    animation: grid 4s linear infinite;
  }
  body::after {
    content: ''; position: fixed; inset: 0; z-index: -1;
    background: radial-gradient(ellipse 60% 40% at 50% 0%, rgba(255,31,61,.28), transparent 70%),
                radial-gradient(ellipse 50% 30% at 50% 100%, rgba(255,31,61,.14), transparent 70%);
  }
  /* card with rotating neon border */
  main {
    width: 100%; max-width: 440px; margin: auto; position: relative;
    padding: 2px; border-radius: 22px;
    background: conic-gradient(from var(--spin), #26070c 0 55%, var(--red) 72%, #fff 75%, var(--red) 78%, #26070c 95%);
    box-shadow: 0 0 45px rgba(255,31,61,.25), 0 30px 80px #000;
    animation: spin 4s linear infinite, rise .6s ease both;
  }
  .panel {
    border-radius: 20px; overflow: hidden; text-align: center;
    background: linear-gradient(180deg, #0c0c0f, #050506 60%);
  }
  .banner-wrap { position: relative; overflow: hidden; }
  img.banner { width: 100%; display: block; max-height: 200px; object-fit: cover; }
  .banner-fade { position: absolute; inset: 0;
    background: repeating-linear-gradient(0deg, rgba(0,0,0,.22) 0 1px, transparent 1px 4px),
                linear-gradient(transparent 45%, #0a0a0d); }
  img.logo {
    width: 112px; height: 112px; border-radius: 50%; object-fit: cover;
    display: block; margin: 28px auto 0;
    border: 2px solid var(--red); box-shadow: 0 0 28px rgba(255,31,61,.55);
  }
  section { padding: 24px 26px 28px; }
  .badge {
    display: inline-flex; align-items: center; gap: 8px; margin-bottom: 18px;
    padding: 6px 14px; border-radius: 6px;
    font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
    color: #ff6b7e; background: rgba(255,31,61,.08); border: 1px solid rgba(255,31,61,.4);
  }
  .badge::before { content: ''; width: 7px; height: 7px; border-radius: 50%;
    background: var(--red); box-shadow: 0 0 10px var(--red); animation: blink 1.4s infinite; }
  img.avatar {
    width: 92px; height: 92px; border-radius: 50%; display: block; margin: 0 auto 16px;
    padding: 4px; border: 2px solid var(--red);
    animation: glow 2.2s ease-in-out infinite;
  }
  h1 {
    font-family: 'Orbitron', 'Rajdhani', sans-serif; font-weight: 900;
    font-size: 22px; line-height: 1.35; letter-spacing: .03em; text-transform: uppercase;
    margin-bottom: 10px; overflow-wrap: anywhere;
    text-shadow: 0 0 18px rgba(255,31,61,.75);
  }
  p { color: var(--muted); font-size: 16px; line-height: 1.55; margin-bottom: 20px; }
  p b { color: #ff4d63; }
  .divider { height: 1px; margin-bottom: 20px;
    background: linear-gradient(90deg, transparent, var(--red), transparent); }
  .check-label {
    display: flex; align-items: flex-start; gap: 12px; text-align: left; cursor: pointer;
    margin-bottom: 18px; padding: 13px 14px; border-radius: 10px;
    font-size: 15px; line-height: 1.4; color: #c9c9d1;
    background: #0e0e12; border: 1px solid #24242b; transition: border-color .2s, box-shadow .2s;
  }
  .check-label:hover, .check-label:focus-within { border-color: var(--red); box-shadow: 0 0 16px rgba(255,31,61,.2); }
  .check-label input {
    appearance: none; -webkit-appearance: none; cursor: pointer;
    width: 20px; height: 20px; min-width: 20px; margin-top: 1px; position: relative;
    border: 2px solid #4a4a55; border-radius: 5px; transition: .2s;
  }
  .check-label input:checked { background: var(--red); border-color: var(--red); box-shadow: 0 0 12px var(--red); }
  .check-label input:checked::after {
    content: ''; position: absolute; left: 5px; top: 1px; width: 6px; height: 11px;
    border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg);
  }
  .cf-turnstile { display: flex; justify-content: center; margin-bottom: 18px; }
  button {
    width: 100%; padding: 15px; position: relative; overflow: hidden; cursor: pointer;
    font-family: 'Orbitron', 'Rajdhani', sans-serif; font-size: 14px; font-weight: 700;
    letter-spacing: .16em; text-transform: uppercase; color: #fff;
    border: 1px solid #ff5a6e; border-radius: 10px;
    background: linear-gradient(135deg, var(--red), var(--red-dim));
    box-shadow: 0 0 24px rgba(255,31,61,.45); transition: box-shadow .2s, transform .12s;
  }
  button::after {
    content: ''; position: absolute; top: 0; bottom: 0; width: 40%; left: -60%;
    background: linear-gradient(90deg, transparent, rgba(255,255,255,.35), transparent);
    transform: skewX(-20deg); animation: shine 2.8s ease-in-out infinite;
  }
  button:hover { box-shadow: 0 0 40px rgba(255,31,61,.8); transform: translateY(-2px); }
  button:active { transform: scale(.98); }
  button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
  p.note { margin: 16px 0 0; font-size: 13px; color: #6b6b76; letter-spacing: .04em; }
  section > p:last-child { margin-bottom: 0; }
  @keyframes spin  { to { --spin: 360deg; } }
  @keyframes grid  { to { transform: translateY(44px); } }
  @keyframes rise  { from { opacity: 0; transform: translateY(26px) scale(.97); } }
  @keyframes blink { 50% { opacity: .25; } }
  @keyframes glow  { 0%, 100% { box-shadow: 0 0 12px rgba(255,31,61,.45); }
                     50%      { box-shadow: 0 0 32px rgba(255,31,61,.95); } }
  @keyframes shine { 55%, 100% { left: 130%; } }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; } }
</style></head><body><main><div class="panel">
${banner
  ? `<div class="banner-wrap"><img class="banner" src="${esc(banner)}" alt=""><div class="banner-fade"></div></div>`
  : image
    ? `<img class="logo" src="${esc(image)}" alt="">`
    : ''}
<section>${body}</section></div></main></body></html>`;
}

function send(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
}

const msgPage = (title, text) => page(title, `
  <div class="badge">⛉ KuyaGuard Made By @ HTRB3511</div>
  <h1>${esc(title)}</h1>
  <p>${esc(text)}</p>
`);
const expiredR = res => send(res, 400, msgPage('❌ Invalid or Expired Link', 'Go back to Discord and click Verify Now again.'));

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
    return send(res, 500, msgPage('❌ Error', 'Could not reach Discord. Try again.'));
  }

  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    console.error('[OAUTH] No access_token in response:', JSON.stringify(tokenData));
    return send(res, 400, msgPage('❌ OAuth Error', 'Discord did not return a token. Try again from Discord.'));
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
    return send(res, 403, msgPage('❌ Not Verified', 'Please log in with the same Discord account you used to click Verify Now.'));
  }

  const result = await grantVerify(stateData, discordUser);
  return send(res, result.ok ? 200 : 403, msgPage(
    result.ok ? '✔ Verified!' : '❌ Not Verified',
    result.message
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
    return send(res, 200, msgPage('🛡️ HTRB 24/7 Security', 'The verification site is online.'));
  }

  if (url.pathname === '/oauth/callback') {
    return handleOAuthCallback(url, res);
  }

  if (url.pathname !== '/verify') {
    return send(res, 404, msgPage('404', 'This page does not exist.'));
  }

  if (req.method === 'GET') {
    const token = url.searchParams.get('token');
    const data  = readToken(token);
    if (!data) return expiredR(res);

    const guild  = client.guilds.cache.get(data.guildId);
    const member = await guild?.members.fetch(data.userId).catch(() => null);
    if (!member) return expiredR(res);

    return send(res, 200, page('Verification', `
  <div class="badge">⛉ KuyaGuard Made By @ HTRB3511</div>
  <img class="avatar" src="${esc(member.user.displayAvatarURL({ extension: 'png', size: 128 }))}" alt="">
  <h1>Hey, ${esc(member.user.username)}!</h1>
  <p>Complete verification to access <b>${esc(guild.name)}</b>.<br>It only takes a second!</p>
  <div class="divider"></div>
  <form method="post" action="/verify">
    <input type="hidden" name="token" value="${esc(token)}">
    <label class="check-label">
      <input type="checkbox" name="agree" required>
      <span>I have read and agree to the server rules and Discord's Terms of Service.</span>
    </label>
    ${TS_SITE ? `<div class="cf-turnstile" data-sitekey="${esc(TS_SITE)}" data-theme="dark"></div>` : ''}
    <button type="submit">✔ Verify Me</button>
  </form>
  ${OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET ? '<p class="note">Verifying records your Discord username, ID, email, language and 2FA status in the server staff log.</p>' : ''}
  <p class="note">This link is for you only — do not share it.</p>
`));
  }

  if (req.method === 'POST') {
    const form = await readBody(req);
    const data = readToken(form.get('token'));
    if (!data) return expiredR(res);
    if (!form.get('agree') || !(await passedCaptcha(form.get('cf-turnstile-response')))) {
      return send(res, 400, msgPage('❌ Not Finished', 'Please check the box and complete the CAPTCHA first.'));
    }
    if (OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET) {
      const blocker = verifyBlocker(data.guildId);
      if (blocker) return send(res, 403, msgPage('❌ Not Verified', blocker));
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
      result.ok ? '✔ Success!' : '❌ Not Verified',
      result.message
    ));
  }

  send(res, 405, msgPage('405', 'Method not allowed.'));
}

const web = http.createServer((req, res) =>
  handleWeb(req, res).catch(err => {
    console.error('[WEB ERROR]', err.message);
    if (!res.headersSent) send(res, 500, msgPage('❌ Something Went Wrong', 'Please try again later.'));
  })
);
web.listen(PORT, () => console.log(`[WEB] Port ${PORT} | ${PUBLIC_URL || 'NO DOMAIN YET'}`));

// ============================================================
// SLASH COMMANDS
// ============================================================
const commands = new Map();

// perm      = Discord permission needed (also checked again when the command runs)
// ownerOnly = only the server owner / OWNER_ID, even if someone has Administrator
function addCmd(name, desc, run, build, perm, ownerOnly = false) {
  const data = new SlashCommandBuilder()
    .setName(name)
    .setDescription(desc)
    .setContexts(InteractionContextType.Guild);
  if (build) build(data);
  if (perm)  data.setDefaultMemberPermissions(perm);
  commands.set(name, { data, run, perm, ownerOnly });
}

const replyCard = (i, card) => i.reply(v2(card, { ephemeral: true }));

// Every settings change is written to the Anti-Nuke log
const logConfig = (i, text) => sendLog(i.guild, secEmbed(
  `${E.warning} Security Settings Changed`,
  `${E.arrow} **By:** ${i.user} (\`${i.user.id}\`)\n${E.arrow} ${text}`
), 'nuke');

const stateOption = o => o.setName('state').setDescription('Turn on or off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' });

/* ----- Verification / raid / status ----- */
addCmd('setup-verify', 'Send the verification panel here', async i => {
  const image = i.options.getAttachment('image');
  const reply = (title, desc) => i.editReply(edit(secEmbed(title, desc)));
  await i.deferReply({ flags: DEFER_FLAGS });

  if (image && !/^image\/(png|jpe?g|gif|webp)/.test(image.contentType || '')) {
    return reply(`${E.WRONG} Invalid File`, `${E.arrow} Only PNG, JPG, GIF or WEBP is allowed.`);
  }
  await sendVerifyPanel(i.channel, image);
  await reply(`${E.Good} Done`, `${E.arrow} Verify panel sent!`);
}, c => c.addAttachmentOption(o => o.setName('image').setDescription('Optional image or GIF for the panel')),
PermissionFlagsBits.Administrator);

addCmd('raidmode', 'Toggle raid mode manually', async i => {
  const on = i.options.getString('action', true) === 'on';
  await i.deferReply({ flags: DEFER_FLAGS });
  if (on) await startRaid(i.guild, `Manually enabled by ${i.user}`, true);
  else    await stopRaid(i.guild, `Turned off by ${i.user}.`);
  await i.editReply(edit(secEmbed(
    `${toggle(on)} Raid Mode ${on ? 'ON' : 'OFF'}`,
    `${E.arrow} Raid mode is now ${toggle(on)} **${on ? 'ON' : 'OFF'}**.`
  )));
}, c => c.addStringOption(o => o.setName('action').setDescription('on or off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
PermissionFlagsBits.Administrator);

addCmd('security-status', 'View the security status', async i => {
  const g = cfg(i.guildId);
  const oauthConfigured = !!(OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET);
  const me = i.guild.members.me;
  const logOf = type => {
    const id = logChannelId(i.guild, type);
    return id ? `${E.ON} <#${id}>${g.logs[type] ? '' : ' *(auto)*'}` : `${E.OFF} *not set*`;
  };
  const lines = Object.entries(MODULES).map(([key, m]) =>
    `${toggle(g.modules[key])} ${m.label}`);

  const card = secEmbed(`${E.Good} Security Status`, [
    `${toggle(isRaid(i.guild.id))} **Raid Mode:** ${isRaid(i.guild.id) ? 'LOCKDOWN' : 'OFF'}`,
    `${toggle(g.nukeMode)} **Anti-Nuke Mode:** ${g.nukeMode ? 'ON' : 'OFF'} (punishment: **${g.punishment}**)`,
    `${me?.permissions.has(PermissionFlagsBits.Administrator) ? E.Good : E.warning} **Bot permissions:** ${me?.permissions.has(PermissionFlagsBits.Administrator) ? 'OK' : 'Missing Administrator'}`,
    `${me?.permissions.has(PermissionFlagsBits.ViewAuditLog) ? E.Good : E.WRONG} **Audit log access:** ${me?.permissions.has(PermissionFlagsBits.ViewAuditLog) ? 'OK' : 'Missing View Audit Log'}`,
    `${VERIFY_ROLE ? E.Good : E.WRONG} **Auto-Verify:** ${VERIFY_ROLE ? 'Configured' : 'Not configured'}`,
    `${oauthConfigured ? E.Good : E.WRONG} **OAuth2 Logging:** ${oauthConfigured ? 'Enabled' : 'Not configured'}`,
    `${E.arrow} **Whitelisted:** ${g.whitelist.length} user(s)`,
    `${E.arrow} **Anti-Nuke log:** ${logOf('nuke')}`,
    `${E.arrow} **Voice log:** ${logOf('vc')}`,
    `${E.arrow} **Message log:** ${logOf('msg')}`,
    `${E.weed} **Monitored:** ${spamMap.size} users`,
    '',
    lines.join('\n'),
  ].join('\n'));
  await replyCard(i, card);
}, null, PermissionFlagsBits.ManageGuild);

addCmd('unmute', 'Remove a user\'s timeout', async i => {
  const user   = i.options.getUser('user', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) return i.reply({ content: `${E.WRONG} User not found.`, flags: MessageFlags.Ephemeral });
  await member.timeout(null, `Manual unmute by ${i.user.tag}`);
  await replyCard(i, secEmbed(`${E.Good} Unmuted`, `${E.arrow} ${user} has been unmuted and can chat again.`));
}, c => c.addUserOption(o => o.setName('user').setDescription('User to unmute').setRequired(true)),
PermissionFlagsBits.ModerateMembers);

/* ----- One on/off command per protection (owner only) ----- */
for (const [key, m] of Object.entries(MODULES)) {
  addCmd(m.cmd, `Turn ${m.label} on or off (owner only)`, async i => {
    const on = i.options.getString('state', true) === 'on';
    const g = cfg(i.guildId);
    g.modules[key] = on;
    saveStore();
    await logConfig(i, `**${m.label}** turned ${toggle(on)} **${on ? 'ON' : 'OFF'}**`);
    const note = m.nuke && !g.nukeMode
      ? `\n${E.warning} Anti-Nuke mode is OFF, so this will not work until you run \`/antinukemode on\`.` : '';
    await replyCard(i, secEmbed(
      `${toggle(on)} ${m.label}`,
      `${E.arrow} **${m.label}** is now ${toggle(on)} **${on ? 'ON' : 'OFF'}**.${note}`
    ));
  }, c => c.addStringOption(stateOption), PermissionFlagsBits.Administrator, true);
}

/* ----- Master switch ----- */
addCmd('antinukemode', 'Turn the whole Anti-Nuke system on or off (owner only)', async i => {
  const on = i.options.getString('state', true) === 'on';
  const punishment = i.options.getString('punishment');
  const g = cfg(i.guildId);
  g.nukeMode = on;
  if (punishment) g.punishment = punishment;
  saveStore();
  await logConfig(i, `**Anti-Nuke mode** turned ${toggle(on)} **${on ? 'ON' : 'OFF'}**${punishment ? `, punishment set to **${punishment}**` : ''}`);
  await replyCard(i, secEmbed(
    `${toggle(on)} Anti-Nuke Mode`,
    [
      `${E.arrow} Anti-Nuke is now ${toggle(on)} **${on ? 'ON' : 'OFF'}**.`,
      `${E.arrow} **Punishment:** ${g.punishment}`,
      on ? '' : `${E.warning} Your server is NOT protected from nukes while this is OFF.`,
    ].filter(Boolean).join('\n')
  ));
}, c => c.addStringOption(stateOption)
  .addStringOption(o => o.setName('punishment').setDescription('What happens to someone who tries to nuke')
    .addChoices(
      { name: 'Ban', value: 'ban' },
      { name: 'Kick', value: 'kick' },
      { name: 'Remove roles + 28-day timeout', value: 'strip' }
    )),
PermissionFlagsBits.Administrator, true);

/* ----- Whitelist (owner only) ----- */
addCmd('whitelist', 'Manage the users and bots the security system trusts (owner only)', async i => {
  const g = cfg(i.guildId);
  const sub = i.options.getSubcommand();

  if (sub === 'list') {
    const list = g.whitelist.length
      ? g.whitelist.map(id => `${E.arrow} <@${id}> (\`${id}\`)`).join('\n')
      : `${E.arrow} Nobody is whitelisted. Only the server owner is trusted.`;
    return replyCard(i, secEmbed(`${E.Good} Whitelist (${g.whitelist.length}/${MAX_WHITELIST})`, list));
  }

  const user = i.options.getUser('user', true);

  if (sub === 'add') {
    if (user.id === i.guild.ownerId || user.id === client.user.id) {
      return replyCard(i, secEmbed(`${E.warning} Not Needed`, `${E.arrow} The server owner and this bot are always trusted.`));
    }
    if (g.whitelist.includes(user.id)) {
      return replyCard(i, secEmbed(`${E.warning} Already Whitelisted`, `${E.arrow} ${user} is already on the list.`));
    }
    if (g.whitelist.length >= MAX_WHITELIST) {
      return replyCard(i, secEmbed(`${E.WRONG} List Full`, `${E.arrow} Maximum of ${MAX_WHITELIST} users. Remove someone first.`));
    }
    g.whitelist.push(user.id);
    saveStore();
    await logConfig(i, `**Whitelist:** added ${user} (\`${user.id}\`)${user.bot ? ' — this is a BOT' : ''}`);
    return replyCard(i, secEmbed(`${E.Good} Whitelisted`,
      `${E.arrow} ${user} is now trusted. Anti-Nuke, Anti-Raid, Anti-Spam and Anti-Link will not touch them.\n` +
      `${E.warning} Only whitelist people you trust completely.`));
  }

  if (!g.whitelist.includes(user.id)) {
    return replyCard(i, secEmbed(`${E.warning} Not Found`, `${E.arrow} ${user} is not on the whitelist.`));
  }
  g.whitelist = g.whitelist.filter(id => id !== user.id);
  saveStore();
  await logConfig(i, `**Whitelist:** removed ${user} (\`${user.id}\`)`);
  return replyCard(i, secEmbed(`${E.Good} Removed`, `${E.arrow} ${user} is no longer trusted.`));
}, c => c
  .addSubcommand(s => s.setName('add').setDescription('Trust a user or bot')
    .addUserOption(o => o.setName('user').setDescription('User or bot to trust').setRequired(true)))
  .addSubcommand(s => s.setName('remove').setDescription('Stop trusting a user or bot')
    .addUserOption(o => o.setName('user').setDescription('User or bot to remove').setRequired(true)))
  .addSubcommand(s => s.setName('list').setDescription('Show the whitelist')),
PermissionFlagsBits.Administrator, true);

/* ----- Log channels (owner only) ----- */
function addLogCmd(name, type, label) {
  addCmd(name, `Set the ${label} channel — leave empty to turn it off (owner only)`, async i => {
    const g = cfg(i.guildId);
    const ch = i.options.getChannel('channel');

    if (!ch) {
      g.logs[type] = false;
      saveStore();
      await logConfig(i, `${E.OFF} **${label}** channel cleared`);
      return replyCard(i, secEmbed(`${E.OFF} ${label}`, `${E.arrow} Logging is now ${E.OFF} **OFF**.`));
    }

    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    if (!ch.permissionsFor(i.guild.members.me)?.has(needed)) {
      return replyCard(i, secEmbed(`${E.WRONG} Missing Permissions`,
        `${E.arrow} The bot needs **View Channel** and **Send Messages** in ${ch}.`));
    }

    g.logs[type] = ch.id;
    saveStore();
    await logConfig(i, `${E.ON} **${label}** set to ${ch}`);

    const isPublic = ch.permissionsFor(i.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel);
    await ch.send(v2(secEmbed(`${E.ON} ${label} Enabled`, `${E.arrow} Logs will appear here.`))).catch(() => {});
    await replyCard(i, secEmbed(`${E.ON} ${label}`, [
      `${E.arrow} Set to ${ch}.`,
      isPublic ? `${E.warning} **Everyone can see this channel.** Make it private, because logs can contain sensitive info.` : '',
    ].filter(Boolean).join('\n')));
  }, c => c.addChannelOption(o => o.setName('channel').setDescription('Log channel (leave empty to turn off)')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  PermissionFlagsBits.Administrator, true);
}
addLogCmd('antinukelog', 'nuke', 'Anti-Nuke log');
addLogCmd('setvclog',    'vc',   'Voice log');
addLogCmd('setmsglog',   'msg',  'Message log');

// ============================================================
// VOICE + MESSAGE LOGS
// ============================================================
const quote = (text, max = 900) => {
  let t = String(text ?? '').trim();
  if (!t) return '> *(no text)*';
  if (t.length > max) t = `${t.slice(0, max)}…`;
  return t.split('\n').map(line => `> ${line}`).join('\n');
};

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  try {
    const guild = newState.guild;
    console.log(`[VC] Voice update in ${guild.name} | voice log channel: ${logChannelId(guild, 'vc') || 'NOT SET (run /setvclog)'}`);
    if (!logChannelId(guild, 'vc')) return;
    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;

    const who = `${E.arrow} **User:** ${member} (\`${member.id}\`)`;
    let title, lines;
    if (!oldState.channelId && newState.channelId) {
      title = `${E.Good} Voice Join`;
      lines = [who, `${E.arrow} **Channel:** <#${newState.channelId}>`];
    } else if (oldState.channelId && !newState.channelId) {
      title = `${E.angry} Voice Leave`;
      lines = [who, `${E.arrow} **Channel:** <#${oldState.channelId}>`];
    } else if (oldState.channelId !== newState.channelId) {
      title = `${E.warning} Voice Move`;
      lines = [who, `${E.arrow} **From:** <#${oldState.channelId}>`, `${E.arrow} **To:** <#${newState.channelId}>`];
    } else if (oldState.serverMute !== newState.serverMute || oldState.serverDeaf !== newState.serverDeaf) {
      title = `${E.warning} Voice Server ${newState.serverMute || newState.serverDeaf ? 'Mute / Deafen' : 'Unmute / Undeafen'}`;
      lines = [who, `${E.arrow} **Channel:** <#${newState.channelId}>`,
        `${E.arrow} **Server muted:** ${newState.serverMute ? 'Yes' : 'No'} • **Server deafened:** ${newState.serverDeaf ? 'Yes' : 'No'}`];
    } else {
      return;
    }
    await sendLog(guild, secEmbed(title, lines.join('\n')).setThumbnail(member.user.displayAvatarURL()), 'vc');
  } catch (err) { console.error('[VC] Error:', err.message); }
});

client.on(Events.MessageDelete, async message => {
  try {
    if (!message.guild) return;
    const logId = logChannelId(message.guild, 'msg');
    if (!logId || message.channelId === logId) return;
    if (message.author?.bot) return;

    const files = message.attachments?.size
      ? [...message.attachments.values()].slice(0, 5).map(a => a.name).join(', ') : null;
    const lines = [
      `${E.arrow} **Author:** ${message.author ? `${message.author} (\`${message.author.id}\`)` : '*unknown (message was not cached)*'}`,
      `${E.arrow} **Channel:** <#${message.channelId}>`,
      `${E.arrow} **Content:**\n${quote(message.content)}`,
    ];
    if (files) lines.push(`${E.arrow} **Attachments:** ${files}`);
    await sendLog(message.guild, secEmbed(`${E.WRONG} Message Deleted`, lines.join('\n')), 'msg');
  } catch {}
});

client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  try {
    if (!newMessage.guild) return;
    const logId = logChannelId(newMessage.guild, 'msg');
    if (!logId || newMessage.channelId === logId) return;
    if (newMessage.partial) await newMessage.fetch().catch(() => null);
    if (newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return; // embed / link preview updates

    await sendLog(newMessage.guild, secEmbed(`${E.warning} Message Edited`, [
      `${E.arrow} **Author:** ${newMessage.author ? `${newMessage.author} (\`${newMessage.author.id}\`)` : '*unknown*'}`,
      `${E.arrow} **Channel:** <#${newMessage.channelId}> • [Jump](${newMessage.url})`,
      `${E.arrow} **Before:**\n${oldMessage.content == null ? '> *(not cached)*' : quote(oldMessage.content, 700)}`,
      `${E.arrow} **After:**\n${quote(newMessage.content, 700)}`,
    ].join('\n')), 'msg');
  } catch {}
});

client.on(Events.MessageBulkDelete, async (messages, channel) => {
  try {
    if (!channel.guild) return;
    const logId = logChannelId(channel.guild, 'msg');
    if (!logId || channel.id === logId) return;
    await sendLog(channel.guild, secEmbed(`${E.WRONG} Bulk Delete`, [
      `${E.arrow} **Channel:** ${channel}`,
      `${E.arrow} **Messages deleted:** ${messages.size}`,
    ].join('\n')), 'msg');
  } catch {}
});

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
  for (const guild of c.guilds.cache.values()) {
    const me = guild.members.me;
    if (!me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
      console.warn(`[SECURITY] ${guild.name}: bot is missing View Audit Log. Anti-Nuke cannot work!`);
    }
    if (!me?.permissions.has(PermissionFlagsBits.Administrator)) {
      console.warn(`[SECURITY] ${guild.name}: bot does not have Administrator. Some protections may fail.`);
    }
  }
});

client.on(Events.MessageCreate, async message => {
  if (message.author.bot || !message.guild) return;
  await handleAntiLink(message);
  await handleAntiSpam(message);
});

// Edited messages are checked too, so a link cannot be added after sending
client.on(Events.MessageUpdate, async (oldMsg, msg) => {
  try {
    if (msg.partial) await msg.fetch();
    if (!msg.guild || msg.author.bot || oldMsg.content === msg.content) return;
    if (!msg.member) await msg.guild.members.fetch(msg.author.id);
    await handleAntiLink(msg);
  } catch (err) { console.error('[ANTILINK]', err.message); }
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
    ].join('\n')
  ).setThumbnail(member.user.displayAvatarURL()));
});

client.on(Events.GuildMemberRemove, async member => {
  await sendLog(member.guild, secEmbed(
    `${E.angry} Member Left`,
    [
      `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
      `${E.arrow} **Joined:** ${member.joinedAt ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'Unknown'}`,
    ].join('\n')
  ).setThumbnail(member.user.displayAvatarURL()));
});

client.on(Events.GuildAuditLogEntryCreate, (entry, guild) =>
  handleAuditEntry(entry, guild).catch(err => console.error('[ANTI-NUKE ERROR]', err.message)));

client.on(Events.ChannelDelete, ch => {
  if (!ch.guild) return;
  const childIds = ch.guild.channels.cache.filter(c => c.parentId === ch.id).map(c => c.id);
  snapshot(deletedChannels, ch.id, Object.assign(ch, { childIds }));
});
client.on(Events.GuildRoleDelete, role => {
  snapshot(deletedRoles, role.id, role);
});

client.on(Events.InteractionCreate, async interaction => {
  try {
    if (interaction.isChatInputCommand()) {
      const command = commands.get(interaction.commandName);
      if (!command) return;

      // Checked again here because server admins can change who sees a command in Discord settings
      if (command.perm && !interaction.memberPermissions?.has(command.perm)) {
        return replyCard(interaction, secEmbed(`${E.WRONG} No Permission`, `${E.arrow} You cannot use this command.`));
      }
      if (command.ownerOnly && !isOwner(interaction)) {
        await sendLog(interaction.guild, secEmbed(
          `${E.warning} Blocked Settings Attempt`,
          `${E.arrow} **User:** ${interaction.user} (\`${interaction.user.id}\`)\n${E.arrow} **Command:** \`/${interaction.commandName}\``
        ), 'nuke');
        return replyCard(interaction, secEmbed(
          `${E.WRONG} Owner Only`,
          `${E.arrow} Only the **server owner** can change security settings.`
        ));
      }
      await command.run(interaction);
    } else if (interaction.isButton()) {
      await handleVerifyButton(interaction);
    }
  } catch (err) {
    console.error('[INTERACTION ERROR]', err);
    const msg = {
      content: `${E.WRONG} Something went wrong. Please try again.`,
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(msg).catch(() => {});
    } else {
      await interaction.reply(msg).catch(() => {});
    }
  }
});

require('./premium')({
  client, cfg, saveStore, addCmd, commands, replyCard, secEmbed, sendLog, logConfig, toContainer, v2, edit,
  E, toggle, isOwner, isTrusted, DANGEROUS, DATA_DIR, DEFER_FLAGS,
});

client.login(TOKEN).catch(err => {
  console.error('[LOGIN ERROR]', err);
});
