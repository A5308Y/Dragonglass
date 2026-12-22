import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const snapshotOf = (actions: Action[], projects = [project("P1")]) => {
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
  };
  return elmSnapshot(vault, defaultSettings(), "2026-12-21", () => "");
};

describe("the Action form", () => {
  const form = (spec: object, actions: Action[] = []) => start(elm.Modals!, { snapshot: snapshotOf(actions), images: [], form: spec }).page;
  const more = "+ Mode, energy, estimate, due date, focus";

  it("folds the rarely used fields of a new Action", () => {
    const page = form({ kind: "new-action" });
    expect(page.buttons(more)).toHaveLength(1);
    expect(page.content).toContain("Context");
    expect(page.content).not.toContain("Estimate");
  });

  it("shows them at once for an Action that uses one", () => {
    const edit = (item: Action) => form({ kind: "edit-action", actionId: item.id }, [item]);
    expect(edit(action("A1", { due: "2026-12-24" })).content).toContain("Estimate");
    expect(edit(action("A1")).buttons(more)).toHaveLength(1);
  });
});

describe("the Project page", () => {
  const projects = [
    project("P1"), project("C1", { parentProjectId: "P1" }), project("C2", { parentProjectId: "P1" }),
    project("C3", { parentProjectId: "P1", status: "completed" }),
  ];
  const meta = (id: string, actionIssue: string | null = null) =>
    ({ id, breadcrumb: id, activeSubprojects: 0, supportFiles: 0, imageUrl: "app://cover.png", actionIssue, blockers: [], created: "2026-10-05" });
  const open = (actions: Action[], projectMeta = [meta("P1")], isPhone = false) =>
    start(elm.Projects!, { snapshot: snapshotOf(actions, projects), projectMeta, isMac: true, isPhone, initialProjectId: "P1" }).page;
  const titles = (page: ReturnType<typeof open>) => page.withClass("dg-action-row-title").map((node) => node.content.replace("Action ", ""));

  it("groups the tree's open Actions by status, focus first and then what needs attention", () => {
    const page = open([
      action("Later"), action("Overdue", { due: "2026-12-20" }), action("Focus", { focus: true }),
      action("Answer", { status: "waiting", waitingSince: "2026-12-01" }), action("Child", { projectId: "C1" }), action("Done", { status: "done" }),
    ]);
    expect(page.withClass("dg-project-actions-panel")[0]!.withClass("dg-list-band").map((node) => node.content)).toEqual([
      expect.stringMatching(/^Next41/), expect.stringMatching(/^Waiting1/),
    ]);
    expect(titles(page)).toEqual(["Focus", "Overdue", "Later", "Child", "Answer"]);
    expect(page.withClass("dg-progress-bar-label")[0]!.content).toBe("1 of 6 Actions done");
  });

  it("says a sub-project is stuck on its row, with the way out, instead of above the page", () => {
    const page = open([action("A1"), action("A2", { projectId: "C1" })], [meta("P1", "No open Actions in sub-project: C2"), meta("C1"), meta("C2", "No open Actions")]);
    expect(page.withClass("dg-warning")).toHaveLength(0);
    const [first, second] = page.withClass("dg-subproject-row");
    expect(first!.content).toContain("Next: Action A2");
    expect(second!.content).toContain("No open Actions");
    expect(second!.withClass("dg-subproject-row-add")).toHaveLength(1);
    // Folded statuses are counted, and empty ones aren't named.
    expect(page.withClass("dg-subprojects-panel")[0]!.withClass("dg-list-toggle").map((node) => node.content)).toEqual(["▸ Completed 1"]);
  });

  it("says on top what no row shows", () => {
    expect(open([], [meta("P1", "No open Actions")]).withClass("dg-warning")).toHaveLength(1);
  });

  it("keeps its cover in the part that scrolls, on a phone as a banner", () => {
    const content = (isPhone: boolean) => open([], [meta("P1")], isPhone).withClass("dg-project-detail-content")[0]!;
    expect(content(false).withClass("dg-project-cover")).toHaveLength(1);
    expect(content(true).withClass("dg-project-banner")).toHaveLength(1);
  });

  it("stays one plain list of Actions on a phone", () => {
    const page = open([action("Answer", { status: "waiting", waitingSince: "2026-12-01" }), action("Next")], [meta("P1")], true);
    expect(page.withClass("dg-list-band")).toHaveLength(0);
    expect(titles(page)).toEqual(["Answer", "Next"]);
  });
});
