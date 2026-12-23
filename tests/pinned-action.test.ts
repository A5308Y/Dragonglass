import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { GtdSnapshot, SavedView } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

/** The board with A1 (no Project) beside A2 in focus; `view` is the saved view it opens on. */
function board(flags: object, view: Partial<SavedView> = {}, status: "next" | "done" = "next") {
  const picked = action("A1", { status });
  delete picked.projectId;
  const actions = [picked, action("A2", { focus: true })];
  const projects = [project("P1")];
  const settings = defaultSettings();
  settings.savedViews = [{ ...settings.savedViews[0]!, id: "v", filters: [], visibleColumns: null, ...view }];
  settings.activeSavedViewId = "v";
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
  };
  return start(elm.ActionBoard!, { ...elmSnapshot(vault, settings, "2026-12-21", () => ""), ...flags });
}

describe("the Action picked in What to do next?", () => {
  const hiding: [string, object, Partial<SavedView>][] = [
    ["only those in focus", { focusOnly: true }, {}],
    ["Quick wins", { quickWins: true }, {}],
    ["a hidden column", {}, { visibleColumns: ["waiting"] }],
    ["a context filter", {}, { filters: [{ kind: "value", field: "context", operator: "in", values: ["Elsewhere"] }] }],
    ["a Project filter", {}, { filters: [{ kind: "value", field: "project", operator: "in", values: ["P1"] }] }],
    ["a due filter", {}, { filters: [{ kind: "due", operator: "withinNextDays", value: 7 }] }],
  ];

  it.each(hiding)("shows although %s leaves it out", (_name, flags, view) => {
    expect(board(flags, view).page.content).not.toContain("Action A1");
    expect(board({ ...flags, pinnedActionId: "A1" }, view).page.withClass("dg-pinned")[0]!.content).toContain("Action A1");
  });

  it("moves out of its column, and back when dismissed", () => {
    const { page } = board({ pinnedActionId: "A1" });
    const column = () => page.withClass("dg-board")[0]!.content;
    expect(column()).not.toContain("Action A1");
    page.click("×Unpin Action A1");
    drawFrame();
    expect(page.withClass("dg-pinned")).toEqual([]);
    expect(column()).toContain("Action A1");
  });

  it("is pinned on a board that is already open", () => {
    const { page, ports } = board({ focusOnly: true });
    ports.fromHost!.send({ type: "pin-action", actionId: "A1" });
    drawFrame();
    expect(page.withClass("dg-pinned")[0]!.content).toContain("Action A1");
  });

  it("leaves once it is finished", () => {
    expect(board({ pinnedActionId: "A1" }, {}, "done").page.withClass("dg-pinned")).toEqual([]);
  });
});

describe("the board opened on a context from Today", () => {
  const elsewhere: Partial<SavedView> = { filters: [{ kind: "value", field: "context", operator: "in", values: ["Elsewhere"] }] };

  it("shows that context whatever the view leaves out, and brings the view back", () => {
    const { page, ports } = board({ focusOnly: true }, elsewhere);
    expect(page.content).not.toContain("Action A1");
    ports.fromHost!.send({ type: "show-context", context: "laptop" });
    drawFrame();
    expect(page.withClass("dg-board-here")[0]!.content).toContain("laptop");
    expect(page.withClass("dg-board")[0]!.content).toContain("Action A1");
    page.click("Show all");
    drawFrame();
    expect(page.withClass("dg-board-here")).toEqual([]);
    expect(page.content).not.toContain("Action A1");
  });

  it("goes from one context to another and still back to the view", () => {
    const { page, ports } = board({}, elsewhere);
    ports.fromHost!.send({ type: "show-context", context: "Laptop" });
    ports.fromHost!.send({ type: "show-context", context: "Phone" });
    drawFrame();
    expect(page.content).not.toContain("Action A1");
    page.click("Show all");
    drawFrame();
    expect(page.content).toContain("Context is Elsewhere");
  });
});
