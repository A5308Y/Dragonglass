import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragonglassThemes } from "../src/ui/themes";
import { HorizonAudio } from "../src/ui/horizon-audio";

const note = vi.hoisted(() => class { constructor(public contentEl: HTMLElement, public file: { path: string } | null) {} getViewType = () => "markdown"; });
vi.mock("obsidian", async original => ({ ...await original<object>(), setIcon: vi.fn(), MarkdownView: note }));

/** Tells the themes that Obsidian put these on the page, or took them off. */
let changed: MutationCallback;
const body = { on: new Set<string>(), remove: (name: string) => { body.on.delete(name); }, toggle: (name: string, on: boolean) => { if (on) body.on.add(name); else body.on.delete(name); } };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { hidden: false, body: { classList: body } });
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("MutationObserver", class {
    constructor(callback: MutationCallback) { changed = callback; }
    observe = vi.fn();
    disconnect = vi.fn();
  });
  vi.stubGlobal("__DRAGONGLASS_SHELTER__", "cabin.webp");
  vi.stubGlobal("__DRAGONGLASS_SHELTER_CLEAR__", "clearing.webp");
  vi.stubGlobal("__DRAGONGLASS_SHELTER_AUDIO__", { effects: { select: "click", open: "open", confirm: "confirm" } });
  vi.stubGlobal("Audio", class { play = async () => undefined; pause = () => undefined; });
  vi.stubGlobal("__DRAGONGLASS_HORIZON__", "test.webp");
  vi.stubGlobal("__DRAGONGLASS_SUNRISE__", "sunrise.webp");
});
afterEach(() => {
  reports.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The notes that are Life Atlas's reports, none while it is off. */
const reports = new Set<string>();

function setup(storage = new Map<string, unknown>(), files = false, view = "today", notes: InstanceType<typeof note>[] = []) {
  const cleanups: (() => void)[] = [];
  const plugin = {
    manifest: { id: "dragonglass-gtd" },
    app: {
      loadLocalStorage: (key: string) => storage.get(key) ?? null,
      saveLocalStorage: (key: string, value: string) => storage.set(key, value),
      vault: { configDir: ".obsidian", adapter: { exists: async () => files, getResourcePath: (path: string) => path, readBinary: async () => new ArrayBuffer(8) } },
      workspace: { activeLeaf: { view: { getViewType: () => view } }, on: vi.fn(), getLeavesOfType: () => notes.map(view => ({ view })) },
    },
    registerEvent: vi.fn(), registerDomEvent: vi.fn(),
    register: (cleanup: () => void) => cleanups.push(cleanup),
  };
  const store: { active: { id: string } | null; sessions: { id: string }[] } = { active: null, sessions: [] };
  let sync = () => {};
  const sitting = { subscribe: (fn: () => void) => { sync = fn; return () => {}; }, getStore: () => store };
  const themes = new DragonglassThemes(plugin as never, { today: "today", projects: "projects", inbox: "inbox" } as never, vi.fn(), vi.fn(), sitting as never,
    { views: () => [], checkIn: vi.fn(), isReport: path => reports.has(path) });
  return { themes, store, sync, foreground: plugin.app.workspace.activeLeaf.view, unload: () => cleanups.forEach(fn => fn()) };
}

function pane() {
  const classes = new Set<string>();
  const bar = {
    createSpan: vi.fn(), remove: vi.fn(),
    createEl: () => ({ addEventListener: vi.fn(), setAttribute: vi.fn(), dataset: {} }),
  };
  const root = {
    createEl: vi.fn(() => bar), prepend: vi.fn(),
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    classList: {
      add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name),
      toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name),
    },
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  };
  const switcher = { setAttribute: vi.fn() };
  return { root: root as unknown as HTMLElement, switcher: switcher as unknown as HTMLElement, bar, classes, refresh: vi.fn() };
}

describe("Dragonglass themes", () => {
  it("listens to the foreground pane and acknowledges a filed Sitting only once", () => {
    const scene = vi.spyOn(HorizonAudio.prototype, "sceneChanged");
    const active = vi.spyOn(HorizonAudio.prototype, "setActive");
    const sunrise = vi.spyOn(HorizonAudio.prototype, "sunrise");
    const { themes, foreground, sync, store, unload } = setup();
    const today = pane();
    const dataset = { dgDecisions: "2", dgClear: "" };
    const container = { contains: vi.fn(() => true), querySelector: () => ({ dataset }) };
    Object.assign(foreground, { containerEl: container });
    themes.select("horizon");
    themes.mount(today.root, "today", today.switcher, today.refresh);
    expect(scene).toHaveBeenLastCalledWith({ remaining: 2 });
    const change = () => changed([{ attributeName: "data-dg-clear", target: { dataset } }] as never, {} as never);
    dataset.dgClear = "sunrise";
    container.contains.mockReturnValueOnce(false);
    change();
    expect(sunrise).not.toHaveBeenCalled();
    change();
    expect(scene).toHaveBeenLastCalledWith("clear");
    foreground.getViewType = () => "projects";
    sync();
    expect(scene).toHaveBeenLastCalledWith("projects");
    expect(sunrise).toHaveBeenCalledOnce();
    store.active = { id: "S" };
    sync();
    expect(active).toHaveBeenLastCalledWith(false, "sitting");
    store.sessions.push(store.active);
    store.active = null;
    sync();
    expect(active).toHaveBeenLastCalledWith(true, "return");
    sync();
    expect(active).toHaveBeenLastCalledWith(true);
    unload();
  });

  it("defaults to Plain, respects the demo setting and remembers an explicit switch back after reload", () => {
    const storage = new Map<string, unknown>();
    const initial = setup(storage);
    expect(initial.themes.current).toBe("plain");
    initial.unload();
    storage.set("dragonglass-horizon-demo", true);
    const demo = setup(storage);
    expect(demo.themes.current).toBe("horizon");
    demo.themes.select("plain");
    demo.unload();
    const restored = setup(storage);
    expect(restored.themes.current).toBe("plain");
    restored.themes.toggle();
    restored.unload();
    const horizon = setup(storage);
    expect(horizon.themes.current).toBe("horizon");
    horizon.unload();
    storage.set("dragonglass-theme", "unknown");
    const unknown = setup(storage);
    expect(unknown.themes.current).toBe("plain");
    unknown.unload();
  });

  it("cycles into Shelter without stacking bars, restores it, and clears both themes on exit", () => {
    const storage = new Map<string, unknown>();
    const { themes, unload } = setup(storage);
    const today = pane(), dialog = pane();
    themes.mount(today.root, "today", today.switcher, today.refresh);
    themes.mountModal(dialog.root);
    themes.toggle();
    themes.toggle();
    expect(themes.current).toBe("shelter");
    expect(today.bar.remove).toHaveBeenCalledOnce();
    expect(today.root.prepend).toHaveBeenCalledTimes(2);
    expect(today.root.style.setProperty).toHaveBeenCalledWith("--dg-horizon-art", 'url("cabin.webp")');
    expect(today.root.style.setProperty).toHaveBeenCalledWith("--dg-horizon-sunrise", 'url("clearing.webp")');
    expect(body.on.has("dg-shelter-notices")).toBe(true);
    for (const view of [today, dialog]) expect(view.classes.has("dg-shelter")).toBe(true);
    const audio = (themes as unknown as { audio: HorizonAudio }).audio;
    expect(audio.effects).toBe(false);
    audio.toggle("effects");
    expect(audio.effects).toBe(true);
    expect(storage.has("dragonglass-horizon-sound")).toBe(false);
    unload();
    for (const view of [today, dialog]) expect(view.classes.size).toBe(0);
    const restored = setup(storage);
    expect(restored.themes.current).toBe("shelter");
    expect((restored.themes as unknown as { audio: HorizonAudio }).audio.effects).toBe(true);
    restored.themes.toggle();
    expect(restored.themes.current).toBe("plain");
    expect(body.on.size).toBe(0);
    restored.unload();
  });

  it("remembers music and effects on this device through a restart", async () => {
    vi.stubGlobal("Audio", class { play = async () => undefined; pause = () => undefined; });
    vi.stubGlobal("AudioContext", class { decodeAudioData = () => new Promise(() => undefined); resume = () => new Promise(() => undefined); suspend = async () => undefined; close = async () => undefined; });
    const storage = new Map<string, unknown>([["dragonglass-theme", "horizon"]]);
    const audio = (themes: DragonglassThemes) => (themes as unknown as { audio: HorizonAudio }).audio;
    const first = setup(storage, true);
    await vi.waitFor(() => { audio(first.themes).toggle("music"); expect(audio(first.themes).music).toBe(true); });
    first.unload();
    const second = setup(storage, true);
    await vi.waitFor(() => expect(audio(second.themes).music).toBe(true));
    expect(audio(second.themes).effects).toBe(false);
    second.unload();
  });

  it("updates open panes and editors in place, removes the bar and silences Horizon on return to Plain", () => {
    const audio = vi.spyOn(HorizonAudio.prototype, "setActive");
    const { themes, unload } = setup();
    const today = pane(), board = pane(), modal = pane();
    themes.mount(today.root, "today", today.switcher, today.refresh);
    themes.mountModal(modal.root);
    themes.toggle();
    themes.mount(board.root, "board", board.switcher, board.refresh);
    themes.select("horizon");
    expect(audio).toHaveBeenLastCalledWith(true);
    for (const view of [today, board, modal]) expect(view.classes.has("dg-horizon")).toBe(true);
    expect(today.root.prepend).toHaveBeenCalledOnce();
    expect(today.switcher.setAttribute).toHaveBeenLastCalledWith("aria-label", "Switch to Shelter theme");
    themes.select("plain");
    expect(audio).toHaveBeenLastCalledWith(false);
    for (const view of [today, board, modal]) expect(view.classes.size).toBe(0);
    expect(today.root.style.setProperty).toHaveBeenCalledWith("--dg-horizon-sunrise", 'url("sunrise.webp")');
    expect(board.root.style.setProperty).not.toHaveBeenCalledWith("--dg-horizon-sunrise", expect.anything());
    for (const view of [today, board]) {
      expect(view.bar.remove).toHaveBeenCalledOnce();
      expect(view.root.style.removeProperty).toHaveBeenCalledWith("--dg-horizon-art");
      expect(view.switcher.setAttribute).toHaveBeenLastCalledWith("aria-label", "Switch to Horizon theme");
    }
    expect(today.refresh).toHaveBeenCalledTimes(2);
    expect(board.refresh).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    unload();
  });

  it("dresses every dialog of ours in Horizon, however it was opened, and no one else's", () => {
    const { themes, unload } = setup();
    themes.select("horizon");
    const dialog = (own: "itself" | "inside" | "no") => {
      const { root, classes } = pane();
      Object.assign(root, { matches: () => own === "itself", querySelector: () => own === "inside" ? {} : null });
      return { classes, container: { instanceOf: () => true, querySelector: () => root } as unknown as Node };
    };
    const text = { instanceOf: () => false } as unknown as Node;
    const page = (added: Node[], removed: Node[] = []) => changed([{ addedNodes: added, removedNodes: removed }] as never, {} as never);
    const search = dialog("itself"), confirm = dialog("inside"), foreign = dialog("no");
    page([text, search.container, confirm.container, foreign.container]);
    expect([search, confirm, foreign].map((shown) => shown.classes.has("dg-horizon"))).toEqual([true, true, false]);
    page([], [search.container, foreign.container]);
    themes.select("plain");
    // The closed one is no longer followed; the open one goes along with the theme.
    expect([search, confirm].map((shown) => shown.classes.has("dg-horizon"))).toEqual([true, false]);
    unload();
  });

  it("shows notices in Horizon only while one of our views is behind them", () => {
    const { themes, unload } = setup();
    const today = pane();
    themes.select("horizon");
    themes.mount(today.root, "today", today.switcher, today.refresh);
    expect(body.on.has("dg-horizon-notices")).toBe(true);
    themes.select("plain");
    expect(body.on.has("dg-horizon-notices")).toBe(false);
    themes.select("horizon");
    unload();
    expect(body.on.size).toBe(0);
    const elsewhere = setup(new Map([["dragonglass-theme", "horizon"]]), false, "markdown");
    expect(body.on.size).toBe(0);
    elsewhere.unload();
  });

  it("dresses a report for as long as its note is shown and Life Atlas is on, and no other note", () => {
    const shown = pane(), other = pane();
    const view = new note(shown.root, { path: "Life Atlas/Day report.md" });
    const { themes, unload } = setup(new Map([["dragonglass-theme", "horizon"]]), false, "today", [view, new note(other.root, { path: "Foods.md" }), new note(pane().root, null)]);
    const dressed = () => shown.classes.has("dg-horizon");
    expect(dressed()).toBe(false);
    reports.add("Life Atlas/Day report.md");
    themes.sync();
    themes.sync();
    expect([dressed(), other.classes.size]).toEqual([true, 0]);
    expect(shown.root.prepend).toHaveBeenCalledOnce();
    themes.select("plain");
    expect(dressed()).toBe(false);
    themes.select("horizon");
    view.file = { path: "Foods.md" };
    themes.sync();
    expect(dressed()).toBe(false);
    view.file = { path: "Life Atlas/Day report.md" };
    themes.sync();
    expect(dressed()).toBe(true);
    reports.clear();
    themes.sync();
    expect(dressed()).toBe(false);
    unload();
  });
});
