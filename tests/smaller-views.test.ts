import { beforeAll, describe, expect, it, vi } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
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

describe("The check-in", () => {
  const open = (flags: object = {}) => {
    const { page, ports } = start(elm.CheckInDialog!, { today: [], used: {}, away: false, chatGptReads: false, ...flags });
    const sent: unknown[] = [];
    ports.checkInDialogToHost!.subscribe((value) => sent.push(value));
    const press = (label: string, index = 0) => { page.buttons(label)[index]!.press(); drawFrame(); };
    const save = () => { for (const node of page.all()) node.fire("submit", { preventDefault: () => undefined, stopPropagation: () => undefined }); drawFrame(); };
    return { page, sent, press, save };
  };

  it("sends what was tapped, and the rest as not answered", async () => {
    const { page, sent, press, save } = open();
    // Nothing to save yet.
    save();
    // The mood's buttons come first, then stress, energy and tiredness.
    press("4");
    press("2", 2);
    press("5", 1);
    press("5", 1);
    press("Restless");
    save();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ save: {
      mood: 4, energy: 2, tiredness: null, stress: null, feelings: [], strengths: {}, hungry: false, thirsty: false, restless: true, note: "", away: [],
    } });
    expect(page.content).not.toContain("stayed away");
  });

  it("sends the words picked in the cloud and one's own, without a strength", async () => {
    const { page, sent, press, save } = open({ used: { ruhig: 3, "müde vom Tag": 1 } });
    press("stolz");
    press("ruhig");
    press("stolz");
    press("müde vom Tag");
    page.all().find((node) => (node as unknown as { placeholder?: string }).placeholder === "Another word…")!
      .fire("input", { target: { value: " Albern,  ruhig, Freude " }, stopPropagation: () => undefined });
    drawFrame();
    // Not added yet, but it was meant too.
    save();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ save: { feelings: ["ruhig", "müde vom Tag", "albern", "freude"], strengths: { freude: 5 } } });
  });

  it("asks what kept someone away only before suggestions", () => {
    expect(open({ away: true, chatGptReads: true }).page.content).toMatch(/If you stayed away, why\?.*not the feelings/s);
  });

  it("lists the day's check-ins, with what was said, to take one back", async () => {
    const { page, sent, press } = open({ today: [{ id: "C1", time: "09:12", mood: 3, energy: null, tiredness: null, stress: 2, feelings: ["angst"], strengths: { angst: 7 }, note: "Rain" }] });
    expect(page.content).toContain("09:12 · Mood 3 · Stress 2");
    expect(page.content).toContain("Angst 7 · Rain");
    press("Delete the check-in at 09:12");
    await vi.waitFor(() => expect(sent).toEqual([{ remove: "C1" }]));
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
  it("counts the unread Items of collapsed feeds in the bar, but not in Discard all", () => {
    const feed = (id: string, count: number) => ({
      id, title: id, items: Array.from({ length: count }, (_, index) => ({ key: `${id}-${index}`, title: `${id} ${index}` })),
    });
    const feeds = { enabled: true, state: "idle", feeds: [feed("News", 2), feed("Blog", 3)] };
    const { page } = start(elm.Feeds!, { feeds });
    const unread = () => page.withClass("dg-feeds-unread")[0]!.content;
    expect(unread()).toBe("5 unread");
    expect(page.buttons("Discard all (5)")).toHaveLength(1);

    page.click("▾Collapse News");
    drawFrame();
    expect(unread()).toBe("5 unread");
    expect(page.buttons("Discard all (3)")).toHaveLength(1);

    page.click("Collapse feeds");
    drawFrame();
    expect(unread()).toBe("5 unread");
    expect(page.buttons("Discard all (0)")).toHaveLength(1);
  });

  const feeds = (items: object[], undoCount = 0) => ({ enabled: true, state: "idle", undoCount, feeds: [{ id: "news", title: "News", items }] });
  const item = (key: string, fields: object = {}) => ({ key, title: `Item ${key}`, link: `https://www.example.org/${key}`, summary: `About ${key}`, ...fields });
  const key = (name: string, chord = false, tagName = "ARTICLE") =>
    ({ key: name, ctrlKey: false, metaKey: chord, altKey: false, target: { tagName }, preventDefault: () => undefined });
  const opened = (items: object[], undoCount = 0) => {
    const { page, ports } = start(elm.Feeds!, { feeds: feeds(items, undoCount) });
    const sent: { command: Record<string, unknown> }[] = [];
    ports.feedsToHost!.subscribe((value) => sent.push(value as (typeof sent)[number]));
    return { page, ports, sent, pane: () => page.withClass("dg-feed-pane")[0]!, rows: () => page.withClass("dg-feed-row") };
  };

  it("shows the selected Item beside the list, and its main step and Discard on every row", () => {
    const { page, pane, rows } = opened([item("a"), item("b", { commentsUrl: "https://example.org/talk" })]);
    expect(pane().content).toContain("Item a");
    expect(pane().content).toContain("News · example.org");
    expect(pane().content).not.toContain("Comments");
    expect(rows().map((row) => row.withClass("dg-feed-row-actions")[0]!.content)).toEqual(["Read laterDiscard", "Comments laterDiscard"]);

    rows()[1]!.fire("focusin", {});
    drawFrame();
    expect(pane().content).toContain("About b");
    expect(pane().content).toContain("Comments");
    expect(page.withClass("is-selected")).toHaveLength(1);
  });

  it("puts reading the comments first, then the article, and Keep only where neither is on the web", async () => {
    const talk = { commentsUrl: "https://example.org/talk" };
    const main = (fields: object) => opened([item("a", fields)]).pane().withClass("mod-cta").map((button) => button.content);
    expect(main(talk)).toEqual(["Read comments laterT"]);
    expect(main({})).toEqual(["Read laterR"]);
    expect(main({ link: "" })).toEqual(["KeepK"]);
    const actions = opened([item("a", talk)]).pane().withClass("dg-feed-pane-actions")[0]!;
    expect(actions.childNodes.map((node) => node.content)).toEqual(["DiscardD", "OpenO", "CommentsC", "Read laterR", "KeepK", "Read comments laterT"]);

    const { sent, rows } = opened([item("a", talk)]);
    rows()[0]!.fire("keydown", key("t"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.command).toMatchObject({ key: "a", comments: true });
    const without = opened([item("a")]);
    without.rows()[0]!.fire("keydown", key("t"));
    without.rows()[0]!.fire("keydown", key("r"));
    await vi.waitFor(() => expect(without.sent).toHaveLength(1));
    expect(without.sent[0]!.command).toMatchObject({ key: "a", comments: false });
  });

  it("acts on the selected Item from the keyboard, but leaves chords and a button's Enter alone", async () => {
    const { sent, rows, pane } = opened([item("a"), item("b")]);
    rows()[1]!.fire("focusin", {});
    drawFrame();
    rows()[1]!.fire("keydown", key("c", true));
    pane().fire("keydown", key("Enter", false, "BUTTON"));
    pane().fire("keydown", key("d", false, "BUTTON"));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.command).toMatchObject({ type: "discard-feed-items", keys: ["b"] });
    drawFrame();
    expect(rows()[1]!.withClass("dg-feed-detail")).toEqual([]);
  });

  it("keeps the same Item open when a fetch adds one above it", () => {
    const { ports, pane, rows } = opened([item("a"), item("b")]);
    rows()[1]!.fire("focusin", {});
    drawFrame();
    ports.feedsFromHost!.send({ type: "feeds", feeds: feeds([item("new"), item("a"), item("b")]) });
    drawFrame();
    expect(pane().content).toContain("About b");
    // Once it is gone, the one that takes its place opens.
    ports.feedsFromHost!.send({ type: "feeds", feeds: feeds([item("new"), item("a")]) });
    drawFrame();
    expect(pane().content).toContain("About a");
  });

  it("undoes a discard with U, also once the list is empty", async () => {
    const { page, sent } = opened([], 3);
    expect(page.content).toContain("All caught up");
    page.withClass("dg-feeds-main")[0]!.fire("keydown", { ...key("u"), target: { id: "dg-feeds-main" } });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.command).toMatchObject({ type: "undo-feed-discard" });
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
