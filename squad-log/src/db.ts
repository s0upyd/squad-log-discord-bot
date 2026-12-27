import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export interface SessionRow {
  id: number;
  opened_at: number;
  started_at: number | null; // first time two people shared a voice channel
  last_together_at: number | null;
  together: number;
  last_seen_at: number;
  empty_since: number | null;
  status: 'open' | 'closed' | 'done';
  live_message_id: string | null;
  recap_message_id: string | null;
  opener_name: string;
  ping_ids: string; // JSON array
  repost: number;
}
export interface PlayerRow { id: string; name: string; pings: number; last_ping_at: number }
export interface AttendanceRow { session_id: number; player_id: string; joined_at: number; left_at: number | null }
export interface GameRow { session_id: number; player_id: string; game: string; started_at: number; ended_at: number | null }
export interface MomentRow { id: number; session_id: number; author: string; text: string; file: string | null; at: number }
export interface UpRow { player_id: string; message_id: string | null; until: number; cleared: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  pings INTEGER NOT NULL DEFAULT 1, last_ping_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, opened_at INTEGER NOT NULL, started_at INTEGER, last_together_at INTEGER,
  together INTEGER NOT NULL DEFAULT 0, last_seen_at INTEGER NOT NULL, empty_since INTEGER,
  status TEXT NOT NULL DEFAULT 'open', live_message_id TEXT, recap_message_id TEXT,
  opener_name TEXT NOT NULL DEFAULT '', ping_ids TEXT NOT NULL DEFAULT '[]', repost INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attendance (
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL, joined_at INTEGER NOT NULL, left_at INTEGER);
CREATE TABLE IF NOT EXISTS game_time (
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL, game TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  author TEXT NOT NULL, text TEXT NOT NULL, file TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ups (
  player_id TEXT PRIMARY KEY, message_id TEXT, until INTEGER NOT NULL, cleared INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS attendance_session ON attendance(session_id);
CREATE INDEX IF NOT EXISTS game_session ON game_time(session_id);
CREATE INDEX IF NOT EXISTS moment_session ON moments(session_id);
`;

export class Db {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;');
    if (path !== ':memory:') this.#db.exec('PRAGMA journal_mode = WAL;');
    this.#db.exec(SCHEMA);
  }

  close(): void { this.#db.close(); }

  all<T>(sql: string, ...args: SQLInputValue[]): T[] { return this.#db.prepare(sql).all(...args) as T[]; }
  get<T>(sql: string, ...args: SQLInputValue[]): T | undefined { return this.#db.prepare(sql).get(...args) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]): number { return Number(this.#db.prepare(sql).run(...args).lastInsertRowid); }

  transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }

  session(id: number) { return this.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', id); }
  open() { return this.get<SessionRow>(`SELECT * FROM sessions WHERE status = 'open'`); }
  latestDone() { return this.get<SessionRow>(`SELECT * FROM sessions WHERE status = 'done' ORDER BY started_at DESC LIMIT 1`); }
  player(id: string) { return this.get<PlayerRow>('SELECT * FROM players WHERE id = ?', id); }
  attendance(id: number) { return this.all<AttendanceRow>('SELECT * FROM attendance WHERE session_id = ? ORDER BY joined_at, rowid', id); }
  games(id: number) { return this.all<GameRow>('SELECT * FROM game_time WHERE session_id = ? ORDER BY started_at, rowid', id); }
  moments(id: number) { return this.all<MomentRow>('SELECT * FROM moments WHERE session_id = ? ORDER BY id', id); }
  up(id: string) { return this.get<UpRow>('SELECT * FROM ups WHERE player_id = ?', id); }

  savePlayer(id: string, name: string): void {
    this.run(`INSERT INTO players (id, name) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name WHERE name <> excluded.name`, id, name);
  }
}
