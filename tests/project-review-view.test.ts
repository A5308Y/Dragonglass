import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, ActionInput, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { FakeNode, action, drawFrame, loadElm, project } from "./fake-elm";

// Only read while its modules load: the review opens no such field.
vi.mock("obsidian", async (original) => ({ ...await original<object>(), AbstractInputSuggest: class {} }));

/** A Wednesday at 14:00, local time. */
const NOW = new Date(2026, 11, 23, 14, 0);

let ElmProjectReviewHost: (typeof import("../src/adapter/elm-project-review"))["ElmProjectReviewHost"];
beforeAll(async () => {
  await loadElm();
  ({ ElmProjectReviewHost } = await import("../src/adapter/elm-project-review"));
});
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => vi.useRealTimers());

const old = (id: string, reviewed: string, fields: Partial<Project> = {}) => project(id, { created: "2026-01-01", reviewed, ...fields });
const next = (id: string, projectId: string, fields: Partial<Action> = {}) => action(id, { projectId, ...fields });

/** The review over a vault in memory, with its compiled view. */
function open(records: { projects: Project[]; actions?: Action[] }, options: { read?: boolean; stored?: Map<string, unknown>; lastOverview?: string } = {}) {
  let projects = records.projects;
  let actions = records.actions ?? [];
  let revision = options.read === false ? 0 : 1;
  const stored = options.stored ?? new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };
  const snapshot = (): GtdSnapshot => {
    const read = revision > 0 ? { projects, actions } : { projects: [], actions: [] };
    return {
      revision, inboxItems: [], issues: [], ...read, inboxItemsById: new Map(),
      actionsById: new Map(read.actions.map((entry) => [entry.id, entry])), projectsById: new Map(read.projects.map((entry) => [entry.id, entry])),
    };
  };
  const update = async (id: string, changes: Partial<Project>) => {
    projects = projects.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry));
    tell();
  };
  const repository = {
    index: { getSnapshot: snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } },
    supportFileCounts: () => new Map<string, number>(),
    readDesiredOutcome: vi.fn(async () => "Booked."),
    readProjectDiary: async () => [],
    setDesiredOutcome: vi.fn(async () => undefined),
    updateProject: vi.fn(update),
    markProjectsReviewed: vi.fn(async (ids: string[]) => { for (const id of ids) await update(id, { reviewed: "2026-12-23" }); }),
    createInboxItem: vi.fn(async () => undefined),
    createAction: vi.fn(async (input: ActionInput) => {
      actions = [...actions, next(`new${actions.length}`, input.projectId!, { title: input.title, context: input.context })];
      tell();
    }),
  };
  // Seen this week, unless a test says otherwise.
  let settings = { ...defaultSettings(), lastOverview: options.lastOverview ?? "2026-12-22" };
  const saveSettings = vi.fn(async (next: typeof settings) => { settings = next; });
  const app = {
    loadLocalStorage: (key: string) => stored.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => { stored.set(key, value); },
    vault: { getAbstractFileByPath: () => null, getResourcePath: () => "" },
    metadataCache: { getFirstLinkpathDest: () => null },
  };
  const editAction = vi.fn();
  const exits = { someday: vi.fn(), today: vi.fn() };
  const parent = new FakeNode();
  const node = parent.appendChild(new FakeNode());
  const host = new ElmProjectReviewHost(node as unknown as HTMLElement, { app, repository, getSettings: () => settings, saveSettings, editAction } as never, exits);
  const settle = async (milliseconds = 20) => { for (let turn = 0; turn < 10; turn++) await vi.advanceTimersByTimeAsync(milliseconds / 10); drawFrame(); };
  return {
    repository, exits, editAction, settings: () => settings, stored, host, page: parent, settle,
    /** Shows the Project and lets it take an answer. */
    ready: () => settle(400),
    title: () => parent.withClass("dg-look-title")[0]?.content,
    click: async (label: string) => { parent.click(label); await settle(); },
    type: async (id: string, text: string) => {
      const field = parent.all().find((entry) => (entry as unknown as { id?: string }).id === id || (entry as unknown as { placeholder?: string }).placeholder === id)!;
      field.fire("input", { target: { value: text }, stopPropagation: () => undefined, preventDefault: () => undefined });
      await settle();
    },
    read: () => { revision = 1; tell(); },
    remove: (id: string) => { projects = projects.filter((entry) => entry.id !== id); tell(); },
  };
}

describe("the Project Review", () => {
  it("shows the Project waiting longest, what got done since, and what happens next", async () => {
    const review = open({
      projects: [old("P1", "2026-12-14"), old("P2", "2026-12-11")],
      actions: [
        next("A1", "P2", { title: "Call the adviser" }),
        next("A2", "P2", { title: "Measure the room", status: "done", completed: "2026-12-15" }),
        next("A3", "P2", { title: "Long ago", status: "done", completed: "2026-12-01" }),
      ],
    });
    await review.ready();
    expect(review.title()).toBe("Project P2");
    expect(review.page.content).toContain("0 of 2 reviewed");
    expect(review.page.content).toContain("Since you last looked, 12 days ago");
    expect(review.page.content).toContain("Measure the room");
    expect(review.page.content).not.toContain("Long ago");
    expect(review.page.content).toContain("Call the adviser");
  });

  it("goes on with one tap, and ends there instead of opening the Someday/Maybe Review", async () => {
    const review = open({ projects: [old("P1", "2026-12-01"), old("P2", "2026-12-20")], actions: [next("A1", "P1")] });
    await review.ready();
    await review.click("Still right");
    expect(review.repository.markProjectsReviewed).toHaveBeenCalledWith(["P1"]);
    expect(review.title()).toBe("All Projects reviewed");
    expect(review.page.content).toContain("The next one is due on 27.12.2026.");
    expect(review.exits.someday).not.toHaveBeenCalled();
    await review.click("Look at Someday/Maybe");
    expect(review.exits.someday).toHaveBeenCalled();
    await review.click("Back to Today");
    expect(review.exits.today).toHaveBeenCalled();
  });

  it("opens an Action for editing, not its note", async () => {
    const review = open({ projects: [old("P1", "2026-12-01")], actions: [next("A1", "P1", { title: "Call the adviser" })] });
    await review.ready();
    await review.click("Call the adviser");
    expect(review.editAction).toHaveBeenCalledWith("A1", true);
    expect(review.title()).toBe("Project P1");
  });

  it("takes no second answer from a double tap", async () => {
    const review = open({ projects: [old("P1", "2026-12-01"), old("P2", "2026-12-02")], actions: [next("A1", "P1"), next("A2", "P2")] });
    await review.ready();
    await review.click("Still right");
    expect(review.title()).toBe("Project P2");
    await review.click("Still right");
    expect(review.title()).toBe("Project P2");
    await review.ready();
    await review.click("Still right");
    expect(review.title()).toBe("All Projects reviewed");
  });

  it("lets a stuck Project wait with Not now, unreviewed, until tomorrow", async () => {
    const records = { projects: [old("P1", "2026-12-01"), old("P2", "2026-12-02")], actions: [next("A2", "P2")] };
    const review = open(records);
    await review.ready();
    expect(review.page.content).toContain("Nothing is planned. What is the smallest step?");
    expect(review.page.buttons("Still right")).toEqual([]);
    await review.click("Not now");
    expect(review.title()).toBe("Project P2");
    expect(review.repository.markProjectsReviewed).not.toHaveBeenCalled();
    await review.ready();
    await review.click("Still right");
    expect(review.title()).toBe("Enough reviewed for now");
    expect(review.page.content).toContain("1 Project you put off asks again tomorrow.");

    // Opened again the same day it is still put off, but can be looked at; the day after it is asked first.
    const again = open(records, { stored: review.stored });
    await again.ready();
    expect(again.title()).toBe("Project P2");
    vi.setSystemTime(new Date(2026, 11, 24, 9, 0));
    const tomorrow = open(records, { stored: review.stored });
    await tomorrow.ready();
    expect(tomorrow.title()).toBe("Project P1");

    await review.click("Look at it now");
    expect(review.title()).toBe("Project P1");
  });

  it("reviews a stuck Project by giving it its next step", async () => {
    const review = open({ projects: [old("P1", "2026-12-01")] });
    await review.ready();
    await review.type("dg-look-step", "Call Meyer");
    await review.click("Choose a context");
    expect(review.repository.createAction).not.toHaveBeenCalled();
    await review.type("Context", "Phone");
    await review.click("Add it and continue");
    await review.settle();
    expect(review.repository.createAction).toHaveBeenCalledTimes(1);
    expect(review.repository.createAction).toHaveBeenCalledWith(expect.objectContaining({ title: "Call Meyer", projectId: "P1", context: "Phone" }));
    expect(review.repository.markProjectsReviewed).toHaveBeenCalledWith(["P1"]);
    expect(review.title()).toBe("All Projects reviewed");
  });

  it("asks for a step for each stuck sub-project before going on", async () => {
    const review = open({ projects: [old("P1", "2026-12-01"), old("P2", "2026-12-01", { parentProjectId: "P1" }), old("P3", "2026-12-01", { parentProjectId: "P1" })] });
    await review.ready();
    for (const [index, title] of ["First", "Second"].entries()) {
      expect(review.repository.markProjectsReviewed).not.toHaveBeenCalled();
      await review.type("dg-look-step", title);
      await review.type("Context", "Phone");
      await review.click(index === 0 ? "Add it" : "Add it and continue");
      await review.settle();
    }
    expect(review.repository.createAction.mock.calls.map(([input]) => input.projectId)).toEqual(["P2", "P3"]);
    expect(review.repository.markProjectsReviewed).toHaveBeenCalledWith(["P1", "P2", "P3"]);
  });

  it("brings a Project back when it couldn't be saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const review = open({ projects: [old("P1", "2026-12-01")], actions: [next("A1", "P1")] });
    review.repository.markProjectsReviewed.mockRejectedValueOnce(new Error("Disk full"));
    await review.ready();
    await review.click("Still right");
    await review.settle();
    expect(review.title()).toBe("Project P1");
    expect(review.page.withClass("dg-error")).toHaveLength(1);
  });

  it("asks for what is due once the vault is read, and again on a new day", async () => {
    const review = open({ projects: [old("P1", "2026-12-01"), old("P2", "2026-12-17")], actions: [next("A1", "P1"), next("A2", "P2")] }, { read: false });
    await review.settle();
    expect(review.title()).toBe("Reading your Projects…");
    review.read();
    await review.ready();
    expect(review.title()).toBe("Project P1");
    await review.click("Still right");
    expect(review.title()).toBe("All Projects reviewed");
    vi.setSystemTime(new Date(2026, 11, 24, 9, 0));
    review.host.refresh();
    await review.settle();
    expect(review.title()).toBe("Project P2");
  });

  it("moves on when the Project in front was deleted elsewhere", async () => {
    const review = open({ projects: [old("P1", "2026-12-01"), old("P2", "2026-12-02")], actions: [next("A2", "P2")] });
    await review.ready();
    review.remove("P1");
    await review.settle();
    expect(review.title()).toBe("Project P2");
    expect(review.repository.readDesiredOutcome).toHaveBeenLastCalledWith(expect.objectContaining({ id: "P2" }));
  });

  it("offers the Actions without a Project at the end, folded", async () => {
    const review = open({ projects: [], actions: [next("A1", "gone", { title: "Oil the door" })] });
    await review.ready();
    expect(review.page.content).toContain("1 Action without a Project");
    expect(review.page.content).not.toContain("Oil the door");
  });
});

describe("a Project Review decision", () => {
  for (const [label, saves] of [["Still right", "markProjectsReviewed"], ["Someday/Maybe", "updateProject"]] as const) {
    it(`carries the Desired outcome only once it was loaded (${label})`, async () => {
      const records = { projects: [old("P1", "2026-12-01")], actions: [next("A1", "P1")] };
      const early = open(records);
      early.repository.readDesiredOutcome.mockReturnValue(new Promise(() => undefined));
      await early.ready();
      await early.click(label);
      expect(early.repository[saves]).toHaveBeenCalled();
      expect(early.repository.setDesiredOutcome).not.toHaveBeenCalled();

      const ready = open(records);
      await ready.ready();
      await ready.click(label);
      expect(ready.repository.setDesiredOutcome).toHaveBeenCalledWith("P1", "Booked.");
    });
  }
});

describe("the weekly overview", () => {
  const two = () => ({
    projects: [old("P1", "2026-12-20", { area: "Work", created: "2026-12-01" }), old("P2", "2026-12-20", { area: "Home" })],
    actions: [next("A1", "P1", { title: "Call the adviser" }), next("A2", "P2")],
  });

  it("comes at the end of the review once a week, and then the review ends", async () => {
    const review = open(two(), { lastOverview: "2026-12-16" });
    await review.ready();
    expect(review.title()).toBe("2 active Projects");
    expect(review.page.content).toContain("Call the adviser");
    expect(review.page.content.indexOf("Home")).toBeLessThan(review.page.content.indexOf("Work"));
    await review.click("That’s all of it");
    expect(review.settings().lastOverview).toBe("2026-12-23");
    expect(review.title()).toBe("All Projects reviewed");
    expect(review.exits.today).not.toHaveBeenCalled();
  });

  it("stays away for the rest of the week, and while a Project is still due", async () => {
    const seen = open(two(), { lastOverview: "2026-12-17" });
    await seen.ready();
    expect(seen.title()).toBe("All Projects reviewed");
    const due = open({ projects: [old("P1", "2026-12-01")], actions: [next("A1", "P1")] }, { lastOverview: "" });
    await due.ready();
    expect(due.title()).toBe("Project P1");
    await due.click("Not now");
    expect(due.title()).toBe("1 active Project");
  });

  it("opens from Today whatever is due, and leads back there", async () => {
    const review = open({ projects: [old("P1", "2026-12-01")], actions: [next("A1", "P1")] });
    await review.ready();
    review.host.showOverview(true);
    await review.settle();
    expect(review.title()).toBe("1 active Project");
    review.host.showOverview(false);
    await review.ready();
    expect(review.title()).toBe("Project P1");
    review.host.showOverview(true);
    await review.settle();
    await review.click("That’s all of it");
    expect(review.exits.today).toHaveBeenCalledTimes(1);
  });

  it("moves a whole tree to Someday/Maybe from the bottom up, and Undo puts it back", async () => {
    const review = open({
      projects: [old("P1", "2026-12-20"), old("P2", "2026-12-20", { parentProjectId: "P1" }), old("P3", "2026-12-20")],
      actions: [next("A1", "P2"), next("A2", "P3")],
    }, { lastOverview: "" });
    await review.ready();
    await review.click("Someday: Project P1");
    expect(review.repository.updateProject.mock.calls.map(([id, changes]) => [id, changes.status])).toEqual([["P2", "someday"], ["P1", "someday"]]);
    expect(review.title()).toBe("1 active Project");
    expect(review.page.content).toContain("Moved to Someday/Maybe");
    review.repository.updateProject.mockClear();
    await review.click("Undo: Project P1");
    expect(review.repository.updateProject.mock.calls.map(([id, changes]) => [id, changes.status])).toEqual([["P1", "active"], ["P2", "active"]]);
    expect(review.title()).toBe("2 active Projects");
  });

  it("keeps a Project it couldn't move, and says why", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const review = open(two(), { lastOverview: "" });
    await review.ready();
    review.repository.updateProject.mockRejectedValueOnce(new Error("Disk full"));
    await review.click("Someday: Project P1");
    await review.settle();
    expect(review.title()).toBe("2 active Projects");
    expect(review.page.withClass("dg-error")).toHaveLength(1);
  });

  it("stars a Project for what comes first, and keeps that through Someday and Undo", async () => {
    const review = open(two(), { lastOverview: "" });
    await review.ready();
    expect(review.page.withClass("dg-overview-focus")).toHaveLength(0);
    await review.click("☆Put in focus: Project P1");
    expect(review.repository.updateProject).toHaveBeenLastCalledWith("P1", { focusSince: "2026-12-23" });
    expect(review.page.withClass("dg-overview-focus")[0]!.content).toBe("★ 1 in focus");
    await review.click("Someday: Project P1");
    await review.click("Undo: Project P1");
    expect(review.repository.updateProject.mock.lastCall).toMatchObject(["P1", { status: "active", focusSince: "2026-12-23" }, { restoring: true }]);
    await review.click("★Take out of focus: Project P1");
    expect(review.repository.updateProject).toHaveBeenLastCalledWith("P1", { focusSince: "" });
  });

  it("puts what is missing into the Inbox", async () => {
    const review = open(two(), { lastOverview: "" });
    await review.ready();
    await review.type("dg-look-missing", "Find a new flat");
    await review.click("Add to Inbox");
    expect(review.repository.createInboxItem).toHaveBeenCalledWith("Find a new flat");
    expect(review.page.content).toContain("“Find a new flat” is in your Inbox.");
  });
});
