import { escapeMarkdown } from 'discord.js';
import type { Db, SessionRow } from './db.ts';
import { covered, duration, localDate, ordinal, weekday, weeklyStreak, type Span } from './time.ts';

export interface Card { title: string; description: string }

const stamp = (ms: number, style: string) => `<t:${Math.floor(ms / 1000)}:${style}>`;
const bold = (name: string) => `**${escapeMarkdown(name)}**`;

function windowOf(s: SessionRow): Span {
  return { start: s.started_at ?? s.opened_at, end: s.last_together_at ?? s.opened_at };
}

/** Time per game, longest first. A game counts while at least one person is playing it. */
export function gameTotals(db: Db, s: SessionRow): [string, number][] {
  const window = windowOf(s);
  const spans = new Map<string, Span[]>();
  for (const g of db.games(s.id)) {
    const list = spans.get(g.game) ?? [];
    list.push({ start: g.started_at, end: g.ended_at ?? window.end });
    spans.set(g.game, list);
  }
  return [...spans]
    .map(([game, list]): [string, number] => [game, covered(list, window)])
    .filter(([, ms]) => ms >= 60_000)
    .sort((a, b) => b[1] - a[1]);
}

export function liveCard(db: Db, s: SessionRow): Card {
  const here = db.attendance(s.id).filter((a) => a.left_at === null);
  const games = db.games(s.id).filter((g) => g.ended_at === null);
  if (!here.length) {
    return { title: 'Nobody on right now', description: 'Jump back into voice to carry on.' };
  }
  const lines = here.map((a) => {
    const playing = games.filter((g) => g.player_id === a.player_id).map((g) => g.game);
    const name = bold(db.player(a.player_id)?.name ?? 'Someone');
    return `${name}${playing.length ? ` is playing ${playing.join(' and ')}` : ' is in voice'}, on since ${stamp(a.joined_at, 't')}`;
  });
  const moments = db.moments(s.id).length;
  if (moments) lines.push('', `${moments} ${moments === 1 ? 'moment' : 'moments'} saved for the recap`);
  return { title: here.length === 1 ? 'One on, waiting for company' : `${here.length} on now`, description: lines.join('\n') };
}

export function recapCard(db: Db, s: SessionRow, tz: string): Card {
  const window = windowOf(s);
  const lines: string[] = [];

  const games = gameTotals(db, s);
  lines.push(games.length ? games.map(([g, ms]) => `${escapeMarkdown(g)} ${duration(ms)}`).join(', ') : 'No tracked games spotted');

  // Only people who overlapped with the session count, so someone who came and went before or after isn't listed.
  const firstJoin = new Map<string, number>();
  for (const a of db.attendance(s.id)) {
    if (a.joined_at > window.end || (a.left_at ?? window.end) < window.start) continue;
    if (!firstJoin.has(a.player_id)) firstJoin.set(a.player_id, a.joined_at);
  }
  const arrivals = [...firstJoin].sort((a, b) => a[1] - b[1]);
  const name = (id: string) => bold(db.player(id)?.name ?? 'Someone');
  lines.push(`Who: ${arrivals.map(([id]) => name(id)).join(', ')}`);
  const first = arrivals[0];
  const last = arrivals.at(-1);
  if (first && last && last[1] - first[1] >= 5 * 60_000) {
    lines.push(`First on: ${name(first[0])}. Last to arrive: ${name(last[0])}, ${duration(last[1] - first[1])} later`);
  }

  const date = localDate(window.start, tz);
  const dates = new Set(db.all<{ started_at: number }>(
    `SELECT started_at FROM sessions WHERE status = 'done' AND started_at IS NOT NULL AND started_at <= ?`, window.start)
    .map((r) => localDate(r.started_at, tz)));
  dates.add(date);
  const streak = weeklyStreak(date, dates);
  const day = weekday(window.start, tz);
  if (streak >= 2) lines.push(`${ordinal(streak)} ${day} in a row`);

  const moments = db.moments(s.id);
  if (moments.length) {
    lines.push('', '**Moments**');
    let used = lines.join('\n').length;
    for (const [i, m] of moments.entries()) {
      const line = m.text
        ? `“${escapeMarkdown(m.text)}” (${escapeMarkdown(m.author)})`
        : `Screenshot from ${escapeMarkdown(m.author)}`;
      if (used + line.length > 3800) {
        lines.push(`…and ${moments.length - i} more`);
        break;
      }
      used += line.length + 1;
      lines.push(line);
    }
  }
  return { title: `${day} session: ${duration(window.end - window.start)}`, description: lines.join('\n') };
}

export function statsCard(db: Db): Card {
  const sessions = db.all<SessionRow>(`SELECT * FROM sessions WHERE status = 'done'`);
  if (!sessions.length) return { title: 'Squad stats', description: 'No finished sessions yet.' };
  let total = 0;
  const games = new Map<string, number>();
  const people = new Map<string, { ms: number; sessions: number }>();
  for (const s of sessions) {
    const window = windowOf(s);
    total += window.end - window.start;
    for (const [g, ms] of gameTotals(db, s)) games.set(g, (games.get(g) ?? 0) + ms);
    const spans = new Map<string, Span[]>();
    for (const a of db.attendance(s.id)) {
      spans.set(a.player_id, [...(spans.get(a.player_id) ?? []), { start: a.joined_at, end: a.left_at ?? window.end }]);
    }
    for (const [id, list] of spans) {
      const ms = covered(list, window);
      if (!ms) continue;
      const p = people.get(id) ?? { ms: 0, sessions: 0 };
      people.set(id, { ms: p.ms + ms, sessions: p.sessions + 1 });
    }
  }
  const count = (n: number) => `${n} ${n === 1 ? 'session' : 'sessions'}`;
  const lines = [`${count(sessions.length)}, ${duration(total)} together`, '', '**Games**'];
  const byGame = [...games].sort((a, b) => b[1] - a[1]);
  lines.push(...(byGame.length ? byGame.map(([g, ms]) => `${escapeMarkdown(g)}: ${duration(ms)}`) : ['None spotted yet']));
  lines.push('', '**People**');
  for (const [id, p] of [...people].sort((a, b) => b[1].ms - a[1].ms)) {
    lines.push(`${bold(db.player(id)?.name ?? 'Someone')}: ${duration(p.ms)} over ${count(p.sessions)}`);
  }
  return { title: 'Squad stats', description: lines.join('\n').slice(0, 4000) };
}
