import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFile } from "obsidian";
import type { Action, ActionInput, ActionChanges, GtdSnapshot, InboxItem, InboxProcessingInput, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { finishSitting, pauseSitting, recordCompletedAction, resumeSitting, startSitting, emptySittingStore, type SittingStart, type SittingWrapUp } from "../src/domain/sitting";
import { cleanupOffer, emptyCleanupStore, withCleaned, withNotToday, withFine } from "../src/domain/cleanup";
import { defaultAnswers, emptyCheckInStore, type CheckIn } from "../src/domain/check-in";
import type { PhysicalInboxState } from "../src/domain/physical-inbox";
import { rememberNote } from "../src/ui/note-restore";
import { showUndoNotice } from "../src/ui/undo";
import { localDate } from "../src/utils/date";
import { PhotoTexts } from "../src/state/photo-texts";
import { REVIEW_PUT_OFF_KEY } from "../src/state/put-off";
import { FakeNode, action, drawFrame, inboxItem, loadElm, project as anyProject } from "./fake-elm";

const chosenPhotos: { name: string; broken?: boolean }[] = [];
vi.mock("../src/ui/photos", () => ({
  choosePhotos: async () => chosenPhotos.splice(0),
  readPhoto: async (file: { broken?: boolean }) => {
    if (file.broken) throw new Error("unreadable");
    return { extension: "jpg", data: new Uint8Array([1]) };
  },
}));

// Its notice needs more of Obsidian than the stub has.
vi.mock("obsidian", async (original) => ({ ...await original<object>(), AbstractInputSuggest: class {} }));
vi.mock("../src/ui/undo", () => ({ showUndoNotice: vi.fn() }));

/** A Wednesday at 14:00, local time. */
const NOW = new Date(2026, 11, 23, 14, 0);

let ElmTodayHost: (typeof import("../src/adapter/elm-today"))["ElmTodayHost"];
beforeAll(async () => {
  await loadElm();
  ({ ElmTodayHost } = await import("../src/adapter/elm-today"));
});
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => vi.useRealTimers());

const candidate = (id: string, title: string, fields: object = {}) => ({ id: `actions:${id}`, act: { kind: "open-action", actionId: id }, title, facts: [], ...fields });
const suggestions = (fields: object = {}) => ({
  sitting: { candidate: candidate("N1", "Prune the roses", { project: "Garden > Beds", context: "Outside", facts: ["in focus", "due today"], focus: true }), minutes: 25 },
  other: { candidate: candidate("N2", "Order seeds", { context: "Laptop", minutes: 5 }), minutes: 5, kind: "easy" },
  easyFits: false, startedId: "", poorNight: null, ...fields,
});

/** Looked at this week, unless a test says otherwise. */
const project = (id: string, fields: Partial<Project> = {}) => anyProject(id, { reviewed: "2026-12-21", ...fields });

/** A vault of notes that hold their record as JSON, so putting a note back puts the record back. */
function world(records: { horizon?: boolean; actions?: Action[]; projects?: Project[]; inbox?: InboxItem[]; unread?: boolean; tray?: PhysicalInboxState | null; spots?: string[]; checkIns?: CheckIn[] }) {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer;
  const files = new Map<string, { file: TFile; data: ArrayBuffer }>();
  type Entry = Action | Project | InboxItem;
  const write = (entry: Entry) => {
    const { file, ...rest } = entry;
    files.set(file.path, { file, data: bytes(rest) });
  };
  for (const entry of [...records.actions ?? [], ...records.projects ?? [], ...records.inbox ?? []]) write(entry);
  let reading = records.unread === true;
  const read = () => { reading = false; tell(); drawFrame(); };
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  const all = () => [...files.values()].map(({ file, data }) => ({ ...JSON.parse(new TextDecoder().decode(data)), file }) as Entry);
  const snapshot = (): GtdSnapshot => {
    const of = <T extends Entry>(type: string) => all().filter((entry) => entry.type === type) as T[];
    const [actions, projects, inboxItems] = [of<Action>("gtd-action"), of<Project>("gtd-project"), of<InboxItem>("gtd-inbox")];
    return {
      revision: reading ? 0 : 1, actions, projects, inboxItems, issues: [], actionsById: new Map(actions.map((entry) => [entry.id, entry])),
      projectsById: new Map(projects.map((entry) => [entry.id, entry])), inboxItemsById: new Map(inboxItems.map((entry) => [entry.id, entry])),
    };
  };
  const trash = async (file: TFile) => { files.delete(file.path); tell(); };
  const app = {
    loadLocalStorage: vi.fn((key: string) => stored.get(key) ?? null), saveLocalStorage: (key: string, value: unknown) => { stored.set(key, value); },
    vault: {
      readBinary: async (file: TFile) => files.get(file.path)!.data,
      modifyBinary: async (file: TFile, data: ArrayBuffer) => { files.set(file.path, { file, data }); tell(); },
      createBinary: async (path: string, data: ArrayBuffer) => { files.set(path, { file: inboxItem(path).file, data }); tell(); },
      getFileByPath: (path: string) => path.endsWith(".png") ? { path, extension: "png" } : null, getResourcePath: ({ path }: TFile) => `app://${path}`,
      getAbstractFileByPath: (path: string) => files.get(path)?.file ?? (path.includes(".") ? null : {}),
    },
    fileManager: { trashFile: trash },
  };
  const stored = new Map<string, unknown>();
  const settings = defaultSettings();
  const change = async (id: string, changes: ActionChanges) => { write({ ...snapshot().actionsById.get(id)!, ...changes } as Action); tell(); };
  let ids = 0;
  const create = (input: ActionInput) => { const id = `new${++ids}`; write(action(id, { title: input.title, context: input.context, projectId: input.projectId, status: input.status } as Partial<Action>)); return id; };
  const repository = {
    photoTexts: new PhotoTexts(),
    index: { getSnapshot: snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    readInboxPreview: async (item: InboxItem) => item.messageId
      ? { from: "PayPal · service@paypal.example · 23.12.2026 16:15", text: "You sent a payment. ".repeat(20) }
      : { from: "", text: "It whistles when it’s windy." },
    setActionStatus: (id: string, status: Action["status"]) => change(id, { status }),
    updateAction: change,
    createAction: async (input: ActionInput) => { const id = create(input); tell(); return id; },
    createInboxItem: vi.fn(async (title: string) => { write(inboxItem(`Inbox/${title}.md`)); tell(); }),
    createInboxFile: vi.fn(async (name: string) => {
      let path = `Inbox/${name}`;
      for (let count = 2; files.has(path); count += 1) path = `Inbox/${name.replace(/\.jpg$/, ` ${count}.jpg`)}`;
      write(inboxItem(path));
      tell();
      return path;
    }),
    processInboxPictureAsNextAction: vi.fn(async (item: InboxItem, input: { nextAction: string; context: string }) => {
      const made = action("made", { title: input.nextAction, context: input.context, projectId: "" });
      write(made);
      files.delete(item.file.path);
      tell();
      return made.file;
    }),
    trashAction: (id: string) => trash(snapshot().actionsById.get(id)!.file),
    trashProject: (id: string) => trash(snapshot().projectsById.get(id)!.file),
    trashInboxItem: (item: InboxItem) => trash(item.file),
    setProjectStatus: async (id: string, status: Project["status"]) => { write({ ...snapshot().projectsById.get(id)!, status }); tell(); },
    markReviewed: (id: string, reviewed: string) => { write({ ...snapshot().projectsById.get(id)!, reviewed }); tell(); },
    processInboxAsNextAction: async (item: InboxItem, input: InboxProcessingInput) => {
      write({ ...action(item.id, { title: input.nextAction!, status: input.status ?? "next", context: input.context ?? "" }), file: item.file });
      tell();
      return item.file;
    },
    processInboxAsParkedProject: async (item: InboxItem) => {
      const parked = project("parked", { title: item.title, status: "someday" });
      write(parked);
      files.delete(item.file.path);
      tell();
      return parked;
    },
  };
  const heard = new Set<() => void>();
  let shown: unknown = suggestions();
  let sittings = emptySittingStore();
  const sat = new Set<() => void>();
  const sit = async (next: typeof sittings) => { sittings = next; for (const listener of sat) listener(); };
  // Already called empty today, unless a test says otherwise.
  let tray = records.tray === undefined ? "empty" as const : records.tray as PhysicalInboxState | null;
  const trayListeners = new Set<() => void>();
  const setTray = (next: PhysicalInboxState) => { tray = next; for (const listener of trayListeners) listener(); };
  let cleaned = emptyCleanupStore();
  const cleanupListeners = new Set<() => void>();
  const setCleaned = async (next: typeof cleaned) => { cleaned = next; for (const listener of cleanupListeners) listener(); };
  const cleanup = {
    subscribe: (listener: () => void) => { cleanupListeners.add(listener); return () => cleanupListeners.delete(listener); },
    // Nothing to clean, unless a test says otherwise.
    offer: () => cleanupOffer(cleaned, records.spots ?? [], 2, localDate()),
    clean: async (spot: string) => { const before = cleaned; await setCleaned(withCleaned(before, spot, new Date())); return () => setCleaned(before); },
    fine: async (spot: string) => setCleaned(withFine(cleaned, spot, new Date())),
    notToday: async () => setCleaned(withNotToday(cleaned, new Date())),
  };
  const opened = { suggestion: vi.fn(), view: vi.fn(), overview: vi.fn(), context: vi.fn(), item: vi.fn(), project: vi.fn(), missing: vi.fn(), checkIn: vi.fn() };
  const checkIns = { ...emptyCheckInStore(), entries: records.checkIns ?? [] };
  const quiet = () => () => undefined;
  const createAction = vi.fn();
  const textReader = { read: vi.fn(async (_file: TFile) => "Pay 80 €") };
  const node = new FakeNode();
  const page = node.appendChild(new FakeNode());
  const themes = { current: records.horizon ? "horizon" : "plain" };
  const host = new ElmTodayHost(page as unknown as HTMLElement, {
    app, repository, themes, textReader, getSettings: () => settings, showProjectDetail: opened.project, editAction: vi.fn(), createAction,
  } as never, {
    suggestions: { forToday: async () => shown as never, checkIns: { subscribe: (listener: () => void) => { heard.add(listener); return () => heard.delete(listener); }, getStore: () => checkIns } },
    sitting: {
      subscribe: (listener: () => void) => { sat.add(listener); return () => sat.delete(listener); },
      getStore: () => sittings,
      begin: async (start: SittingStart) => sit(startSitting(sittings, start, new Date())),
      pause: async () => sit(pauseSitting(sittings, new Date())),
      resume: async () => sit(resumeSitting(sittings, new Date())),
      recordAction: async (id: string) => sit(recordCompletedAction(sittings, id)),
      finish: async (wrapUp: SittingWrapUp) => sit(finishSitting(sittings, wrapUp, new Date())),
    },
    openSuggestion: opened.suggestion,
    physicalInbox: {
      subscribe: (listener: () => void) => { trayListeners.add(listener); return () => trayListeners.delete(listener); },
      state: () => tray, answer: async (empty: boolean) => setTray(empty ? "empty" : "later"),
    },
    cleanup,
    calendar: { subscribe: quiet, refresh: async () => undefined, getEvents: () => [], problem: () => "" },
    checklists: { subscribe: quiet }, feeds: { subscribe: quiet },
    attention: () => ({ inbox: false, board: false, projects: false, review: false, feeds: true, checklists: false }),
    openOverview: opened.overview, openView: opened.view, openContext: opened.context, checkIn: opened.checkIn, processInboxItem: opened.item, openMissing: opened.missing,
  });
  const settle = async () => { await vi.advanceTimersByTimeAsync(400); drawFrame(); };
  /** Taps the control whose text starts with `label`. */
  const tap = async (label: string) => {
    const button = node.all().find((entry) => entry.content.startsWith(label) && entry.buttons(entry.content).includes(entry));
    if (!button) throw new Error(`No “${label}” in: ${node.content}`);
    button.press();
    await settle();
  };
  const suggest = async (next: unknown) => { shown = next; for (const listener of heard) listener(); await vi.advanceTimersByTimeAsync(500); drawFrame(); };
  const pass = async (minutes: number) => { await vi.advanceTimersByTimeAsync(minutes * 60_000); await settle(); };
  const begin = (start: SittingStart) => sit(startSitting(sittings, start, new Date()));
  /** Types into the text field with this placeholder. */
  const type = async (placeholder: string, value: string) => {
    const field = node.all().find((entry) => (entry as unknown as { placeholder?: string }).placeholder === placeholder || entry.attributes.placeholder === placeholder)!;
    field.fire("input", { target: { value }, stopPropagation: () => undefined });
    await settle();
  };
  return { themes, type, setTray, tray: () => tray, read, pass, begin, sittings: () => sittings, suggest, node, host, tap, settle, snapshot, repository, textReader, opened, stored, files, createAction };
}

const late = () => action("A1", { title: "Send the meter reading", due: "2026-12-21" });
const next = (id = "N1") => action(id, { context: "Phone", projectId: "P1" });

describe("Today", () => {
  it("shows real counts and calendar gaps in Horizon and uses the existing view commands", async () => {
    const call = action("call", { title: "Call Kim", status: "scheduled", scheduledStart: new Date(2026, 11, 23, 15).toISOString(), durationMinutes: 30 });
    const { node, tap, opened } = world({ horizon: true, actions: [late(), call], inbox: [inboxItem("Inbox/Idea.md")] });
    expect(node.withClass("dg-horizon-counts")[0]?.content).toContain("01 Inbox");
    expect(node.withClass("dg-horizon-counts")[0]?.content).toContain("01 Past due");
    expect(node.withClass("dg-horizon-track")[0]?.content).toContain("15:00 – 15:30Call Kim");
    await tap("60 min free");
    expect(opened.view).toHaveBeenCalledWith("next");
    await tap("01 Inbox");
    expect(opened.view).toHaveBeenCalledWith("inbox");
    const standard = world({ actions: [late(), call] }).node;
    expect(standard.withClass("dg-horizon-track")).toHaveLength(0);
    expect(standard.withClass("dg-horizon-counts")).toHaveLength(0);
    expect(standard.content).toContain("Call Kim");
  });

  it("asks for a check-in beside the suggestions and says when the last one of today was", async () => {
    const entry = (at: Date, more: Partial<CheckIn> = {}): CheckIn => ({ ...defaultAnswers(), id: at.toISOString(), at: at.toISOString(), health: {}, ...more } as CheckIn);
    const now = Date.now();
    const yesterday = world({ checkIns: [entry(new Date(now - 24 * 3_600_000))] });
    expect(yesterday.node.withClass("dg-day-now-head")[0]?.content).toBe("What to do next?Check in");
    await yesterday.tap("Check in");
    expect(yesterday.opened.checkIn).toHaveBeenCalledOnce();

    const earlier = new Date(now - 60_000);
    const today = world({ checkIns: [entry(new Date(now), { quick: true }), entry(earlier)] });
    expect(today.node.withClass("dg-day-now-head")[0]?.content).toContain(`Last at ${String(earlier.getHours()).padStart(2, "0")}:${String(earlier.getMinutes()).padStart(2, "0")}`);
  });

  it("says all clear when everything has its place", () => {
    const { node } = world({ actions: [next()], projects: [project("P1")] });
    expect(node.content).toContain("All clear");
    expect(node.content).not.toContain("Decide now");
    expect(node.withClass("dg-day-picture")).toHaveLength(1);
  });

  it("keeps the picture for when nothing waits and nothing was put off", async () => {
    const { node, tap } = world({ actions: [late(), next()], projects: [project("P1")] });
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
    await tap("Decide now");
    expect(node.withClass("dg-day-view")[0]?.attributes["data-dg-decisions"]).toBe("1");
    await tap("Not now");
    expect(node.withClass("dg-day-view")[0]?.attributes["data-dg-decisions"]).toBe("0");
    await tap("Back to Today");
    expect(node.content).toContain("Enough decided for now");
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
  });

  it("opens the overview of all Projects, due or not, without asking for it", async () => {
    const { node, tap, opened } = world({ actions: [next()], projects: [project("P1")] });
    expect(node.content).toContain("All clear");
    expect(node.content).toContain("All your Projects on one page, once a week");
    await tap("Overview");
    expect(opened.overview).toHaveBeenCalled();
  });

  it("isn't all clear while Projects are due for a look, and leads to the Project Review", async () => {
    const { node, tap, settle, opened, stored, host } = world({
      actions: [next(), action("N2", { projectId: "P2" })],
      projects: [project("P1", { reviewed: "2026-12-16" }), project("P2", { reviewed: "2026-12-17" })],
    });
    expect(node.content).toContain("Nothing to decide1 Project is due for a look.");
    expect(node.content).not.toContain("All clear");
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
    expect(node.content).not.toContain("up to date");
    await tap("Look at Projects");
    expect(opened.view).toHaveBeenCalledWith("review");

    // "Not now" in the Project Review: the same as anything else put off.
    stored.set(REVIEW_PUT_OFF_KEY, { P1: "2026-12-24" });
    host.refresh();
    await settle();
    expect(node.content).toContain("Enough decided for nowOne thing you put off asks again tomorrow.");
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
  });

  it("is all clear once the last due Project was looked at", async () => {
    const { node, repository, settle } = world({ actions: [next()], projects: [project("P1", { reviewed: "2026-12-01" })] });
    expect(node.content).not.toContain("All clear");
    repository.markReviewed("P1", "2026-12-23");
    await settle();
    expect(node.content).toContain("All clear");
  });

  it("asks for decisions first, without saying the rest has its place", () => {
    const { node } = world({ actions: [late(), next()], projects: [project("P1", { reviewed: "2026-12-01" })] });
    expect(node.content).toContain("One thing to decideAbout 1 minute. 1 Project is due for a look.");
    expect(node.content).not.toContain("Everything else has its place");
    expect(node.content).not.toContain("Look at Projects");
  });

  it("claims nothing before the vault is read", async () => {
    const { node, read } = world({ unread: true });
    expect(node.content).toContain("Reading your notes…");
    expect(node.content).not.toContain("All clear");
    read();
    expect(node.content).toContain("All clear");
  });

  it("lists every view with what it is for, and marks what waits", async () => {
    const { node, tap, opened } = world({});
    expect(node.withClass("dg-day-guide-group")).toHaveLength(5);
    expect(node.withClass("dg-attention-dot")).toHaveLength(1);
    await tap("RSS Feeds (something is waiting)");
    expect(opened.view).toHaveBeenCalledWith("feeds");
  });

  const roses = () => ({ actions: [next(), next("N2")], projects: [project("P1", { title: "Garden" })] });

  it("suggests a Sitting and something easy, and opens What to do next? on the one tapped", async () => {
    const { node, tap, settle, opened } = world(roses());
    await settle();
    expect(node.content.indexOf("Prune the roses")).toBeLessThan(node.content.indexOf("What I can do here"));
    expect(node.content).toContain("In focus: Prune the rosesGarden, Outside, due today");
    expect(node.content).toContain("Or something easy");
    await tap("Order seeds5 min, Laptop");
    expect(opened.suggestion).toHaveBeenLastCalledWith("actions:N2");
    await tap("Sitting★ In focus: Prune the roses");
    expect(opened.suggestion).toHaveBeenLastCalledWith("actions:N1");
  });

  it("lists the next step of each Project in focus, and moves the one after it up", async () => {
    const { node, tap } = world({
      actions: [next("M1"), next("M2"), action("M3", { projectId: "P2" })],
      projects: [project("P1", { title: "Garden", focusSince: "2026-12-14" }), project("P2")],
    });
    const rows = () => node.withClass("dg-day-rows")[0]!.withClass("dg-day-main").map((row) => row.content);
    expect(rows()).toEqual(["Action M1★ In focus: Garden, Phone"]);
    await tap("Mark “Action M1” done");
    expect(rows()).toEqual(["Action M2★ In focus: Garden, Phone"]);
  });

  it("says what holds a Project in focus up, and asks for the missing step", async () => {
    const { node, tap, createAction } = world({
      actions: [action("N1", { title: "Quote", projectId: "P1", status: "waiting", waitingSince: "2026-12-21" })],
      projects: [project("P1", { title: "Garden", focusSince: "2026-12-14" }), project("P2", { title: "Shed", focusSince: "2026-12-14" })],
    });
    expect(node.withClass("is-stalled").map((row) => row.content).sort())
      .toEqual(["Waiting: Quote★ In focus: Garden, since 21.12.2026", "What’s the next step?★ In focus: Shed" + "Add a step"]);
    await tap("Add a step");
    expect(createAction).toHaveBeenCalledWith("P2");
  });

  it("names what is suggested once, though it is for today too", async () => {
    const { node, settle } = world({ actions: [action("N1", { title: "Prune the roses", focus: true, context: "Phone" })] });
    expect(node.content).toContain("For today");
    await settle();
    expect(node.content).not.toContain("For today");
  });

  it("ticks off the short one where it stands", async () => {
    const { node, tap, settle, snapshot } = world(roses());
    await settle();
    await tap("Mark “Order seeds” done");
    expect(snapshot().actionsById.get("N2")!.status).toBe("done");
    expect(node.content).not.toContain("Order seeds");
  });

  it("follows what is started, offers no box for a break, and says when nothing fits", async () => {
    const { node, settle, suggest } = world(roses());
    await settle();
    await suggest(suggestions({ sitting: null, startedId: "actions:N2" }));
    expect(node.content).toContain("Order seedsStarted, 5 min");
    await suggest(suggestions({ other: { candidate: { id: "body:break", act: { kind: "none" }, title: "Take a break", facts: [] }, minutes: 10, kind: "break" } }));
    expect(node.content).toContain("Or take a break");
    expect(node.content).not.toContain("Mark “Take a break” done");
    await suggest(suggestions({ poorNight: 58 }));
    expect(node.content).toContain("Lighter things first: your sleep score is 58.");
    const bare = world({});
    await bare.settle();
    await bare.suggest(suggestions({ sitting: null, other: null }));
    expect(bare.node.content).toContain("Nothing to suggest right now");
  });

  const nothingEasy = (fields: object = {}) => suggestions({ other: null, ...fields });

  it("offers one piece of upkeep when nothing is easy: first a decision, asked right here", async () => {
    const { node, tap, settle, suggest } = world({ ...roses(), inbox: [inboxItem("Inbox/Kettle.md")] });
    await settle();
    await suggest(nothingEasy());
    expect(node.content).toContain("Prune the roses");
    await tap("Decide on “Kettle”");
    expect(node.content).toContain("It whistles when it’s windy.");
  });

  it("then a Project due for a look, then Actions that don't say how easy they are, then writing an easy step", async () => {
    const due = world({ actions: [next()], projects: [project("P1", { title: "Garden", reviewed: "2026-12-01" })] });
    await due.settle();
    await due.suggest(nothingEasy());
    await due.tap("Look at the Project “Garden”");
    expect(due.opened.view).toHaveBeenCalledWith("review");

    const bare = world({ actions: [next(), next("N2"), { ...next("N3"), energy: "high" as const }], projects: [project("P1", { title: "Garden" })] });
    await bare.settle();
    await bare.suggest(nothingEasy());
    await bare.tap("Say how long a few Actions take");
    expect(bare.opened.missing).toHaveBeenCalledWith("estimate");

    const clear = world(roses());
    await clear.settle();
    // A long Action isn't offered in its place.
    await clear.suggest(nothingEasy({ other: { candidate: candidate("N2", "Order seeds"), minutes: 50, kind: "other" }, easyFits: true }));
    expect(clear.node.content).toContain("Or something easy, which fits your check-in");
    await clear.tap("Write one easy step for “Garden”");
    expect(clear.createAction).toHaveBeenCalledWith("P1", { energy: "low", estimate: 5 });
  });

  it("offers one spot to clean as the easy one, until it is done, and takes that back", async () => {
    const { node, tap, settle } = world({ ...roses(), spots: ["Clean a drawer", "Clear the desk"] });
    await settle();
    expect(node.content).toContain("Prune the roses");
    expect(node.content).toContain("Or something easyMark “Clean a drawer” doneClean a drawer5 min");
    expect(node.content).not.toContain("Clear the desk");
    await tap("Already fine");
    expect(node.content).toContain("Clear the desk");
    await tap("Mark “Clear the desk” done");
    expect(node.content).not.toContain("Clean a drawer");
    expect(node.content).toContain("Order seeds");
    const [message, undo] = vi.mocked(showUndoNotice).mock.lastCall!;
    expect(message).toBe("Done: “Clear the desk”.");
    await undo();
    await settle();
    expect(node.content).toContain("Clear the desk");
    await tap("Not today");
    expect(node.content).not.toContain("Already fine");
    expect(node.content).toContain("Order seeds");
  });

  it("lets a break come before cleaning, and cleaning before upkeep", async () => {
    const { node, settle, suggest } = world({ ...roses(), spots: ["Clean a drawer"] });
    await settle();
    await suggest(suggestions({ other: { candidate: { ...candidate("b", "Take a break"), act: { kind: "none" } }, minutes: 10, kind: "break" } }));
    expect(node.content).toContain("Take a break");
    expect(node.content).not.toContain("Clean a drawer");
    await suggest(nothingEasy());
    expect(node.content).toContain("Clean a drawer");
    expect(node.content).not.toContain("Write one easy step");
  });

  it("offers no upkeep in place of an Action ticked off a moment ago", async () => {
    const { node, tap, settle } = world(roses());
    await settle();
    await tap("Mark “Order seeds” done");
    expect(node.content).not.toContain("Write one easy step");
  });

  it("starts the Sitting at once, and shows nothing else until it is over", async () => {
    const { node, tap, settle, sittings, pass, snapshot } = world(roses());
    await settle();
    await tap("Start 25 minutes");
    expect(sittings().active).toMatchObject({ projectId: "P1", intention: "Action N1", focusActionIds: ["N1"], plannedMinutes: 25 });
    expect(node.content).toContain("Until 14:25");
    expect(node.content).not.toContain("Order seeds");
    await pass(10);
    expect(node.withClass("dg-day-clock")[0]!.content).toMatch(/^1[45]:\d\d$/);
    await pass(15);
    expect(node.content).toContain("Is it done?");
    await tap("✓ Done");
    expect(sittings().active).toBeNull();
    expect(sittings().sessions[0]).toMatchObject({ outcome: "achieved", completedActionIds: ["N1"], status: "completed" });
    expect(snapshot().actionsById.get("N1")!.status).toBe("done");
    expect(node.content).toContain("What to do next?");
  });

  it("can be paused and stopped early, which leaves the Action open", async () => {
    const { node, tap, settle, sittings, pass, snapshot } = world(roses());
    await settle();
    await tap("Start 25 minutes");
    await pass(5);
    await tap("Pause");
    await tap("Stop here");
    await tap("Keep going");
    expect(sittings().active!.resumedAt).not.toBeNull();
    await tap("Pause");
    await tap("Stop here");
    await tap("Not yet");
    expect(sittings().sessions[0]).toMatchObject({ outcome: "partly", completedActionIds: [], status: "stopped" });
    expect(snapshot().actionsById.get("N1")!.status).toBe("next");
    expect(node.content).toContain("Prune the roses");
  });

  it("starts on an Action without a Project too", async () => {
    const { tap, settle, sittings } = world({ actions: [action("N1", { projectId: undefined } as never)] });
    await settle();
    await tap("Start 25 minutes");
    expect(sittings().active).toMatchObject({ projectId: "", inFocus: true, focusActionIds: ["N1"] });
  });

  it("shows the rest of Today meanwhile when asked, and the way back", async () => {
    const { node, tap, settle } = world(roses());
    await settle();
    await tap("Start 25 minutes");
    await tap("Show the rest of Today");
    expect(node.content).toContain("What I can do here");
    expect(node.content).not.toContain("Start 25 minutes");
    await tap("Action N1Until 14:25");
    expect(node.content).not.toContain("What I can do here");
  });

  it("leaves wrapping up a Sitting on more than one Action to the Sitting view", async () => {
    const { node, tap, begin, pass, opened } = world(roses());
    await begin({ id: "S1", projectId: "P1", projectTitle: "Garden", projectPath: "", intention: "Tidy the beds", focusActionIds: [], plannedMinutes: 5 });
    await pass(6);
    expect(node.content).not.toContain("Is it done?");
    await tap("Finish the Sitting");
    expect(opened.view).toHaveBeenCalledWith("sitting");
  });

  it("opens the board on a context", async () => {
    const { tap, opened } = world({ actions: [next(), next("N2")], projects: [project("P1")] });
    await tap("Phone2 Actions");
    expect(opened.context).toHaveBeenCalledWith("Phone");
  });

  it("keeps a capture draft when switching themes in place", async () => {
    const { node, repository, settle, host, themes } = world({ actions: [late()] });
    const field = node.all().find((entry) => entry.attributes.type === "text" || (entry as unknown as { type?: string }).type === "text")!;
    field.fire("input", { target: { value: " Window seals " }, stopPropagation: () => undefined });
    await settle();
    themes.current = "horizon";
    host.refresh();
    await settle();
    expect(node.withClass("dg-horizon-counts")).toHaveLength(1);
    themes.current = "shelter";
    host.refresh();
    await settle();
    expect(node.withClass("dg-horizon-counts")).toHaveLength(1);
    themes.current = "plain";
    host.refresh();
    await settle();
    expect(node.withClass("dg-horizon-counts")).toHaveLength(0);
    node.buttons("+Capture")[0]!.press();
    await settle();
    expect(repository.createInboxItem).toHaveBeenCalledWith("Window seals");
  });
});

describe("the physical inbox", () => {
  const settled = () => ({ actions: [next()], projects: [project("P1")] });
  const LETTER = "Broken lamp";

  it("is asked about last, and one tap makes it all clear", async () => {
    const { node, tap, tray } = world({ ...settled(), tray: "ask" });
    expect(node.content).toContain("Is your physical inbox empty?");
    expect(node.content).not.toContain("All clear");
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
    await tap("Yes, it’s empty");
    expect(tray()).toBe("empty");
    expect(node.content).toContain("All clear");
    expect(node.withClass("dg-day-picture")).toHaveLength(1);
    expect(node.withClass("is-just-cleared")).toHaveLength(1);
    expect(node.withClass("dg-day-view")[0]?.attributes["data-dg-clear"]).toBe("sunrise");
  });

  it("waits until everything else is done", async () => {
    const asked = (records: Parameters<typeof world>[0]) => world({ ...records, tray: "ask" }).node.content.includes("physical inbox");
    expect(asked({ ...settled(), actions: [late(), next()] })).toBe(false);
    expect(asked({ ...settled(), projects: [project("P1", { reviewed: "2026-12-01" })] })).toBe(false);
    const { node, tap } = world({ ...settled(), actions: [late(), next()], tray: "ask" });
    await tap("Decide now");
    await tap("Not now");
    await tap("Back to Today");
    expect(node.content).toContain("Enough decided for now");
    expect(node.content).not.toContain("physical inbox");
  });

  it("claims nothing before today's answer is read", async () => {
    const { node, setTray, settle } = world({ ...settled(), tray: null });
    expect(node.content).toContain("Reading your notes…");
    setTray("empty");
    await settle();
    expect(node.content).toContain("All clear");
    // It was clear all along, so nothing rises.
    expect(node.withClass("is-just-cleared")).toHaveLength(0);
    expect(node.withClass("dg-day-view")[0]?.attributes["data-dg-clear"]).toBe("clear");
  });

  it("can be left for tomorrow, which isn't all clear, and still be gone through", async () => {
    const { node, tap } = world({ ...settled(), tray: "ask" });
    await tap("Not today");
    expect(node.content).toContain("Clear, except your physical inbox");
    expect(node.content).not.toContain("All clear");
    expect(node.withClass("dg-day-picture")).toHaveLength(0);
    await tap("Go through it now");
    await tap("It’s empty now");
    expect(node.content).toContain("All clear");
  });

  it("puts what needs a decision into the Inbox, also what was typed but not sent", async () => {
    const { node, tap, type, tray, repository } = world({ ...settled(), tray: "ask" });
    await tap("Go through it");
    expect(node.content).toContain("Does it need thinking about?");
    await type(LETTER, " Tax form ");
    await tap("To the Inbox");
    expect(node.content).toContain("Now in your Inbox: Tax form");
    await type(LETTER, "Broken lamp");
    await tap("It’s empty now");
    expect(repository.createInboxItem.mock.calls).toEqual([["Tax form"], ["Broken lamp"]]);
    expect(tray()).toBe("empty");
    expect(node.content).toContain("2 things to decide");
  });

  it("takes several photos at once, and Decide shows each of them", async () => {
    const { node, tap, repository, snapshot } = world({ ...settled(), tray: "ask" });
    await tap("Go through it");
    chosenPhotos.push({ name: "image.jpg" }, { name: "image.jpg" });
    await tap("Add photos");
    expect(repository.createInboxFile.mock.calls.map(([name]) => name)).toEqual(["Photo 2026-12-23 14.00.jpg", "Photo 2026-12-23 14.00.jpg"]);
    expect(node.content).toContain("Now in your Inbox: 2 photos");
    await tap("It’s empty now");
    expect(node.content).toContain("2 things to decide");
    await tap("Decide now");
    expect(node.withClass("dg-decide-picture")).toHaveLength(1);
    expect(node.content).not.toContain("Open the file to inspect");
    expect(node.content).not.toContain("Someday/Maybe");
    await tap("A Next Action");
    await tap("Phone");
    expect(node.content).toContain("Say what the next step is.");
    expect(snapshot().inboxItems).toHaveLength(2);
  });

  it("reads the text in a photo, and keeps it as corrected", async () => {
    const { node, tap, settle, repository, textReader, snapshot } = world({ ...settled(), inbox: [inboxItem("Inbox/Photo 2026-12-23 14.00.jpg")] });
    await tap("Decide now");
    textReader.read.mockRejectedValueOnce(new Error("Your Mac found no text in this photo."));
    await tap("Read text");
    expect(node.content).toContain("⚠ Your Mac found no text in this photo.");
    await tap("Try again");
    const field = node.all().find((entry) => (entry as unknown as { id?: string }).id === "dg-photo-text-decide")!;
    expect((field as unknown as { value: string }).value).toBe("Pay 80 €");
    field.fire("input", { target: { value: "Pay 90 €" }, stopPropagation: () => undefined });
    await settle();
    expect(repository.photoTexts.get(snapshot().inboxItems[0]!.file)).toBe("Pay 90 €");
  });

  it("does nothing when no photo was chosen, and says which ones failed", async () => {
    const { node, tap, snapshot } = world({ ...settled(), tray: "ask" });
    await tap("Go through it");
    await tap("Add photos");
    expect(node.content).not.toContain("Now in your Inbox");
    chosenPhotos.push({ name: "a.jpg" }, { name: "b.heic", broken: true });
    await tap("Add photos");
    expect(node.content).toContain("1 of 2 photos couldn't be added; the others are in your Inbox.");
    expect(snapshot().inboxItems).toHaveLength(1);
  });

  it("keeps the words when they couldn't be saved, and calls nothing empty", async () => {
    const { node, tap, type, tray, repository } = world({ ...settled(), tray: "ask" });
    await tap("Go through it");
    await type(LETTER, "Tax form");
    repository.createInboxItem.mockRejectedValueOnce(new Error("The disk is full."));
    await tap("To the Inbox");
    expect(node.content).toContain("The disk is full.");
    repository.createInboxItem.mockRejectedValueOnce(new Error("The disk is full."));
    await tap("It’s empty now");
    expect(tray()).toBe("ask");
    await tap("To the Inbox");
    expect(repository.createInboxItem.mock.calls).toEqual([["Tax form"], ["Tax form"], ["Tax form"]]);
    expect(node.content).toContain("Now in your Inbox: Tax form");
  });
});

describe("Decide", () => {
  it("asks one thing after another until all is clear", async () => {
    const { node, tap, snapshot } = world({
      actions: [late(), next()], projects: [project("P1")], inbox: [inboxItem("Inbox/Old bike.md")],
    });
    expect(node.content).toContain("2 things to decide");
    await tap("Decide now");
    expect(node.content).toContain("What’s true now?");
    await tap("Did it");
    expect(snapshot().actionsById.get("A1")!.status).toBe("done");
    expect(node.content).toContain("What is it?");
    expect(node.content).toContain("It whistles");
    await tap("Delete");
    expect(node.content).toContain("That was all of it");
    await tap("Back to Today");
    expect(node.content).toContain("All clear");
  });

  it("shows an email's sender apart from its first words, and opens it in Mail", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    const { node, tap } = world({ inbox: [{ ...inboxItem("Receipt.md"), messageId: "a1@paypal.example" }] });
    await tap("Decide now");
    expect(node.withClass("dg-decide-from")[0]!.content).toBe("PayPal · service@paypal.example · 23.12.2026 16:15");
    expect(node.withClass("dg-decide-note")[0]!.content).toMatch(/^You sent a payment\. .*…$/);
    await tap("✉ Open in Mail");
    expect(open).toHaveBeenCalledWith("message://%3Ca1@paypal.example%3E");
  });

  it("takes the decisions back one by one", async () => {
    const { node, tap, snapshot } = world({
      actions: [late(), next()], projects: [project("P1")], inbox: [inboxItem("Inbox/Old bike.md")],
    });
    await tap("Decide now");
    await tap("Another week");
    expect(snapshot().actionsById.get("A1")!.due).toBe("2026-12-30");
    await tap("Someday/Maybe");
    expect(snapshot().projectsById.has("parked")).toBe(true);
    await tap("Undo");
    expect(snapshot().projectsById.has("parked")).toBe(false);
    expect(snapshot().inboxItems).toHaveLength(1);
    await tap("Undo");
    expect(snapshot().actionsById.get("A1")!.due).toBe("2026-12-21");
    expect(node.content).toContain("Send the meter reading");
    expect(node.buttons("Undo")).toEqual([]);
  });

  it("makes a Next Action of a capture, with a context", async () => {
    const { tap, snapshot, node } = world({ actions: [next()], projects: [project("P1")], inbox: [inboxItem("Inbox/Old bike.md")] });
    await tap("Decide now");
    await tap("A Next Action");
    expect(node.content).toContain("Where can you do it?");
    await tap("Phone");
    expect(snapshot().inboxItems).toEqual([]);
    expect(snapshot().actionsById.get("Inbox/Old bike.md")).toMatchObject({ title: "Old bike", context: "Phone", status: "next" });
    await tap("Undo");
    expect(snapshot().inboxItems).toHaveLength(1);
  });

  it("asks again beside a wait that goes on", async () => {
    const waiting = action("W1", { title: "Quote", status: "waiting", waitingSince: "2026-12-08", followUp: "2026-12-18" });
    const { tap, snapshot } = world({ actions: [waiting, next()], projects: [project("P1")] });
    await tap("Decide now");
    await tap("Ask again");
    await tap("Phone");
    expect(snapshot().actionsById.get("W1")).toMatchObject({ status: "waiting", followUp: "2026-12-30" });
    expect(snapshot().actionsById.get("new1")).toMatchObject({ title: "Ask again: Quote", context: "Phone", projectId: "P1" });
    await tap("Undo");
    expect(snapshot().actionsById.has("new1")).toBe(false);
    expect(snapshot().actionsById.get("W1")!.followUp).toBe("2026-12-18");
  });

  it("puts one off until tomorrow, and doesn't call that all clear", async () => {
    const { node, tap, settle, host } = world({ actions: [late(), next()], projects: [project("P1")] });
    await tap("Decide now");
    await tap("Not now, ask tomorrow");
    await tap("Back to Today");
    expect(node.content).toContain("Enough decided for now");
    vi.setSystemTime(new Date(2026, 11, 24, 8, 0));
    host.refresh();
    await settle();
    expect(node.content).toContain("One thing to decide");
  });

  it("takes one answer from a double tap", async () => {
    const { node, tap, settle, snapshot } = world({ actions: [late(), { ...late(), id: "A2", file: { path: "A2.md" } as TFile }, next()], projects: [project("P1")] });
    await tap("Decide now");
    const button = () => node.all().find((entry) => entry.content.startsWith("Let it go") && entry.buttons(entry.content).includes(entry))!;
    button().press();
    await vi.advanceTimersByTimeAsync(50);
    drawFrame();
    button().press();
    await settle();
    expect(snapshot().actions.filter((entry) => entry.status === "cancelled")).toHaveLength(1);
  });

  it("opens the place where more can be decided, and leaves the question open", async () => {
    const { tap, opened, node } = world({ actions: [], projects: [project("P1")], inbox: [inboxItem("Inbox/Old bike.md")] });
    await tap("Decide now");
    await tap("Open the Project");
    expect(opened.project).toHaveBeenCalledWith("P1");
    expect(node.content).toContain("What moves it?");
  });
});

it("doesn't put back a note that was edited since", async () => {
  const { files } = world({ actions: [late()] });
  const entry = files.get("A1.md")!;
  const app = { vault: {
    readBinary: async () => entry.data, modifyBinary: async (_file: TFile, data: ArrayBuffer) => { entry.data = data; }, getAbstractFileByPath: () => entry.file,
  } };
  const note = await rememberNote(app as never, entry.file);
  entry.data = new Uint8Array([1]).buffer;
  await note.changed();
  entry.data = new Uint8Array([2]).buffer;
  await expect(note.restore()).rejects.toThrow("edited since");
});

describe("the picture on Today", () => {
  const thickness = (node: FakeNode) => Number(/--dg-mist: ([\d.]+)/.exec(node.withClass("dg-day-mist")[0]?.attributes.style ?? "")?.[1] ?? 0);

  it("lies in mist that thins with every answer and is gone only when all is clear", async () => {
    const lates = ["A1", "A2"].map((id) => action(id, { title: `Late ${id}`, due: "2026-12-21" }));
    const { node, tap } = world({ actions: [...lates, next()], projects: [project("P1")] });
    const seen = [thickness(node)];
    for (const answers of [1, 2]) {
      await tap("Decide now");
      await tap("Did it");
      if (answers === 1) await tap("←");
      else await tap("Back to Today");
      seen.push(thickness(node));
    }
    expect(seen[0]).toBeGreaterThan(seen[1]!);
    expect(seen[1]).toBeGreaterThan(0.3);
    expect(seen[2]).toBe(0);
    expect(node.withClass("dg-day-picture")).toHaveLength(1);
  });

  it("claims nothing before the vault is read", () => {
    expect(thickness(world({ actions: [next()], projects: [project("P1")], unread: true }).node)).toBe(1);
  });

  it("stands beside an Action whose Project, or one above it, has a picture", async () => {
    const { node, settle } = world({
      actions: [action("F1", { focus: true, projectId: "P2" }), action("F2", { focus: true, projectId: "P3" })],
      projects: [project("P1", { image: "shed.png" }), project("P2", { parentProjectId: "P1" }), project("P3")],
    });
    await settle();
    const pictures = node.withClass("dg-day-thumb");
    expect(pictures).toHaveLength(1);
    expect((pictures[0] as unknown as { src: string }).src).toBe("app://shed.png");
  });
});
