import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const snapshotOf = (actions: Action[], projects: Project[] = [project("P1")]) => {
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
  };
  return elmSnapshot(vault, defaultSettings(), "2026-12-21", () => "");
};

describe("the Project page's Action rows", () => {
  const rows = (actions: Action[]) =>
    start(elm.Projects!, { snapshot: snapshotOf(actions), projectMeta: [], isMac: true, initialProjectId: "P1" }).page.withClass("dg-action-row");

  it("show mode, waiting since and the follow-up", () => {
    const [next] = rows([action("A1", { mode: "Creative" })]);
    expect(next!.content).toContain("Creative");
    const [waiting] = rows([action("A1", { status: "waiting", waitingSince: "2026-12-10", followUp: "2026-12-20" })]);
    expect(waiting!.content).toContain("Waiting since 10.12.2026");
    expect(waiting!.withClass("is-follow-up-due")[0]!.content).toBe("⚑ Follow up since 20.12.2026");
  });

  it("keep Focus and Edit beside a menu", () => {
    const [row] = rows([action("A1")]);
    expect(row!.withClass("dg-action-row-actions")[0]!.childNodes.map((node) => node.content)).toEqual(["Focus", "Edit", expect.stringContaining("•••")]);
  });
});

describe("Quick wins", () => {
  it("draws the board's card, without dragging", () => {
    const board = (quickWins: boolean) =>
      start(elm.ActionBoard!, { ...snapshotOf([action("A1", { energy: "low", mode: "Creative" })]), quickWins }).page.withClass("dg-card")[0]!;
    expect(board(true).content).toBe(board(false).content);
    expect(board(true).withClass("dg-card-done")).toHaveLength(1);
  });
});

describe("the Someday/Maybe Review", () => {
  it("has one Keep all, and the rarer decisions behind •••", () => {
    const { page } = start(elm.SomedayReview!, { snapshot: snapshotOf([], [project("P1", { status: "someday" })]), checklists: [] });
    expect(page.buttons("Keep all")).toHaveLength(1);
    expect(page.buttons("Activate")).toHaveLength(1);
    expect(page.buttons("Cancel Project")).toHaveLength(0);
  });
});

describe("a new Project", () => {
  it("can be given its desired outcome", () => {
    const form = { kind: "new-project", status: "active", title: "Garden" };
    expect(start(elm.Modals!, { snapshot: snapshotOf([]), images: [], form }).page.content).toContain("Desired outcome");
  });
});
