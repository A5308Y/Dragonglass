import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { TFile } from "obsidian";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";

/** Just enough document for a compiled view's first draw (no animation frame ever comes), to read what it shows. */
class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  className = "";
  style = {};
  constructor(readonly text = "") {}
  appendChild(child: FakeNode): FakeNode { child.parentNode = this; this.childNodes.push(child); return child; }
  replaceChild(child: FakeNode): FakeNode { child.parentNode = this; this.childNodes = [child]; return child; }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  removeAttribute(name: string): void { delete this.attributes[name]; }
  addEventListener(): void { /* nothing is clicked */ }
  get content(): string { return this.text + this.childNodes.map((child) => child.content).join(""); }
  withClass(name: string): FakeNode[] {
    return [...(this.className.split(" ").includes(name) ? [this] : []), ...this.childNodes.flatMap((child) => child.withClass(name))];
  }
}

const TODAY = "2026-12-21";
type Program = { init(options: { node: HTMLElement; flags: unknown }): unknown };
let elm: Record<"ActionBoard" | "Projects", Program>;

beforeAll(async () => {
  const create = () => new FakeNode();
  vi.stubGlobal("document", { createElement: create, createElementNS: create, createTextNode: (text: string) => new FakeNode(text), createDocumentFragment: create });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  elm = (await import("../.generated/elm-runtime.js")).Elm as unknown as typeof elm;
});

const file = (path: string) => ({ path, name: path, basename: path, extension: "md" }) as unknown as TFile;
const project = (id: string, fields: Partial<Project> = {}): Project =>
  ({ type: "gtd-project", id, title: `Project ${id}`, status: "active", created: "2026-09-20", file: file(`${id}.md`), ...fields }) as Project;
const action = (id: string, fields: Partial<Action> = {}): Action =>
  ({ type: "gtd-action", id, title: `Action ${id}`, status: "next", context: "Laptop", created: "2026-12-01", projectId: "P1", file: file(`${id}.md`), ...fields }) as Action;

function draw(program: "ActionBoard" | "Projects", projects: Project[], actions: Action[], flags: object, settings = defaultSettings()): FakeNode {
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
  };
  const snapshot = elmSnapshot(vault, settings, TODAY, () => "");
  const parent = new FakeNode();
  const node = parent.appendChild(new FakeNode()) as unknown as HTMLElement;
  elm[program].init({ node, flags: program === "ActionBoard" ? { ...snapshot, ...flags } : { snapshot, projectMeta: [], isMac: true, ...flags } });
  return parent;
}

const texts = (nodes: FakeNode[]) => nodes.map((node) => node.content);

describe("CSS custom properties", () => {
  it("never go through Elm's style, which drops them", () => {
    const folder = join(__dirname, "../src/elm");
    const wrong = (readdirSync(folder, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".elm") && /\bstyle\s+"--/.test(readFileSync(join(folder, name), "utf8")));
    expect(wrong).toEqual([]);
  });

  it("carry the Project page's progress", () => {
    const page = draw("Projects", [project("P1")], [action("A1", { status: "done" }), action("A2"), action("A3"), action("A4")], { initialProjectId: "P1" });
    expect(page.withClass("dg-progress-bar")[0]!.attributes.style).toBe("--dg-progress: 25%");
  });
});

describe("overdue Actions", () => {
  const actions = [action("A1", { due: "2026-12-19", energy: "low" }), action("A2", { due: TODAY, energy: "low" })];

  it("are marked on the board, in Quick wins and on the Project page, and those due today aren't", () => {
    const board = draw("ActionBoard", [project("P1")], actions, {});
    expect(texts(board.withClass("dg-card-due").flatMap((due) => due.withClass("is-overdue")))).toEqual(["⚠ 19.12.2026"]);
    // The same date where a wide list shows it, at the end of the row.
    expect(texts(board.withClass("dg-card-due-end").flatMap((due) => due.withClass("is-overdue")))).toEqual(["⚠ Due 19.12.2026"]);
    const quickWins = draw("ActionBoard", [project("P1")], actions, { quickWins: true }).withClass("dg-quick-win-list")[0]!;
    expect(texts(quickWins.withClass("dg-card-due").flatMap((due) => due.withClass("is-overdue")))).toEqual(["⚠ 19.12.2026"]);
    expect(quickWins.content).toContain("21.12.2026");
    const page = draw("Projects", [project("P1")], actions, { initialProjectId: "P1" });
    expect(texts(page.withClass("is-overdue"))).toEqual(["⚠ Due 19.12.2026"]);
  });
});

describe("the board's Filter button", () => {
  const filterButton = (visibleColumns: string[] | null) => {
    const settings = defaultSettings();
    settings.savedViews = [{ ...settings.savedViews[0]!, id: "v", filters: [], visibleColumns }];
    settings.activeSavedViewId = "v";
    const labels = (node: FakeNode): string[] => [node.text, ...node.childNodes.flatMap(labels)];
    return labels(draw("ActionBoard", [project("P1")], [action("A1")], {}, settings)).filter((label) => label.startsWith("Filter"));
  };

  it("names hidden columns, and counts nothing while every column shows", () => {
    expect(filterButton(null)).toEqual(["Filter"]);
    expect(filterButton(["next", "waiting", "scheduled", "done"])).toEqual(["Filter"]);
    expect(filterButton(["next"])).toEqual(["Filter: some columns"]);
  });
});

describe("the board's Done today line", () => {
  const board = (done: [string, string | null][]) => draw("ActionBoard", [project("P1")], [action("A1")], {
    progress: {
      today: { date: TODAY, done: done.length, sittings: 0 }, days: [], streak: { days: 1, restDaysLeft: 2 },
      doneToday: done.map(([title, context]) => ({ id: title, title, path: `${title}.md`, context })),
    },
  });

  it("counts by context, the most first and none last, without the titles", () => {
    const foot = board([["Sort", null], ["Tidy", null], ["Ring", "phone"], ["Write", "computer"], ["Pay", "computer"]]).withClass("dg-done-today")[0]!;
    expect(foot.withClass("dg-done-today-heading")[0]!.content).toBe("✓ Done today · 5");
    expect(texts(foot.withClass("dg-chip"))).toEqual(["📍 Context: computer 2", "📍 Context: phone 1", "No context 2"]);
    expect(foot.content).not.toContain("Write");
  });

  it("is not there before anything is done", () => {
    expect(board([]).withClass("dg-done-today")).toEqual([]);
  });
});

describe("a Projects column on a phone", () => {
  const heading = (projects: Project[], actions: Action[], projectMeta: object[]) =>
    draw("Projects", projects, actions, { initialProjectId: null, projectMeta, isPhone: true }).withClass("dg-project-column-counts")[0]!.content;
  const meta = (id: string, actionIssue: string | null) =>
    ({ id, breadcrumb: id, activeSubprojects: 0, supportFiles: 1, imageUrl: "", actionIssue, blockers: [] });

  it("counts in the singular too, and mentions issues only when there are some", () => {
    expect(heading([project("P1")], [action("A1")], [meta("P1", null)])).toBe("1 Project");
    expect(heading([project("P1"), project("P2")], [], [meta("P1", "No next Action"), meta("P2", null)])).toBe("2 Projects1 issue");
  });
});

describe("a Project's card on a phone", () => {
  const card = (actions: Action[], meta: object = {}) =>
    draw("Projects", [project("P1")], actions, {
      initialProjectId: null, isPhone: true,
      projectMeta: [{ id: "P1", breadcrumb: "P1", activeSubprojects: 0, supportFiles: 0, imageUrl: "", actionIssue: null, blockers: [], ...meta }],
    });
  const next = (actions: Action[]) => texts(card(actions).withClass("dg-project-next"));

  it("names the Action in focus, else the one due soonest", () => {
    const actions = [action("A1"), action("A2", { due: "2026-12-24" }), action("A3", { status: "waiting", due: TODAY })];
    expect(next(actions)).toEqual(["→Next Action: Action A2"]);
    expect(next([...actions, action("A4", { focus: true, title: "Ask [Kim](https://example.com)" })])).toEqual(["→Next Action: Ask Kim"]);
    expect(next([])).toEqual([]);
  });

  it("counts only what there is", () => {
    expect(texts(card([action("A1")]).withClass("dg-project-facts"))).toEqual(["1 open"]);
    expect(texts(card([action("A1")], { activeSubprojects: 1, supportFiles: 2 }).withClass("dg-project-facts"))).toEqual(["1 open · 1 sub-project · 2 files"]);
    expect(card([]).withClass("dg-project-facts")).toEqual([]);
  });

  it("says what blocks it", () => {
    expect(texts(card([], { blockers: ["Garden"] }).withClass("dg-subproject-blocked"))).toEqual(["Blocked by Garden"]);
    expect(texts(card([], { blockers: ["Garden", "Roof"] }).withClass("dg-subproject-blocked"))).toEqual(["Blocked by 2 Projects"]);
  });
});
