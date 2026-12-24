import type { Mood } from "./theme";

/** Views where something is worked through, rather than looked at. */
const WORK_VIEWS = new Set(["action-board", "inbox", "projects", "project-review", "someday-review", "feeds", "brainstorm", "checklists"]);

/** What the music should fit, or `null` for silence. */
export function moodOf(viewType: string | null, sitting: { running: boolean; quiet: boolean }): Mood | null {
  if (!viewType?.startsWith("dragonglass-") || (sitting.running && sitting.quiet)) return null;
  if (sitting.running) return "sitting";
  return WORK_VIEWS.has(viewType.slice("dragonglass-".length)) ? "work" : "today";
}

/** Every item once in a random order, and never the one that just played first. */
export function shuffled<T>(items: readonly T[], last: T | null, random: () => number): T[] {
  const deck = [...items];
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [deck[index], deck[other]] = [deck[other]!, deck[index]!];
  }
  if (deck.length > 1 && deck[0] === last) deck.push(deck.shift()!);
  return deck;
}

/** How long a track plays before the next one: whole loops, about two and a half minutes. */
export function playingTime(loop: number): number {
  return loop * Math.max(1, Math.round(150 / loop));
}
