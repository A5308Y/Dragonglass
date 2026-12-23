import { describe, expect, it } from "vitest";
import { decisions, forToday } from "../src/domain/decisions";
import { broughtAlong, focusAbove, focusedProjects, lastWorkedText, projectInFocus, stalledProjects } from "../src/domain/project-focus";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { action, project } from "./fake-elm";

const vault = (projects: Project[], actions: Action[] = []): GtdSnapshot => ({
  revision: 1, inboxItems: [], actions, projects, issues: [], inboxItemsById: new Map(),
  actionsById: new Map(actions.map((entry) => [entry.id, entry])), projectsById: new Map(projects.map((entry) => [entry.id, entry])),
});
const starred = (id: string, fields: Partial<Project> = {}) => project(id, { focusSince: "2026-12-14", ...fields });
const step = (id: string, projectId: string, fields: Partial<Action> = {}) => action(id, { projectId, ...fields });
const alongOf = (projects: Project[], actions: Action[]) => [...broughtAlong(focusedProjects(vault(projects, actions)))];

describe("Projects in focus", () => {
  it("are starred and Active", () => {
    expect([starred("P1"), starred("P1", { status: "someday" }), project("P1")].map(projectInFocus)).toEqual([true, false, false]);
  });

  it("bring one step along at a time, and the one after it once that is done", () => {
    const first = step("A1", "P1", { priority: 1000 });
    const second = step("A2", "P1", { priority: 2000 });
    expect(alongOf([starred("P1"), project("P2")], [second, first, step("A3", "P2")])).toEqual(["A1"]);
    expect(alongOf([starred("P1")], [second, { ...first, status: "done", completed: "2026-12-23T10:00:00.000Z" }])).toEqual(["A2"]);
  });

  it("take the step starred itself first, then the one due soonest", () => {
    const ranked = step("A1", "P1", { priority: 1000 });
    const due = step("A2", "P1", { due: "2026-12-30" });
    expect(alongOf([starred("P1")], [ranked, due])).toEqual(["A2"]);
    expect(alongOf([starred("P1")], [ranked, due, step("A3", "P1", { focus: true })])).toEqual(["A3"]);
  });

  it("count sub-projects, except one that has a star of its own or is parked", () => {
    const projects = [starred("P1"), project("P2", { parentProjectId: "P1" }), project("P3", { parentProjectId: "P1", status: "someday" })];
    expect(alongOf(projects, [step("A1", "P3"), step("A2", "P2")])).toEqual(["A2"]);
    const both = [starred("P1"), starred("P2", { parentProjectId: "P1" })];
    expect(focusAbove("P2", vault(both).projectsById)?.id).toBe("P2");
    expect(alongOf(both, [step("A1", "P1"), step("A2", "P2")]).sort()).toEqual(["A1", "A2"]);
  });

  it("take turns: the one not worked on for longest comes first, whether by an Action or a Sitting", () => {
    const projects = [starred("P1"), starred("P2")];
    const actions = [
      step("A1", "P1", { status: "done", completed: "2026-12-21T10:00:00.000Z" }), step("A2", "P2", { status: "done", completed: "2026-12-20T10:00:00.000Z" }),
      step("A3", "P2"),
    ];
    const turns = (sittings: Parameters<typeof focusedProjects>[1]) => focusedProjects(vault(projects, actions), sittings).map((entry) => entry.project.id);
    expect(turns([])).toEqual(["P2", "P1"]);
    expect(turns([{ projectId: "P2", endedAt: "2026-12-22T10:00:00.000Z" }])).toEqual(["P1", "P2"]);
    // A Sitting on one Action names no Project.
    expect(turns([{ projectId: "", endedAt: "2026-12-22T10:00:00.000Z", focusActionIds: ["A3"] }])).toEqual(["P1", "P2"]);
  });

  it("say why they can't move", () => {
    const projects = [starred("P1", { title: "A" }), starred("P2", { title: "B" }), starred("P3", { title: "C" })];
    const stalled = stalledProjects(focusedProjects(vault(projects, [step("A2", "P2", { status: "waiting" }), step("A3", "P3")])));
    expect(stalled.map((entry) => [entry.project.id, entry.action?.id])).toEqual([["P1", undefined], ["P2", "A2"]]);
  });

  it("say when they were last worked on", () => {
    const now = new Date(2026, 11, 23, 14);
    const at = (day: number) => new Date(2026, 11, day, 9).getTime();
    expect([undefined, at(23), at(22), at(17), at(16)].map((time) => lastWorkedText(time, now)))
      .toEqual(["", "worked on today", "last yesterday", "last on Thursday", "last on 16.12.2026"]);
  });
});

describe("what a Project in focus changes for the day", () => {
  it("asks for its missing step before anything else", () => {
    const snapshot = vault([project("P3", { title: "A" }), starred("P2", { title: "B" })], [action("late", { due: "2026-12-21" })]);
    expect(decisions(snapshot, "2026-12-23").map((decision) => decision.key)).toEqual(["stuck:P2", "passed:late", "stuck:P3"]);
  });

  it("puts its step for today after the Actions starred themselves", () => {
    const actions = [action("due", { due: "2026-12-23" }), step("A1", "P1"), step("A2", "P1"), action("own", { focus: true })];
    expect(forToday(actions, "2026-12-23", new Set(["A1"])).map((entry) => entry.id)).toEqual(["own", "A1", "due"]);
  });
});
