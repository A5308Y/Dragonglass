import { beforeAll, describe, expect, it, vi } from "vitest";
import { elmSnapshot, parseNextMoveCommand } from "../src/adapter/protocol";
import type { GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, loadElm, project, start } from "./fake-elm";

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
    const { page, ports } = start(elm.NextMove!, { today: [], recent: null, planReady: false, session: null });
    const sent: unknown[] = [];
    ports.nextMoveToHost!.subscribe((value) => sent.push(value));
    page.click("Back");
    // Elm sends through its scheduler, a moment later.
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(parseNextMoveCommand(sent[0])).toMatchObject({ command: { type: "back-to-suggestions" } });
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
});
