import type { UsageEntry } from "./usage-log";

/**
 * How much each view is used, read from the usage log (`usage-log.ts`) for the Statistics view.
 */

/** Every view by the name the log has for it, in the order Today lists them. */
export const LOGGED_VIEWS: Readonly<Record<string, string>> = {
  today: "Today",
  "next-move": "What to do next?",
  sitting: "Sitting",
  checklists: "Checklists",
  inbox: "Inbox",
  "action-board": "Actions",
  projects: "Projects",
  "project-review": "Project Review",
  "someday-review": "Someday/Maybe Review",
  brainstorm: "Brainstorm",
  chat: "Chat",
  feeds: "RSS Feeds",
  statistics: "Statistics",
};

export interface ViewUsage {
  /** The first day in the log, when it began within the weeks shown; null when it goes back further, or is empty. */
  since: string | null;
  /** The views opened, the most time first. */
  views: { name: string; seconds: number; visits: number; changes: number }[];
  /** The views that weren't opened at all. */
  unopened: string[];
  /** The same visits by week. */
  weeks: { seconds: number; visits: number }[];
}

/** `starts` are the Mondays of the weeks shown; `weekOf` finds a day's among them, or -1. */
export function viewUsage(entries: readonly UsageEntry[], starts: readonly string[], weekOf: (day: string) => number): ViewUsage {
  const weeks = starts.map(() => ({ seconds: 0, visits: 0 }));
  const views = new Map<string, ViewUsage["views"][number]>();
  let first: string | null = null;
  for (const entry of entries) {
    const day = entry.at.slice(0, 10);
    if (first === null || day < first) first = day;
    const week = weeks[weekOf(day)];
    if (!week || entry.view === null) continue;
    let view = views.get(entry.view);
    // A view that is gone by now keeps the name the log has for it.
    if (!view) views.set(entry.view, view = { name: LOGGED_VIEWS[entry.view] ?? entry.view, seconds: 0, visits: 0, changes: 0 });
    if (entry.kind === "change") view.changes++;
    else {
      view.seconds += entry.seconds;
      view.visits++;
      week.seconds += entry.seconds;
      week.visits++;
    }
  }
  return {
    since: first !== null && first > starts[0]! ? first : null,
    views: [...views.values()].sort((left, right) =>
      right.seconds - left.seconds || right.visits - left.visits || left.name.localeCompare(right.name)),
    // Whoever reads this has Statistics open.
    unopened: Object.entries(LOGGED_VIEWS).filter(([view]) => view !== "statistics" && !views.has(view)).map(([, name]) => name),
    weeks,
  };
}
