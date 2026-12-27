import test from 'node:test';
import assert from 'node:assert/strict';
import { Db, type SessionRow } from '../squad-log/src/db.ts';
import { Sessions, trackedName, type PlayerNow } from '../squad-log/src/sessions.ts';
import { recapCard, statsCard, gameTotals } from '../squad-log/src/recap.ts';
import { parseConfig } from '../squad-log/src/config.ts';
import { duration, inQuietHours, ordinal, weeklyStreak, covered } from '../squad-log/src/time.ts';

const MIN = 60_000;
const SUN = Date.parse('2026-12-27T14:00:00Z');
const rules = { cooldownMs: 60 * MIN, quietStart: 23 * 60, quietEnd: 9 * 60, endWaitMs: 10 * MIN, minSessionMs: 15 * MIN, timezone: 'Europe/London' };

/** Drives the rules minute by minute. State strings: "S:v1/Fortnite B:v1 C" */
function world(start = SUN) {
  const db = new Db(':memory:');
  const s = new Sessions(db, rules);
  const names: Record<string, string> = { S: 'Sam', B: 'Bob', C: 'Cat' };
  let state = '';
  const parse = (): PlayerNow[] => Object.keys(names).map((id) => {
    const part = state.split(' ').find((p) => p.startsWith(id));
    const m = part && /^.:(\w+)?(?:\/(.+))?$/.exec(part);
    return { id, name: names[id]!, channelId: m ? m[1] ?? null : null, games: m && m[2] ? [m[2]] : [] };
  });
  const w = {
    db, s, now: start,
    set(next: string, minutes = 0) { state = next; s.observe(parse(), w.now); w.run(minutes); return w; },
    run(minutes: number) { for (let i = 0; i < minutes; i++) { w.now += MIN; s.observe(parse(), w.now); } return w; },
    jump(minutes: number, next: string) { state = next; w.now += minutes * MIN; s.observe(parse(), w.now); return w; },
    pinged() { return JSON.parse(db.open()?.ping_ids ?? '[]') as string[]; },
    closed() { return db.all<SessionRow>(`SELECT * FROM sessions WHERE status='closed'`); },
    done() { db.run(`UPDATE sessions SET status='done' WHERE status='closed'`); return w; },
  };
  return w;
}

test('solo play without voice does nothing and stores nothing', () => {
  const w = world().set('S:/Fortnite', 60);
  assert.equal(w.db.all('SELECT * FROM sessions').length, 0);
  assert.equal(w.db.all('SELECT * FROM game_time').length, 0);
});

test('joining voice pings the other two; alone means no recap', () => {
  const w = world().set('S:v1');
  assert.deepEqual(w.pinged(), ['B', 'C']);
  w.run(30).set('', 10);
  assert.equal(w.closed().length, 1);
  assert.equal(w.s.deservesRecap(w.closed()[0]!), false);
});

test('second arrival does not ping again', () => {
  const w = world().set('S:v1', 5).set('S:v1 B:v1');
  assert.equal(w.db.open()!.repost, 0);
  assert.equal(w.db.player('B')!.last_ping_at, 0);
});

test('normal Sunday: length, games, lateness', () => {
  const w = world().set('S:v1/Fortnite', 5).set('S:v1/Fortnite B:v1/Fortnite', 25)
    .set('S:v1/Fortnite B:v1/Fortnite C:v1/Fortnite', 60).set('S:v1/Phasmophobia B:v1/Phasmophobia C:v1/Phasmophobia', 30).set('', 10);
  const s = w.closed()[0]!;
  assert.ok(w.s.deservesRecap(s));
  const card = recapCard(w.db, s, rules.timezone);
  assert.equal(card.title, 'Sunday session: 1h 55m');
  assert.match(card.description, /Fortnite 1h 25m, Phasmophobia 30m/);
  assert.match(card.description, /First on: \*\*Sam\*\*\. Last to arrive: \*\*Cat\*\*, 30m later/);
});

test('session ends exactly after the wait, not before', () => {
  const w = world().set('S:v1 B:v1', 20).set('', 9);
  assert.equal(w.closed().length, 0);
  w.run(1);
  assert.equal(w.closed().length, 1);
});

test('5-minute disconnect keeps one session and does not ping', () => {
  const w = world().set('S:v1', 1).set('S:v1 B:v1', 30).set('', 5).set('S:v1 B:v1', 30).set('', 10);
  assert.equal(w.db.all('SELECT * FROM sessions').length, 1);
  assert.equal(duration(w.closed()[0]!.last_together_at! - w.closed()[0]!.started_at!), '1h 5m');
});

test('14 minutes gets no recap, unless there is a moment; 15 does', () => {
  let w = world().set('S:v1 B:v1', 14).set('', 10);
  assert.equal(w.s.deservesRecap(w.closed()[0]!), false);
  w.db.run(`INSERT INTO moments (session_id, author, text, at) VALUES (1,'Bob','x',1)`);
  assert.ok(w.s.deservesRecap(w.closed()[0]!));
  w = world().set('S:v1 B:v1', 15).set('', 10);
  assert.ok(w.s.deservesRecap(w.closed()[0]!));
});

test('two people in different channels is not a session', () => {
  const w = world().set('S:v1 B:v2', 30).set('', 10);
  assert.equal(w.closed()[0]!.started_at, null);
});

test('moving channel together keeps the session', () => {
  const w = world().set('S:v1 B:v1', 20).set('S:v2 B:v1', 1).set('S:v2 B:v2', 20).set('', 10);
  assert.equal(w.closed().length, 1);
  assert.equal(duration(w.closed()[0]!.last_together_at! - w.closed()[0]!.started_at!), '41m');
});

test('someone lingering alone does not stretch the session', () => {
  const w = world().set('S:v1/Fortnite B:v1/Fortnite', 60).set('S:v1/Fortnite', 120).set('', 10);
  const s = w.closed()[0]!;
  assert.match(recapCard(w.db, s, rules.timezone).title, /: 1h$/);
  assert.deepEqual(gameTotals(w.db, s), [['Fortnite', 60 * MIN]]);
});

test('someone who left before the others met is not in the recap', () => {
  const w = world().set('C:v1', 3).set('', 3).set('S:v1 B:v1', 30).set('', 10);
  assert.doesNotMatch(recapCard(w.db, w.closed()[0]!, rules.timezone).description, /Cat/);
});

test('cooldown: rejoining within the hour posts quietly, after it pings again', () => {
  const w = world().set('S:v1', 2).set('', 20).set('S:v1');
  assert.deepEqual(w.pinged(), []);
  w.run(2).set('', 45).set('S:v1');
  assert.deepEqual(w.pinged(), ['B', 'C']);
});

test('missed each other: a different person arriving to an empty channel pings', () => {
  const w = world().set('S:v1', 2).set('', 5).set('B:v1');
  assert.deepEqual(w.pinged(), ['S', 'C']);
  assert.equal(w.db.open()!.repost, 1);
});

test('quiet hours and /pings off', () => {
  const night = world(Date.parse('2026-12-27T23:30:00Z')).set('S:v1');
  assert.deepEqual(night.pinged(), []);
  const w = world().set('');
  w.db.run(`UPDATE players SET pings=0 WHERE id='B'`);
  assert.deepEqual(w.set('S:v1').pinged(), ['C']);
});

test('restart: short gap carries on, leavers are timed from last seen', () => {
  const w = world().set('S:v1 B:v1', 30).jump(6, 'S:v1 B:v1').run(10).jump(6, 'S:v1').run(1);
  assert.equal(w.db.all('SELECT * FROM sessions').length, 1);
  assert.equal(duration(w.db.open()!.last_together_at! - w.db.open()!.started_at!), '46m');
});

test('restart: long gap finishes the old session at the last known time', () => {
  const w = world().set('S:v1/Fortnite B:v1/Fortnite', 30).jump(300, 'S:v1 B:v1');
  assert.equal(w.closed().length, 1);
  assert.match(recapCard(w.db, w.closed()[0]!, rules.timezone).title, /: 30m$/);
  assert.ok(w.db.open());
});

test('restart: short gap with everyone gone ends 10 minutes after last seen', () => {
  const w = world().set('S:v1 B:v1', 30).jump(6, '');
  assert.equal(w.closed().length, 0);
  assert.equal(w.run(4).closed().length, 1);
});

test('streaks count weeks, across a clock change and past midnight', () => {
  const w = world(Date.parse('2026-10-18T13:00:00Z'));
  for (let i = 0; i < 4; i++) { w.set('S:v1 B:v1', 30).set('', 10); if (i < 3) { w.done(); w.now += 7 * 1440 * MIN - 40 * MIN; } }
  assert.match(recapCard(w.db, w.closed()[0]!, rules.timezone).description, /4th Sunday in a row/);
  const late = world(Date.parse('2026-12-27T22:50:00Z')).set('S:v1 B:v1', 120).set('', 10);
  assert.match(recapCard(late.db, late.closed()[0]!, rules.timezone).title, /^Sunday session: 2h$/);
});

test('stats add up', () => {
  const w = world().set('S:v1/Fortnite B:v1/Fortnite', 60).set('', 10).done().set('S:v1/Fortnite C:v1', 30).set('', 10).done();
  const d = statsCard(w.db).description;
  assert.match(d, /2 sessions, 1h 30m together/);
  assert.match(d, /Fortnite: 1h 30m/);
  assert.match(d, /Sam\*\*: 1h 30m over 2 sessions/);
  assert.match(d, /Cat\*\*: 30m over 1 session/);
});

test('/up clears on joining voice or after two hours', () => {
  const w = world().set('');
  w.db.run('INSERT INTO ups (player_id, until) VALUES (?, ?)', 'S', w.now + 120 * MIN);
  w.run(119); assert.equal(w.db.up('S')!.cleared, 0);
  w.run(1); assert.equal(w.db.up('S')!.cleared, 1);
});

test('huge moment lists stay inside Discord limits', () => {
  const w = world().set('S:v1 B:v1', 30);
  for (let i = 0; i < 60; i++) w.db.run('INSERT INTO moments (session_id, author, text, at) VALUES (1,?,?,1)', 'Bob', '*'.repeat(200));
  const d = recapCard(w.db, w.db.open()!, rules.timezone).description;
  assert.ok(d.length <= 4096, String(d.length)); assert.match(d, /and \d+ more/);
});

test('names, times and settings', () => {
  const games = ['Fortnite', 'Slay the Spire', 'Sea of Thieves'];
  assert.equal(trackedName('FORTNITE®', games), 'Fortnite');
  assert.equal(trackedName('Sea of Thieves: Season 20', games), 'Sea of Thieves');
  assert.equal(trackedName('Slay the Spire 2', games), undefined);
  assert.equal(trackedName('Spotify', games), undefined);
  assert.equal(inQuietHours(Date.parse('2026-07-01T22:30:00Z'), 'Europe/London', 1380, 540), true);
  assert.equal(inQuietHours(SUN, 'Europe/London', 540, 540), false);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 112].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '112th']);
  assert.equal(weeklyStreak('2026-12-27', new Set(['2026-12-27', '2026-12-20', '2026-12-06'])), 2);
  assert.equal(covered([{ start: 0, end: 5 }, { start: 3, end: 8 }, { start: 20, end: 30 }], { start: 1, end: 25 }), 12);
  assert.throws(() => parseConfig({}), /No bot token/);
  assert.throws(() => parseConfig({ token: 'x', player_ids: 'Sam' }), /isn't a Discord ID/);
  assert.throws(() => parseConfig({ token: 'x', timezone: 'Atlantis' }), /time zone/);
});
