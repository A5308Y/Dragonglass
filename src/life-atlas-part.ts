import { type App, type Hotkey, ItemView, Notice, type Plugin, type WorkspaceLeaf } from "obsidian";
import { COMMAND_PREFIX, LifeAtlas } from "../life-atlas/src/life-atlas";
import { PROTOCOL_ACTION } from "../life-atlas/src/domain/oauth";
import {
  DEFAULT_SETTINGS,
  importSeparatePlugin,
  parseSettings,
  type DragonglassSide,
  type LifeAtlasSettings,
  type SharedSettings,
} from "../life-atlas/src/domain/settings";
import { CALORIES_VIEW, CaloriesView } from "../life-atlas/src/ui/caloriesView";
import { TIMELINE_VIEW, TimelineView } from "../life-atlas/src/ui/timelineView";

/** How often to look whether the separate plugin was switched on, since Obsidian has no event for it. */
const WATCH_MS = 3_000;

/** The plugin Life Atlas was before it moved into Dragonglass. */
const SEPARATE_PLUGIN = "life-atlas";

export const LIFE_ATLAS_VIEWS = [TIMELINE_VIEW, CALORIES_VIEW];

/** What Dragonglass's settings give Life Atlas, and take from it when it moves in. */
export interface LifeAtlasHost {
  shared: () => SharedSettings;
  /** Opens the check-in dialog, which is Dragonglass's. */
  checkIn: () => void;
  /** Gives one of its views the theme. */
  themed: (view: ItemView) => void;
  /** It was just switched on or off. */
  changed: () => void;
  dragonglassSide: () => DragonglassSide;
  saveDragonglassSide: (side: DragonglassSide) => Promise<void>;
}

/**
 * Switches the Life Atlas part of Dragonglass on and off and keeps its settings, in a file of their
 * own. Whatever goes wrong in here is told in `problem`, and never stops the rest of Dragonglass.
 *
 * It never runs beside the separate Life Atlas plugin: both would import from Oura, spend each other's
 * sign-in and write the same files. The separate one is switched off first, and again when somebody
 * switches it on later: it can't get past registering its views while these are, so it doesn't run in
 * between. It stays installed, with its settings as they were.
 */
export class LifeAtlasPart {
  settings: LifeAtlasSettings = { ...DEFAULT_SETTINGS };
  /** The running part, or null while it is off. */
  atlas: LifeAtlas | null = null;
  /** Why it isn't running although it is switched on, or empty. */
  problem = "";
  private readonly app: App;
  private readable = false;
  private registered = false;
  private switchingOff = false;
  /** It was switched off while Obsidian may have been about to load it, which was already said. */
  private loadingAnyway = false;

  constructor(private readonly plugin: Plugin, private readonly host: LifeAtlasHost) {
    this.app = plugin.app;
  }

  /** Reads the settings, or takes over the separate plugin's the first time, and starts it if it is on. */
  async start(): Promise<void> {
    try {
      const imported = await this.loadSettings();
      if (this.settings.enabled) await this.run(imported);
    } catch (error) {
      this.failed(error);
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    try {
      // After a failed read, so that switching it on again doesn't write over the file it couldn't read.
      if (!this.readable) await this.loadSettings();
      this.settings.enabled = enabled;
      await this.save();
      if (enabled) await this.run(false);
      else this.stop();
    } catch (error) {
      this.failed(error);
    }
  }

  readonly save = async (): Promise<void> => {
    if (!this.readable) throw new Error(`${this.path()} could not be read, so it isn't changed.`);
    await this.app.vault.adapter.write(this.path(), JSON.stringify(this.settings, null, 2));
  };

  /** Whether the separate plugin is installed, and whether it is switched on. */
  separatePlugin(): "none" | "off" | "on" {
    const plugins = pluginRegistry(this.app);
    if (!plugins?.manifests?.[SEPARATE_PLUGIN]) return "none";
    return plugins.enabledPlugins?.has(SEPARATE_PLUGIN) || plugins.plugins?.[SEPARATE_PLUGIN] ? "on" : "off";
  }

  private async run(imported: boolean): Promise<void> {
    if (this.atlas) return;
    this.problem = "";
    const switchedOff = this.separatePlugin() === "on";
    if (switchedOff) {
      await pluginRegistry(this.app)?.disablePluginAndSave?.(SEPARATE_PLUGIN);
      if (this.separatePlugin() === "on") {
        throw new Error("The separate Life Atlas plugin is still on. Switch it off under Community plugins, then switch Life Atlas on again here.");
      }
    }
    this.loadingAnyway = switchedOff;
    this.registerOnce();
    const atlas = new LifeAtlas(this.plugin, this.settings, this.save, this.host);
    try {
      this.atlas = this.plugin.addChild(atlas);
    } catch (error) {
      this.plugin.removeChild(atlas);
      throw error;
    }
    this.host.changed();
    if (imported) this.app.workspace.onLayoutReady(() => carryHotkeys(this.app, this.plugin.manifest.id));
    if (switchedOff || imported) {
      new Notice(`Life Atlas now runs inside Dragonglass.${imported ? " Its settings came along." : ""}`
        + `${switchedOff ? " The separate Life Atlas plugin was switched off. If Obsidian says once that it failed to load it, that is why." : ""}`, 15_000);
    }
  }

  /** Obsidian may have been about to load the separate plugin when it was switched off, or someone switches it on. */
  private async keepSeparateOff(): Promise<void> {
    if (!this.atlas || this.switchingOff || this.separatePlugin() !== "on") return;
    const known = this.loadingAnyway;
    this.loadingAnyway = false;
    this.switchingOff = true;
    try {
      await pluginRegistry(this.app)?.disablePluginAndSave?.(SEPARATE_PLUGIN);
      if (!known) {
        new Notice("The separate Life Atlas plugin can't run now, because Life Atlas runs inside Dragonglass. "
          + "To go back to the separate one, switch off \"Use Life Atlas\" in the Dragonglass settings first.", 15_000);
      }
    } catch (error) {
      console.error("Life Atlas: could not switch off the separate plugin", error);
    } finally {
      this.switchingOff = false;
    }
  }

  private stop(): void {
    this.problem = "";
    if (!this.atlas) return;
    for (const type of LIFE_ATLAS_VIEWS) for (const leaf of this.app.workspace.getLeavesOfType(type)) leaf.detach();
    this.plugin.removeChild(this.atlas);
    this.atlas = null;
    this.host.changed();
  }

  /** What Horizon's "All views" lists for it. */
  views(): { type: string; name: string; open: () => void }[] {
    const { atlas } = this;
    return atlas ? [
      { type: TIMELINE_VIEW, name: "Personal timeline", open: () => void atlas.openTimeline() },
      { type: CALORIES_VIEW, name: "Calorie log", open: () => void atlas.openCalories() },
      { type: "", name: "Sleep report", open: () => void atlas.openTagReport(true) },
      { type: "", name: "Day report", open: () => void atlas.openDayReport(true) },
    ] : [];
  }

  isReport(path: string): boolean {
    return this.atlas?.isReport(path) ?? false;
  }

  private failed(error: unknown): void {
    console.error("Life Atlas could not start", error);
    this.problem = error instanceof Error ? error.message : String(error);
    new Notice(`Life Atlas isn't running: ${this.problem} The rest of Dragonglass works as usual.`, 15_000);
  }

  /** Obsidian keeps these until the plugin unloads, so switching off and on again must not add them twice. */
  private registerOnce(): void {
    if (this.registered) return;
    this.plugin.registerView(TIMELINE_VIEW, (leaf) => this.atlas ? new TimelineView(leaf, this.atlas) : new SwitchedOffView(leaf, TIMELINE_VIEW));
    this.plugin.registerView(CALORIES_VIEW, (leaf) => this.atlas ? new CaloriesView(leaf, this.atlas) : new SwitchedOffView(leaf, CALORIES_VIEW));
    this.plugin.registerInterval(window.setInterval(() => void this.keepSeparateOff(), WATCH_MS));
    this.plugin.registerObsidianProtocolHandler(PROTOCOL_ACTION, (params) => this.atlas?.signInReturned(params as Record<string, string>));
    this.registered = true;
  }

  /** Whether they were taken over from the separate plugin just now. */
  private async loadSettings(): Promise<boolean> {
    const { adapter, configDir } = this.app.vault;
    if (await adapter.exists(this.path())) {
      this.settings = parseSettings(await readJson(this.app, this.path()));
      this.readable = true;
      return false;
    }
    const old = `${configDir}/plugins/${SEPARATE_PLUGIN}/data.json`;
    if (!await adapter.exists(old)) {
      this.readable = true;
      return false;
    }
    const { settings, shared } = importSeparatePlugin(await readJson(this.app, old), this.host.dragonglassSide());
    await this.host.saveDragonglassSide(shared);
    this.settings = settings;
    this.readable = true;
    await this.save();
    return true;
  }

  private path(): string {
    const { manifest } = this.plugin;
    return `${manifest.dir ?? `${this.app.vault.configDir}/plugins/${manifest.id}`}/life-atlas.json`;
  }
}

/** Stands in for a view that is opened while Life Atlas is off, from another device's tabs for example. */
class SwitchedOffView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly type: string) {
    super(leaf);
  }

  getViewType(): string { return this.type; }
  getDisplayText(): string { return "Life Atlas"; }

  async onOpen(): Promise<void> {
    this.contentEl.createEl("p", { text: "Life Atlas is switched off. You can switch it on in the Dragonglass settings." });
  }
}

async function readJson(app: App, path: string): Promise<unknown> {
  const text = await app.vault.adapter.read(path);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} could not be read. It may still be syncing.`);
  }
}

/** Obsidian's list of plugins. Not public API, so read defensively. */
interface PluginRegistry {
  manifests?: Record<string, unknown>;
  plugins?: Record<string, unknown>;
  enabledPlugins?: Set<string>;
  disablePluginAndSave?: (id: string) => Promise<unknown>;
}

function pluginRegistry(app: App): PluginRegistry | undefined {
  return (app as App & { plugins?: PluginRegistry }).plugins;
}

/** Gives the separate plugin's hotkeys to the same commands here. Not public API either: without it, they are set again by hand. */
function carryHotkeys(app: App, pluginId: string): void {
  const manager = (app as App & {
    hotkeyManager?: { customKeys?: Record<string, Hotkey[]>; setHotkeys?: (id: string, keys: Hotkey[]) => void; save?: () => unknown };
  }).hotkeyManager;
  if (!manager?.customKeys || !manager.setHotkeys || !manager.save) return;
  let carried = false;
  for (const [id, keys] of Object.entries(manager.customKeys)) {
    if (!id.startsWith(`${SEPARATE_PLUGIN}:`)) continue;
    const here = `${pluginId}:${COMMAND_PREFIX}${id.slice(SEPARATE_PLUGIN.length + 1)}`;
    if (manager.customKeys[here]) continue;
    manager.setHotkeys(here, keys);
    carried = true;
  }
  if (carried) void manager.save();
}
