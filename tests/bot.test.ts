import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fakeDiscord, ID } from './fake-discord.ts';

const src = fileURLToPath(new URL('../squad-log/src/index.ts', import.meta.url));
type Fake = Awaited<ReturnType<typeof fakeDiscord>>;
const dir = () => mkdtempSync(join(tmpdir(), 'squad-'));

function launch(d: Fake, data: string) {
  writeFileSync(join(data, 'options.json'), JSON.stringify({ token: 'secret-token', channel: 'game-sessions', games: ['Fortnite', 'Phasmophobia'], ping_cooldown_minutes: 60, quiet_start: '00:00', quiet_end: '00:00', end_wait_minutes: 10, min_session_minutes: 15, timezone: 'Europe/London' }));
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', src], { env: { ...process.env, SQUAD_LOG_DATA: data, SQUAD_LOG_API: d.api, NO_PROXY: '127.0.0.1' } });
  const out = { text: '' };
  p.stdout.on('data', (c) => { out.text += c; }); p.stderr.on('data', (c) => { out.text += c; });
  const exit = new Promise<number | null>((r) => p.on('exit', r));
  return { out, exit, stop: async () => { p.kill('SIGTERM'); return exit; } };
}
async function until<T>(what: string, f: () => T, ms = 8000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) { const v = f(); if (v) return v as NonNullable<T>; if (Date.now() > end) throw new Error(`Timed out: ${what}`); await sleep(20); }
}
const list = (d: Fake) => [...d.messages.values()];
/** Pretend time has passed by moving everything stored into the past. */
function age(data: string, minutes: number) {
  const db = new DatabaseSync(join(data, 'squad-log.db')); const ms = minutes * 60_000;
  db.exec(`UPDATE sessions SET opened_at=opened_at-${ms}, started_at=started_at-${ms}, last_together_at=last_together_at-${ms}, empty_since=empty_since-${ms};
    UPDATE attendance SET joined_at=joined_at-${ms}, left_at=left_at-${ms}; UPDATE game_time SET started_at=started_at-${ms}, ended_at=ended_at-${ms};`);
  db.close();
}
const replies = (d: Fake) => d.calls.filter((c) => c.path.includes('/webhooks/')).map((c) => c.body);

test('a whole evening against a stand-in Discord', async () => {
  const d = await fakeDiscord(); const data = dir();
  let bot = launch(d, data);
  try {
    await until('ready', () => bot.out.text.includes('All set'));
    assert.equal(d.intents, 1 | 2 | 128 | 256);
    assert.deepEqual(d.calls.find((c) => c.path.endsWith('/commands'))!.body.map((c: any) => c.name), ['up', 'moment', 'pings', 'last', 'stats']);
    assert.match(bot.out.text, /Players: Sam .*Bob .*Cat/); assert.doesNotMatch(bot.out.text, /secret-token|SquadLog \(/);

    // Playing alone, not in voice
    d.play(ID.C, 'Fortnite'); await sleep(300); assert.equal(d.messages.size, 0);
    d.play(ID.C, null);

    // /pings off, then /up
    d.command(ID.C, 'pings', [{ name: 'off', type: 1, options: [] }]);
    await until('pings reply', () => replies(d).some((r) => /Pings off/.test(r.content)));
    d.command(ID.B, 'up');
    const up = await until('up message', () => list(d).find((m) => /up for a game/.test(m.content)));
    assert.deepEqual(up.allowed_mentions.users, [ID.S]);
    await until('up reply', () => replies(d).some((r) => /told the others/.test(r.content)));

    // Sam joins voice: one ping, Cat left alone
    d.voice(ID.S, true);
    const live = await until('live', () => list(d).find((m) => /Sam\*\*'s on/.test(m.content)));
    assert.deepEqual(live.allowed_mentions.users, [ID.B]); assert.equal(live.flags, 0);
    // Bob joins: same message edited, /up message removed
    d.voice(ID.B, true); d.play(ID.S, 'Fortnite'); d.play(ID.B, 'Fortnite');
    await until('edited', () => /Bob\*\* is playing Fortnite/.test(d.messages.get(live.id)?.embeds[0].description));
    await until('up cleared', () => !d.messages.has(up.id)); assert.equal(d.messages.size, 1);

    // Moment by button and by command with a screenshot
    d.press(ID.B, live.components[0].components[0].custom_id);
    const modal = await until('modal', () => d.calls.find((c) => c.path.includes('/callback') && c.body.type === 9));
    d.submit(ID.B, modal.body.data.custom_id, 'I thought that\nwas a *bush*');
    await until('saved', () => replies(d).some((r) => /Saved for the recap/.test(r.content)));
    d.command(ID.S, 'moment', [{ name: 'screenshot', type: 11, value: '900000000000000001' }], { attachments: { '900000000000000001': { id: '900000000000000001', filename: 'x.png', size: 8, url: `http://127.0.0.1:${d.port}/api/v10/image`, proxy_url: '', content_type: 'image/png' } } });
    await until('two moments', () => /2 moments saved/.test(d.messages.get(live.id)?.embeds[0].description));

    // Restart mid-session: same message, no new ping
    const posts = () => d.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/messages')).length;
    const before = posts();
    const code = await bot.stop();
    if (process.platform !== 'win32') assert.equal(code, 0); // Windows can't deliver SIGTERM, so there it's a hard kill
    age(data, 45); bot = launch(d, data);
    await until('ready again', () => bot.out.text.includes('All set')); await sleep(400);
    assert.equal(posts(), before);

    // Everyone leaves; ten minutes pass
    d.voice(ID.S, false); d.voice(ID.B, false);
    await until('empty', () => /Nobody on/.test(d.messages.get(live.id)?.embeds[0].title));
    age(data, 11); d.play(ID.S, null);
    const recap = await until('recap', () => list(d).find((m) => /session: 45m/.test(m.embeds[0]?.title)));
    console.log(recap.embeds[0].title + '\n' + recap.embeds[0].description);
    assert.equal(recap.flags, 4096); assert.equal(recap.files, 1);
    assert.match(recap.embeds[0].description, /Fortnite 45m/); assert.match(recap.embeds[0].description, /I thought that was a \\\*bush\\\*/);
    await until('live gone', () => !d.messages.has(live.id)); assert.equal(d.messages.size, 1);

    // Late moment edits the same post, /last and /stats answer
    d.submit(ID.S, recap.components[0].components[0].custom_id, 'Late addition');
    await until('late', () => /Late addition/.test(d.messages.get(recap.id).embeds[0].description));
    d.command(ID.S, 'last'); d.command(ID.S, 'stats');
    await until('stats', () => replies(d).some((r) => r.embeds?.[0]?.title === 'Squad stats' && /1 session, 45m/.test(r.embeds[0].description)));
    assert.doesNotMatch(bot.out.text, /Problem/);
  } catch (e) { console.log(bot.out.text); throw e; } finally { await bot.stop(); d.close(); }
});

test('live message deleted by hand is replaced without a ping', async () => {
  const d = await fakeDiscord(); const data = dir(); const bot = launch(d, data);
  try {
    await until('ready', () => bot.out.text.includes('All set'));
    d.voice(ID.S, true); const live = await until('live', () => list(d)[0]);
    d.messages.delete(live.id); d.voice(ID.B, true);
    const again = await until('replacement', () => list(d)[0]);
    assert.equal(again.flags, 4096); assert.doesNotMatch(again.content, /<@/);
  } catch (e) { console.log(bot.out.text, d.calls.slice(-3)); throw e;
  } finally { await bot.stop(); d.close(); }
});

for (const [name, opts, expected] of [['bad token', { badToken: true }, /rejected the bot token/], ['intents off', { rejectIntents: true }, /Presence Intent/]] as const) {
  test(`clear message: ${name}`, async () => {
    const d = await fakeDiscord(opts); const data = dir(); const bot = launch(d, data);
    try { assert.equal(await Promise.race([bot.exit, sleep(15000, -1)]), 1); assert.match(bot.out.text, expected); assert.ok(existsSync(join(data, 'squad-log.db'))); }
    catch (e) { console.log(bot.out.text); throw e; } finally { await bot.stop(); d.close(); }
  });
}
