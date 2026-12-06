import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import type { Action, Project } from "../src/domain/types";
import { focusedTime, projectStory } from "../src/domain/project-story";

const file = { path: "Project.md" } as TFile;
const project = (id: string, changes: Partial<Project> = {}): Project => ({
  type: "gtd-project",
  id,
  title: `Project ${id}`,
  status: "active",
  created: "2026-11-01",
  file,
  ...changes,
});
const action = (title: string, projectId: string, completed?: string, status: Action["status"] = "done") =>
  ({ title, projectId, status, ...(completed ? { completed } : {}) });

describe("projectStory", () => {
  it("tells what finishing a Project tree took", () => {
    const projects = [
      project("root", { title: "Relaunch [[site]]" }),
      project("child", { parentProjectId: "root", status: "completed" }),
      project("grandchild", { parentProjectId: "child", status: "cancelled" }),
      project("other"),
    ];
    const actions = [
      action("Draft sitemap", "root", "2026-11-03"),
      action("Write copy", "child", "2026-11-20"),
      action("Pick fonts", "grandchild", "2026-11-10"),
      action("Still open", "root", undefined, "next"),
      action("Elsewhere", "other", "2026-11-02"),
    ];
    const sittings = [
      { projectId: "root", focusedSeconds: 25 * 60 },
      { projectId: "child", focusedSeconds: 50 * 60 },
      { projectId: "other", focusedSeconds: 999 },
    ];
    expect(projectStory("root", projects, actions, sittings, "2026-11-30")).toEqual({
      title: "Relaunch site",
      started: "2026-11-01",
      days: 30,
      actionsDone: 3,
      subprojectsDone: 1,
      sittingMinutes: 75,
      sittings: 2,
      firstAction: "Draft sitemap",
      lastAction: "Write copy",
    });
  });

  it("names no last Action when only one was done, and no start without a created date", () => {
    const story = projectStory("p", [project("p", { created: "" })], [action("Only", "p", "2026-11-05")], [], "2026-11-30");
    expect(story).toMatchObject({ started: null, days: null, firstAction: "Only", lastAction: null });
  });

  it("writes focused time in hours and minutes", () => {
    expect(focusedTime(45)).toBe("45 min");
    expect(focusedTime(120)).toBe("2 h");
    expect(focusedTime(135)).toBe("2 h 15 min");
  });
});
