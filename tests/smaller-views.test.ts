import { beforeAll, describe, expect, it, vi } from "vitest";
import { elmSnapshot, parseNextMoveCommand } from "../src/adapter/protocol";
import type { GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const snapshot = () => {
  const actions = [
    action("A1", { title: "Brainstorm the garden" }),
    action("A2", { title: "Brainstorm a boat trip", projectId: "P3" }),
  ];
  // P3 sits below a Someday/Maybe Project, so its Action isn't offered.
  const projects = [project("P1"), project("P2", { status: "someday" }), project("P3", { status: "backlog", parentProjectId: "P2" })];
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
  };
  return elmSnapshot(vault, defaultSettings(), "2026-12-21", () => "");
};

describe("Brainstorm", () => {
  it("opens on the topics to choose from, not in a session", () => {
    const { page } = start(elm.Brainstorm!, { snapshot: snapshot(), words: [], randomIndex: 0, partner: false, inspirations: [] });
    const topics = page.withClass("dg-brainstorm-topic").map((node) => node.content);
    expect(topics).toHaveLength(2);
    expect(topics[0]).toContain("Brainstorm the garden");
    expect(topics[1]).toContain("Surprise me");
    expect(page.content).not.toContain("boat trip");
    expect(page.buttons("Start five minutes")).toEqual([]);
    expect(page.withClass("dg-brainstorm-timer")).toEqual([]);
  });
});

describe("What to do next?", () => {
  it("has a way back from the full check-in", async () => {
    const { page, ports } = start(elm.NextMove!, { today: [], recent: null, planReady: false, session: null, calendar: { now: null, next: null, problem: "" }, modes: [], fillIn: null });
    const sent: unknown[] = [];
    ports.nextMoveToHost!.subscribe((value) => sent.push(value));
    page.click("Back");
    // Elm sends through its scheduler, a moment later.
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(parseNextMoveCommand(sent[0])).toMatchObject({ command: { type: "back-to-suggestions" } });
  });
});

describe("The Someday/Maybe Review", () => {
  it("shows a wake-up date only where one is set or asked for", () => {
    const projects = [project("P1", { status: "someday" }), project("P2", { status: "someday", activateAt: "2027-03-01" })];
    const vault: GtdSnapshot = {
      revision: 1, inboxItems: [], actions: [], projects, inboxItemsById: new Map(), actionsById: new Map(),
      projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
    };
    const { page } = start(elm.SomedayReview!, { snapshot: elmSnapshot(vault, defaultSettings(), "2026-12-21", () => ""), checklists: [] });
    expect(page.withClass("dg-someday-wake")).toHaveLength(1);
    page.click("Wake up…");
    drawFrame();
    expect(page.withClass("dg-someday-wake")).toHaveLength(2);
    expect(page.buttons("Wake up…")).toEqual([]);
  });
});

describe("Feeds switched off", () => {
  it("offers the settings instead of fetching", () => {
    const feeds = { enabled: false, feeds: [], items: [], undoCount: 0, status: { state: "idle" } };
    const { page } = start(elm.Feeds!, { feeds });
    expect(page.content).toContain("Feeds are switched off");
    expect(page.buttons("Fetch")).toEqual([]);
    expect(page.buttons("Add feed…")).toEqual([]);
    expect(page.buttons("Open settings")).toHaveLength(1);
  });
});

describe("Feeds", () => {
  it("counts the unread Items of collapsed feeds in the heading, but not in Discard all", () => {
    const feed = (id: string, count: number) => ({
      id, title: id, items: Array.from({ length: count }, (_, index) => ({ key: `${id}-${index}`, title: `${id} ${index}` })),
    });
    const feeds = { enabled: true, state: "idle", feeds: [feed("News", 2), feed("Blog", 3)] };
    const { page } = start(elm.Feeds!, { feeds });
    const heading = () => page.withClass("dg-view-title")[0]!.content;
    expect(heading()).toBe("RSS Feeds5");
    expect(page.buttons("Discard all (5)")).toHaveLength(1);

    page.click("▾Collapse News");
    drawFrame();
    expect(heading()).toBe("RSS Feeds5");
    expect(page.buttons("Discard all (3)")).toHaveLength(1);

    page.click("Collapse feeds");
    drawFrame();
    expect(heading()).toBe("RSS Feeds5");
    expect(page.buttons("Discard all (0)")).toHaveLength(1);
  });
});

describe("Checklists", () => {
  it("lists the daily one once", () => {
    const summary = (title: string) => ({ path: `${title}.md`, title, itemCount: 3, openRunId: null, lastFinished: "" });
    const state = {
      directory: "GTD/Checklists", daily: "Morning.md", dailyDone: false, today: "2026-12-21", shortLimit: 9,
      checklists: [summary("Morning"), summary("Packing")], recent: [], run: null,
    };
    const { page } = start(elm.Checklists!, state);
    expect(page.content.split("Morning")).toHaveLength(3); // the title, and "Edit the note Morning"
    expect(page.content).toContain("Other checklists");
  });

  it("gives each item's tick box a label around it to tap, until the run is finished", () => {
    const run = {
      id: "r", path: "Morning.md", title: "Morning", startedDay: "2026-12-21", startedTime: "08:00", finished: false, noteMissing: false,
      blocks: ["Water", "Stretch"].map((text) => ({ kind: "item", key: text, text, depth: 0 })), marks: [], removed: [], repeatedlySkipped: [],
    };
    const state = { directory: "GTD/Checklists", daily: "", dailyDone: false, today: "2026-12-21", shortLimit: 9, checklists: [], recent: [] };
    const draw = (finished: boolean) => start(elm.Checklists!, { ...state, run: { ...run, finished } }).page;
    const ticks = draw(false).withClass("dg-checklist-tick");
    expect(ticks).toHaveLength(2);
    // Nothing but the box: the item's own text names it.
    for (const tick of ticks) expect([tick.childNodes.length, tick.content]).toEqual([1, ""]);
    expect(draw(false).withClass("dg-checklist-skip")).toHaveLength(2);
    expect(draw(true).withClass("dg-checklist-skip")).toEqual([]);
  });
});
