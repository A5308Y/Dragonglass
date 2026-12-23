import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { Action, GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

const TODAY = "2026-12-21";
let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const ACTIONS = [
  action("N1"), action("N2"),
  action("W1", { status: "waiting", waitingSince: "2026-12-10" }),
  action("C1", { status: "scheduled", scheduledStart: TODAY }), action("C2", { status: "scheduled", scheduledStart: "2026-12-29" }),
  action("D1", { status: "done", completed: "2026-12-01T10:00:00.000Z" }),
];

function board(actions: Action[] = ACTIONS, change: (view: ReturnType<typeof defaultSettings>["savedViews"][number]) => void = () => undefined, projects = [project("P1")]) {
  const settings = defaultSettings();
  const view = { ...settings.savedViews[0]!, id: "v", name: "Mine", filters: [], visibleColumns: null as string[] | null };
  change(view);
  settings.savedViews = [view];
  settings.activeSavedViewId = "v";
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(), issues: [],
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])),
  };
  const { page, ports } = start(elm.ActionBoard!, elmSnapshot(vault, settings, TODAY, () => ""));
  const sent: { type: string }[] = [];
  ports.toHost!.subscribe((value) => sent.push(value as { type: string }));
  const column = (key: string) => page.withClass("dg-column").find((node) => node.attributes["data-column"] === key)!;
  const press = (id: string, key: string, held: object = {}) => {
    const card = page.withClass("dg-card").find((node) => (node as unknown as { id: string }).id.endsWith(id))!;
    card.fire("keydown", { key, target: { id: (card as unknown as { id: string }).id }, ctrlKey: false, metaKey: false, altKey: false, ...held, preventDefault() { /* the list would scroll */ } });
  };
  return { page, sent, column, press };
}

describe("Projects in focus on the board", () => {
  const actions = [action("N1", { projectId: "P2" }), action("N2"), action("N3"), action("N4", { projectId: "P2", focus: true })];
  const view = () => board(actions, undefined, [project("P1", { focusSince: "2026-12-14" }), project("P2")]);

  it("have their next step after the Actions starred themselves, with the star on the Project", () => {
    const { page, column } = view();
    const cards = column("next").withClass("dg-card");
    expect(cards.map((node) => (node as unknown as { id: string }).id)).toEqual(["N4", "N2", "N1", "N3"].map((id) => `dg-action-${id}`));
    expect(cards.map((node) => node.className.includes("dg-in-focus"))).toEqual([true, true, false, false]);
    expect(cards.map((node) => node.withClass("dg-focus-badge").length)).toEqual([1, 0, 0, 0]);
    // The other Actions of that Project keep their place, with its star.
    expect(cards.map((node) => node.withClass("dg-star").length)).toEqual([0, 1, 0, 1]);
    expect(page.withClass("dg-focus-summary")[0]!.content).toContain("2");
  });

  it("offer no Clear focus, which is for Actions", () => {
    const { page } = board([action("N1")], undefined, [project("P1", { focusSince: "2026-12-14" })]);
    expect(page.withClass("dg-focus-summary")).toHaveLength(1);
    expect(page.withClass("dg-focus-clear")).toHaveLength(0);
  });
});

describe("the board grouped by status", () => {
  it("has the other lists beside Next, with the keys at their foot", () => {
    const { page } = board();
    const aside = page.withClass("dg-board-aside")[0]!;
    expect(page.withClass("is-work-first")).toHaveLength(1);
    expect(aside.withClass("dg-column").map((node) => node.attributes["data-column"])).not.toContain("next");
    expect(aside.withClass("dg-key-legend")).toHaveLength(1);
    expect(page.withClass("dg-key-legend")).toHaveLength(1);
  });

  it("lists today's Calendar Actions in the Calendar list too, where the strip is hidden", () => {
    const { page, column } = board();
    expect(page.withClass("has-today-inside")).toHaveLength(1);
    expect(column("scheduled").withClass("dg-board-section-heading").map((node) => node.content)).toEqual(["Today1", "Later1"]);
    expect(column("scheduled").withClass("dg-card")).toHaveLength(2);
  });

  it("keeps the strip when the view has no Calendar column", () => {
    const { page } = board(ACTIONS, (view) => { view.visibleColumns = ["next", "waiting"]; });
    expect(page.withClass("is-work-first")).toHaveLength(1);
    expect(page.withClass("has-today-inside")).toHaveLength(0);
    expect(page.withClass("dg-today")).toHaveLength(1);
  });

  it("folds Done until it is opened", () => {
    const { column } = board();
    expect(column("done").withClass("is-folded")).toHaveLength(1);
    column("done").click("▸ Done");
    drawFrame();
    expect(column("done").withClass("is-folded")).toHaveLength(0);
  });
});

describe("the board by context", () => {
  it("keeps equal columns, the strip and the keys at the board's foot", () => {
    const { page } = board(ACTIONS, (view) => { view.groupBy = "context"; });
    expect(page.withClass("is-work-first")).toHaveLength(0);
    expect(page.withClass("dg-today-inside")).toHaveLength(0);
    expect(page.withClass("dg-key-legend")).toHaveLength(1);
  });
});

describe("the board's keys", () => {
  /** A port hands commands over a moment later. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("open the Project with P", async () => {
    const { sent, press } = board();
    press("N1", "p");
    await settled();
    expect(JSON.stringify(sent)).toContain('"type":"show-project"');
  });

  it("leave ⌘, Ctrl and ⌥ to Obsidian", async () => {
    const { sent, press } = board();
    press("N1", "w", { metaKey: true });
    press("N1", "p", { ctrlKey: true });
    press("N1", "e", { altKey: true });
    await settled();
    expect(sent).toEqual([]);
  });
});

it("has a saved view's options under More", () => {
  const { page } = board();
  expect(page.buttons("Save changes to “Mine”")).toHaveLength(1);
  expect(page.buttons("Delete view")).toHaveLength(1);
  expect(page.withClass("dg-popover")).toHaveLength(0);
});
