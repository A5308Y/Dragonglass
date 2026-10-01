// Calendar-day arithmetic on "YYYY-MM-DD" strings. Everything here is pure and
// works in UTC so DST changes never shift a day.

export type Day = string; // "YYYY-MM-DD"
export type Month = string; // "YYYY-MM"

export interface DayRange {
  start: Day; // inclusive
  end: Day; // inclusive
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(value: string): value is Day {
  return DAY_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function addDays(day: Day, n: number): Day {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function monthOf(day: Day): Month {
  return day.slice(0, 7);
}

export function localDay(date: Date): Day {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function inRange(day: Day, range: DayRange): boolean {
  return day >= range.start && day <= range.end;
}

/**
 * Which days to fetch on this run. A first run fetches `initialDays`; later
 * runs go back `overlapDays` before the last sync, because Oura revises recent
 * nights after the fact.
 */
export function syncWindow(
  today: Day,
  lastSyncDay: Day | null,
  initialDays: number,
  overlapDays: number,
): DayRange {
  const start =
    lastSyncDay === null
      ? addDays(today, -(initialDays - 1))
      : minDay(addDays(lastSyncDay, -overlapDays), addDays(today, -overlapDays));
  return { start, end: today };
}

/** Every month touched by the range, in order. */
export function monthsIn(range: DayRange): Month[] {
  const months: Month[] = [];
  let cursor = `${monthOf(range.start)}-01`;
  while (monthOf(cursor) <= monthOf(range.end)) {
    months.push(monthOf(cursor));
    cursor = addMonth(cursor);
  }
  return months;
}

/** Split a range into consecutive chunks of at most `size` days. */
export function chunk(range: DayRange, size: number): DayRange[] {
  const chunks: DayRange[] = [];
  let start = range.start;
  while (start <= range.end) {
    const end = minDay(addDays(start, size - 1), range.end);
    chunks.push({ start, end });
    start = addDays(end, 1);
  }
  return chunks;
}

function minDay(a: Day, b: Day): Day {
  return a < b ? a : b;
}

function addMonth(firstOfMonth: Day): Day {
  const d = new Date(`${firstOfMonth}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}
