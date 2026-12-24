import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragonglassThemes } from "../src/ui/themes";
import { HorizonAudio } from "../src/ui/horizon-audio";

vi.mock("obsidian", async original => ({ ...await original<object>(), setIcon: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("__DRAGONGLASS_HORIZON__", "test.webp");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(storage = new Map<string, unknown>()) {
  const cleanups: (() => void)[] = [];
  const plugin = {
    manifest: { id: "dragonglass-gtd" },
    app: {
      loadLocalStorage: (key: string) => storage.get(key) ?? null,
      saveLocalStorage: (key: string, value: string) => storage.set(key, value),
      vault: { configDir: ".obsidian", adapter: { exists: async () => false } },
      workspace: { activeLeaf: { view: { getViewType: () => "today" } }, on: vi.fn() },
    },
    registerEvent: vi.fn(), registerDomEvent: vi.fn(),
    register: (cleanup: () => void) => cleanups.push(cleanup),
  };
  const sitting = { subscribe: () => () => undefined, getStore: () => ({ active: null }) };
  const themes = new DragonglassThemes(plugin as never, { today: "today" } as never, vi.fn(), vi.fn(), sitting as never);
  return { themes, unload: () => cleanups.forEach(fn => fn()) };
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
  it("defaults to Plain, respects the demo setting and remembers an explicit switch back after reload", () => {
    const storage = new Map<string, unknown>();
    const initial = setup(storage);
    expect(initial.themes.current).toBe("plain");
    initial.unload();
    storage.set("dragonglass-horizon-demo", true);
    const demo = setup(storage);
    expect(demo.themes.current).toBe("horizon");
    demo.themes.toggle();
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
    expect(today.switcher.setAttribute).toHaveBeenLastCalledWith("aria-label", "Switch to Plain theme");
    themes.toggle();
    expect(audio).toHaveBeenLastCalledWith(false);
    for (const view of [today, board, modal]) expect(view.classes.size).toBe(0);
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
});
