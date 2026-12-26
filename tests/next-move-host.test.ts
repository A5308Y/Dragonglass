import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../src/domain/commitments";
import {
  defaultAnswers,
  addCheckIn, chooseInCheckIn, dismissInCheckIn, emptyCheckInStore, findCheckIn, finishInCheckIn, newCheckIn, unfinishInCheckIn,
  type CheckInAnswers, type CheckInExtras, type CheckInPick, type SaidAnswers, type DayHealth,
} from "../src/domain/check-in";
import { emptySteamStore } from "../src/domain/steam";
import type { Action } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { FakeNode, action, drawFrame, loadElm, project } from "./fake-elm";

const night = vi.hoisted(() => ({ health: {} as { sleepScore?: number } }));
const undo = vi.hoisted(() => ({ last: null as null | (() => unknown) }));
vi.mock("../src/ui/undo", () => ({ showUndoNotice: (_text: string, back: () => unknown) => { undo.last = back; } }));

// Both need more of Obsidian than the stub has.
vi.mock("../src/next-move/day-context", () => ({ readDayHealth: () => night.health, readListNotes: async () => [], isListNote: () => false }));
vi.mock("../src/ui/image-input", () => ({ projectImageUrl: () => "" }));

/** A Tuesday at 10:00, local time. */
const NOW = new Date(2026, 11, 8, 10, 0);
const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes).toISOString();

let NextMoveSource: (typeof import("../src/next-move/next-move-source"))["NextMoveSource"];
let ElmNextMoveHost: (typeof import("../src/adapter/elm-next-move"))["ElmNextMoveHost"];
beforeAll(async () => {
  // The compiled views take hold of the document when they are loaded, so the fake one comes first.
  await loadElm();
  ({ ElmNextMoveHost } = await import("../src/adapter/elm-next-move"));
  ({ NextMoveSource } = await import("../src/next-move/next-move-source"));
});
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
  night.health = {};
});

/** The vault, the check-ins and the calendar as the host sees them, kept between two openings of the view. */
function world(actions: Action[], events: CalendarEvent[] = []) {
  const projects = [project("P1", { title: "Garden" })];
  const settings = defaultSettings();
  let store = emptyCheckInStore();
  const steam = emptySteamStore();
  const heard = { index: new Set<() => void>(), checkIns: new Set<() => void>(), calendar: new Set<() => void>() };
  const listen = (set: Set<() => void>) => (listener: () => void) => { set.add(listener); return () => set.delete(listener); };
  const tell = (set: Set<() => void>) => { for (const listener of set) listener(); };
  const saved = (next: typeof store) => { store = next; tell(heard.checkIns); return Promise.resolve(); };
  const update = (id: string, changes: Partial<Action>) => {
    actions = actions.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry));
    tell(heard.index);
    return Promise.resolve();
  };
  const opened = { project: vi.fn(), board: vi.fn(), file: vi.fn() };
  const checkIns = {
    subscribe: listen(heard.checkIns), load: async () => undefined, getStore: () => store, find: (id: string) => findCheckIn(store, id),
    record: async (answers: CheckInAnswers, health: DayHealth, extras: CheckInExtras = {}) => {
      const checkIn = newCheckIn(`C${store.entries.length + 1}`, answers, health, new Date(), extras);
      await saved(addCheckIn(store, checkIn));
      return checkIn;
    },
    choose: (id: string, pick: CheckInPick) => saved(chooseInCheckIn(store, id, pick, new Date())),
    dismiss: (id: string, pick: CheckInPick) => saved(dismissInCheckIn(store, id, pick, new Date())),
    finish: (id: string, pick: CheckInPick) => saved(finishInCheckIn(store, id, pick, new Date())),
    unfinish: (id: string, pick: CheckInPick) => saved(unfinishInCheckIn(store, id, pick, new Date())),
  };
  const stored = new Map<string, unknown>();
  const services = {
    app: {
      vault: { on: () => ({}), offref: () => undefined, getAbstractFileByPath: () => null, getMarkdownFiles: () => [] },
      metadataCache: {}, loadLocalStorage: (key: string) => stored.get(key) ?? "2026-12-08", saveLocalStorage: (key: string, value: unknown) => { stored.set(key, value); },
    },
    getSettings: () => settings,
    steam: { subscribe: () => () => undefined, library: () => steam },
    repository: {
      index: {
        subscribe: listen(heard.index),
        getSnapshot: () => ({
          actions, projects, inboxItems: [], actionsById: new Map(actions.map((entry) => [entry.id, entry])), projectsById: new Map(projects.map((entry) => [entry.id, entry])),
        }),
      },
      lacksDesiredOutcome: () => false,
      setActionStatus: (id: string, status: Action["status"]) => update(id, { status }),
      updateAction: update,
    },
    showProjectDetail: opened.project,
    openFile: opened.file,
  };
  const quiet = { subscribe: () => () => undefined };
  const sources = [
    { ...quiet, getStore: () => ({ sessions: [], active: null }) }, { ...quiet, getStore: () => ({ runs: [] }), dailyDue: () => false }, { getStore: () => ({}) },
    { subscribe: listen(heard.calendar), refresh: async () => undefined, getEvents: () => events, problem: () => "" },
  ] as const;
  /** The check-in dialog the view asked for. */
  const dialog: { save: ((said: SaidAnswers) => Promise<void>) | null } = { save: null };
  /** What Today shows. */
  const today = async () => new NextMoveSource(services as never, checkIns as never, ...sources as unknown as [never, never, never, never]).forToday();
  const open = async (lead = "") => {
    const page = new FakeNode();
    const node = page.appendChild(new FakeNode()) as unknown as HTMLElement;
    const host = new ElmNextMoveHost(
      node, services as never, checkIns as never, { ...quiet, status: () => ({ available: false, signedIn: false }) } as never,
      ...sources as unknown as [never, never, never, never],
      { openActionBoard: opened.board, checkIn: (save: (said: SaidAnswers) => Promise<void>) => { dialog.save = save; } } as never,
    );
    if (lead) host.freshen(lead);
    const settle = async (ms = 500) => { await vi.advanceTimersByTimeAsync(ms); drawFrame(); drawFrame(); };
    await settle();
    const title = () => page.withClass("dg-next-move-hero-title")[0]?.content;
    const press = async (label: string, ms = 1_000) => { page.click(label); await settle(ms); };
    /** "Check in", with these answers in the dialog and the rest left out. */
    const checkIn = async (said: Partial<SaidAnswers> = {}) => {
      await press("Check in");
      await dialog.save!({
        energy: null, tiredness: null, mood: null, stress: null, hungry: false, thirsty: false, restless: false, note: "", away: [], feelings: [], strengths: {}, ...said,
      });
      await settle();
    };
    return { page, host, title, press, settle, checkIn };
  };
  return {
    open, today, opened, settings, steam, latest: () => store.entries[0], action: (id: string) => actions.find((entry) => entry.id === id)!,
    /** A check-in made outside this view. */
    moment: (answers: Partial<CheckInAnswers>, extras: CheckInExtras = {}) =>
      checkIns.record({ ...defaultAnswers(), ...answers }, {}, { ...extras, moment: true }),
    calendar: (next: CalendarEvent[]) => { events = next; tell(heard.calendar); },
  };
}

const sentence = (page: FakeNode) => page.withClass("dg-next-move-sentence-line")[0]!.content;

describe("Doing an Action in What to do next?", () => {
  const two = () => [action("A1", { title: "Prune the roses", focus: true }), action("A2", { title: "Order seeds" })];

  it("starts and finishes it without leaving, then shows the next one", async () => {
    const vault = world(two());
    const { title, press } = await vault.open();
    expect(title()).toBe("Prune the roses");
    await press("Start");
    expect(title()).toBe("Prune the roses");
    expect(vault.opened.project).not.toHaveBeenCalled();
    await press("✓ Done");
    expect(vault.action("A1").status).toBe("done");
    expect(title()).toBe("Order seeds");
    expect(vault.latest()).toMatchObject({ chosen: { ref: "A1" }, finished: [{ ref: "A1" }] });
  });

  it("puts it back in focus and on the card with Undo", async () => {
    const vault = world(two());
    const { title, press, settle } = await vault.open();
    await press("✓ Done already");
    expect(title()).toBe("Order seeds");
    await undo.last!();
    await settle();
    expect(vault.action("A1")).toMatchObject({ status: "next", focus: true });
    expect(vault.latest()!.finished).toEqual([]);
    expect(title()).toBe("Prune the roses");
  });

  it("doesn't take a double tap on Start for Done", async () => {
    const vault = world(two());
    const { press } = await vault.open();
    await press("Start", 50);
    await press("✓ Done");
    expect(vault.action("A1").status).toBe("next");
    await press("✓ Done");
    expect(vault.action("A1").status).toBe("done");
  });

  it("goes on with the Action when the view is opened again, and opens its Project on request", async () => {
    const vault = world(two());
    const first = await vault.open();
    first.page.withClass("dg-next-move-option-button").find((row) => row.content.includes("Order seeds"))!.press();
    await first.settle();
    expect(first.title()).toBe("Order seeds");
    first.host.destroy();
    await vi.advanceTimersByTimeAsync(90 * 60_000);
    const { title, page, press } = await vault.open();
    expect(title()).toBe("Order seeds");
    expect(page.buttons("✓ Done")).toHaveLength(1);
    await press("Open Project");
    expect(vault.opened.project).toHaveBeenCalledWith("P1");
  });
});

describe("The calendar in What to do next?", () => {
  const actions = [action("A1", { title: "Paint the fence", estimate: 60, focus: true }), action("A2", { title: "Order seeds", estimate: 15 })];
  const dentist = { summary: "Dentist", start: at(10, 40), end: at(11, 30), allDay: false };

  it("ends the time at the next event, also when the calendar answers late", async () => {
    const vault = world(actions);
    const { page, title, settle } = await vault.open();
    expect(sentence(page)).toContain("I have an hour▾ and normal▾ energy, in any▾ context.");
    expect(title()).toBe("Paint the fence");
    vault.calendar([dentist]);
    await settle();
    expect(sentence(page)).toContain("I have until 10:40▾");
    expect(page.withClass("dg-next-move-calendar")[0]!.content).toContain("10:40 · Dentist");
    // An hour's painting no longer fits; a Sitting is cut to the time.
    expect(title()).toBe("A 25-minute Sitting on Garden");
    expect(page.content).not.toContain("Paint the fence");
  });

  it("gives way to a time picked by hand, and stays with it when the energy changes", async () => {
    const vault = world(actions, [dentist]);
    const { page, title, press } = await vault.open();
    await press("until 10:40▾");
    await press("1 hour");
    expect(title()).toBe("Paint the fence");
    await press("normal▾");
    await press("High");
    expect(sentence(page)).toContain("I have an hour▾ and high▾");
    await press("Start");
    expect(vault.latest()!.available).toBe("1h");
  });

  it("keeps following the calendar when only the energy changes, and records the time there was", async () => {
    const vault = world(actions, [dentist]);
    const { page, press } = await vault.open();
    await press("normal▾");
    await press("High");
    expect(sentence(page)).toContain("I have until 10:40▾ and high▾");
    await press("Start");
    expect(vault.latest()!.available).toBe("15m");
  });

  it("keeps the Action being done though the time left is too short for it", async () => {
    const vault = world(actions);
    const { title, press, settle } = await vault.open();
    await press("Start");
    vault.calendar([dentist]);
    await settle();
    expect(title()).toBe("Paint the fence");
  });
});

describe("Modes in What to do next?", () => {
  it("are asked in the sentence once Actions have some, and bring those Actions first", async () => {
    const vault = world([action("A1", { title: "Sort nails", mode: "restless", focus: true }), action("A2", { title: "Write the plan", mode: "focused" })]);
    const { page, title, press } = await vault.open();
    expect(title()).toBe("Sort nails");
    expect(sentence(page)).toContain("in any▾ mode and any▾ context.");
    await press("any▾");
    await press("◐ focused");
    expect(title()).toBe("Write the plan");
    await press("Start");
    expect(vault.latest()!.mode).toBe("focused");
  });
});

describe("Contexts in What to do next?", () => {
  it("are asked in the sentence, several at once, and leave out Actions that need another", async () => {
    const vault = world([
      action("A1", { title: "Mow the lawn", context: "Garden", focus: true }),
      action("A2", { title: "Write the plan", context: "Laptop" }),
      action("A3", { title: "Ring the bank", context: "Phone" }),
    ]);
    const { page, title, press } = await vault.open();
    expect(title()).toBe("Mow the lawn");
    expect(sentence(page)).toContain("in any▾ context.");
    await press("any▾");
    await press("Laptop");
    expect(title()).toBe("Write the plan");
    expect(page.content).not.toContain("Mow the lawn");
    expect(page.content).not.toContain("Ring the bank");
    // The choices stay open for a second one.
    await press("Phone");
    expect(sentence(page)).toContain("in Laptop or Phone▾ context.");
    expect(page.content).toContain("Ring the bank");
    await press("Start");
    expect(vault.latest()!.contexts).toEqual(["Laptop", "Phone"]);
    await press("Any");
    expect(sentence(page)).toContain("in any▾ context.");
    expect(page.content).toContain("Mow the lawn");
  });

  it("goes with a check-in, like the mode", async () => {
    const vault = world([
      action("A1", { title: "Mow the lawn", context: "Garden", focus: true }),
      action("A2", { title: "Write the plan", context: "Laptop", mode: "focused" }),
    ]);
    const { title, press, checkIn } = await vault.open();
    await press("any▾");
    await press("◐ focused");
    await press("any▾");
    await press("Laptop");
    await checkIn({ energy: 3 });
    expect(title()).toBe("Write the plan");
    expect(vault.latest()).toMatchObject({ mode: "focused", contexts: ["Laptop"] });
  });
});

describe("What Today suggests", () => {
  const some = () => [
    action("A1", { title: "Prune the roses", focus: true }),
    action("A2", { title: "Order seeds", estimate: 5 }),
    action("A3", { title: "Lay the terrace", estimate: 120 }),
  ];

  it("is a Sitting on what is in focus and something easy", async () => {
    const vault = world(some());
    expect(await vault.today()).toMatchObject({
      sitting: { candidate: { title: "Prune the roses" }, minutes: 25 }, other: { candidate: { title: "Order seeds" }, minutes: 5, kind: "easy" },
    });
    vault.calendar([{ summary: "Dentist", start: at(10, 20), end: at(11), allDay: false }]);
    expect(await vault.today()).toMatchObject({ sitting: null, other: { candidate: { title: "Order seeds" } } });
  });

  it("keeps the easy one until it is set aside, then brings another", async () => {
    const vault = world([...some(), ...["A4", "A5", "A6"].map((id) => action(id, { title: `Easy ${id}`, estimate: 5 }))]);
    const first = (await vault.today()).other!.candidate.id;
    for (let look = 0; look < 12; look += 1) expect((await vault.today()).other!.candidate.id).toBe(first);
    const { host, press, settle } = await vault.open();
    host.freshen(first);
    await settle();
    await press("Something else");
    const second = (await vault.today()).other!.candidate.id;
    expect(second).not.toBe(first);
    expect((await vault.today()).other!.candidate.id).toBe(second);
  });

  it("goes on with what was started, until it is done", async () => {
    const vault = world(some());
    const { page, press, settle } = await vault.open();
    page.withClass("dg-next-move-option-button").find((row) => row.content.includes("Order seeds"))!.press();
    await settle();
    expect(await vault.today()).toMatchObject({ startedId: "actions:A2", other: { candidate: { title: "Order seeds" }, kind: "started" } });
    await settle(1_000);
    await press("✓ Done");
    expect((await vault.today()).other?.candidate.title).not.toBe("Order seeds");
  });

  it("comes first in the view a tap opens, opening or already open, and stays there", async () => {
    const vault = world(some());
    const { host, title, press, settle } = await vault.open();
    expect(title()).toBe("Prune the roses");
    await press("normal▾");
    await press("Low");
    host.freshen("actions:A2");
    await settle();
    expect(title()).toBe("Order seeds");
    vault.calendar([]);
    await settle();
    expect(title()).toBe("Order seeds");
    // Longer than the time there is, so the rules alone would leave it out.
    host.freshen("actions:A3");
    await settle();
    expect(title()).toBe("Lay the terrace");
  });

  it("comes first in a view that is only just opening", async () => {
    const { title } = await world(some()).open("actions:A2");
    expect(title()).toBe("Order seeds");
  });

  it("comes first after a check-in too", async () => {
    const vault = world(some());
    const { host, title, settle, checkIn } = await vault.open();
    await checkIn({ mood: 4 });
    host.freshen("actions:A2");
    await settle();
    expect(title()).toBe("Order seeds");
  });
});

describe("A check-in", () => {
  const work = () => [
    action("A1", { title: "Write the proposal", energy: "high", focus: true }),
    action("A2", { title: "Book the dentist", energy: "low" }),
  ];
  const chips = (page: FakeNode) => page.withClass("dg-next-move-chip").map((chip) => chip.content);

  it("changes the suggestions, and shows only what was said", async () => {
    const vault = world(work());
    const { page, title, checkIn } = await vault.open();
    expect(title()).toBe("Write the proposal");
    await checkIn({ energy: 1, feelings: ["angst"], strengths: { angst: 7 } });
    expect(title()).toBe("Book the dentist");
    expect(sentence(page)).toContain("low▾ energy");
    expect(chips(page)).toEqual(["💭Feelings Angst 7", "⚡Energy 1"]);
    expect(vault.latest()).toMatchObject({ energy: 1, tiredness: 5, unsaid: ["tiredness", "mood", "stress"], feelings: ["angst"] });
    expect(vault.latest()).not.toHaveProperty("moment");
  });

  it("stays below the sentence when the time changes, and without its energy when that changes", async () => {
    const { page, press, checkIn } = await world(work()).open();
    await checkIn({ energy: 1, mood: 4 });
    await press("an hour▾");
    await press("15 min");
    expect(chips(page)).toEqual(["🙂Mood 4", "⚡Energy 1"]);
    await press("low▾");
    await press("High");
    expect(chips(page)).toEqual(["🙂Mood 4"]);
  });

  it("made elsewhere counts at once on an untouched view, but not over what was chosen there", async () => {
    const vault = world(work());
    const { page, title, press, settle } = await vault.open();
    await settle(1_000);
    await vault.moment({ energy: 1, tiredness: 5 });
    await settle();
    expect(title()).toBe("Book the dentist");
    await press("low▾");
    await press("High");
    await vault.moment({ energy: 1, tiredness: 5 });
    await settle();
    expect(sentence(page)).toContain("high▾ energy");
  });
});

describe("After a poor night", () => {
  const work = () => [
    action("A1", { title: "Write the proposal", energy: "high", focus: true }),
    action("A2", { title: "Book the dentist", energy: "low" }),
    action("A3", { title: "Order seeds" }),
  ];

  it("starts with low energy and a light Action, says why, and keeps the heavy one last", async () => {
    night.health = { sleepScore: 58 };
    const vault = world(work());
    const { page, title } = await vault.open();
    expect(sentence(page)).toContain("low");
    expect(page.withClass("dg-next-move-guess")[0]!.content).toContain("sleep score is 58");
    expect(title()).toBe("Book the dentist");
    expect(page.content).toContain("Write the proposal");
    expect(await vault.today()).toMatchObject({ poorNight: 58, sitting: { candidate: { ref: "A3" } } });
  });

  it("keeps the low energy after a check-in that doesn't mention energy", async () => {
    night.health = { sleepScore: 58 };
    const { page, checkIn } = await world(work()).open();
    await checkIn({ mood: 4 });
    expect(sentence(page)).toContain("low");
    expect(page.withClass("dg-next-move-guess")[0]!.content).toContain("sleep score is 58");
    await checkIn({ energy: 4 });
    expect(page.withClass("dg-next-move-guess")).toEqual([]);
  });

  it("starts as always after a good night, without a score, or switched off", async () => {
    night.health = { sleepScore: 70 };
    expect((await world(work()).today()).poorNight).toBeNull();
    const { page, title } = await world(work()).open();
    expect(page.withClass("dg-next-move-guess")).toEqual([]);
    expect(title()).toBe("Write the proposal");
  });

  it("believes the person over the ring for the rest of the day", async () => {
    night.health = { sleepScore: 58 };
    const vault = world(work());
    const { page, press, title } = await vault.open();
    await press("low▾");
    await press("Normal");
    expect(page.withClass("dg-next-move-guess")).toEqual([]);
    expect(title()).toBe("Write the proposal");
    await press("Start");
    await press("✓ Done");
    vi.setSystemTime(new Date(2026, 11, 8, 14, 0));
    expect((await vault.today()).poorNight).toBeNull();
  });

  it("still guesses after a light Action was started with the guessed energy", async () => {
    night.health = { sleepScore: 58 };
    const vault = world(work());
    const { press } = await vault.open();
    await press("Start");
    await press("✓ Done");
    expect((await vault.today()).poorNight).toBe(58);
  });

  it("follows a night that is imported after the view opened", async () => {
    const vault = world(work());
    const { page, title, settle } = await vault.open();
    expect(title()).toBe("Write the proposal");
    night.health = { sleepScore: 58 };
    await settle(5 * 60_000);
    expect(title()).toBe("Book the dentist");
    expect(page.withClass("dg-next-move-guess")).toHaveLength(1);
  });
});

describe("Steam games in What to do next?", () => {
  it("come with a check-in, say why they fit, and open in Steam", async () => {
    const vault = world([]);
    vault.settings.steam.enabled = true;
    const game = { minutes: 0, recentMinutes: 0, tagsRead: "2026-12-08T00:00:00Z" };
    vault.steam.games = { 7: { ...game, name: "Tea Garden", tags: ["Cozy"] }, 8: { ...game, name: "Doom Hall", tags: ["Horror", "Action"] } };
    const { page, settle, checkIn } = await vault.open();
    expect(page.content).not.toContain("Tea Garden");
    await checkIn({ stress: 5 });
    expect(page.content).toContain("Tea Garden");
    expect(page.content).toContain("Cozy · never played");
    expect(page.content).not.toContain("Doom Hall");
    const open = vi.fn();
    vi.stubGlobal("open", open);
    page.withClass("dg-next-move-option-button").find((row) => row.content.includes("Tea Garden"))!.press();
    await settle();
    expect(open).toHaveBeenCalledWith("steam://nav/games/details/7");
    expect(vault.latest()!.chosen).toMatchObject({ bucket: "list", ref: "steam:7", title: "Tea Garden" });
  });
});
