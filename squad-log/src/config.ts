import { readFileSync } from 'node:fs';

export interface Config {
  token: string;
  channel: string;
  games: string[];
  cooldownMs: number;
  quietStart: number; // minutes after midnight
  quietEnd: number;
  endWaitMs: number;
  minSessionMs: number;
  timezone: string;
  playerIds: string[]; // empty = every human on the server
  serverId: string | null;
}

/** A problem the owner can fix in the settings, shown without a stack trace. */
export class SetupError extends Error {}

const MINUTE = 60_000;

function clock(value: unknown, name: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value));
  if (!m) throw new SetupError(`"${name}" should be a 24-hour time such as 23:00.`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function ids(value: unknown, name: string): string[] {
  const parts = String(value ?? '').split(/[\s,;]+/).filter(Boolean);
  for (const p of parts) {
    if (!/^\d{17,20}$/.test(p)) {
      throw new SetupError(`"${name}" contains "${p}", which isn't a Discord ID (17 to 20 digits).`);
    }
  }
  return parts;
}

export function parseConfig(o: Record<string, unknown>): Config {
  const token = String(o.token ?? '').trim();
  if (!token) throw new SetupError('No bot token yet. Paste it into the Configuration tab, save, then start again.');
  const timezone = String(o.timezone ?? 'Europe/London').trim();
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
  } catch {
    throw new SetupError(`"${timezone}" isn't a time zone I know. Try Europe/London.`);
  }
  const games = (Array.isArray(o.games) ? o.games : []).map((g) => String(g).trim()).filter(Boolean);
  return {
    token,
    channel: String(o.channel ?? 'game-sessions').trim().replace(/^#/, '').toLowerCase(),
    games,
    cooldownMs: Number(o.ping_cooldown_minutes ?? 60) * MINUTE,
    quietStart: clock(o.quiet_start ?? '23:00', 'Quiet hours start'),
    quietEnd: clock(o.quiet_end ?? '09:00', 'Quiet hours end'),
    endWaitMs: Number(o.end_wait_minutes ?? 10) * MINUTE,
    minSessionMs: Number(o.min_session_minutes ?? 15) * MINUTE,
    timezone,
    playerIds: ids(o.player_ids, 'Player IDs'),
    serverId: ids(o.server_id, 'Server ID')[0] ?? null,
  };
}

export function loadConfig(path: string): Config {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new SetupError(`Can't read the settings at ${path}.`);
  }
  return parseConfig(JSON.parse(raw));
}
