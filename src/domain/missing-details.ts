import { belongsToCurrentWork } from "./next-move";
import type { Action, Project } from "./types";

/**
 * Details left out when something was captured, which the suggestions and Quick wins would use:
 * an Action's energy level, mode or estimate, and a Project's Desired outcome. The boards can list
 * what lacks one, and "What to do next?" now and then offers one such list.
 */
export const ACTION_DETAILS = ["energy", "mode", "estimate"] as const;
export type ActionDetail = (typeof ACTION_DETAILS)[number];
export type MissingDetail = ActionDetail | "outcome";

/** In the order they take turns. */
export const MISSING_DETAILS = ["energy", "outcome", "mode", "estimate"] as const satisfies readonly MissingDetail[];

/** Fewer than this aren't worth an offer in "What to do next?". */
export const FILL_IN_AT_LEAST = 3;

export interface FillIn {
  detail: MissingDetail;
  count: number;
}

/**
 * Whether a Next Action of current work lacks the detail. The reading list doesn't count: its
 * Actions are made in one click and picked by themselves. `isMissing` in `Gtd/Detail.elm` and
 * `missingActions` in `ActionBoard.elm` copy this rule for the board's list: change both together.
 */
export function actionLacks(
  action: Action,
  detail: ActionDetail,
  projectsById: ReadonlyMap<string, Project>,
  readingContext: string,
): boolean {
  const reading = readingContext.trim();
  return action.status === "next"
    && belongsToCurrentWork(action, projectsById)
    && !(reading && action.context?.trim() === reading)
    && !action[detail];
}

/**
 * The one list "What to do next?" offers on a day (`YYYY-MM-DD`): the details take turns, a day
 * each, and one with too few gaps passes its turn on. `null` when nothing is worth filling in.
 */
export function fillInFor(counts: Record<MissingDetail, number>, today: string): FillIn | null {
  const day = Math.floor(Date.parse(today) / 86_400_000);
  for (let step = 0; step < MISSING_DETAILS.length; step += 1) {
    const detail = MISSING_DETAILS[(day + step) % MISSING_DETAILS.length]!;
    if (counts[detail] >= FILL_IN_AT_LEAST) return { detail, count: counts[detail] };
  }
  return null;
}
