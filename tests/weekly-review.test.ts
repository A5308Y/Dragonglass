import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import { nextReviewDay, reviewedSince, weeklyReviewDue, weeklyReviewFinished } from "../src/domain/weekly-review";
import type { GtdSnapshot, Project } from "../src/domain/types";

const file = (path: string) => ({ path }) as TFile;
const project = (id: string, reviewed?: string): Project => ({
  type: "gtd-project", id, title: id, status: "active", created: "2026-09-01", file: file(`${id}.md`), ...(reviewed ? { reviewed } : {}),
});
const snapshot = (projects: Project[]): GtdSnapshot => ({
  revision: 1,
  inboxItems: [],
  actions: [],
  projects,
  inboxItemsById: new Map(),
  actionsById: new Map(),
  projectsById: new Map(projects.map((item) => [item.id, item])),
  issues: [],
});

describe("Weekly Review", () => {
  it("lets every look last seven days, whatever the weekday", () => {
    // Looked at on Thursday, the 24th: not asked for on Friday, but on the Thursday after.
    const looked = snapshot([project("A", "2026-09-24")]);
    expect(weeklyReviewDue(looked, "2026-09-25")).toBe(false);
    expect(weeklyReviewDue(looked, "2026-09-30")).toBe(false);
    expect(weeklyReviewDue(looked, "2026-10-01")).toBe(true);
    expect(nextReviewDay("2026-09-24")).toBe("2026-10-01");
    expect(reviewedSince("2026-10-01")).toBe("2026-09-25");
  });

  it("counts making a Project as its first look", () => {
    const made = snapshot([{ ...project("New"), created: "2026-09-24" }]);
    expect(weeklyReviewDue(made, "2026-09-28")).toBe(false);
    expect(weeklyReviewDue(made, "2026-10-01")).toBe(true);
  });

  it("is finished on the day the last due Project was reviewed, and recorded once", () => {
    const partly = snapshot([project("A", "2026-09-25"), project("B", "2026-09-10")]);
    expect(weeklyReviewFinished(partly, "", "2026-09-25")).toBe(false);
    const done = snapshot([project("A", "2026-09-22"), project("B", "2026-09-25")]);
    expect(weeklyReviewFinished(done, "2026-09-18", "2026-09-25")).toBe(true);
    expect(weeklyReviewFinished(done, "2026-09-25", "2026-09-25")).toBe(false);
    // A day on which nothing was due and nothing was reviewed is no finished review.
    expect(weeklyReviewFinished(done, "2026-09-25", "2026-09-26")).toBe(false);
  });
});
