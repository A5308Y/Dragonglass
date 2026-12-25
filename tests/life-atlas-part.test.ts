import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plugin } from "obsidian";
import { DEFAULT_SETTINGS, importSeparatePlugin, parseSettings, type DragonglassSide } from "../life-atlas/src/domain/settings";

const running = vi.hoisted(() => ({ fail: false }));
vi.mock("../life-atlas/src/life-atlas", () => ({
  COMMAND_PREFIX: "atlas-",
  LifeAtlas: class {
    constructor() {
      if (running.fail) throw new Error("No Elm today.");
    }
  },
}));
vi.mock("../life-atlas/src/ui/timelineView", () => ({ TIMELINE_VIEW: "atlas-timeline", TimelineView: class {} }));
vi.mock("../life-atlas/src/ui/caloriesView", () => ({ CALORIES_VIEW: "atlas-calories", CaloriesView: class {} }));
const { LifeAtlasPart } = await import("../src/life-atlas-part");

const HERE = ".obsidian/plugins/dragonglass-gtd/life-atlas.json";
const OLD = ".obsidian/plugins/life-atlas/data.json";
const dragonglass: DragonglassSide = { calendarEndpointUrl: "", calendarIds: ["primary"], dailyNoteFolder: "", dailyNoteFormat: "" };

function setup(files: Record<string, string>, { installed = true, on = true, canDisable = true } = {}) {
  const events: string[] = [];
  const enabledPlugins = new Set(on ? ["life-atlas"] : []);
  const hotkeys: Record<string, unknown> = { "life-atlas:add-tag": ["T"], "other:add-tag": ["X"] };
  const plugins = {
    manifests: installed ? { "life-atlas": {} } : {},
    plugins: {},
    enabledPlugins,
    disablePluginAndSave: async (id: string) => {
      events.push(`off ${id}`);
      if (canDisable) enabledPlugins.delete(id);
    },
  };
  const app = {
    plugins,
    hotkeyManager: { customKeys: hotkeys, setHotkeys: (id: string, keys: unknown) => { hotkeys[id] = keys; }, save: vi.fn() },
    workspace: { onLayoutReady: (callback: () => void) => callback(), getLeavesOfType: () => [] },
    vault: {
      configDir: ".obsidian",
      adapter: {
        exists: async (path: string) => path in files,
        read: async (path: string) => files[path],
        write: async (path: string, text: string) => { files[path] = text; },
      },
    },
  };
  const plugin = {
    app,
    manifest: { id: "dragonglass-gtd", dir: ".obsidian/plugins/dragonglass-gtd" },
    addChild: (child: unknown) => { events.push("start"); return child; },
    removeChild: () => { events.push("stop"); },
    registerView: (type: string) => { events.push(`view ${type}`); },
    registerInterval: vi.fn(),
    registerObsidianProtocolHandler: vi.fn(),
  };
  const saved: DragonglassSide[] = [];
  const part = new LifeAtlasPart(plugin as unknown as Plugin, {
    checkIn: () => undefined,
    themed: () => undefined,
    changed: () => undefined,
    shared: () => { throw new Error("not asked here"); },
    dragonglassSide: () => dragonglass,
    saveDragonglassSide: async (side) => { saved.push(side); },
  });
  return { part, files, events, enabledPlugins, hotkeys, saved };
}

beforeEach(() => {
  running.fail = false;
  vi.stubGlobal("window", globalThis);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Life Atlas inside Dragonglass", () => {
  it("switches the separate plugin off before it starts, and leaves that plugin's settings alone", async () => {
    const old = JSON.stringify({ tagsFile: "Health/tags.json", lastSyncDay: "2026-12-24" });
    const { part, files, events, hotkeys } = setup({ [OLD]: old });
    await part.start();
    expect(events).toEqual(["off life-atlas", "view atlas-timeline", "view atlas-calories", "start"]);
    expect(part.separatePlugin()).toBe("off");
    expect(JSON.parse(files[HERE]!)).toMatchObject({ enabled: true, tagsFile: "Health/tags.json", lastSyncDay: "2026-12-24" });
    expect(files[OLD]).toBe(old);
    expect(hotkeys["dragonglass-gtd:atlas-add-tag"]).toEqual(["T"]);
  });

  it("switches the separate plugin off again when somebody switches it on, until Life Atlas is off here", async () => {
    vi.useFakeTimers();
    const { part, enabledPlugins } = setup({ [HERE]: '{"enabled": true}' }, { on: false });
    await part.start();
    enabledPlugins.add("life-atlas");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(part.separatePlugin()).toBe("off");
    await part.setEnabled(false);
    enabledPlugins.add("life-atlas");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(part.separatePlugin()).toBe("on");
  });

  it("doesn't start beside a separate plugin that stays on", async () => {
    const { part, events } = setup({ [OLD]: "{}" }, { canDisable: false });
    await part.start();
    expect(events).toEqual(["off life-atlas"]);
    expect(part.atlas).toBeNull();
    expect(part.problem).toContain("still on");
  });

  it("takes the old settings over once, not again", async () => {
    const { part, files } = setup({ [OLD]: '{"minNights": 3}', [HERE]: '{"enabled": true, "minNights": 5}' });
    await part.start();
    expect(part.settings.minNights).toBe(5);
    expect(JSON.parse(files[HERE]!).minNights).toBe(5);
  });

  it("switched off, it stays off and lets the separate plugin be", async () => {
    const { part, events } = setup({ [HERE]: '{"enabled": false}' });
    await part.start();
    expect(events).toEqual([]);
    expect(part.separatePlugin()).toBe("on");
  });

  it("is off in a vault that never had it, without writing anything", async () => {
    const { part, files, events } = setup({}, { installed: false, on: false });
    await part.start();
    expect(events).toEqual([]);
    expect(files).toEqual({});
  });

  it("switches off and on again without adding its views twice", async () => {
    const { part, events, files } = setup({ [HERE]: '{"enabled": true}' }, { on: false });
    await part.start();
    expect(part.views()).toHaveLength(4);
    await part.setEnabled(false);
    expect(part.views()).toEqual([]);
    expect(part.isReport("Life Atlas/Day report.md")).toBe(false);
    expect(part.atlas).toBeNull();
    expect(JSON.parse(files[HERE]!).enabled).toBe(false);
    await part.setEnabled(true);
    expect(events).toEqual(["view atlas-timeline", "view atlas-calories", "start", "stop", "start"]);
  });

  it("says what went wrong instead of throwing", async () => {
    running.fail = true;
    const { part } = setup({ [HERE]: '{"enabled": true}' }, { on: false });
    await part.start();
    expect(part.atlas).toBeNull();
    expect(part.problem).toBe("No Elm today.");
  });

  it("never writes over a settings file it couldn't read", async () => {
    const { part, files } = setup({ [HERE]: '{"enabled": tr' });
    await part.start();
    await part.setEnabled(true);
    expect(part.problem).toContain("could not be read");
    expect(files[HERE]).toBe('{"enabled": tr');
    await expect(part.save()).rejects.toThrow();
  });
});

describe("the settings both plugins had", () => {
  it("keeps one calendar bridge and one place for daily notes", () => {
    const { settings, shared } = importSeparatePlugin(
      { calendarEnabled: true, calendarEndpointUrl: "https://old/exec", calendarIds: ["primary"], calendarSecretName: "mine", dailyNoteFolder: "Daily" },
      { ...dragonglass, dailyNoteFolder: "Elsewhere" },
    );
    expect(shared).toEqual({ calendarEndpointUrl: "https://old/exec", calendarIds: ["primary"], dailyNoteFolder: "Daily", dailyNoteFormat: "" });
    expect(settings).toMatchObject({ calendarEnabled: true, calendarIds: [], calendarSecretName: "mine" });
    expect(settings).not.toHaveProperty("calendarEndpointUrl");
  });

  it("keeps Dragonglass's bridge, and the timeline's calendars where they differ", () => {
    const { settings, shared } = importSeparatePlugin(
      { calendarEndpointUrl: "https://old/exec", calendarIds: ["primary", "work"] },
      { ...dragonglass, calendarEndpointUrl: "https://dragonglass/exec" },
    );
    expect(shared.calendarEndpointUrl).toBe("https://dragonglass/exec");
    expect(settings.calendarIds).toEqual(["primary", "work"]);
  });

  it("reads anything as settings, falling back to the defaults", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ unknown: 1, reportFile: "Life Atlas/Tag report.md" })).toEqual(DEFAULT_SETTINGS);
  });
});
