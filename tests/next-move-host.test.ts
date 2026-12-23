import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../src/domain/commitments";
import {
  addCheckIn, chooseInCheckIn, dismissInCheckIn, emptyCheckInStore, findCheckIn, finishInCheckIn, newCheckIn, unfinishInCheckIn,
  type CheckInAnswers, type CheckInPick, type DayHealth,
} from "../src/domain/check-in";
import type { Action } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { FakeNode, action, drawFrame, loadElm, project } from "./fake-elm";

const undo = vi.hoisted(() => ({ last: null as null | (() => unknown) }));
vi.mock("../src/ui/undo", () => ({ showUndoNotice: (_text: string, back: () => unknown) => { undo.last = back; } }));

// Both need more of Obsidian than the stub has.
vi.mock("../src/next-move/day-context", () => ({ readDayHealth: () => ({}), readListNotes: async () => [], isListNote: () => false }));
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
afterEach(() => vi.useRealTimers());

/** The vault, the check-ins and the calendar as the host sees them, kept between two openings of the view. */
function world(actions: Action[], events: CalendarEvent[] = []) {
  const projects = [project("P1", { title: "Garden" })];
  const settings = defaultSettings();
  let store = emptyCheckInStore();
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
    record: async (answers: CheckInAnswers, health: DayHealth, quick = false) => {
      const checkIn = newCheckIn(`C${store.entries.length + 1}`, answers, health, new Date(), quick);
      await saved(addCheckIn(store, checkIn));
      return checkIn;
    },
    choose: (id: string, pick: CheckInPick) => saved(chooseInCheckIn(store, id, pick, new Date())),
    dismiss: (id: string, pick: CheckInPick) => saved(dismissInCheckIn(store, id, pick, new Date())),
    finish: (id: string, pick: CheckInPick) => saved(finishInCheckIn(store, id, pick, new Date())),
    unfinish: (id: string, pick: CheckInPick) => saved(unfinishInCheckIn(store, id, pick, new Date())),
  };
  const services = {
    app: {
      vault: { on: () => ({}), offref: () => undefined, getAbstractFileByPath: () => null, getMarkdownFiles: () => [] },
      metadataCache: {}, loadLocalStorage: () => "2026-12-08", saveLocalStorage: () => undefined,
    },
    getSettings: () => settings,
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
  /** What Today shows. */
  const first = async () => (await new NextMoveSource(services as never, checkIns as never, ...sources as unknown as [never, never, never, never]).first());
  const open = async () => {
    const page = new FakeNode();
    const node = page.appendChild(new FakeNode()) as unknown as HTMLElement;
    const host = new ElmNextMoveHost(
      node, services as never, checkIns as never, { ...quiet, status: () => ({ available: false, signedIn: false }) } as never,
      ...sources as unknown as [never, never, never, never],
      { openActionBoard: opened.board } as never,
    );
    const settle = async (ms = 500) => { await vi.advanceTimersByTimeAsync(ms); drawFrame(); drawFrame(); };
    await settle();
    const title = () => page.withClass("dg-next-move-hero-title")[0]?.content;
    const press = async (label: string, ms = 1_000) => { page.click(label); await settle(ms); };
    return { page, host, title, press, settle };
  };
  return {
    open, first, opened, latest: () => store.entries[0], action: (id: string) => actions.find((entry) => entry.id === id)!,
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

  it("can be chosen in the full check-in too, with the mode", async () => {
    const vault = world([
      action("A1", { title: "Mow the lawn", context: "Garden", focus: true }),
      action("A2", { title: "Write the plan", context: "Laptop", mode: "focused" }),
    ]);
    const { title, press } = await vault.open();
    await press("Tell me more");
    await press("◐ focused");
    await press("Laptop");
    await press("Suggest");
    expect(title()).toBe("Write the plan");
    expect(vault.latest()).toMatchObject({ mode: "focused", contexts: ["Laptop"] });
  });
});

describe("The suggestion Today shows", () => {
  const two = () => [action("A1", { title: "Prune the roses", focus: true }), action("A2", { title: "Order seeds" })];

  it("is the one the view opens on, before and after starting, finishing and a new event", async () => {
    const vault = world(two());
    const same = async () => {
      const { title, host } = await vault.open();
      expect((await vault.first())!.candidate.title).toBe(title());
      host.destroy();
    };
    await same();
    const { page, press, settle, host } = await vault.open();
    page.withClass("dg-next-move-option-button").find((row) => row.content.includes("Order seeds"))!.press();
    await settle();
    expect(await vault.first()).toMatchObject({ candidate: { title: "Order seeds" }, started: true });
    await same();
    await press("✓ Done");
    expect((await vault.first())!.started).toBe(false);
    host.destroy();
    await same();
    vault.calendar([{ summary: "Dentist", start: at(10, 20), end: at(11), allDay: false }]);
    await same();
  });

  it("is on the large card although the open view was looking for something else", async () => {
    const vault = world([action("A1", { title: "Prune the roses", focus: true, energy: "high" }), action("A2", { title: "Order seeds", energy: "low" })]);
    const { host, title, press, settle } = await vault.open();
    const shown = title();
    await press("normal▾");
    await press("Low");
    expect(title()).not.toBe(shown);
    host.freshen(true);
    await settle();
    expect(title()).toBe((await vault.first())!.candidate.title);
    expect(title()).toBe(shown);
  });
});
