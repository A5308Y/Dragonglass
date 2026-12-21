import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const snapshotOf = (actions: Action[]) => {
  const projects = [project("P1")];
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
  it("scrolls its banner away with the tab", () => {
    const projectMeta = [{ id: "P1", breadcrumb: "P1", activeSubprojects: 0, supportFiles: 0, imageUrl: "app://cover.png", actionIssue: null, blockers: [] }];
    const { page } = start(elm.Projects!, { snapshot: snapshotOf([]), projectMeta, isMac: true, initialProjectId: "P1" });
    expect(page.withClass("dg-project-detail-content")[0]!.withClass("dg-project-banner")).toHaveLength(1);
  });
});
