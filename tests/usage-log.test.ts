import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";
import { DEFAULT_USAGE_LOG, IDLE_MS, VisitClock, parseUsageLines, parseUsageLogSettings, usageFile, usageFileMonth, usageLine, usageView } from "../src/domain/usage-log";
import { UsageLog } from "../src/usage/usage-log";

const T = new Date(2026, 11, 22, 9, 0).getTime();
const MINUTE = 60_000;

describe("a visit", () => {
  it("lasts from opening a view to opening another", () => {
    const clock = new VisitClock();
    expect(clock.show("inbox", T)).toBeNull();
    expect(clock.show("projects", T + 90_000)).toEqual({ at: "2026-12-22 09:00", kind: "visit", view: "inbox", seconds: 90 });
    expect(clock.show(null, T + 150_000)).toEqual({ at: "2026-12-22 09:01", kind: "visit", view: "projects", seconds: 60 });
    expect(clock.show("inbox", T + 200_000)).toBeNull();
  });

  it("goes on while the same view is shown again", () => {
    const clock = new VisitClock();
    clock.show("inbox", T);
    expect(clock.show("inbox", T + MINUTE)).toBeNull();
    expect(clock.show(null, T + 2 * MINUTE)?.seconds).toBe(120);
  });

  it("ends at the last touch when the view is left standing there", () => {
    const clock = new VisitClock();
    clock.show("action-board", T);
    clock.touch(T + 2 * MINUTE);
    expect(clock.show(null, T + 600 * MINUTE)?.seconds).toBe(120);
  });

  it("starts anew when the view is used again after a long pause", () => {
    const clock = new VisitClock();
    clock.show("action-board", T);
    clock.touch(T + MINUTE);
    expect(clock.touch(T + 60 * MINUTE)?.seconds).toBe(60);
    expect(clock.show(null, T + 63 * MINUTE)).toEqual({ at: "2026-12-22 10:00", kind: "visit", view: "action-board", seconds: 180 });
  });

  it("is not counted for a view passed through", () => {
    const clock = new VisitClock();
    clock.show("inbox", T);
    expect(clock.show("projects", T + 400)).toBeNull();
  });

  it("names the view a change comes from, unless nobody is there", () => {
    const clock = new VisitClock();
    expect(clock.view(T)).toBeNull();
    clock.show("inbox", T);
    expect(clock.view(T + MINUTE)).toBe("inbox");
    expect(clock.view(T + IDLE_MS + 1)).toBeNull();
  });
});

describe("the log's files and settings", () => {
  it("has one file per month and device", () => {
    expect(usageFile("GTD/Usage", "phone-a1b2", "2026-12-22 09:00")).toBe("GTD/Usage/2026-12 phone-a1b2.jsonl");
  });

  it("counts only Dragonglass's views", () => {
    expect(usageView("dragonglass-next-move")).toBe("next-move");
    expect(usageView("markdown")).toBeNull();
    expect(usageView(undefined)).toBeNull();
  });

  it("is on unless switched off, and falls back to its folder", () => {
    expect(parseUsageLogSettings(undefined)).toEqual(DEFAULT_USAGE_LOG);
    expect(parseUsageLogSettings({ enabled: false, directory: " /Logs/ " })).toEqual({ enabled: false, directory: "Logs" });
    expect(parseUsageLogSettings({ enabled: "no", directory: 3 })).toEqual(DEFAULT_USAGE_LOG);
  });

  it("reads back what it wrote, without lines that are no entry", () => {
    const visit = { at: "2026-12-22 09:00", kind: "visit", view: "inbox", seconds: 5 } as const;
    const change = { at: "2026-12-22 09:01", kind: "change", entity: "action", id: "A1", change: "edited", view: null } as const;
    expect(parseUsageLines(`${usageLine(visit)}{"at":"2026-12-\n\nnull\n{"at":"2026-12-22 09:00","kind":"visit","view":"inbox"}\n${usageLine(change)}`))
      .toEqual([visit, change]);
  });

  it("knows its own files by their name", () => {
    expect(usageFileMonth("2026-12 phone-a1b2.jsonl")).toBe("2026-12");
    expect(usageFileMonth("2026-12 notes.md")).toBeNull();
    expect(usageFileMonth(".DS_Store")).toBeNull();
  });

  it("writes one line per entry", () => {
    expect(usageLine({ at: "2026-12-22 09:00", kind: "visit", view: "inbox", seconds: 5 })).toBe('{"at":"2026-12-22 09:00","kind":"visit","view":"inbox","seconds":5}\n');
  });
});

describe("writing the log", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: T });
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function device(settings = { ...DEFAULT_USAGE_LOG }) {
    const files = new Map<string, string>();
    const folders: string[] = [];
    const stored = new Map<string, unknown>();
    const listeners = new Map<string, () => void>();
    const page = { hidden: false };
    let view = "dragonglass-inbox";
    vi.stubGlobal("document", page);
    vi.stubGlobal("activeWindow", { document: page });
    const app = {
      loadLocalStorage: (key: string) => stored.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => stored.set(key, value),
      vault: {
        getAbstractFileByPath: () => null,
        createFolder: async (path: string) => { folders.push(path); },
        adapter: {
          exists: async (path: string) => files.has(path) || [...files.keys()].some((file) => file.startsWith(`${path}/`)),
          list: async (path: string) => ({ files: [...files.keys()].filter((file) => file.startsWith(`${path}/`)), folders: [] }),
          read: async (path: string) => files.get(path)!,
          write: async (path: string, text: string) => { files.set(path, text); },
          append: async (path: string, text: string) => { files.set(path, files.get(path)! + text); },
        },
      },
      workspace: {
        on: (name: string, listener: () => void) => { listeners.set(name, listener); return {}; },
        getMostRecentLeaf: () => ({ view: { getViewType: () => view } }),
      },
    } as unknown as App;
    const plugin = {
      registerEvent: () => undefined,
      registerDomEvent: (_target: unknown, name: string, listener: () => void) => { listeners.set(name, listener); },
      register: (listener: () => void) => { listeners.set("unload", listener); },
    } as unknown as Plugin;
    const log = new UsageLog(app, () => settings);
    log.start(plugin);
    const after = async (ms: number) => vi.advanceTimersByTimeAsync(ms);
    return {
      log, page, folders, files, after,
      hear: (name: string) => listeners.get(name)!(),
      reveal: (next: string) => { view = next; },
      open: (next: string) => { view = next; listeners.get("active-leaf-change")!(); },
      entries: () => [...files.values()].flatMap((text) => text.trim().split("\n")).map((line) => JSON.parse(line) as Record<string, unknown>),
    };
  }

  it("puts changes down to the view they were made from, in one file per device", async () => {
    const it = device();
    it.log.record({ entity: "action", id: "A1", change: "created", to: "next" });
    await it.after(10_000);
    it.open("markdown");
    it.log.record({ entity: "action", id: "A1", change: "status", from: "next", to: "done" });
    await it.after(10_000);
    expect(it.entries()).toEqual([
      { at: "2026-12-22 09:00", kind: "change", entity: "action", id: "A1", change: "created", to: "next", view: "inbox" },
      { at: "2026-12-22 09:00", kind: "visit", view: "inbox", seconds: 10 },
      { at: "2026-12-22 09:00", kind: "change", entity: "action", id: "A1", change: "status", from: "next", to: "done", view: null },
    ]);
    expect([...it.files.keys()]).toEqual([expect.stringMatching(/^GTD\/Usage\/2026-12 desktop-[0-9a-z]{4}\.jsonl$/)]);
    expect(it.folders.slice(0, 2)).toEqual(["GTD", "GTD/Usage"]);
  });

  it("puts what happened by itself down to no view", async () => {
    const it = device();
    it.log.record({ entity: "inbox-item", id: "I1", change: "created", automatic: true });
    await it.after(5_000);
    expect(it.entries()).toEqual([{ at: "2026-12-22 09:00", kind: "change", entity: "inbox-item", id: "I1", change: "created", view: null }]);
  });

  it("writes at once when the app is hidden, and goes on when it is back", async () => {
    const it = device();
    await it.after(30_000);
    it.page.hidden = true;
    it.hear("visibilitychange");
    await it.after(0);
    expect(it.entries()).toMatchObject([{ view: "inbox", seconds: 30 }]);
    await it.after(60_000);
    it.page.hidden = false;
    it.hear("visibilitychange");
    await it.after(20_000);
    it.hear("unload");
    await it.after(0);
    expect(it.entries()).toMatchObject([{ seconds: 30 }, { seconds: 20 }]);
  });

  it("reads every device's months from the one asked for, and the visit just ended", async () => {
    const it = device();
    const line = (at: string) => usageLine({ at, kind: "visit", view: "chat", seconds: 9 });
    it.files.set("GTD/Usage/2026-09 phone-a1b2.jsonl", line("2026-09-30 09:00"));
    it.files.set("GTD/Usage/2026-10 phone-a1b2.jsonl", line("2026-10-01 09:00"));
    it.files.set("GTD/Usage/readme.md", "No log.");
    await it.after(10_000);
    it.open("dragonglass-statistics");
    expect(await it.log.read("2026-10-05")).toMatchObject([{ at: "2026-10-01 09:00" }, { view: "inbox", seconds: 10 }]);
  });

  it("counts a view that was only revealed, once told", async () => {
    const it = device();
    await it.after(10_000);
    it.reveal("dragonglass-projects");
    it.log.showActive();
    await it.after(20_000);
    it.open("markdown");
    await it.after(5_000);
    expect(it.entries()).toMatchObject([{ view: "inbox", seconds: 10 }, { view: "projects", seconds: 20 }]);
  });

  it("reads nothing before there is a log", async () => {
    expect(await device().log.read("2026-10-05")).toEqual([]);
  });

  it("writes nothing when switched off", async () => {
    const it = device({ ...DEFAULT_USAGE_LOG, enabled: false });
    it.log.record({ entity: "action", id: "A1", change: "edited" });
    it.open("markdown");
    await it.after(10_000);
    expect(it.files.size).toBe(0);
  });
});
