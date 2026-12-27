export function duration(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function weekday(at: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long' }).format(at);
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(at: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function minuteOfDay(at: number, tz: string): number {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
}

export function inQuietHours(at: number, tz: string, start: number, end: number): boolean {
  if (start === end) return false;
  const now = minuteOfDay(at, tz);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

/** Weeks in a row, ending at `date`, that appear in `dates`. */
export function weeklyStreak(date: string, dates: Set<string>): number {
  let count = 0;
  const day = new Date(`${date}T00:00:00Z`);
  while (dates.has(day.toISOString().slice(0, 10))) {
    count++;
    day.setUTCDate(day.getUTCDate() - 7);
  }
  return count;
}

export interface Span { start: number; end: number }

/** Total time covered by the spans, counting overlaps once and ignoring anything outside the window. */
export function covered(spans: Span[], window: Span): number {
  const clipped = spans
    .map((s) => ({ start: Math.max(s.start, window.start), end: Math.min(s.end, window.end) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
  let total = 0;
  let reached = -Infinity;
  for (const s of clipped) {
    const from = Math.max(s.start, reached);
    if (s.end > from) total += s.end - from;
    reached = Math.max(reached, s.end);
  }
  return total;
}
