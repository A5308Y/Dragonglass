import { beforeAll, describe, expect, it, vi } from "vitest";
import { ELM_PROTOCOL_VERSION, elmSnapshot, parseActionBoardCommand, parseNextMoveCommand } from "../src/adapter/protocol";
import { actionLacks, fillInFor } from "../src/domain/missing-details";
import type { Action, GtdSnapshot, Project, SavedView } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { cachedSectionHasText, readMarkdownSection } from "../src/utils/markdown";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));

function snapshot(actions: Action[], projects: Project[], view: Partial<SavedView> = {}) {
  const settings = defaultSettings();
  settings.savedViews = [{ ...settings.savedViews[0]!, id: "v", filters: [], visibleColumns: null, ...view }];
  settings.activeSavedViewId = "v";
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
    actionsById: byId(actions), projectsById: byId(projects), issues: [],
  };
  return elmSnapshot(vault, settings, "2026-12-21", () => "");
}

const projects = [project("P1"), project("P2", { status: "someday" })];
const actions = [
  action("Bare"),
  action("Normal", { energy: "medium" }),
  action("Parked", { projectId: "P2" }),
  action("Waiting", { status: "waiting" }),
  action("Article", { context: "Read/Review" }),
];

describe("what lacks a detail", () => {
  const lacking = (detail: "energy" | "mode") =>
    actions.filter((item) => actionLacks(item, detail, byId(projects), "Read/Review")).map((item) => item.id);

  it("is a Next Action of current work, off the reading list, with nothing chosen", () => {
    expect(lacking("energy")).toEqual(["Bare"]);
    expect(lacking("mode")).toEqual(["Bare", "Normal"]);
  });

  it("is a Project whose Desired outcome section holds nothing", () => {
    // As Obsidian's cache has a note: every heading, and every block with the headings among them.
    const cache = (note: string) => {
      const lines = [...note.matchAll(/^.+$/gm)].map((match) => ({ text: match[0], position: { start: { offset: match.index } } }));
      const headings = lines.flatMap(({ text, position }) => {
        const heading = /^(#+) (.*)$/.exec(text);
        return heading ? [{ heading: heading[2]!, level: heading[1]!.length, position }] : [];
      });
      return { headings, sections: lines };
    };
    const notes = {
      "# P\n\n## Desired outcome\n\n\n\n## Notes\n\nText\n": false,
      "# P\n\n## Desired outcome\n\nWarm rooms.\n\n## Notes\n": true,
      "# P\n\n## Desired outcome\n\n### By spring\n\n## Notes\n": true,
      "# P\n\n## Desired outcome\n": false,
      "# P\n\nText\n": false,
    };
    for (const [note, has] of Object.entries(notes)) {
      expect(cachedSectionHasText(cache(note), "Desired outcome"), note).toBe(has);
      expect(readMarkdownSection(note, "Desired outcome") !== "", note).toBe(has);
    }
  });
});

describe("the detail offered on a day", () => {
  const many = { energy: 9, outcome: 8, mode: 7, estimate: 6 };

  it("takes turns, and stays the same all day", () => {
    const days = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"].map((day) => fillInFor(many, day)!.detail);
    expect(new Set(days).size).toBe(4);
    expect(fillInFor(many, "2026-12-25")!.detail).toBe(days[0]);
  });

  it("passes over what is nearly complete, and is nothing when all is", () => {
    for (const day of ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]) {
      expect(fillInFor({ energy: 2, outcome: 0, mode: 5, estimate: 0 }, day)).toEqual({ detail: "mode", count: 5 });
    }
    expect(fillInFor({ energy: 2, outcome: 2, mode: 2, estimate: 2 }, "2026-12-21")).toBeNull();
  });
});

describe("the Action board's list of missing details", () => {
  const hiding: [string, object, Partial<SavedView>][] = [
    ["only those in focus", { focusOnly: true }, {}],
    ["Quick wins", { quickWins: true }, {}],
    ["a hidden column", {}, { visibleColumns: ["waiting"] }],
    ["a context filter", {}, { filters: [{ kind: "value", field: "context", operator: "in", values: ["Elsewhere"] }] }],
  ];

  it.each(hiding)("shows them although %s leaves them out, and gives the view back", (_name, flags, view) => {
    const { page, ports } = start(elm.ActionBoard!, { ...snapshot(actions, projects, view), ...flags });
    const before = page.content;
    expect(before).not.toContain("Action Bare");
    ports.fromHost!.send({ type: "show-missing", detail: "energy" });
    drawFrame();
    expect(page.content).toContain("1 Next Action without an energy level");
    expect(page.withClass("dg-card").map((card) => card.content.includes("Action Bare"))).toEqual([true]);
    page.click("← Back to my view");
    drawFrame();
    expect(page.content).toBe(before);
  });

  it("fills the detail in with one tap", async () => {
    const { page, ports } = start(elm.ActionBoard!, snapshot(actions, projects));
    const sent: unknown[] = [];
    ports.toHost!.subscribe((value) => sent.push(value));
    ports.fromHost!.send({ type: "show-missing", detail: "energy" });
    drawFrame();
    page.click("🔋 Normal");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(parseActionBoardCommand(sent[0])?.command).toEqual({ type: "fill-in-detail", actionId: "Bare", energy: "medium" });
    page.click("Estimate · 2");
    drawFrame();
    page.click("💨 5 min");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(parseActionBoardCommand(sent[1])?.command).toMatchObject({ type: "fill-in-detail", estimate: 5 });
  });

  it("gives way to an Action picked in What to do next?", () => {
    const { page, ports } = start(elm.ActionBoard!, snapshot(actions, projects));
    ports.fromHost!.send({ type: "show-missing", detail: "energy" });
    ports.fromHost!.send({ type: "pin-action", actionId: "Normal" });
    drawFrame();
    expect(page.withClass("dg-pinned")[0]!.content).toContain("Action Normal");
  });

  it("sends exactly one detail at a time", () => {
    const envelope = (command: object) => ({ protocolVersion: ELM_PROTOCOL_VERSION, requestId: "1", command });
    expect(parseActionBoardCommand(envelope({ type: "fill-in-detail", actionId: "Bare", mode: "Calm" }))).not.toBeNull();
    expect(parseActionBoardCommand(envelope({ type: "fill-in-detail", actionId: "Bare" }))).toBeNull();
    expect(parseActionBoardCommand(envelope({ type: "fill-in-detail", actionId: "Bare", energy: "low", mode: "Calm" }))).toBeNull();
  });
});

it("a chosen normal energy counts as normal energy everywhere else", () => {
  const view: Partial<SavedView> = { groupBy: "energy", filters: [{ kind: "value", field: "energy", operator: "in", values: [""] }] };
  const { page } = start(elm.ActionBoard!, snapshot(actions.slice(0, 2), projects, view));
  expect(page.withClass("dg-column")).toHaveLength(1);
  expect(page.withClass("dg-column")[0]!.content).toContain("Action Bare");
  expect(page.withClass("dg-column")[0]!.content).toContain("Action Normal");
});

describe("the Projects board's list of missing outcomes", () => {
  const tree = [project("P1"), project("P2", { parentProjectId: "P1" }), project("P3")];
  const flags = () => ({
    snapshot: snapshot([], tree), initialProjectId: null, isMac: true, isPhone: false,
    projectMeta: tree.map((item) => ({
      id: item.id, breadcrumb: item.title, activeSubprojects: 0, supportFiles: 0, imageUrl: "", actionIssue: null, blockers: [],
      created: item.created, missingOutcome: item.id !== "P3",
    })),
  });

  it("shows sub-projects too, opens one to write, and gives the board back", () => {
    const { page, ports } = start(elm.Projects!, flags());
    const before = page.content;
    ports.projectsFromHost!.send({ type: "show-missing-outcomes" });
    drawFrame();
    expect(page.content).toContain("2 Active Projects without a desired outcome");
    expect(page.withClass("dg-project-card").map((card) => card.withClass("dg-card-title")[0]!.content)).toEqual(["Project P1", "Project P2"]);
    page.click("Project P2: Write outcome");
    drawFrame();
    ports.projectsFromHost!.send({
      type: "project-detail",
      detail: { projectId: "P2", purpose: "", ideas: [], desiredOutcome: "", diary: [], support: { sort: "recent", pinned: [], recent: [], groups: [] } },
    });
    drawFrame();
    expect(page.withClass("dg-outcome-input")).toHaveLength(1);
    page.click("← Projects");
    drawFrame();
    expect(page.content).toContain("2 Active Projects without a desired outcome");
    page.click("← Back to my view");
    drawFrame();
    expect(page.content).toBe(before);
  });
});

describe("the card in What to do next?", () => {
  const session = {
    checkInId: "", quick: true, calm: false, level: "normal",
    answers: { energy: 3, tiredness: 3, mood: 3, stress: 3, available: "1h", hungry: false, thirsty: false, restless: false, mode: "", contexts: [], note: "", away: [] },
    health: [], poorNight: null, ranking: "none", rankingNote: "", picks: [], modelSlice: null, wildcard: null,
    suggestions: [], chosen: "", dismissed: [],
  };
  const flags = (fields: object) => ({ today: [], recent: null, planReady: false, session, calendar: { now: null, next: null, problem: "" }, modes: [], contexts: [], fillIn: { detail: "energy", count: 12 }, ...fields });

  it("names one gap and opens it", async () => {
    const { page, ports } = start(elm.NextMove!, flags({}));
    const sent: unknown[] = [];
    ports.nextMoveToHost!.subscribe((value) => sent.push(value));
    expect(page.withClass("dg-fill-in-card")[0]!.content).toContain("12 Actions have no energy level.");
    page.click("Fill in a few");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(parseNextMoveCommand(sent[0])?.command.type).toBe("open-fill-in");
  });

  it("stays away when there is nothing to fill in, and from Too much?", () => {
    expect(start(elm.NextMove!, flags({ fillIn: null })).page.withClass("dg-fill-in-card")).toEqual([]);
    expect(start(elm.NextMove!, flags({ session: { ...session, calm: true } })).page.withClass("dg-fill-in-card")).toEqual([]);
  });
});
