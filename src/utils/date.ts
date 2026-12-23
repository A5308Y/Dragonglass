// Dates are stored as ISO and shown the German way; the helpers live in obsidian-elm-kit.
export { addLocalDays, displayDate, displayDateTime, isOverdue, localDate, localDateTime, parseDateOnly } from "obsidian-elm-kit";

/** Whole days from one day to a later one; 0 when either is no date. */
export function daysBetween(from: string, to: string): number {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  return Number.isNaN(start) || Number.isNaN(end) ? 0 : Math.max(0, Math.round((end - start) / 86_400_000));
}
