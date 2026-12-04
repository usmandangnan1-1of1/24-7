require('dotenv').config();
const {
  Client, GatewayIntentBits, Events, EmbedBuilder, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, AuditLogEvent,
  MessageFlags, InteractionContextType, SlashCommandBuilder
} = require('discord.js');

// ============================================================
// ENV
// ============================================================
const TOKEN       = process.env.DISCORD_TOKEN;
const LOG_CHANNEL = process.env.LOG_CHANNEL_ID;
const VERIFY_ROLE = process.env.VERIFY_ROLE_ID;
const OWNER_ID    = process.env.OWNER_ID;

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
  try {
    const list = await app.emojis.fetch();
    for (const name of Object.keys(EMOJI_IDS)) {
      const found = list.find(e => e.name === name);
      if (found) E[name] = found.toString(); // automatic <a:name:id> kung animated
    }
    console.log('[EMOJIS] Loaded:', Object.values(E).join(' '));
  } catch (err) {
    console.warn('[EMOJIS] Gagamitin ang backup IDs:', err.message);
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
    joinThreshold: 8,
    joinWindow:    10000,
    action: 'kick',
  },
  nuke: {
    maxActions: 3,
    timeWindow: 10000,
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
    GatewayIntentBits.GuildWebhooks,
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
    if (!member || !member.manageable) return;
    const roles = member.roles.cache.filter(r => r.id !== guild.id && !r.managed);
    for (const [, role] of roles) await member.roles.remove(role, reason).catch(() => {});
    await member.timeout(28 * 24 * 60 * 60 * 1000, reason).catch(() => {});
  } catch {}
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
const raidMap = new Map();
let raidMode  = false;
let raidTimer = null;

async function handleAntiRaid(member) {
  const { guild } = member;
  const now = Date.now();

  if (!raidMap.has(guild.id)) raidMap.set(guild.id, []);
  const joins = raidMap.get(guild.id).filter(t => now - t < CONFIG.raid.joinWindow);
  joins.push(now);
  raidMap.set(guild.id, joins);

  if (joins.length >= CONFIG.raid.joinThreshold) {
    if (!raidMode) {
      raidMode = true;
      if (raidTimer) clearTimeout(raidTimer);
      raidTimer = setTimeout(async () => {
        raidMode = false;
        raidMap.delete(guild.id);
        await sendLog(guild, secEmbed(
          `${E.Good} Raid Mode Deactivated`,
          `${E.arrow} Bumalik na sa normal. Walang bagong mass join.`,
          GREEN
        ));
      }, 2 * 60 * 1000);

      await sendLog(guild, secEmbed(
        `${E.warning} RAID DETECTED — Raid Mode ON`,
        [
          `${E.arrow} **Joins:** ${joins.length} in ${CONFIG.raid.joinWindow / 1000}s`,
          `${E.arrow} **Action:** ${CONFIG.raid.action.toUpperCase()} ng lahat ng bagong sumali`,
          `${E.warning} Auto-deactivate pagkatapos ng 2 minuto.`,
        ].join('\n'),
        RED
      ));
    }

    if (!member.user.bot) {
      try {
        await member.send(`${E.warning} **${guild.name}** ay nasa raid protection mode. Subukan ulit mamaya.`).catch(() => {});
        if (CONFIG.raid.action === 'ban') {
          await guild.members.ban(member.id, { reason: 'Anti-Raid: Mass join detected', deleteMessageSeconds: 0 });
        } else {
          await member.kick('Anti-Raid: Mass join detected');
        }
        await sendLog(guild, secEmbed(
          `${E.angry} Raid Member ${CONFIG.raid.action === 'ban' ? 'Banned' : 'Kicked'}`,
          [
            `${E.arrow} **User:** ${member.user.tag} (\`${member.id}\`)`,
            `${E.arrow} **Account Age:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`,
          ].join('\n'),
          YELLOW
        ));
      } catch {}
    }
  }
}

// ============================================================
// ANTI-NUKE
// ============================================================
const nukeMap    = new Map();
const sanctioned = new Set();

async function handleAntiNuke(guild, userId, label) {
  if (userId === guild.ownerId || userId === client.user?.id) return;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || isWhitelisted(member)) return;

  const key = `${guild.id}:${userId}`;
  const now = Date.now();

  if (!nukeMap.has(key)) {
    nukeMap.set(key, { count: 1, firstAction: now, actions: [label] });
    setTimeout(() => nukeMap.delete(key), CONFIG.nuke.timeWindow);
    return;
  }

  const entry = nukeMap.get(key);
  if (now - entry.firstAction > CONFIG.nuke.timeWindow) {
    nukeMap.set(key, { count: 1, firstAction: now, actions: [label] });
    return;
  }

  entry.count++;
  entry.actions.push(label);

  if (entry.count >= CONFIG.nuke.maxActions && !sanctioned.has(key)) {
    sanctioned.add(key);
    nukeMap.delete(key);

    await stripPerms(guild, userId, `Anti-Nuke: ${entry.count} destructive actions`);

    await sendLog(guild, secEmbed(
      `${E.warning} NUKE ATTEMPT DETECTED`,
      [
        `${E.angry} **Suspect:** ${member.user.tag} (\`${userId}\`)`,
        `${E.arrow} **Actions:** ${entry.actions.join(', ')}`,
        `${E.arrow} **Count:** ${entry.count} in ${CONFIG.nuke.timeWindow / 1000}s`,
        `${E.WRONG} **Taken:** Roles stripped + Max timeout`,
        `${E.warning} I-review agad ang user na ito!`,
      ].join('\n'),
      RED
    ).setThumbnail(member.user.displayAvatarURL()));

    setTimeout(() => sanctioned.delete(key), 60 * 60 * 1000);
  }
}

async function checkAuditLog(guild, type, label) {
  try {
    await sleep(600);
    const logs  = await guild.fetchAuditLogs({ type, limit: 1 });
    const entry = logs.entries.first();
    if (!entry) return;
    if (Date.now() - entry.createdTimestamp > 5000) return;
    const execId = entry.executor?.id;
    if (!execId || execId === client.user?.id) return;
    await handleAntiNuke(guild, execId, label);
  } catch {}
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
  const action = i.options.getString('action', true);
  raidMode = action === 'on';
  if (!raidMode && raidTimer) clearTimeout(raidTimer);

  const embed = secEmbed(
    raidMode ? `${E.warning} Raid Mode ON` : `${E.Good} Raid Mode OFF`,
    `${E.arrow} Raid mode ay **${raidMode ? 'naka-on' : 'naka-off'}** na ni ${i.user}.`,
    raidMode ? RED : GREEN
  );
  await sendLog(i.guild, embed);
  await i.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}, c => c.addStringOption(o => o.setName('action').setDescription('on o off').setRequired(true)
  .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })),
PermissionFlagsBits.Administrator);

addCmd('security-status', 'Tingnan ang security status', async i => {
  const embed = new EmbedBuilder()
    .setColor(PURPLE)
    .setTitle(`${E.Good} Security Status`)
    .addFields(
      { name: `${E.warning} Raid Mode`,   value: raidMode ? '🔴 Active' : '🟢 Inactive', inline: true },
      { name: `${E.angry} Anti-Spam`,     value: `🟢 Active (${CONFIG.spam.maxMessages} msgs/${CONFIG.spam.timeWindow/1000}s)`, inline: true },
      { name: `${E.WRONG} Anti-Nuke`,     value: `🟢 Active (${CONFIG.nuke.maxActions} acts/${CONFIG.nuke.timeWindow/1000}s)`, inline: true },
      { name: `${E.arrow} Anti-Link`,     value: '🟢 Active', inline: true },
      { name: `${E.Good} Auto-Verify`,    value: VERIFY_ROLE ? '🟢 Configured' : '🔴 Not configured', inline: true },
      { name: `${E.weed} Monitored`,      value: `${spamMap.size} users`, inline: true },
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
  c.user.setPresence({ status: 'online', activities: [{ name: '🛡️ Protecting the server', type: 3 }] });
});

client.on(Events.MessageCreate, async message => {
  if (message.author.bot || !message.guild) return;
  await handleAntiLink(message);
  await handleAntiSpam(message);
});

client.on(Events.GuildMemberAdd, async member => {
  if (member.user.bot) return;
  await handleAntiRaid(member);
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
client.on(Events.ChannelDelete,   ch   => ch.guild  && checkAuditLog(ch.guild,   AuditLogEvent.ChannelDelete,  'Channel Delete'));
client.on(Events.ChannelCreate,   ch   => ch.guild  && checkAuditLog(ch.guild,   AuditLogEvent.ChannelCreate,  'Channel Create'));
client.on(Events.GuildRoleDelete, role =>              checkAuditLog(role.guild,  AuditLogEvent.RoleDelete,     'Role Delete'));
client.on(Events.GuildRoleCreate, role =>              checkAuditLog(role.guild,  AuditLogEvent.RoleCreate,     'Role Create'));
client.on(Events.GuildBanAdd,     ban  =>              checkAuditLog(ban.guild,   AuditLogEvent.MemberBanAdd,   'Member Ban'));
client.on(Events.WebhooksUpdate,  ch   => ch.guild  && checkAuditLog(ch.guild,   AuditLogEvent.WebhookCreate,  'Webhook Create'));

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
