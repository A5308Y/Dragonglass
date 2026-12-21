import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import { defaultAnswers, type CheckInAnswers } from "../src/domain/check-in";
import {
  CALM_COUNT,
  TOP_COUNT,
  calmRank,
  candidates,
  capacityLevel,
  keepOrder,
  minutesWithoutBreak,
  parseListNote,
  parseNextMoveSettings,
  ruleRank,
  ruleSlice,
  type Candidate,
  type NextMoveInput,
} from "../src/domain/next-move";
import type { Action, Project } from "../src/domain/types";

const file = {} as TFile;

function action(id: string, changes: Partial<Action> = {}): Action {
  return { type: "gtd-action", id, title: `Action ${id}`, file, status: "next", created: "2026-12-01", ...changes };
}

const project: Project = { type: "gtd-project", id: "p", title: "Garden", file, status: "active", created: "2026-11-01" };
const parked: Project = { ...project, id: "q", title: "Boat", status: "someday" };

/** A Tuesday at 10:00, local time. */
const morning = new Date(2026, 11, 8, 10, 0);

function input(changes: Partial<NextMoveInput> = {}, answers: Partial<CheckInAnswers> = {}): NextMoveInput {
  return {
    now: morning,
    today: "2026-12-08",
    answers: { ...defaultAnswers(), ...answers },
    health: {},
    actions: [],
    projectsById: new Map([[project.id, project], [parked.id, parked]]),
    breadcrumbs: new Map([[project.id, "Garden"], [parked.id, "Boat"]]),
    inbox: { count: 0, oldestDays: 0 },
    feedsUnread: 0,
    readingContext: "Read/Review",
    sitting: { running: null, minutesWithoutBreak: 0, recent: null },
    dailyChecklist: null,
    focusReset: null,
    lists: [],
    recentlyDismissed: new Set(),
    ...changes,
  };
}

const ids = (list: { id: string }[]) => list.map((candidate) => candidate.id);

describe("How much is in the tank", () => {
  it("weighs energy against tiredness", () => {
    expect(capacityLevel({ energy: 5, tiredness: 1 })).toBe("high");
    expect(capacityLevel({ energy: 3, tiredness: 3 })).toBe("normal");
    expect(capacityLevel({ energy: 2, tiredness: 5 })).toBe("low");
  });
});

describe("Action candidates", () => {
  it("offers Next Actions of current work, not parked or finished ones, and not the reading list", () => {
    const all = candidates(input({
      actions: [
        action("a", { projectId: "p" }),
        action("b"),
        action("c", { projectId: "q" }),
        action("d", { status: "waiting" }),
        action("e", { context: "Read/Review" }),
      ],
    }));
    expect(ids(all.filter((candidate) => candidate.bucket === "actions"))).toEqual(["actions:a", "actions:b"]);
    expect(all.find((candidate) => candidate.id === "actions:a")).toMatchObject({ project: "Garden", act: { kind: "open-action", actionId: "a" } });
    expect(ids(all.filter((candidate) => candidate.bucket === "reading"))).toEqual(["reading:e"]);
  });

  it("leaves out heavy Actions when the tank is low, and ones longer than the time there is", () => {
    const actions = [action("heavy", { energy: "high" }), action("long", { estimate: 120 }), action("light", { energy: "low" })];
    const low = candidates(input({ actions }, { energy: 1, tiredness: 5, available: "1h" }));
    expect(ids(low.filter((candidate) => candidate.bucket === "actions"))).toEqual(["actions:light"]);
  });

  it("puts overdue and in-focus Actions first, and quick wins when time is short", () => {
    const ranked = ruleRank(candidates(input({
      actions: [action("plain"), action("focus", { focus: true }), action("late", { due: "2026-12-01" }), action("quick", { estimate: 5 })],
    }, { available: "15m" })));
    const actions = ranked.filter((candidate) => candidate.bucket === "actions");
    expect(ids(actions)).toEqual(["actions:late", "actions:focus", "actions:quick", "actions:plain"]);
    expect(actions[0]!.facts).toContain("overdue");
  });

  it("sinks what was set aside lately", () => {
    const all = candidates(input({ actions: [action("a"), action("b")], recentlyDismissed: new Set(["actions:a"]) }));
    const a = all.find((candidate) => candidate.id === "actions:a")!;
    const b = all.find((candidate) => candidate.id === "actions:b")!;
    expect(a.score).toBeLessThan(b.score);
  });
});

describe("The other buckets", () => {
  it("offers processing an Inbox that has Items, and the feeds", () => {
    const all = candidates(input({ inbox: { count: 12, oldestDays: 4 }, feedsUnread: 3 }));
    expect(all.find((candidate) => candidate.id === "process:inbox")).toMatchObject({ title: "Process the Inbox (12 Items)", facts: ["12 Items", "oldest 4 days"] });
    expect(all.find((candidate) => candidate.id === "process:feeds")?.act).toEqual({ kind: "open-feeds" });
    expect(candidates(input()).some((candidate) => candidate.bucket === "process")).toBe(false);
  });

  it("offers a Sitting on the Project in focus, sized by energy and time", () => {
    const actions = [action("a", { projectId: "p", focus: true }), action("b", { projectId: "p", focus: true })];
    const sitting = candidates(input({ actions }, { energy: 5, tiredness: 1, available: "2h" })).find((candidate) => candidate.bucket === "sitting");
    expect(sitting).toMatchObject({ minutes: 90, act: { kind: "sitting", projectId: "p" }, title: "A 90-minute Sitting on Garden" });
    const spread = candidates(input({ actions: [...actions, action("c", { focus: true })] })).find((candidate) => candidate.bucket === "sitting");
    expect(spread?.act).toEqual({ kind: "sitting", projectId: "" });
    expect(candidates(input({ actions }, { available: "15m" })).some((candidate) => candidate.bucket === "sitting")).toBe(false);
  });

  it("offers going back to a running Sitting above all else", () => {
    const ranked = ruleRank(candidates(input({ sitting: { running: { projectId: "p", title: "Garden" }, minutesWithoutBreak: 20, recent: null } })));
    expect(ranked[0]!.id).toBe("sitting:running");
  });

  it("puts food first when hungry, and a drink when thirsty", () => {
    const ranked = ruleRank(candidates(input({ actions: [action("a", { focus: true })] }, { hungry: true, thirsty: true })));
    expect(ids(ranked.slice(0, 2))).toEqual(["body:food", "body:drink"]);
  });

  it("suggests food at a mealtime long after the last meal, from Life Atlas's values", () => {
    const lunch = new Date(2026, 11, 8, 13, 0);
    const food = candidates(input({ now: lunch, health: { lastMeal: "07:30" } })).find((candidate) => candidate.id === "body:food");
    expect(food?.facts).toEqual(["last meal 5.5 h ago"]);
    expect(candidates(input({ now: lunch, health: { lastMeal: "11:30" } })).some((candidate) => candidate.id === "body:food")).toBe(false);
  });

  it("raises a walk for restlessness and little time outside", () => {
    const calm = candidates(input()).find((candidate) => candidate.id === "body:walk")!;
    const restless = candidates(input({ health: { outsideMinutes: 5 } }, { restless: true })).find((candidate) => candidate.id === "body:walk")!;
    expect(restless.score).toBeGreaterThan(calm.score);
    expect(restless.facts).toEqual(["restless", "5 min outside today"]);
  });

  it("offers the daily checklist, and Focus Reset after a Sitting stopped early", () => {
    const daily = { path: "GTD/Checklists/Daily.md", title: "Daily" };
    const reset = { path: "GTD/Checklists/Focus Reset.md", title: "Focus Reset" };
    const calm = candidates(input({ dailyChecklist: daily, focusReset: reset }));
    expect(ids(calm.filter((candidate) => candidate.bucket === "checklists"))).toEqual([`checklists:${daily.path}`]);
    const stopped = candidates(input({ focusReset: reset, sitting: { running: null, minutesWithoutBreak: 0, recent: { title: "Garden", stoppedEarly: true, minutesAgo: 5 } } }));
    expect(stopped.find((candidate) => candidate.bucket === "checklists")?.facts).toEqual(["the last Sitting stopped early"]);
  });

  it("offers list items from the top, favouring evening lists in the evening", () => {
    const games = { path: "GTD/Lists/Games.md", title: "Games", when: "evening" as const, items: ["Outer Wilds", "Hades"] };
    const morningList = candidates(input({ lists: [games] })).filter((candidate) => candidate.bucket === "list");
    expect(ids(morningList)).toEqual(["list:GTD/Lists/Games.md#0", "list:GTD/Lists/Games.md#1"]);
    expect(morningList[0]).toMatchObject({ label: "Games", title: "Outer Wilds", act: { kind: "open-note", path: "GTD/Lists/Games.md" } });
    const evening = candidates(input({ now: new Date(2026, 11, 8, 20, 0), lists: [games] })).find((candidate) => candidate.bucket === "list")!;
    expect(evening.score).toBeGreaterThan(morningList[0]!.score);
  });
});

describe("The rules' order", () => {
  it("lets no bucket take more than three of the first five", () => {
    const actions = Array.from({ length: 8 }, (_, index) => action(`a${index}`, { focus: true }));
    const top = ruleRank(candidates(input({ actions }, { available: "15m" }))).slice(0, TOP_COUNT);
    expect(top.filter((candidate) => candidate.bucket === "actions")).toHaveLength(3);
  });

  it("gives the first suggestion its time, within the time there is", () => {
    const first = candidates(input({ actions: [action("a", { estimate: 30 })] }))[0];
    expect(ruleSlice(first, { ...defaultAnswers(), available: "15m" })).toEqual({ minutes: 15, line: "The next 15 minutes: Action a." });
  });
});

describe("Too much", () => {
  const actions = [action("big", { energy: "high" }), action("small", { energy: "low" }), action("other")];

  it("leaves Focus Reset, one thing for the body and the lightest of the rest", () => {
    const ruled = ruleRank(candidates(input({ actions })));
    const calm = calmRank(ruled, { path: "Checklists/Focus Reset.md", title: "Focus Reset" });
    expect(calm).toHaveLength(CALM_COUNT);
    expect(calm[0]).toMatchObject({ id: "checklists:Checklists/Focus Reset.md", act: { kind: "checklist" } });
    expect(calm[1]!.bucket).toBe("body");
    expect(calm[2]!.id).toBe("actions:small");
  });

  it("takes Focus Reset as the rules offered it, and fills up from their order without one", () => {
    const reset = { path: "Reset.md", title: "Reset" };
    const ruled = ruleRank(candidates(input({ actions, focusReset: reset }, { stress: 5 })));
    expect(calmRank(ruled, reset)[0]).toBe(ruled.find((candidate) => candidate.id === "checklists:Reset.md"));
    const without = calmRank(ruled, null);
    expect(without).toHaveLength(CALM_COUNT);
    expect(new Set(ids(without)).size).toBe(CALM_COUNT);
  });
});

describe("List notes", () => {
  it("reads open list lines as items, skipping ticked ones, frontmatter and code", () => {
    const note = parseListNote("GTD/Lists/Podcasts.md", [
      "---",
      "minutes: 45",
      "---",
      "Some intro.",
      "- Lex Fridman: the latest episode",
      "- [x] Already heard",
      "- [ ] Hard Fork",
      "```",
      "- not an item",
      "```",
      "1. Numbered too",
    ].join("\n"), { minutes: 45, energy: "low", when: "nightly" });
    expect(note).toEqual({
      path: "GTD/Lists/Podcasts.md",
      title: "Podcasts",
      minutes: 45,
      energy: "low",
      when: "any",
      items: ["Lex Fridman: the latest episode", "Hard Fork", "Numbered too"],
    });
  });
});

describe("Focus without a break", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  it("adds up Sittings back to the last gap of a quarter of an hour", () => {
    const sessions = [
      { startedAt: "2026-12-08T11:00:00Z", endedAt: "2026-12-08T11:55:00Z", focusedSeconds: 50 * 60 },
      { startedAt: "2026-12-08T10:00:00Z", endedAt: "2026-12-08T10:50:00Z", focusedSeconds: 50 * 60 },
      { startedAt: "2026-12-08T08:00:00Z", endedAt: "2026-12-08T09:00:00Z", focusedSeconds: 60 * 60 },
    ];
    expect(minutesWithoutBreak(sessions, null, now)).toBe(100);
    expect(minutesWithoutBreak(sessions, { startedAt: "2026-12-08T12:05:00Z", focusedSeconds: 600 }, new Date("2026-12-08T12:15:00Z"))).toBe(110);
    expect(minutesWithoutBreak(sessions, null, new Date("2026-12-08T13:00:00Z"))).toBe(0);
  });
});

describe("Settings", () => {
  it("fall back to the defaults and keep the health switch on unless switched off", () => {
    expect(parseNextMoveSettings(undefined)).toMatchObject({ checkInPath: "GTD/check-ins.json", listsDirectory: "GTD/Lists", sendHealth: true });
    expect(parseNextMoveSettings({ listsDirectory: "/Lists/", sendHealth: false })).toMatchObject({ listsDirectory: "Lists", sendHealth: false });
  });
});

describe("keepOrder", () => {
  const candidate = (id: string, score: number, changes: Partial<Candidate> = {}): Candidate => ({
    id, bucket: "actions", label: "Action", ref: id, title: id, facts: [], act: { kind: "none" }, score, ...changes,
  });

  it("drops what was finished and keeps the rest where it was", () => {
    const shown = [candidate("a", 30), candidate("b", 20), candidate("c", 10)];
    // Rescored since: by the rules alone c would now come first.
    expect(ids(keepOrder(shown, [candidate("c", 40), candidate("a", 30)]))).toEqual(["a", "c"]);
  });

  it("puts what is new in by its score", () => {
    const shown = [candidate("a", 30), candidate("b", 10)];
    expect(ids(keepOrder(shown, [candidate("a", 30), candidate("b", 10), candidate("n", 20), candidate("m", 5), candidate("t", 50)])))
      .toEqual(["t", "a", "n", "b", "m"]);
  });

  it("takes the fresh version of what stays", () => {
    const [kept] = keepOrder([candidate("a", 30)], [candidate("a", 25, { title: "Renamed" })]);
    expect(kept).toMatchObject({ title: "Renamed", score: 25 });
  });

  it("treats a list item as gone once its line is ticked, though the next one takes its place in the note", () => {
    const item = (index: number, title: string) =>
      candidate(`list:GTD/Lists/Nice.md#${index}`, 15 - index, { bucket: "list", label: "Nice", ref: `GTD/Lists/Nice.md#${index}`, title });
    const shown = [item(0, "Bake bread"), item(1, "Call Ben")];
    const after = keepOrder(shown, [item(0, "Call Ben")]);
    expect(after.map((other) => other.title)).toEqual(["Call Ben"]);
  });
});

