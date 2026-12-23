import { describe, expect, it } from "vitest";
import { overview, overviewDue } from "../src/domain/overview";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { action, project } from "./fake-elm";

const snapshot = (projects: Project[], actions: Action[] = []) => ({
  projects, actions, projectsById: new Map(projects.map((entry) => [entry.id, entry])),
}) as unknown as GtdSnapshot;

describe("the weekly overview", () => {
  it("is due when a week has passed, and before the first one", () => {
    expect(overviewDue("", "2026-12-23")).toBe(true);
    expect(overviewDue("2026-12-16", "2026-12-23")).toBe(true);
    expect(overviewDue("2026-12-17", "2026-12-23")).toBe(false);
  });

  it("lists each active tree once, by area and title, those without an area last", () => {
    const { projects } = overview(snapshot([
      project("P1", { title: "Zebra", area: "Home" }), project("P2", { title: "Apple" }), project("P3", { title: "Bear", area: "Home" }),
      project("P4", { title: "Cub", parentProjectId: "P3" }), project("P5", { status: "someday" }),
    ]), "", "2026-12-23");
    expect(projects.map((entry) => [entry.title, entry.area])).toEqual([["Bear", "Home"], ["Zebra", "Home"], ["Apple", ""]]);
  });

  it("names what can be done before what is waited for, from the whole tree", () => {
    const projects = [project("P1"), project("P2", { parentProjectId: "P1" }), project("P3"), project("P4")];
    const actions = [
      action("A1", { projectId: "P1", title: "The quote", status: "waiting" }), action("A2", { projectId: "P2", title: "Measure" }),
      action("A3", { projectId: "P3", title: "The key", status: "waiting" }),
    ];
    expect(overview(snapshot(projects, actions), "", "2026-12-23").projects.map((entry) => entry.next))
      .toEqual(["Measure", "Waiting: The key", "Nothing is planned"]);
  });

  it("says for how long nothing was done, from five weeks on", () => {
    const done = (id: string, projectId: string, completed: string) => action(id, { projectId, status: "done", completed });
    const projects = ["P1", "P2", "P3"].map((id) => project(id, { created: "2026-01-01" })).concat(project("P4", { created: "2026-12-01" }));
    const { projects: rows } = overview(snapshot(projects, [done("A1", "P1", "2026-11-18"), done("A2", "P2", "2026-11-19")]), "", "2026-12-23");
    expect(rows.map((entry) => entry.quietWeeks)).toEqual([5, 0, 50, 0]);
  });

  it("counts the Projects made and completed since the last one", () => {
    const projects = [
      project("P1", { created: "2026-12-20" }), project("P2", { created: "2026-12-16" }),
      project("P3", { created: "2026-01-01", status: "completed", completed: "2026-12-18" }), project("P4", { created: "2026-12-20", parentProjectId: "P2" }),
    ];
    expect(overview(snapshot(projects), "2026-12-16", "2026-12-23")).toMatchObject({ added: 1, completed: 1 });
    expect(overview(snapshot(projects), "", "2026-12-23")).toMatchObject({ added: 0, completed: 0 });
  });

  it("goes by the local day: half past midnight belongs to the new one", () => {
    const afterMidnight = new Date(2026, 11, 17, 0, 30).toISOString();
    const finished = project("P1", { created: "2026-01-01", status: "completed", completed: afterMidnight });
    expect(overview(snapshot([finished]), "2026-12-16", "2026-12-23").completed).toBe(1);
    const done = action("A1", { projectId: "P2", status: "done", completed: afterMidnight });
    // 34 days after the 17th; from the 16th, its day in UTC, it would be five weeks.
    expect(overview(snapshot([project("P2", { created: "2026-01-01" })], [done]), "", "2027-01-20").projects[0]!.quietWeeks).toBe(0);
  });
});
