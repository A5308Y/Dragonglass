import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import type { SittingSession } from "../src/domain/sitting";
import { sittingReport } from "../src/domain/sitting-report";
import type { Action, Project } from "../src/domain/types";

const file = { path: "Project.md" } as TFile;
const project = (id: string, changes: Partial<Project> = {}): Project => ({
  type: "gtd-project", id, title: `Project ${id}`, status: "active", created: "2026-11-01", file, ...changes,
});
const action = (id: string, status: Action["status"], projectId = "root") => ({ id, title: `Action ${id}`, status, projectId });
const session = (changes: Partial<SittingSession> = {}): SittingSession => ({
  id: "s", projectId: "root", projectTitle: "Garden [[shed]]", projectPath: "", intention: "The door closes", focusActionIds: [],
  completedActionIds: [], plannedMinutes: 25, startedAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:25:00Z", focusedSeconds: 1490,
  status: "completed", outcome: "achieved", reflection: "", external: {}, ...changes,
});

describe("sittingReport", () => {
  it("tells what the Sitting finished and how far its Project tree has come", () => {
    const projects = [project("root"), project("child", { parentProjectId: "root" })];
    // "b" was finished a moment ago and still reads as next.
    const actions = [action("a", "done"), action("b", "next"), action("c", "next", "child"), action("d", "cancelled"), action("e", "done", "other")];
    expect(sittingReport(session({ completedActionIds: ["b"] }), projects, actions)).toEqual({
      title: "Achieved",
      intention: "The door closes",
      subject: "Garden shed",
      focusedMinutes: 25,
      plannedMinutes: 25,
      finished: ["Action b"],
      progress: { done: 2, total: 3, steps: 3, before: 1, after: 2 },
    });
  });

  it("fills a long meter only when everything is done", () => {
    const actions = Array.from({ length: 106 }, (_, index) => action(String(index), index < 105 ? "done" : "next"));
    expect(sittingReport(session(), [project("root")], actions).progress).toEqual({ done: 105, total: 106, steps: 12, before: 11, after: 11 });
    const one = sittingReport(session({ completedActionIds: ["3"] }), [project("root")], actions);
    expect(one.progress).toMatchObject({ before: 10, after: 11 });
    const all = actions.map((item) => ({ ...item, status: "done" as const }));
    expect(sittingReport(session(), [project("root")], all).progress?.after).toBe(12);
  });

  it("has no meter without a Project, and no verdict on a Sitting that missed its aim", () => {
    const report = sittingReport(session({ projectId: "", outcome: "missed" }), [], []);
    expect(report.progress).toBeNull();
    expect(report.title).toBe("Sitting complete");
  });
});
