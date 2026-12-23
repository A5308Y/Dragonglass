import { projectReviewQueue } from "./project-review";
import type { GtdSnapshot } from "./types";
import { addLocalDays, localDate } from "../utils/date";

/** How long a look at a Project lasts. There is no review day: each Project has its own week. */
export const REVIEW_INTERVAL_DAYS = 7;

/** The first day whose reviews still count on `today`: a Project last looked at before it is due. */
export function reviewedSince(today: string): string {
  return addLocalDays(today, 1 - REVIEW_INTERVAL_DAYS);
}

/** The day a Project last looked at on `day` falls due again. */
export function nextReviewDay(day: string): string {
  return addLocalDays(day, REVIEW_INTERVAL_DAYS);
}

/** Whether some active Project tree is due for a look. */
export function weeklyReviewDue(snapshot: GtdSnapshot, today = localDate()): boolean {
  return projectReviewQueue(snapshot, reviewedSince(today)).length > 0;
}

/**
 * Whether the last due Project has just been reviewed and that should be recorded: it is not
 * recorded for today yet, something was reviewed today, and nothing is due any more.
 */
export function weeklyReviewFinished(snapshot: GtdSnapshot, lastWeeklyReview: string, today = localDate()): boolean {
  if (lastWeeklyReview === today || weeklyReviewDue(snapshot, today)) return false;
  return snapshot.projects.some((project) => project.reviewed === today && (project.status === "active" || project.status === "completed"));
}
