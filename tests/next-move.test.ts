import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import { AVAILABLE_MINUTES, capacityLevel, defaultAnswers, type CheckInAnswers } from "../src/domain/check-in";
import {
  CALM_COUNT,
  TOP_COUNT,
  calmRank,
  candidates,
  keepOrder,
  minutesWithoutBreak,
  contextsInUse, modesInUse,
  leadWith,
  todaySuggestions,
  variedPick,
  parseListNote,
  parseNextMoveSettings,
  ruleRank,
  sliceMinutes,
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
    minutes: AVAILABLE_MINUTES[answers.available ?? "1h"],
    health: {},
    guessedLow: false,
    actions: [],
    focusedProjects: [],
    projectsById: new Map([[project.id, project], [parked.id, parked]]),
    breadcrumbs: new Map([[project.id, "Garden"], [parked.id, "Boat"]]),
    inbox: { count: 0, oldestDays: 0 },
    feedsUnread: 0,
    readingContext: "Read/Review",
    sitting: { running: null, minutesWithoutBreak: 0, recent: null },
    dailyChecklist: null,
    focusReset: null,
    lists: [],
    games: [],
    recentlyDismissed: new Set(),
    startedActionId: "",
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

  it("puts in-focus and then overdue Actions first, and quick wins when time is short", () => {
    const ranked = ruleRank(candidates(input({
      actions: [action("plain"), action("focus", { focus: true }), action("late", { due: "2026-12-01" }), action("quick", { estimate: 5 })],
    }, { available: "15m" })));
    const actions = ranked.filter((candidate) => candidate.bucket === "actions");
    expect(ids(actions)).toEqual(["actions:focus", "actions:late", "actions:quick", "actions:plain"]);
    expect(actions[1]!.facts).toContain("overdue");
  });

  it("sinks what was set aside lately", () => {
    const all = candidates(input({ actions: [action("a"), action("b")], recentlyDismissed: new Set(["actions:a"]) }));
    const a = all.find((candidate) => candidate.id === "actions:a")!;
    const b = all.find((candidate) => candidate.id === "actions:b")!;
    expect(a.score).toBeLessThan(b.score);
  });
});

describe("The mode an Action fits", () => {
  const actions = [action("plain"), action("deep", { mode: "Focused" }), action("fidget", { mode: "restless" })];
  const order = (answers: Partial<CheckInAnswers>, list = actions) =>
    ids(ruleRank(candidates(input({ actions: list }, answers))).filter((candidate) => candidate.bucket === "actions"));

  it("brings Actions of the mode one is in to the front, and those of another behind the ones without", () => {
    expect(order({ mode: "focused" })).toEqual(["actions:deep", "actions:plain", "actions:fidget"]);
    expect(candidates(input({ actions })).find((candidate) => candidate.id === "actions:deep")).toMatchObject({ mode: "Focused" });
  });

  it("takes Restless in the check-in as the mode of that name, without pushing others back", () => {
    expect(order({ restless: true })[0]).toBe("actions:fidget");
    const deep = (answers: Partial<CheckInAnswers>) => candidates(input({ actions }, answers)).find((candidate) => candidate.id === "actions:deep")!.score;
    expect(deep({ restless: true })).toBe(deep({}));
  });

  it("doesn't hide what is overdue and has no mode", () => {
    expect(order({ mode: "focused" }, [...actions, action("late", { due: "2026-12-01" })])[0]).toBe("actions:late");
  });

  it("offers the modes the Next Actions of current work have, the most used first", () => {
    const list = [
      action("a", { mode: "restless" }), action("b", { mode: "focused" }), action("c", { mode: "Focused" }),
      action("d", { mode: "creative", status: "done" }), action("e", { mode: "social", projectId: "q" }), action("f"),
    ];
    expect(modesInUse(list, input().projectsById)).toEqual(["focused", "restless"]);
  });
});

describe("The contexts possible now", () => {
  const actions = [action("anywhere"), action("mow", { context: "Garden" }), action("mail", { context: "Laptop" }), action("call", { context: "Phone" })];
  const offered = (answers: Partial<CheckInAnswers>, more: Partial<NextMoveInput> = {}) =>
    ids(candidates(input({ actions, ...more }, answers)).filter((candidate) => candidate.bucket === "actions")).sort();

  it("leave out Actions that need another one, and keep those without", () => {
    expect(offered({})).toEqual(["actions:anywhere", "actions:call", "actions:mail", "actions:mow"]);
    expect(offered({ contexts: ["laptop"] })).toEqual(["actions:anywhere", "actions:mail"]);
    expect(offered({ contexts: ["Laptop", "Phone"] })).toEqual(["actions:anywhere", "actions:call", "actions:mail"]);
  });

  it("keep the Action already started, what is on the calendar and the reading list", () => {
    expect(offered({ contexts: ["Laptop"] }, { startedActionId: "mow" })).toContain("actions:mow");
    const planned = action("planned", { context: "Errands", status: "scheduled", scheduledStart: input().today });
    expect(offered({ contexts: ["Laptop"] }, { actions: [planned] })).toEqual(["actions:planned"]);
    const book = action("book", { context: "Read/Review" });
    expect(ids(candidates(input({ actions: [book] }, { contexts: ["Laptop"] })))).toContain("reading:book");
  });

  it("count only the Actions in focus that are possible for a Sitting", () => {
    const focused = [action("a", { focus: true, context: "Laptop" }), action("b", { focus: true, context: "Garden" })];
    const sitting = (contexts: string[]) => candidates(input({ actions: focused }, { contexts })).find((candidate) => candidate.bucket === "sitting");
    expect(sitting([])!.facts).toEqual(["2 Actions in focus"]);
    expect(sitting(["Laptop"])!.facts).toEqual(["1 Action in focus"]);
    expect(sitting(["Phone"])).toBeUndefined();
  });

  it("are chosen from those of current work, the most used first, without the reading list's", () => {
    const list = [
      action("a", { context: "Phone" }), action("b", { context: "Laptop" }), action("c", { context: "laptop" }),
      action("d", { context: "Read/Review" }), action("e", { context: "Shop", projectId: "q" }), action("f", { context: "Desk", status: "done" }),
    ];
    expect(contextsInUse(list, input().projectsById, "Read/Review")).toEqual(["Laptop", "Phone"]);
  });
});

describe("The calendar", () => {
  const scheduled = (id: string, start: string, minutes?: number) =>
    action(id, { status: "scheduled", scheduledStart: start, ...(minutes ? { durationMinutes: minutes } : {}) });
  const at = (hours: number, minutes: number) => new Date(2026, 11, 8, hours, minutes).toISOString();
  const offered = (...actions: Action[]) => candidates(input({ actions })).filter((candidate) => candidate.bucket === "actions");

  it("offers Calendar Actions once their time has come, not before", () => {
    const list = offered(scheduled("now", at(9, 30), 60), scheduled("soon", at(10, 10), 30), scheduled("later", at(12, 0), 30));
    expect(list.map((candidate) => [candidate.ref, candidate.facts[0], candidate.fixed])).toEqual([["now", "now, until 10:30", true], ["soon", "starts at 10:10", true]]);
  });

  it("offers today's without a time, and those that went by without a tick", () => {
    const list = offered(scheduled("day", "2026-12-08"), scheduled("tomorrow", "2026-12-09"), scheduled("missed", at(8, 0), 30), scheduled("old", "2026-12-04"));
    expect(list.map((candidate) => [candidate.ref, candidate.facts[0]])).toEqual([
      ["day", "on the calendar today"], ["missed", "was planned for 08:00"], ["old", "was planned for 04.12.2026"],
    ]);
  });

  it("puts one that starts now before overdue work", () => {
    const ranked = ruleRank(candidates(input({ actions: [action("late", { due: "2026-12-01" }), scheduled("now", at(10, 5), 30)] })));
    expect(ranked[0]!.id).toBe("actions:now");
  });

  it("leaves out what doesn't fit before the next commitment, but not the Action being done", () => {
    const actions = [action("hour", { estimate: 60 }), action("quick", { estimate: 15 })];
    const refs = (startedActionId: string) =>
      candidates(input({ actions, minutes: 40, startedActionId })).filter((candidate) => candidate.bucket === "actions").map((candidate) => candidate.ref);
    expect(refs("")).toEqual(["quick"]);
    expect(refs("hour").sort()).toEqual(["hour", "quick"]);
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
    expect(sliceMinutes({ minutes: 30 }, defaultAnswers(), 15)).toBe(15);
    expect(sliceMinutes({}, defaultAnswers(), 60)).toBe(50);
    expect(sliceMinutes({}, defaultAnswers(), 3)).toBe(3);
    // A Calendar Action takes as long as it takes.
    expect(sliceMinutes({ minutes: 45, fixed: true }, defaultAnswers(), 5)).toBe(45);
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
    expect(parseNextMoveSettings(undefined)).toMatchObject({ checkInPath: "GTD/check-ins.json", listsDirectory: "GTD/Lists", sendHealth: true, calendarIds: ["primary"] });
    expect(parseNextMoveSettings({ calendarIds: [] }).calendarIds).toEqual([]);
    expect(parseNextMoveSettings({ calendarIds: [" work@example.com ", "primary", "primary"] }).calendarIds).toEqual(["work@example.com", "primary"]);
    expect(parseNextMoveSettings(undefined).poorNightBelow).toBe(70);
    expect(parseNextMoveSettings({ poorNightBelow: 0 }).poorNightBelow).toBe(0);
    expect(parseNextMoveSettings({ poorNightBelow: "bad" }).poorNightBelow).toBe(70);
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


describe("What is in focus", () => {
  it("comes before what is due: own stars, then the step of a Project in focus, while a meal keeps its place", () => {
    const steps = [action("step", { projectId: "p" })];
    const actions = [action("due", { due: "2026-12-08" }), ...steps, action("own", { focus: true })];
    const focusedProjects = [{ project, steps, open: steps, lastWorked: undefined }];
    const order = (changes: Partial<NextMoveInput>) => ruleRank(candidates(input(changes, { hungry: true }))).filter((entry) => entry.bucket !== "sitting");
    const plain = order({ actions: actions.map(({ focus: _, ...rest }) => rest) });
    const focused = order({ actions, focusedProjects });
    expect(ids(focused.filter((entry) => entry.bucket === "actions"))).toEqual(["actions:own", "actions:step", "actions:due"]);
    expect(focused.findIndex((entry) => entry.bucket !== "actions")).toBe(plain.findIndex((entry) => entry.bucket !== "actions"));
  });
});

describe("Today's two suggestions", () => {
  const pick = (changes: Partial<NextMoveInput>, answers: Partial<CheckInAnswers> = {}, aside: string[] = [], started = "") => {
    const given = input(changes, answers);
    const { sitting, other, otherKind } = todaySuggestions(given, ruleRank(candidates(given)), started, new Set(aside));
    return [sitting?.id, other?.id, otherKind];
  };

  it("put what is in focus before what is overdue for the Sitting, however long it is", () => {
    const actions = [action("late", { due: "2026-12-01" }), action("big", { focus: true, estimate: 120 }), action("call", { estimate: 5 })];
    expect(pick({ actions })).toEqual(["actions:big", "actions:call", "easy"]);
  });

  it("go by turns through the Projects in focus, after the Actions starred themselves", () => {
    const boat: Project = { ...project, id: "q", title: "Boat" };
    const [paint, dig, plant] = [action("paint", { projectId: "q" }), action("dig", { projectId: "p", context: "Outside" }), action("plant", { projectId: "p", context: "Home" })];
    const entry = (own: Project, steps: Action[]) => ({ project: own, steps, open: steps, lastWorked: undefined });
    const changes = {
      actions: [action("late", { due: "2026-12-01" }), paint, dig, plant], projectsById: new Map([["p", project], ["q", boat]]),
      focusedProjects: [entry(project, [dig, plant]), entry(boat, [paint])],
    };
    expect(pick(changes)[0]).toBe("actions:dig");
    // Not possible here: a later step of the same Project instead, else the other Project's.
    expect(pick(changes, { contexts: ["Home"] })[0]).toBe("actions:plant");
    expect(pick({ ...changes, actions: [...changes.actions, action("own", { focus: true })] })[0]).toBe("actions:own");
  });

  it("find a Sitting with nothing in focus", () => {
    expect(pick({ actions: [action("a"), action("b", { due: "2026-12-08" })] })).toEqual(["actions:b", "actions:a", "other"]);
  });

  it("leave the Sitting out when less than 25 minutes are left or one is running", () => {
    const actions = [action("a", { focus: true }), action("call", { energy: "low" })];
    expect(pick({ actions, minutes: 24 })).toEqual([undefined, "actions:call", "easy"]);
    expect(pick({ actions, sitting: { running: { projectId: "", title: "x" }, minutesWithoutBreak: 0, recent: null } })[0]).toBeUndefined();
  });

  it("never use a short Action for a Sitting", () => {
    expect(pick({ actions: [action("call", { focus: true, estimate: 15 })] })).toEqual([undefined, "actions:call", "easy"]);
  });

  it("offer a break after long focus, and skip what was set aside", () => {
    const actions = [action("a", { focus: true }), action("b"), action("call", { estimate: 5 })];
    expect(pick({ actions, sitting: { running: null, minutesWithoutBreak: 55, recent: null } })).toEqual(["actions:a", "body:break", "break"]);
    expect(pick({ actions }, {}, ["actions:a"])).toEqual(["actions:b", "actions:call", "easy"]);
  });

  it("call nothing easy that is long, heavy or doesn't say", () => {
    const actions = [action("a", { focus: true }), action("long", { energy: "low", estimate: 60 }), action("heavy", { energy: "high", estimate: 5 }), action("unsaid")];
    expect(pick({ actions })[2]).toBe("other");
  });

  it("find the easy one behind more Actions than the rules offer, and open on it", () => {
    const actions = [...Array.from({ length: 40 }, (_, index) => action(`big${index}`, { due: "2026-12-08", estimate: 30 })), action("call", { estimate: 5 })];
    expect(pick({ actions }).slice(1)).toEqual(["actions:call", "easy"]);
    const given = input({ actions });
    expect(leadWith(ruleRank(candidates(given)), given, "actions:call")[0]!.id).toBe("actions:call");
  });

  it("pick any easy one by chance, and keep it while it is among them", () => {
    const easy = candidates(input({ actions: ["a", "b", "c"].map((id) => action(id, { estimate: 5 })) })).filter((entry) => entry.bucket === "actions");
    expect([0, 0.5, 0.99].map((chance) => variedPick(easy, "", () => chance)?.id)).toEqual(easy.map((entry) => entry.id));
    expect(variedPick(easy, "actions:b", () => 0.99)?.id).toBe("actions:b");
    expect(variedPick(easy, "actions:gone", () => 0)?.id).toBe(easy[0]!.id);
    expect(variedPick([], "actions:b")).toBeUndefined();
  });

  it("put the lightest first when the check-in says low energy or stress", () => {
    const actions = [action("a", { focus: true }), action("quick", { estimate: 5, due: "2026-12-08" }), action("light", { energy: "low" })];
    const fits = (answers: Partial<CheckInAnswers>, changes: Partial<NextMoveInput> = {}) => {
      const given = input({ actions, ...changes }, answers);
      const { sitting, other, easyFits } = todaySuggestions(given, ruleRank(candidates(given)));
      return [sitting?.id, other?.id, easyFits];
    };
    expect(fits({})).toEqual(["actions:a", "actions:quick", false]);
    expect(fits({ energy: 2, tiredness: 4 })).toEqual(["actions:a", "actions:light", true]);
    expect(fits({ stress: 4 })).toEqual(["actions:a", "actions:light", true]);
    // Only guessed from a poor night, which Today says in a line of its own.
    expect(fits({ energy: 2, tiredness: 4 }, { guessedLow: true })).toEqual(["actions:a", "actions:light", false]);
  });

  it("go on with what was started", () => {
    const actions = [action("a", { focus: true }), action("b"), action("call", { estimate: 5 }), action("mail", { estimate: 5 })];
    expect(pick({ actions, startedActionId: "b" }, {}, [], "actions:b")).toEqual(["actions:b", "actions:call", "easy"]);
    expect(pick({ actions, startedActionId: "mail" }, {}, [], "actions:mail")).toEqual(["actions:a", "actions:mail", "started"]);
  });
});

describe("Steam games", () => {
  const evening = new Date(2026, 11, 8, 20, 0);
  const games = [{ id: "7", name: "Hades™", because: ["Action"], minutes: 0, recentMinutes: 0 }, { id: "8", name: "Tea Garden", because: ["Cozy"], minutes: 0, recentMinutes: 0 }];
  const steam = (changes: Partial<NextMoveInput>) => candidates(input({ games, ...changes })).filter((candidate) => candidate.label === "Steam");

  it("stand beside the lists, without those that are on one already", () => {
    expect(steam({}).map(({ title }) => title)).toEqual(["Hades™", "Tea Garden"]);
    const lists = [{ path: "GTD/Lists/Games.md", title: "Games", when: "any" as const, items: ["[[Hades]]"] }];
    expect(steam({ lists }).map(({ title }) => title)).toEqual(["Tea Garden"]);
  });

  it("rise in the evening, sink during work, and need half an hour", () => {
    expect(steam({ now: evening })[0]!.score).toBeGreaterThan(steam({})[0]!.score);
    expect(steam({ minutes: 20 })).toEqual([]);
  });
});
