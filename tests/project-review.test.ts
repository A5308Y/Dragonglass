import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import {
  activeProjectsWithoutNextAction,
  projectReviewHealth,
  projectReviewMembers,
  projectReviewQueue,
  reviewLook,
  projectsBlockingReview,
} from "../src/domain/project-review";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";

const file = (path: string) => ({ path }) as TFile;
const root: Project = { type: "gtd-project", id: "P1", title: "Root", status: "active", created: "2026-09-01", file: file("Root.md") };
const child: Project = { type: "gtd-project", id: "P2", title: "Child", status: "active", created: "2026-09-01", file: file("Child.md"), parentProjectId: "P1" };
const grandchild: Project = { type: "gtd-project", id: "P3", title: "Grandchild", status: "backlog", created: "2026-09-01", file: file("Grandchild.md"), parentProjectId: "P2" };
const other: Project = { type: "gtd-project", id: "P4", title: "Other", status: "active", created: "2026-09-01", file: file("Other.md") };
const actions: Action[] = [
  { type: "gtd-action", id: "A1", title: "Root next", status: "next", projectId: "P1", created: "2026-09-01", file: file("A1.md") },
];

function snapshot(): GtdSnapshot {
  const projects = [root, child, grandchild, other];
  return {
    revision: 1,
    inboxItems: [],
    actions,
    projects,
    inboxItemsById: new Map(),
    actionsById: new Map(actions.map((action) => [action.id, action])),
    projectsById: new Map(projects.map((project) => [project.id, project])),
    issues: [],
  };
}

describe("combined Project Review", () => {
  it("reviews an active Project tree once", () => {
    expect(projectReviewQueue(snapshot(), "2026-09-18")).toEqual(["P4", "P1"]);
    expect(projectReviewMembers(root, snapshot().projects).map((project) => project.id)).toEqual(["P1", "P2", "P3"]);
  });

  it("keeps a partially reviewed hierarchy together", () => {
    const current = snapshot();
    current.projectsById = new Map([
      [root.id, { ...root, reviewed: "2026-09-18" }],
      [child.id, child],
      [grandchild.id, grandchild],
      [other.id, { ...other, reviewed: "2026-09-18" }],
    ]);
    current.projects = [...current.projectsById.values()];
    expect(projectReviewQueue(current, "2026-09-18")).toEqual(["P1"]);
  });

  it("asks first for the Project not looked at for longest, stuck or not", () => {
    const current = snapshot();
    current.projects = [{ ...root, reviewed: "2026-09-10" }, { ...child, reviewed: "2026-09-10" }, { ...other, reviewed: "2026-09-12" }];
    current.projectsById = new Map(current.projects.map((project) => [project.id, project]));
    expect(projectReviewQueue(current, "2026-09-18")).toEqual(["P1", "P4"]);
    current.projects[2]!.reviewed = "2026-09-03";
    expect(projectReviewQueue(current, "2026-09-18")).toEqual(["P4", "P1"]);
  });

  it("names what got done in the whole tree since the last review, the latest first", () => {
    const done = (id: string, projectId: string, completed: string): Action =>
      ({ type: "gtd-action", id, title: id, status: "done", projectId, completed, created: "2026-09-01", file: file(`${id}.md`) });
    const current = snapshot();
    current.actions = [done("before", "P1", "2026-09-09"), done("root", "P1", "2026-09-11"), done("deep", "P3", "2026-09-14"), done("elsewhere", "P4", "2026-09-14"),
      { ...done("cancelled", "P1", "2026-09-14"), status: "cancelled" }];
    expect(reviewLook({ ...root, reviewed: "2026-09-10" }, current)).toEqual({ projectId: "P1", reviewed: "2026-09-10", done: ["deep", "root"] });
    expect(reviewLook(root, current)).toEqual({ projectId: "P1", reviewed: "", done: ["deep", "root", "before"] });
  });

  it("names what was done just after midnight on the day of the last review, by the local day", () => {
    const done: Action = { type: "gtd-action", id: "D1", title: "late", status: "done", projectId: "P1", created: "2026-09-01",
      completed: new Date(2026, 8, 10, 0, 30).toISOString(), file: file("D1.md") };
    expect(reviewLook({ ...root, reviewed: "2026-09-10" }, { ...snapshot(), actions: [done] }).done).toEqual(["late"]);
  });

  it("requires a Next Action for each active Project, not backlog Projects", () => {
    expect(activeProjectsWithoutNextAction(projectReviewMembers(root, snapshot().projects), actions).map((project) => project.id)).toEqual(["P2"]);
  });
});

describe("Next Action gate for marking a tree reviewed", () => {
  const members = () => projectReviewMembers(root, snapshot().projects);
  const actionFor = (id: string, projectId: string, status: "next" | "scheduled" | "waiting" = "next"): Action =>
    ({ type: "gtd-action", id, title: `${projectId} ${status}`, status, projectId, created: "2026-09-01", file: file(`${id}.md`) });

  it("still blocks on an active sub-project without a Next Action, even when the root has one", () => {
    expect(activeProjectsWithoutNextAction(members(), actions).map((project) => project.id)).toEqual(["P2"]);
    expect(projectsBlockingReview(root, members(), actions).map((project) => project.id)).toEqual(["P2"]);
  });

  it("lets the root carry no Next Action once every active sub-project has one", () => {
    expect(projectsBlockingReview(root, members(), [actionFor("A2", "P2")])).toEqual([]);
  });

  it("accepts a Scheduled or Waiting Action", () => {
    expect(projectsBlockingReview(root, members(), [actionFor("A2", "P2", "scheduled")])).toEqual([]);
    expect(projectsBlockingReview(root, members(), [actionFor("A2", "P2", "waiting")])).toEqual([]);
  });

  it("still requires a Next Action for a root with no active sub-projects", () => {
    expect(projectsBlockingReview(other, [other], []).map((project) => project.id)).toEqual(["P4"]);
  });

  it("names only the sub-projects when the root lacks one too", () => {
    expect(projectsBlockingReview(root, members(), []).map((project) => project.id)).toEqual(["P2"]);
  });

  it("lets an intermediate sub-project carry no Action once its active descendants have one", () => {
    const projects = [...snapshot().projects, { ...child, id: "P5", title: "Sub-sub", parentProjectId: "P2" }];
    const tree = projectReviewMembers(root, projects);
    expect(projectsBlockingReview(root, tree, [actionFor("A5", "P5")])).toEqual([]);
    expect(projectsBlockingReview(root, tree, []).map((project) => project.id)).toEqual(["P5"]);
  });

  it("ignores sub-projects that are not active", () => {
    expect(members().map((project) => project.id)).toEqual(["P1", "P2", "P3"]);
    expect(projectsBlockingReview(root, members(), [actionFor("A2", "P2")]).map((project) => project.id)).toEqual([]);
  });
});

describe("Project Review health sent to the review view", () => {
  it("names the Projects needing an Action and each root's blockers", () => {
    const { projects } = snapshot();
    expect(projectReviewHealth(projects, actions, ["P1", "P4", "gone"])).toEqual({
      needsAction: ["P2", "P4"],
      blockers: [
        { projectId: "P1", blockerIds: ["P2"] },
        { projectId: "P4", blockerIds: ["P4"] },
      ],
    });
  });

  it("does not mark a sub-project whose own active sub-project carries the work", () => {
    const projects = snapshot().projects.map((project) => (project.id === "P3" ? { ...project, status: "active" as const } : project));
    const grandchildAction: Action = { type: "gtd-action", id: "A3", title: "Order parts", status: "next", projectId: "P3", created: "2026-09-01", file: file("A3.md") };
    const health = projectReviewHealth(projects, [...actions, grandchildAction], ["P1"]);
    expect(health.needsAction).not.toContain("P2");
    expect(health.blockers).toEqual([{ projectId: "P1", blockerIds: [] }]);
  });

  it("clears a blocker once its Project has a Waiting Action", () => {
    const waiting: Action = { type: "gtd-action", id: "A2", title: "Waiting", status: "waiting", projectId: "P2", created: "2026-09-01", file: file("A2.md") };
    const health = projectReviewHealth(snapshot().projects, [...actions, waiting], ["P1"]);
    expect(health.blockers).toEqual([{ projectId: "P1", blockerIds: [] }]);
    expect(health.needsAction).not.toContain("P2");
  });
});
