import { mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ActionRowBuilder, ActivityType, ApplicationCommandOptionType, ButtonBuilder, ButtonStyle, ChannelType, Client,
  DiscordAPIError, EmbedBuilder, Events, GatewayIntentBits, LabelBuilder, MessageFlags, ModalBuilder,
  PermissionFlagsBits, Status, TextInputBuilder, TextInputStyle,
  type Attachment, type ButtonInteraction, type ChatInputCommandInteraction, type Guild, type Interaction,
  type ModalSubmitInteraction, type TextChannel,
} from 'discord.js';
import { SetupError, type Config } from './config.ts';
import type { Db, SessionRow, UpRow } from './db.ts';
import { liveCard, recapCard, statsCard, type Card } from './recap.ts';
import { Sessions, trackedName, UP_MS, type PlayerNow } from './sessions.ts';

const TICK_MS = 30_000;
const UNKNOWN_MESSAGE = 10008;
const MAX_SHOTS = 5;
const MAX_SHOT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 200;
const LIVE = 0x57f287;
const RECAP = 0x5865f2;
const PERMISSIONS: [string, bigint][] = [
  ['View Channel', PermissionFlagsBits.ViewChannel],
  ['Send Messages', PermissionFlagsBits.SendMessages],
  ['Embed Links', PermissionFlagsBits.EmbedLinks],
  ['Attach Files', PermissionFlagsBits.AttachFiles],
  ['Read Message History', PermissionFlagsBits.ReadMessageHistory],
];

const COMMANDS = [
  { name: 'up', description: "Tell the others you're up for a game, without joining voice" },
  {
    name: 'moment',
    description: 'Save a line or a screenshot to the current or latest session',
    options: [
      { name: 'text', description: 'What happened?', type: ApplicationCommandOptionType.String as const, max_length: MAX_TEXT },
      { name: 'screenshot', description: 'An image, up to 8 MB', type: ApplicationCommandOptionType.Attachment as const },
    ],
  },
  {
    name: 'pings',
    description: 'Choose whether you get pinged when someone turns up',
    options: [
      { name: 'on', description: 'Ping me when someone turns up', type: ApplicationCommandOptionType.Subcommand as const },
      { name: 'off', description: 'Leave me in peace', type: ApplicationCommandOptionType.Subcommand as const },
    ],
  },
  { name: 'last', description: 'Show the latest recap' },
  { name: 'stats', description: 'Totals by game and person' },
];

export function log(message: string): void {
  console.log(`${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${message}`);
}

const embed = (card: Card, colour: number) =>
  new EmbedBuilder().setTitle(card.title.slice(0, 256)).setDescription(card.description || null).setColor(colour);

const momentButton = (sessionId: number) => new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder().setCustomId(`moment:${sessionId}`).setLabel('Add a moment').setStyle(ButtonStyle.Secondary));

export class Bot {
  client: Client;
  #config: Config;
  #db: Db;
  #sessions: Sessions;
  #shotsDir: string;
  #queue: Promise<unknown> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #settled = false; // false until the first look, so starting the bot never pings anyone
  #outage = false; // Discord sometimes loses a server for a while; don't read that as everyone leaving
  #lastLive = '';
  #lastProblem = '';
  #unknownGames = new Set<string>();

  constructor(config: Config, db: Db, dataDir: string, api?: string) {
    this.#config = config;
    this.#db = db;
    this.#sessions = new Sessions(db, config);
    this.#shotsDir = join(dataDir, 'screenshots');
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences, GatewayIntentBits.GuildVoiceStates,
      ],
      allowedMentions: { parse: [] },
      ...(api ? { rest: { api } } : {}),
    });
  }

  async start(): Promise<void> {
    const c = this.client;
    c.once(Events.ClientReady, () => {
      log(`Connected to Discord as ${c.user?.tag}`);
      void this.#exclusive(() => this.#setUp());
      this.#timer = setInterval(() => this.look(), TICK_MS);
    });
    c.on(Events.GuildCreate, () => void this.#exclusive(() => this.#setUp()));
    c.on(Events.GuildUnavailable, () => { this.#outage = true; });
    c.on(Events.GuildAvailable, () => { this.#outage = false; this.look(); });
    c.on(Events.VoiceStateUpdate, () => this.look());
    c.on(Events.PresenceUpdate, () => this.look());
    c.on(Events.ShardResume, () => this.look());
    c.on(Events.InteractionCreate, (i) => void this.#interaction(i));
    c.on(Events.ShardDisconnect, () => log('Lost the connection to Discord'));
    c.on(Events.ShardReconnecting, () => log('Reconnecting to Discord'));
    c.on(Events.Error, (e) => log(`Discord error: ${e.message}`));
    await c.login(this.#config.token);
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    await this.#queue;
    await this.client.destroy();
  }

  /** Run one thing at a time, so two events can't both post the same message. */
  #exclusive<T>(work: () => Promise<T>): Promise<T | undefined> {
    const result = this.#queue.then(work).catch((e: unknown) => {
      this.#problem(e instanceof Error ? e.message : String(e));
      return undefined;
    });
    this.#queue = result;
    return result;
  }

  #problem(message: string): void {
    if (message === this.#lastProblem) return;
    this.#lastProblem = message;
    log(`Problem: ${message}`);
  }

  // ---- Server and channel -------------------------------------------------------------------

  #guild(): Guild | undefined {
    const guilds = this.client.guilds.cache;
    if (this.#config.serverId) return guilds.get(this.#config.serverId);
    return guilds.size === 1 ? guilds.first() : undefined;
  }

  #channel(): TextChannel {
    const channel = this.#guild()?.channels.cache.find(
      (c): c is TextChannel => c.type === ChannelType.GuildText && c.name.toLowerCase() === this.#config.channel);
    if (!channel) throw new Error(`Can't find a text channel called #${this.#config.channel}. Create it, or check the bot can see it.`);
    return channel;
  }

  async #setUp(): Promise<void> {
    const guild = this.#guild();
    if (!guild) {
      const names = this.client.guilds.cache.map((g) => `${g.name} (${g.id})`).join(', ');
      throw new Error(this.client.guilds.cache.size
        ? `Not sure which server to use. Set Server ID to one of: ${names}`
        : 'The bot is not on any server yet. Use the invite link from the instructions.');
    }
    await guild.members.fetch();
    log(`Server: ${guild.name}`);
    const missingIds = this.#config.playerIds.filter((id) => !guild.members.cache.has(id));
    if (missingIds.length) log(`Not on this server, so ignored: ${missingIds.join(', ')}`);
    log(`Players: ${this.#players(guild).map((p) => `${p.name} (${p.id})`).join(', ') || 'none found'}`);
    log(`Tracked games: ${this.#config.games.join(', ') || 'none'}`);
    try {
      await guild.commands.set(COMMANDS);
    } catch (e) {
      log(`Couldn't add the slash commands: ${(e as Error).message}. Re-invite the bot with the applications.commands scope.`);
    }
    const channel = this.#channel();
    const allowed = channel.permissionsFor(guild.members.me ?? this.client.user!);
    const missing = PERMISSIONS.filter(([, bit]) => !allowed?.has(bit)).map(([name]) => name);
    log(missing.length ? `Missing permissions in #${channel.name}: ${missing.join(', ')}` : `Posting in #${channel.name}. All set.`);
    this.look();
  }

  #players(guild: Guild): PlayerNow[] {
    const wanted = this.#config.playerIds;
    return guild.members.cache
      .filter((m) => !m.user.bot && (!wanted.length || wanted.includes(m.id)))
      .map((m) => {
        const channelId = guild.voiceStates.cache.get(m.id)?.channelId ?? null;
        const games = new Set<string>();
        for (const a of m.presence?.activities ?? []) {
          if (a.type !== ActivityType.Playing) continue;
          const game = trackedName(a.name, this.#config.games);
          if (game) games.add(game);
          else if (channelId && !this.#unknownGames.has(a.name)) {
            this.#unknownGames.add(a.name);
            log(`Seen in voice but not tracked: "${a.name}". Add it to Tracked games if you want it counted.`);
          }
        }
        return { id: m.id, name: m.displayName, channelId: channelId === guild.afkChannelId ? null : channelId, games: [...games] };
      });
  }

  // ---- Watching -----------------------------------------------------------------------------

  /** Look at who is where, then bring Discord's messages up to date. */
  look(): void {
    void this.#exclusive(async () => {
      const guild = this.#guild();
      if (!this.client.isReady() || this.client.ws.status !== Status.Ready || !guild || this.#outage) return;
      this.#sessions.observe(this.#players(guild), Date.now(), !this.#settled);
      this.#settled = true;
      await this.#publish();
      this.#lastProblem = '';
    });
  }

  async #publish(): Promise<void> {
    for (const up of this.#db.all<UpRow>('SELECT * FROM ups WHERE cleared = 1')) await this.#removeUp(up);
    for (const s of this.#db.all<SessionRow>(`SELECT * FROM sessions WHERE status = 'closed' ORDER BY id`)) await this.#wrapUp(s);
    const open = this.#db.open();
    if (open) await this.#showLive(open);
  }

  async #showLive(s: SessionRow): Promise<void> {
    const card = liveCard(this.#db, s);
    const key = `${s.id}${JSON.stringify(card)}`;
    if (s.live_message_id && !s.repost) {
      if (key === this.#lastLive) return;
      try {
        await this.#channel().messages.edit(s.live_message_id, { embeds: [embed(card, LIVE)] });
        this.#lastLive = key;
        return;
      } catch (e) {
        if (!isGone(e)) throw e;
        this.#db.run(`UPDATE sessions SET ping_ids = '[]' WHERE id = ?`, s.id); // deleted by hand, so replace it quietly
        s.ping_ids = '[]';
      }
    }
    const targets = JSON.parse(s.ping_ids) as string[];
    const sent = await this.#channel().send({
      content: `${bold(s.opener_name)}'s on${targets.length ? ` ${targets.map((id) => `<@${id}>`).join(' ')}` : ''}`,
      embeds: [embed(card, LIVE)],
      components: [momentButton(s.id)],
      allowedMentions: { users: targets },
      ...(targets.length ? {} : { flags: MessageFlags.SuppressNotifications as const }),
    });
    this.#db.run('UPDATE sessions SET live_message_id = ?, repost = 0 WHERE id = ?', sent.id, s.id);
    this.#lastLive = key;
    if (s.live_message_id && s.repost) await this.#delete(s.live_message_id);
  }

  async #wrapUp(s: SessionRow): Promise<void> {
    if (!this.#sessions.deservesRecap(s)) {
      if (s.live_message_id) await this.#delete(s.live_message_id);
      rmSync(this.#shotDir(s.id), { recursive: true, force: true });
      this.#db.run('DELETE FROM sessions WHERE id = ?', s.id);
      return;
    }
    if (!s.recap_message_id) {
      const sent = await this.#channel().send({
        embeds: [embed(recapCard(this.#db, s, this.#config.timezone), RECAP)],
        components: [momentButton(s.id)],
        files: this.#shots(s.id),
        flags: MessageFlags.SuppressNotifications,
      });
      this.#db.run('UPDATE sessions SET recap_message_id = ? WHERE id = ?', sent.id, s.id);
      log('Posted a recap');
    }
    if (s.live_message_id) await this.#delete(s.live_message_id);
    this.#db.run(`UPDATE sessions SET status = 'done', live_message_id = NULL WHERE id = ?`, s.id);
  }

  async #removeUp(up: UpRow): Promise<void> {
    if (up.message_id) await this.#delete(up.message_id);
    this.#db.run('DELETE FROM ups WHERE player_id = ?', up.player_id);
  }

  async #delete(messageId: string): Promise<void> {
    try {
      await this.#channel().messages.delete(messageId);
    } catch (e) {
      if (!isGone(e)) throw e;
    }
  }

  // ---- Moments ------------------------------------------------------------------------------

  #shotDir(sessionId: number): string { return join(this.#shotsDir, String(sessionId)); }

  #shots(sessionId: number): string[] {
    return this.#db.moments(sessionId)
      .flatMap((m) => (m.file ? [join(this.#shotDir(sessionId), m.file)] : []))
      .filter((f) => existsSync(f));
  }

  /** Save a moment and show it. Returns the reply for whoever added it. */
  async #addMoment(sessionId: number | undefined, author: string, text: string, shot?: { name: string; data: Buffer }): Promise<string> {
    const s = sessionId === undefined ? this.#sessions.forMoment() : this.#db.session(sessionId);
    if (!s) return "There's no session to add that to yet.";
    if (shot && this.#shots(s.id).length >= MAX_SHOTS) return `That session already has ${MAX_SHOTS} screenshots, which is the limit.`;
    let file: string | null = null;
    if (shot) {
      mkdirSync(this.#shotDir(s.id), { recursive: true });
      file = `${Date.now()}-${shot.name}`;
      writeFileSync(join(this.#shotDir(s.id), file), shot.data);
    }
    this.#db.run('INSERT INTO moments (session_id, author, text, file, at) VALUES (?, ?, ?, ?, ?)', s.id, author, text, file, Date.now());
    if (s.status === 'done' && s.recap_message_id) {
      try {
        await this.#channel().messages.edit(s.recap_message_id, {
          embeds: [embed(recapCard(this.#db, s, this.#config.timezone), RECAP)],
          ...(file ? { attachments: [], files: this.#shots(s.id) } : {}),
        });
      } catch (e) {
        if (isGone(e)) return 'Saved, but the recap it belongs to has been deleted.';
        throw e;
      }
      return 'Added to the recap.';
    }
    await this.#publish();
    return 'Saved for the recap.';
  }

  // ---- Buttons and commands -----------------------------------------------------------------

  async #interaction(i: Interaction): Promise<void> {
    try {
      if (i.isButton() && i.customId.startsWith('moment:')) await this.#askForMoment(i);
      else if (i.isModalSubmit() && i.customId.startsWith('moment:')) await this.#momentSubmitted(i);
      else if (i.isChatInputCommand()) await this.#command(i);
    } catch (e) {
      this.#problem(`Replying to ${i.user.username}: ${(e as Error).message}`);
    }
  }

  async #askForMoment(i: ButtonInteraction): Promise<void> {
    await i.showModal(new ModalBuilder().setCustomId(i.customId).setTitle('Add a moment').addLabelComponents(
      new LabelBuilder().setLabel('What happened?').setTextInputComponent(
        new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(MAX_TEXT).setRequired(true))));
  }

  async #momentSubmitted(i: ModalSubmitInteraction): Promise<void> {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const text = oneLine(i.fields.getTextInputValue('text'));
    const reply = text
      ? await this.#exclusive(() => this.#addMoment(Number(i.customId.split(':')[1]), nameOf(i), text))
      : 'That was empty, so nothing was saved.';
    await i.editReply(reply ?? 'Something went wrong. The add-on log has the details.');
  }

  async #command(i: ChatInputCommandInteraction): Promise<void> {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (i.commandName === 'moment') {
      const text = oneLine(i.options.getString('text') ?? '');
      const attachment = i.options.getAttachment('screenshot');
      let shot: { name: string; data: Buffer } | undefined;
      if (attachment) {
        const result = await download(attachment);
        if (typeof result === 'string') return void await i.editReply(result);
        shot = result;
      }
      if (!text && !shot) return void await i.editReply('Give me some text, a screenshot, or both.');
      const reply = await this.#exclusive(() => this.#addMoment(undefined, nameOf(i), text, shot));
      return void await i.editReply(reply ?? 'Something went wrong. The add-on log has the details.');
    }
    const reply = await this.#exclusive(async () => {
      switch (i.commandName) {
        case 'up': return this.#up(i);
        case 'pings': return this.#pings(i);
        case 'last': return this.#last();
        case 'stats': return { embeds: [embed(statsCard(this.#db), RECAP)] };
        default: return "I don't know that command.";
      }
    });
    await i.editReply(reply ?? 'Something went wrong. The add-on log has the details.');
  }

  async #up(i: ChatInputCommandInteraction): Promise<string> {
    const guild = this.#guild();
    const players = guild ? this.#players(guild) : [];
    const me = players.find((p) => p.id === i.user.id);
    if (!me) return "You're not on the player list for this bot.";
    if (me.channelId) return "You're already in voice, so that's your invitation.";
    const existing = this.#db.up(me.id);
    const now = Date.now();
    if (existing && !existing.cleared && existing.until > now) return "You've already said so. It clears after 2 hours, or when you join voice.";
    if (existing) await this.#removeUp(existing);

    this.#db.savePlayer(me.id, me.name);
    const available = this.#sessions.targets(players, me.id);
    const targets = this.#sessions.mayPing(me.id, now) ? available : [];
    const sent = await this.#channel().send({
      content: `${bold(me.name)}'s up for a game${targets.length ? ` ${targets.map((id) => `<@${id}>`).join(' ')}` : ''}`,
      allowedMentions: { users: targets },
      ...(targets.length ? {} : { flags: MessageFlags.SuppressNotifications as const }),
    });
    this.#db.run('INSERT INTO ups (player_id, message_id, until) VALUES (?, ?, ?)', me.id, sent.id, now + UP_MS);
    if (targets.length) {
      this.#sessions.markPinged(me.id, now);
      return "Done, I've told the others. It clears after 2 hours, or when you join voice.";
    }
    if (!available.length) return "Posted, but there's nobody to ping right now.";
    return "Posted without a ping, because it's quiet hours or you've pinged them recently.";
  }

  #pings(i: ChatInputCommandInteraction): string {
    const on = i.options.getSubcommand() === 'on';
    this.#db.savePlayer(i.user.id, nameOf(i));
    this.#db.run('UPDATE players SET pings = ? WHERE id = ?', on ? 1 : 0, i.user.id);
    return on ? "Pings on. I'll let you know when someone turns up." : "Pings off. I'll leave you in peace.";
  }

  #last() {
    const s = this.#db.latestDone();
    return s ? { embeds: [embed(recapCard(this.#db, s, this.#config.timezone), RECAP)] } : 'No finished sessions yet.';
  }
}

const bold = (name: string) => `**${name.replace(/([*_`~|\\>])/g, '\\$1')}**`;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
const isGone = (e: unknown) => e instanceof DiscordAPIError && e.code === UNKNOWN_MESSAGE;

function nameOf(i: Interaction): string {
  return i.inCachedGuild() ? i.member.displayName : i.user.displayName;
}

/** Discord's attachment links expire, so keep a copy. Returns an explanation if it can't. */
async function download(a: Attachment): Promise<{ name: string; data: Buffer } | string> {
  const type = /^image\/(png|jpeg|gif|webp)/.exec(a.contentType ?? '')?.[1];
  if (!type) return 'That needs to be a PNG, JPEG, GIF or WebP image.';
  if (a.size > MAX_SHOT_BYTES) return 'That image is over 8 MB. Try a smaller one.';
  try {
    const response = await fetch(a.url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(String(response.status));
    return { name: `screenshot.${type === 'jpeg' ? 'jpg' : type}`, data: Buffer.from(await response.arrayBuffer()) };
  } catch {
    return "I couldn't fetch that image. Try again in a moment.";
  }
}

/** Turn Discord's login failures into something the owner can act on. */
export function explainLogin(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e);
  if (/invalid token/i.test(message)) return new SetupError('Discord rejected the bot token. Reset it in the Developer Portal and paste the new one.');
  if (/disallowed intents/i.test(message)) {
    return new SetupError('Turn on Presence Intent and Server Members Intent on the Bot page of the Developer Portal, then start again.');
  }
  return e instanceof Error ? e : new Error(message);
}
