import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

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

describe("the Project page's image button", () => {
  const page = (fields: Partial<Project>, creatingImages: string[] = [], available = true, imageUrl = "app://image.png") => {
    const view = start(elm.Projects!, { snapshot: snapshotOf([], [project("P1", fields)]), projectMeta: [{ id: "P1", breadcrumb: "P1", activeSubprojects: 0, supportFiles: 0, imageUrl, actionIssue: null, blockers: [] }], isMac: true, initialProjectId: "P1" });
    const commands: unknown[] = [];
    view.ports.projectsToHost!.subscribe((value) => commands.push(value));
    view.ports.projectsFromHost!.send({ type: "agent", agent: { available, handoff: false, creatingImages, runs: [], costs: [] } });
    drawFrame();
    return { page: view.page, commands };
  };

  const cover = (view: ReturnType<typeof page>) => view.page.withClass("dg-project-cover");

  it("is on the default image, or on an empty cover without one", async () => {
    const view = page({});
    expect(cover(view)[0]!.className).toContain("is-muted");
    expect(cover(view)[0]!.buttons("Create image")).toHaveLength(1);
    view.page.click("Create image");
    // Elm hands commands out a moment after the event.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(JSON.stringify(view.commands.at(-1))).toContain('"create-project-image"');
    expect(cover(page({}, [], true, ""))[0]!.buttons("Create image")).toHaveLength(1);
  });

  it("leaves the Project's own picture alone, with a new one under More", () => {
    const view = page({ image: "Images/shed.png" });
    expect(cover(view)[0]!.className).not.toContain("is-muted");
    expect(cover(view)[0]!.content).toBe("");
    expect(view.page.withClass("dg-more-controls")[0]!.buttons("Create a new image")).toHaveLength(1);
    // The file is gone, so there is no picture to replace.
    expect(cover(page({ image: "Images/gone.png" }, [], true, ""))[0]!.buttons("Create image")).toHaveLength(1);
  });

  it("says on the picture that one is being created", () => {
    expect(cover(page({}, ["P1"]))[0]!.content).toContain("Creating image…");
    expect(page({}, ["P1"]).page.buttons("Create image")).toHaveLength(0);
    const replacing = page({ image: "Images/shed.png" }, ["P1"]);
    expect(cover(replacing)[0]!.content).toContain("Creating image…");
    expect(replacing.page.buttons("Create a new image")[0]!.disabled).toBe(true);
  });

  it("isn't there without the Mac app", () => {
    expect(cover(page({}, [], false))[0]!.content).toBe("");
    expect(cover(page({}, [], false, ""))).toHaveLength(0);
    expect(page({ image: "Images/shed.png" }, [], false).page.buttons("Create a new image")).toHaveLength(0);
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
