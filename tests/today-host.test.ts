import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TFile } from "obsidian";
import type { Action, ActionInput, ActionChanges, GtdSnapshot, InboxItem, InboxProcessingInput, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { rememberNote } from "../src/ui/note-restore";
import { FakeNode, action, drawFrame, inboxItem, loadElm, project } from "./fake-elm";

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

const suggested = (title: string, started = false) => ({
  candidate: { title, project: "Garden > Beds", context: "Outside", facts: ["in focus", "due today"] }, minutes: 25, started,
});

/** A vault of notes that hold their record as JSON, so putting a note back puts the record back. */
function world(records: { actions?: Action[]; projects?: Project[]; inbox?: InboxItem[] }) {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer as ArrayBuffer;
  const files = new Map<string, { file: TFile; data: ArrayBuffer }>();
  type Entry = Action | Project | InboxItem;
  const write = (entry: Entry) => {
    const { file, ...rest } = entry;
    files.set(file.path, { file, data: bytes(rest) });
  };
  for (const entry of [...records.actions ?? [], ...records.projects ?? [], ...records.inbox ?? []]) write(entry);
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  const all = () => [...files.values()].map(({ file, data }) => ({ ...JSON.parse(new TextDecoder().decode(data)), file }) as Entry);
  const snapshot = (): GtdSnapshot => {
    const of = <T extends Entry>(type: string) => all().filter((entry) => entry.type === type) as T[];
    const [actions, projects, inboxItems] = [of<Action>("gtd-action"), of<Project>("gtd-project"), of<InboxItem>("gtd-inbox")];
    return {
      revision: 1, actions, projects, inboxItems, issues: [], actionsById: new Map(actions.map((entry) => [entry.id, entry])),
      projectsById: new Map(projects.map((entry) => [entry.id, entry])), inboxItemsById: new Map(inboxItems.map((entry) => [entry.id, entry])),
    };
  };
  const trash = async (file: TFile) => { files.delete(file.path); tell(); };
  const app = {
    loadLocalStorage: vi.fn((key: string) => stored.get(key) ?? null), saveLocalStorage: (key: string, value: unknown) => { stored.set(key, value); },
    vault: {
      readBinary: async (file: TFile) => files.get(file.path)!.data,
      modifyBinary: async (file: TFile, data: ArrayBuffer) => { files.set(file.path, { file, data }); tell(); },
      createBinary: async (path: string, data: ArrayBuffer) => { files.set(path, { file: { path } as TFile, data }); tell(); },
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
    index: { getSnapshot: snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    readInboxBody: async () => "It whistles when it’s windy.",
    setActionStatus: (id: string, status: Action["status"]) => change(id, { status }),
    updateAction: change,
    createAction: async (input: ActionInput) => { const id = create(input); tell(); return id; },
    createInboxItem: vi.fn(async () => undefined),
    trashAction: (id: string) => trash(snapshot().actionsById.get(id)!.file),
    trashProject: (id: string) => trash(snapshot().projectsById.get(id)!.file),
    trashInboxItem: (item: InboxItem) => trash(item.file),
    setProjectStatus: async (id: string, status: Project["status"]) => { write({ ...snapshot().projectsById.get(id)!, status }); tell(); },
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
  let first: unknown = suggested("Prune the roses");
  const opened = { suggestion: vi.fn(), view: vi.fn(), context: vi.fn(), item: vi.fn(), project: vi.fn() };
  const quiet = () => () => undefined;
  const node = new FakeNode();
  const page = node.appendChild(new FakeNode());
  const host = new ElmTodayHost(page as unknown as HTMLElement, {
    app, repository, getSettings: () => settings, showProjectDetail: opened.project, editAction: vi.fn(),
  } as never, {
    suggestions: { first: async () => first as never, checkIns: { subscribe: (listener: () => void) => { heard.add(listener); return () => heard.delete(listener); } } },
    sitting: { subscribe: quiet }, openSuggestion: opened.suggestion,
    calendar: { subscribe: quiet, refresh: async () => undefined, getEvents: () => [], problem: () => "" },
    checklists: { subscribe: quiet }, feeds: { subscribe: quiet },
    attention: () => ({ inbox: false, board: false, projects: false, review: false, feeds: true, checklists: false }),
    openView: opened.view, openContext: opened.context, processInboxItem: opened.item,
  });
  const settle = async () => { await vi.advanceTimersByTimeAsync(400); drawFrame(); };
  /** Taps the control whose text starts with `label`. */
  const tap = async (label: string) => {
    const button = node.all().find((entry) => entry.content.startsWith(label) && entry.buttons(entry.content).includes(entry));
    if (!button) throw new Error(`No “${label}” in: ${node.content}`);
    button.press();
    await settle();
  };
  const suggest = async (next: unknown) => { first = next; for (const listener of heard) listener(); await vi.advanceTimersByTimeAsync(500); drawFrame(); };
  return { suggest, node, host, tap, settle, snapshot, repository, opened, stored, files };
}

const late = () => action("A1", { title: "Send the meter reading", due: "2026-12-21" });
const next = (id = "N1") => action(id, { context: "Phone", projectId: "P1" });

describe("Today", () => {
  it("says all clear when everything has its place", () => {
    const { node } = world({ actions: [next()], projects: [project("P1")] });
    expect(node.content).toContain("All clear");
    expect(node.content).not.toContain("Decide now");
  });

  it("lists every view with what it is for, and marks what waits", async () => {
    const { node, tap, opened } = world({});
    expect(node.withClass("dg-day-guide-group")).toHaveLength(5);
    expect(node.withClass("dg-attention-dot")).toHaveLength(1);
    await tap("RSS Feeds (something is waiting)");
    expect(opened.view).toHaveBeenCalledWith("feeds");
  });

  it("shows the first suggestion above the contexts, and opens What to do next? on it", async () => {
    const { node, tap, settle, opened } = world({ actions: [next()], projects: [project("P1")] });
    await settle();
    expect(node.content.indexOf("Prune the roses")).toBeLessThan(node.content.indexOf("What I can do here"));
    expect(node.content).toContain("25 min, Garden, Outside, in focus");
    await tap("Prune the roses");
    expect(opened.suggestion).toHaveBeenCalled();
  });

  it("follows what is started, and says when nothing fits", async () => {
    const { node, settle, suggest } = world({});
    await settle();
    await suggest(suggested("Order seeds", true));
    expect(node.content).toContain("Order seedsStarted, 25 min");
    await suggest(null);
    expect(node.content).toContain("Nothing to suggest right now");
  });

  it("opens the board on a context", async () => {
    const { tap, opened } = world({ actions: [next(), next("N2")], projects: [project("P1")] });
    await tap("Phone2 Actions");
    expect(opened.context).toHaveBeenCalledWith("Phone");
  });

  it("captures without leaving", async () => {
    const { node, repository, settle } = world({});
    const field = node.all().find((entry) => entry.attributes.type === "text" || (entry as unknown as { type?: string }).type === "text")!;
    field.fire("input", { target: { value: " Window seals " }, stopPropagation: () => undefined });
    await settle();
    node.buttons("+Capture")[0]!.press();
    await settle();
    expect(repository.createInboxItem).toHaveBeenCalledWith("Window seals");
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
