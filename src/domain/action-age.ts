import type { Action } from "./types";
import { parseDateOnly } from "../utils/date";

/** Younger Next Actions say nothing: a few weeks on the list is normal. */
const NOTICEABLE_DAYS = 28;
/** From here on it is worth asking whether the Action is still wanted. */
const DOUBTFUL_DAYS = 84;
/** Actions this long are often really several. */
const LONG_MINUTES = 60;

/** Whole days since the Action was created, or `null` when it isn't a Next Action. */
function openDays(action: Action, today: string): number | null {
  if (action.status !== "next") return null;
  const from = parseDateOnly(action.created);
  const to = parseDateOnly(today);
  // Rounded, since a day is an hour shorter or longer when the clocks change.
  return from && to ? Math.round((to.getTime() - from.getTime()) / 86_400_000) : null;
}

/**
 * How long a Next Action has been open, once that says something: `6 weeks`, `4 months`. Only
 * ever a hint: it marks nothing as needing attention and holds nothing up, the Weekly Review
 * least of all.
 */
export function openFor(action: Action, today: string): string | undefined {
  const days = openDays(action, today);
  if (days === null || days < NOTICEABLE_DAYS) return undefined;
  const months = Math.floor(days / 30.44);
  if (days < DOUBTFUL_DAYS) return `${Math.floor(days / 7)} weeks`;
  return months < 24 ? `${Math.max(2, months)} months` : `${Math.floor(months / 12)} years`;
}

/** What might get an old Action moving, for the Project Review to show beside its age. */
export function ageSuggestion(action: Action, today: string): string | undefined {
  const days = openDays(action, today);
  if (days === null || days < NOTICEABLE_DAYS) return undefined;
  if ((action.estimate ?? 0) >= LONG_MINUTES || action.energy === "high") return "maybe a smaller first step?";
  return days >= DOUBTFUL_DAYS ? "still worth doing?" : undefined;
}
