import type { Config } from './config.ts';
import type { Db, SessionRow } from './db.ts';
import { inQuietHours } from './time.ts';

export interface PlayerNow {
  id: string;
  name: string;
  channelId: string | null; // voice channel, or null when not in voice
  games: string[];
}

export type Rules = Pick<Config, 'cooldownMs' | 'quietStart' | 'quietEnd' | 'endWaitMs' | 'minSessionMs' | 'timezone'>;

/** Longer than this without a look at Discord means we were offline. */
const OFFLINE_MS = 2 * 60_000;
/** Everyone dropping for less than this is a blip, not a fresh arrival. */
const BLIP_MS = 2 * 60_000;
export const UP_MS = 2 * 60 * 60_000;

/**
 * Turns "who is where right now" into sessions. It is handed the whole picture each time and works
 * out what changed, so a restart or dropped connection is just a longer gap between two looks.
 */
export class Sessions {
  #db: Db;
  #rules: Rules;

  constructor(db: Db, rules: Rules) {
    this.#db = db;
    this.#rules = rules;
  }

  observe(players: PlayerNow[], now: number, quietStart = false): void {
    this.#db.transaction(() => this.#observe(players, now, quietStart));
  }

  #observe(players: PlayerNow[], now: number, starting: boolean): void {
    const db = this.#db;
    for (const p of players) db.savePlayer(p.id, p.name);
    const inVoice = players.filter((p) => p.channelId);

    for (const p of inVoice) db.run('UPDATE ups SET cleared = 1 WHERE player_id = ?', p.id);
    db.run('UPDATE ups SET cleared = 1 WHERE until <= ?', now);

    let s = db.open();
    if (s && now - s.last_seen_at > this.#rules.endWaitMs) {
      // Offline too long to know what happened, so finish the old session at the last known moment.
      this.#closeEveryone(s.id, s.last_seen_at);
      this.#finish(s);
      s = undefined;
    }
    if (!s && !inVoice.length) return;

    const fresh = !s;
    if (!s) {
      const id = db.run('INSERT INTO sessions (opened_at, last_seen_at, opener_name) VALUES (?, ?, ?)',
        now, now, inVoice[0]!.name);
      s = db.session(id)!;
    }
    // After a short outage, anyone missing is treated as leaving when we last saw them.
    const changedAt = now - s.last_seen_at > OFFLINE_MS ? s.last_seen_at : now;

    const present = new Set(db.attendance(s.id).filter((a) => a.left_at === null).map((a) => a.player_id));
    const here = new Set(inVoice.map((p) => p.id));
    for (const id of present) {
      if (here.has(id)) continue;
      db.run('UPDATE attendance SET left_at = ? WHERE session_id = ? AND player_id = ? AND left_at IS NULL', changedAt, s.id, id);
      db.run('UPDATE game_time SET ended_at = ? WHERE session_id = ? AND player_id = ? AND ended_at IS NULL', changedAt, s.id, id);
    }
    const arrivals = inVoice.filter((p) => !present.has(p.id));
    for (const p of arrivals) {
      db.run('INSERT INTO attendance (session_id, player_id, joined_at) VALUES (?, ?, ?)', s.id, p.id, now);
    }
    this.#games(s.id, inVoice, now, changedAt);
    this.#together(s, inVoice, now, changedAt);

    if (arrivals.length && (fresh || (s.empty_since !== null && now - s.empty_since >= BLIP_MS))) {
      this.#announce(s, players, arrivals, now, fresh, starting);
    }

    const emptySince = inVoice.length ? null : (s.empty_since ?? changedAt);
    db.run('UPDATE sessions SET empty_since = ?, last_seen_at = ? WHERE id = ?', emptySince, now, s.id);
    if (emptySince !== null && now - emptySince >= this.#rules.endWaitMs) this.#finish(db.session(s.id)!);
  }

  #games(sessionId: number, inVoice: PlayerNow[], now: number, changedAt: number): void {
    const db = this.#db;
    const running = db.games(sessionId).filter((g) => g.ended_at === null);
    for (const p of inVoice) {
      const mine = running.filter((g) => g.player_id === p.id);
      for (const g of mine) {
        if (p.games.includes(g.game)) continue;
        db.run(`UPDATE game_time SET ended_at = ? WHERE session_id = ? AND player_id = ? AND game = ? AND ended_at IS NULL`,
          changedAt, sessionId, p.id, g.game);
      }
      for (const game of new Set(p.games)) {
        if (mine.some((g) => g.game === game)) continue;
        db.run('INSERT INTO game_time (session_id, player_id, game, started_at) VALUES (?, ?, ?, ?)', sessionId, p.id, game, now);
      }
    }
  }

  #together(s: SessionRow, inVoice: PlayerNow[], now: number, changedAt: number): void {
    const channels = inVoice.map((p) => p.channelId);
    const together = new Set(channels).size < channels.length;
    if (s.together) this.#db.run('UPDATE sessions SET last_together_at = ? WHERE id = ?', together ? now : changedAt, s.id);
    if (together) {
      this.#db.run('UPDATE sessions SET started_at = COALESCE(started_at, ?), last_together_at = ? WHERE id = ?', now, now, s.id);
    }
    this.#db.run('UPDATE sessions SET together = ? WHERE id = ?', together ? 1 : 0, s.id);
  }

  /** Someone has turned up to an empty voice channel. Decide who, if anyone, to ping. */
  #announce(s: SessionRow, players: PlayerNow[], arrivals: PlayerNow[], now: number, fresh: boolean, starting: boolean): void {
    const targets = starting || !arrivals.some((p) => this.mayPing(p.id, now)) ? [] : this.targets(players);
    if (targets.length) for (const p of arrivals) this.markPinged(p.id, now);
    if (!fresh && !targets.length) return; // nothing new to say, so just update the existing message
    this.#db.run('UPDATE sessions SET opener_name = ?, ping_ids = ?, repost = ? WHERE id = ?',
      arrivals[0]!.name, JSON.stringify(targets), fresh ? 0 : 1, s.id);
  }

  mayPing(playerId: string, now: number): boolean {
    const r = this.#rules;
    if (inQuietHours(now, r.timezone, r.quietStart, r.quietEnd)) return false;
    return now - (this.#db.player(playerId)?.last_ping_at ?? 0) >= r.cooldownMs;
  }

  markPinged(playerId: string, now: number): void {
    this.#db.run('UPDATE players SET last_ping_at = ? WHERE id = ?', now, playerId);
  }

  /** People who aren't in voice and haven't switched pings off. */
  targets(players: PlayerNow[], except?: string): string[] {
    return players
      .filter((p) => !p.channelId && p.id !== except && this.#db.player(p.id)?.pings !== 0)
      .map((p) => p.id);
  }

  #closeEveryone(id: number, at: number): void {
    this.#db.run('UPDATE attendance SET left_at = ? WHERE session_id = ? AND left_at IS NULL', at, id);
    this.#db.run('UPDATE game_time SET ended_at = ? WHERE session_id = ? AND ended_at IS NULL', at, id);
  }

  #finish(s: SessionRow): void {
    this.#db.run(`UPDATE sessions SET status = 'closed', together = 0 WHERE id = ?`, s.id);
  }

  /** Worth a recap: two people together for long enough, or someone saved a moment. */
  deservesRecap(s: SessionRow): boolean {
    if (s.started_at === null || s.last_together_at === null) return false;
    return s.last_together_at - s.started_at >= this.#rules.minSessionMs || this.#db.moments(s.id).length > 0;
  }

  /** The session a new moment belongs to: the current one if it has started, otherwise the latest finished one. */
  forMoment(): SessionRow | undefined {
    const open = this.#db.open();
    if (open?.started_at) return open;
    const closed = this.#db.get<SessionRow>(
      `SELECT * FROM sessions WHERE status = 'closed' AND started_at IS NOT NULL ORDER BY id DESC LIMIT 1`);
    return closed ?? this.#db.latestDone();
  }
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Match what Discord reports to the tracked list, ignoring case and punctuation. */
export function trackedName(reported: string, tracked: string[]): string | undefined {
  const name = plain(reported);
  return tracked.find((g) => plain(g) === name)
    ?? tracked.find((g) => plain(g) && name.startsWith(plain(g)) && !/^\p{N}/u.test(name.slice(plain(g).length)));
}
