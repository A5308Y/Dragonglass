/**
 * The reading list: Next Actions in the reading context (setting `feeds.readingContext`), which
 * Read in the Feeds view and + Read on a newsletter make with one click each. They pile up faster
 * than they are read, so "Keep the newest" cancels all but the newest few.
 *
 * Only Next Actions count. One in focus was chosen on purpose and stays, as do Scheduled and
 * Waiting ones; none of them take one of the places kept.
 */

import type { Action } from "./types";

/** How many of the newest reading Actions "Keep the newest" leaves open. */
export const READING_LIST_KEEP = 5;

/** The reading Actions to cancel, oldest first: every Next Action in the context past the newest `keep`. */
export function readingActionsToCancel(actions: readonly Action[], context: string, keep = READING_LIST_KEEP): Action[] {
  const wanted = context.trim();
  if (!wanted) return [];
  const newestFirst = actions
    .filter((action) => action.status === "next" && !action.focus && action.context?.trim() === wanted)
    // The day made, then the ULID, which counts up with time, for Actions made the same day.
    .sort((left, right) => right.created.localeCompare(left.created) || right.id.localeCompare(left.id));
  return newestFirst.slice(Math.max(0, keep)).reverse();
}
