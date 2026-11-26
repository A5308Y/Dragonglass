export function localDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The local day and wall-clock time, e.g. `2026-09-14 08:30`. */
export function localDateTime(date: Date): string {
  return `${localDate(date)} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * A stored day, or a text that starts with one, written the German way for reading:
 * `2026-11-26` reads `26.11.2026`, `2026-11-26 08:30` and `2026-11-26T08:30` read
 * `26.11.2026 08:30`. Anything else comes back as it is. Stored and compared dates keep
 * the ISO form; `Gtd.Date.display` does the same in Elm.
 */
export function displayDate(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2})[^\s]*)?/, (_match, year: string, month: string, day: string, time?: string) =>
    `${day}.${month}.${year}${time ? ` ${time}` : ""}`);
}

/** A moment as local day and time, the German way: `26.11.2026 08:30`. */
export function displayDateTime(date: Date): string {
  return displayDate(localDateTime(date));
}

export function addLocalDays(value: string, amount: number): string {
  const parsed = parseDateOnly(value);
  if (!parsed) return value;
  parsed.setDate(parsed.getDate() + amount);
  return localDate(parsed);
}

export function parseDateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

export function isOverdue(value: string | undefined, today = localDate()): boolean {
  return Boolean(value && value < today);
}
