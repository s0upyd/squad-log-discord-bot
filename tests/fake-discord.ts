import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';

export const ID = { app: '100000000000000001', guild: '200000000000000001', text: '300000000000000001', voice: '300000000000000002', S: '400000000000000001', B: '400000000000000002', C: '400000000000000003' };
const user = (id: string, name: string, bot = false) => ({ id, username: name.toLowerCase(), global_name: name, discriminator: '0', avatar: null, bot });
const member = (id: string, name: string, bot = false) => ({ user: user(id, name, bot), nick: null, roles: [], joined_at: '2024-01-01T00:00:00Z', deaf: false, mute: false, flags: 0 });
export const members = [member(ID.S, 'Sam'), member(ID.B, 'Bob'), member(ID.C, 'Cat'), member(ID.app, 'SquadLog', true)];
const everyone = String((1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 16n));

export interface Call { method: string; path: string; body: any; files: number }
export async function fakeDiscord(opts: { rejectIntents?: boolean; badToken?: boolean } = {}) {
  const calls: Call[] = [];
  const messages = new Map<string, any>();
  const voice = new Map<string, string>();
  let next = 0, seq = 0, sock: WebSocket | undefined, intents = 0;
  const image = Buffer.from('89504e470d0a1a0a', 'hex');
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks); const path = req.url!.replace(/^\/api\/v10/, '');
    const send = (status: number, body?: unknown) => { res.writeHead(status, status === 204 ? {} : { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
    if (path.startsWith('/image')) { res.end(image); return; }
    if (path.startsWith('/gateway/bot')) return opts.badToken ? send(401, { message: '401: Unauthorized', code: 0 })
      : send(200, { url: `ws://127.0.0.1:${port}`, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 1, max_concurrency: 1 } });
    let body: any; let files = 0;
    if ((req.headers['content-type'] ?? '').startsWith('multipart')) {
      const text = raw.toString('latin1'); files = (text.match(/name="files\[/g) ?? []).length;
      body = JSON.parse(/name="payload_json"\r\n\r\n([\s\S]*?)\r\n--/.exec(text)![1]!);
    } else if (raw.length) body = JSON.parse(raw.toString());
    calls.push({ method: req.method!, path, body, files });
    const m = /^\/channels\/(\d+)\/messages(?:\/(\d+))?/.exec(path);
    if (m) {
      const base = { channel_id: m[1], author: user(ID.app, 'SquadLog', true), timestamp: new Date().toISOString(), edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], pinned: false, type: 0, content: '', embeds: [], components: [] };
      if (req.method === 'POST') { const id = String(500000000000000000n + BigInt(++next)); const msg = { ...base, id, ...body, flags: body.flags ?? 0, attachments: [] }; messages.set(id, { ...msg, files }); return send(200, msg); }
      if (!messages.has(m[2]!)) return send(404, { message: 'Unknown Message', code: 10008 });
      if (req.method === 'DELETE') { messages.delete(m[2]!); return send(204); }
      const msg = { ...messages.get(m[2]!), ...body, ...(files ? { files } : {}), attachments: [] }; messages.set(m[2]!, msg); return send(200, msg);
    }
    if (path.includes('/commands')) return send(200, body.map((c: any, i: number) => ({ ...c, id: String(600000000000000000n + BigInt(i)), application_id: ID.app, version: '1' })));
    if (path.includes('/callback')) return send(204);
    return send(200, { id: '700000000000000001', channel_id: ID.text, author: user(ID.app, 'SquadLog', true), content: '', timestamp: new Date().toISOString(), embeds: [], attachments: [], components: [], mentions: [], mention_roles: [], type: 0 });
  });
  const wss = new WebSocketServer({ server });
  const emit = (t: string, d: unknown) => sock?.send(JSON.stringify({ op: 0, t, s: ++seq, d }));
  const vs = (id: string, channel: string | null) => ({ guild_id: ID.guild, channel_id: channel, user_id: id, member: members.find((m) => m.user.id === id), session_id: `s${id}`, deaf: false, mute: false, self_deaf: false, self_mute: false, self_video: false, suppress: false, request_to_speak_timestamp: null });
  wss.on('connection', (ws) => {
    sock = ws; ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 40000 } }));
    ws.on('message', (data) => {
      const p = JSON.parse(String(data));
      if (p.op === 1) ws.send(JSON.stringify({ op: 11 }));
      if (p.op === 2) {
        if (opts.rejectIntents) return ws.close(4014, 'Disallowed intent(s).');
        intents = p.d.intents;
        emit('READY', { v: 10, user: user(ID.app, 'SquadLog', true), guilds: [{ id: ID.guild, unavailable: true }], session_id: 'x', resume_gateway_url: `ws://127.0.0.1:${port}`, application: { id: ID.app, flags: 0 } });
        const ch = (id: string, type: number, name: string) => ({ id, type, name, position: 0, permission_overwrites: [], guild_id: ID.guild, parent_id: null });
        emit('GUILD_CREATE', { id: ID.guild, name: 'Test Server', owner_id: ID.S, afk_channel_id: null, afk_timeout: 300, roles: [{ id: ID.guild, name: '@everyone', permissions: everyone, position: 0, color: 0, hoist: false, managed: false, mentionable: false }], emojis: [], stickers: [], features: [], channels: [ch(ID.text, 0, 'game-sessions'), ch(ID.voice, 2, 'Gaming')], threads: [], members: [members[3]], member_count: 4, presences: [], voice_states: [...voice].map(([u, c]) => vs(u, c)), joined_at: '2024-01-01T00:00:00Z', large: false, stage_instances: [], guild_scheduled_events: [], preferred_locale: 'en-GB', premium_tier: 0, nsfw_level: 0, verification_level: 0, system_channel_flags: 0 });
      }
      if (p.op === 8) emit('GUILD_MEMBERS_CHUNK', { guild_id: ID.guild, members, chunk_index: 0, chunk_count: 1, nonce: p.d.nonce });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  let n = 0;
  const interaction = (who: string, type: number, data: unknown, message?: unknown) => emit('INTERACTION_CREATE', { ...(message ? { message } : {}), id: String(800000000000000000n + BigInt(++n)), application_id: ID.app, type, data, guild_id: ID.guild, channel_id: ID.text, channel: { id: ID.text, type: 0 }, member: { ...members.find((m) => m.user.id === who), permissions: everyone }, token: `tok${n}`, version: 1, locale: 'en-GB', entitlements: [], authorizing_integration_owners: {}, attachment_size_limit: 1e7 });
  return {
    api: `http://127.0.0.1:${port}/api`, port, calls, messages,
    get intents() { return intents; },
    voice(id: string, on: boolean) { on ? voice.set(id, ID.voice) : voice.delete(id); emit('VOICE_STATE_UPDATE', vs(id, on ? ID.voice : null)); },
    play(id: string, game: string | null) { emit('PRESENCE_UPDATE', { user: { id }, guild_id: ID.guild, status: 'online', client_status: { desktop: 'online' }, activities: game ? [{ name: game, type: 0, created_at: Date.now(), id: 'a' }, { name: 'Spotify', type: 2, created_at: 1, id: 'b' }] : [] }); },
    command(who: string, name: string, options: unknown[] = [], resolved = {}) { interaction(who, 2, { id: '600000000000000000', name, type: 1, options, resolved }); },
    press(who: string, customId: string) { interaction(who, 3, { custom_id: customId, component_type: 2 }, [...messages.values()].find((m) => JSON.stringify(m.components).includes(customId))); },
    submit(who: string, customId: string, value: string) { interaction(who, 5, { custom_id: customId, components: [{ type: 18, id: 1, component: { type: 4, id: 2, custom_id: 'text', value } }] }); },
    close() { sock?.terminate(); wss.close(); server.closeAllConnections(); server.close(); },
  };
}
