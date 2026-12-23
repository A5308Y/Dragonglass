import { projectReviewQueue } from "./project-review";
import type { GtdSnapshot } from "./types";
import { addLocalDays, localDate } from "../utils/date";

/** How long a look at a Project lasts. There is no review day: each Project has its own week. */
export const REVIEW_INTERVAL_DAYS = 7;

/** Which Projects this device put off with "Not now" in the Project Review, by id, until which day. */
export const REVIEW_PUT_OFF_KEY = "dragonglass-review-put-off";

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

/** The active Project trees due for a look, those put off with "Not now" until a later day apart. */
export function dueReviews(snapshot: GtdSnapshot, putOff: Readonly<Record<string, string>>, today: string): { due: string[]; later: string[] } {
  const all = projectReviewQueue(snapshot, reviewedSince(today));
  const waits = (id: string) => (putOff[id] ?? "") > today;
  return { due: all.filter((id) => !waits(id)), later: all.filter(waits) };
}

/**
 * Whether the last due Project has just been reviewed and that should be recorded: it is not
 * recorded for today yet, something was reviewed today, and nothing is due any more.
 */
export function weeklyReviewFinished(snapshot: GtdSnapshot, lastWeeklyReview: string, today = localDate()): boolean {
  if (lastWeeklyReview === today || weeklyReviewDue(snapshot, today)) return false;
  return snapshot.projects.some((project) => project.reviewed === today && (project.status === "active" || project.status === "completed"));
}
