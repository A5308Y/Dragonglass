import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import { projectsWithoutActions } from "../src/domain/project-board";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start, type FakeNode } from "./fake-elm";

const TODAY = "2026-12-21";
let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const PROJECTS = [
  project("P1", { area: "Home" }), project("P2", { area: "Family" }), project("P3", { area: "Home" }),
  project("B1", { status: "backlog", area: "Work" }), project("S1", { status: "someday" }), project("C1", { status: "completed" }),
];

interface Setup { meta?: Record<string, object>; actions?: Action[]; settings?: Partial<ReturnType<typeof defaultSettings>>; flags?: object }

function board(projects: Project[] = PROJECTS, { meta = {}, actions = [], settings = {}, flags = {} }: Setup = {}) {
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(), issues: [],
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])),
  };
  const projectMeta = projects.map(({ id, title }) =>
    ({ id, breadcrumb: title, activeSubprojects: 0, supportFiles: 0, imageUrl: "", actionIssue: null, blockers: [], ...meta[id] }));
  const { page, ports } = start(elm.Projects!, {
    snapshot: elmSnapshot(vault, { ...defaultSettings(), ...settings }, TODAY, () => ""), projectMeta, initialProjectId: null, isMac: true, isPhone: false, ...flags,
  });
  const sent: unknown[] = [];
  ports.projectsToHost!.subscribe((value) => sent.push(value));
  const row = (id: string) => page.withClass("dg-project-card").find((node) => node.attributes["data-project-card"] === id)!;
  return {
    page, row,
    press: (id: string, key: string, held: object = {}) => {
      row(id).fire("keydown", { key, target: { id: `dg-project-${id}` }, ctrlKey: false, metaKey: false, altKey: false, ...held, preventDefault() { /* the list would scroll */ } });
      drawFrame();
    },
    // A port hands commands over a moment later.
    commands: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); return JSON.stringify(sent); },
  };
}

const details = (node: FakeNode) => node.withClass("dg-project-row-details").map((line) => line.childNodes.map((part) => part.content).join(" · "))[0];

describe("the Projects board", () => {
  it("has Backlog and the folded statuses beside Active", () => {
    const { page } = board();
    const aside = page.withClass("dg-board-aside")[0]!;
    expect(aside.withClass("dg-project-card").map((node) => node.attributes["data-project-card"])).toEqual(["B1"]);
    expect(aside.withClass("dg-project-fold").map((node) => node.attributes["data-column"])).toEqual(["someday", "completed"]);
    expect(page.withClass("dg-key-legend")).toHaveLength(1);
    page.click("▸Completed1");
    drawFrame();
    expect(aside.withClass("dg-project-card").map((node) => node.attributes["data-project-card"])).toEqual(["B1", "C1"]);
  });

  it("groups the Active list by area, and names it on the rows beside it", () => {
    const { page, row } = board(PROJECTS, { settings: { projectBoardSections: "area" } });
    expect(page.withClass("dg-board-section-heading").map((node) => node.content)).toEqual(["Family1", "Home2"]);
    expect(details(row("B1"))).toBe("Work");
    expect(details(row("P1"))).toBeUndefined();
  });

  const order = (page: FakeNode) => page.withClass("dg-project-column")[0]!.withClass("dg-project-card").map((node) => node.attributes["data-project-card"]);
  const starred = PROJECTS.map((entry) => (entry.id === "P3" ? { ...entry, focusSince: "2026-12-14" } : entry));

  it("has Projects in focus first, above all areas, where they name their own", () => {
    const { page, row } = board(starred);
    expect(order(page)[0]).toBe("P3");
    expect(row("P3").className).toContain("dg-in-focus");
    expect(row("P3").withClass("dg-focus-badge")).toHaveLength(1);
    expect(row("P1").className).not.toContain("dg-in-focus");
    const byArea = board(starred, { settings: { projectBoardSections: "area" } });
    expect(byArea.page.withClass("dg-board-section-heading").map((node) => node.content)).toEqual(["★ In focus1", "Family1", "Home1"]);
    expect(details(byArea.row("P3"))).toBe("Home");
  });

  it("puts an Active Project in focus and out of it with F, and no other", async () => {
    const view = board(starred);
    view.press("P1", "f");
    view.press("P3", "f");
    view.press("B1", "f");
    const sent = await view.commands();
    expect(sent.match(/"set-project-focus"/g)).toHaveLength(2);
    expect(sent).toContain('"projectId":"P1","focus":true');
    expect(sent).toContain('"projectId":"P3","focus":false');
  });

  it("names the step a Project in focus brings, and has its star on its page", async () => {
    const actions = [action("A1", { projectId: "P3", title: "Later", created: "2026-01-01", priority: 2000 }), action("A2", { projectId: "P3", title: "First", priority: 1000 })];
    expect(details(board(starred, { actions }).row("P3"))).toContain("First");
    const { page, commands } = board(starred, { actions, flags: { initialProjectId: "P3" } });
    expect(page.withClass("dg-action-row").map((node) => node.className.includes("dg-in-focus"))).toEqual([true, false]);
    page.withClass("dg-focus-toggle")[0]!.press();
    expect(await commands()).toContain('"set-project-focus"');
  });

  it("keeps cards in columns on a phone", () => {
    const { page } = board(PROJECTS, { flags: { isPhone: true } });
    expect(page.withClass("is-work-first")).toEqual([]);
    expect(page.withClass("dg-project-row")).toEqual([]);
    expect(page.withClass("dg-project-column-counts")[0]!.content).toBe("3 Projects");
  });

  it("offers the Projects that need attention, and only while there are some", () => {
    const meta = { P1: { actionIssue: "No open Actions", issueProjectId: "P1" } };
    const { page } = board(PROJECTS, { meta });
    page.click("1 needs attention");
    drawFrame();
    expect(page.withClass("dg-project-card").map((node) => node.attributes["data-project-card"])).toEqual(["P1"]);
    expect(board().page.withClass("dg-attention-summary")).toEqual([]);
  });
});

describe("a Project's row", () => {
  const said = (actions: Action[], meta: object = {}) => details(board([project("P1")], { actions, meta: { P1: meta } }).row("P1"));

  it("says what happens next, or what holds it up", () => {
    const waiting = action("A2", { status: "waiting" });
    expect(said([action("A1"), waiting])).toBe("→ Next Action: Action A1 · 1 waiting");
    expect(said([waiting])).toBe("Only waiting: Action A2");
    expect(said([waiting, action("A3", { status: "waiting" })])).toBe("Only waiting: Action A2 and 1 more");
    expect(said([waiting, action("A4", { status: "scheduled", scheduledStart: "2026-12-29" })])).toBe("Action A4 · 29.12.2026 · all day · 1 waiting");
    expect(said([action("A1")], { blockers: ["Garden"] })).toBe("Blocked by Garden · → Next Action: Action A1");
    expect(said([], { blockers: ["Garden", "Roof"] })).toBe("Blocked by 2 Projects");
  });

  it("shows how much is done", () => {
    const { row } = board([project("P1")], { actions: [action("A1", { status: "done" }), action("A2")] });
    expect(row("P1").withClass("dg-progress-bar-label")[0]!.content).toBe("1 of 2 done");
  });

  it("adds the missing Action to the sub-project that is stuck", async () => {
    const meta = { P1: { actionIssue: "No open Actions in sub-project: Attic", issueProjectId: "P9" } };
    const { row, commands } = board([project("P1")], { meta });
    row("P1").click("Add Action to unstick Project P1");
    expect(await commands()).toContain('"projectId":"P9"');
    const several = board([project("P1")], { meta: { P1: { actionIssue: "No open Actions in 2 sub-projects: A, B", issueProjectId: null } } });
    expect(several.row("P1").withClass("dg-project-row-issue")[0]!.content).toBe("No open Actions in 2 sub-projects: A, B");
  });
});

describe("the Projects board's keys", () => {
  it.each([["n", "create-action"], ["s", "sitting"], ["b", '"status":"backlog"'], ["Enter", "P1"]])("%s acts on the focused Project", async (key, command) => {
    const { press, commands } = board();
    press("P1", key);
    expect(await commands()).toContain(command);
  });

  it("do nothing where a Project already is, or with ⌘, Ctrl or ⌥", async () => {
    const { press, commands } = board();
    press("P1", "a");
    press("P1", "b", { metaKey: true });
    press("P1", "n", { ctrlKey: true });
    expect(await commands()).toBe("[]");
  });

  it("tick Projects while selecting", async () => {
    const { page, press, commands } = board();
    page.click("Select");
    drawFrame();
    press("P1", " ");
    press("P2", "Enter");
    expect(page.withClass("dg-batch-count")[0]!.content).toBe("2 selected");
    expect(await commands()).toBe("[]");
  });
});

it("knows the Projects an Action would unstick", () => {
  const projects = [project("P1"), project("P2", { parentProjectId: "P1" }), project("P3", { parentProjectId: "P1" })];
  const stuck = (actions: Action[]) => projectsWithoutActions(projects[0]!, projects, actions).map((item) => item.id);
  expect(stuck([])).toEqual(["P2", "P3"]);
  expect(stuck([action("A1", { projectId: "P2" })])).toEqual(["P3"]);
  expect(projectsWithoutActions(project("P1", { status: "backlog" }), projects, [])).toEqual([]);
});

describe("completing a Project from the board", () => {
  it("completes a Project from its row: a tick, and words once every Action is done", async () => {
    const actions = [
      action("A1", { projectId: "P1", status: "next" }), action("A2", { projectId: "P1", status: "done" }),
      action("A3", { projectId: "P2", status: "done" }),
    ];
    const { page, row, commands } = board(PROJECTS, { actions, meta: { P2: { actionIssue: "No open Actions" }, P3: { actionIssue: "No open Actions" } } });
    const ways = (id: string) => [row(id).withClass("dg-project-tick").length, row(id).withClass("dg-complete-project").length];
    expect([ways("P1"), ways("P2"), ways("P3"), ways("B1")]).toEqual([[1, 0], [0, 1], [1, 0], [0, 0]]);
    page.click("✓Complete Project: Project P2");
    expect(await commands()).toContain('"projectId":"P2","status":"completed"');
  });

  it("doesn't call a Project done while a sub-project is still open", () => {
    const projects = [project("P1"), project("K1", { parentProjectId: "P1", status: "backlog" })];
    const { row } = board(projects, { actions: [action("A1", { projectId: "P1", status: "done" })], meta: { P1: { actionIssue: "No open Actions" } } });
    expect(row("P1").withClass("dg-complete-project")).toHaveLength(0);
    expect(row("P1").withClass("dg-project-tick")).toHaveLength(1);
  });
});
