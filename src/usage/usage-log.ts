import { normalizePath, Platform, type App, type Plugin } from "obsidian";
import { ensureFolder, parentPath } from "obsidian-elm-kit";
import {
  VisitClock,
  parseUsageLines,
  usageFile,
  usageFileMonth,
  usageLine,
  usageView,
  type GtdChange,
  type UsageEntry,
  type UsageLogSettings,
} from "../domain/usage-log";
import { localDateTime } from "../utils/date";

/** Names this device's files; in local storage, so a synced settings file doesn't share it. */
const DEVICE_KEY = "dragonglass-usage-device";
/** Entries are gathered this long, so a click costs no write of its own. */
const WRITE_DELAY = 3_000;

/** Writes the usage log (rules in `src/domain/usage-log.ts`): one file per device and month. */
export class UsageLog {
  private readonly clock = new VisitClock();
  private waiting: UsageEntry[] = [];
  private timer: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  private failed = false;

  constructor(private readonly app: App, private readonly getSettings: () => UsageLogSettings) {}

  get enabled(): boolean { return this.getSettings().enabled; }

  /** Follows the open view until the plugin unloads. */
  start(plugin: Plugin): void {
    this.follow(plugin, activeWindow.document);
    plugin.registerEvent(this.app.workspace.on("window-open", (opened) => this.follow(plugin, opened.doc)));
    plugin.registerEvent(this.app.workspace.on("active-leaf-change", () => this.showActive()));
    plugin.registerDomEvent(document, "visibilitychange", () => {
      this.showActive();
      // A phone may end the app while it is hidden, without another word.
      if (document.hidden) void this.flush();
    });
    plugin.register(() => {
      this.add(this.clock.show(null, Date.now()));
      void this.flush();
    });
    this.showActive();
  }

  /** Notes a change the repository made, with the view it was made from. */
  record({ automatic, ...change }: GtdChange): void {
    const now = Date.now();
    this.add({ at: localDateTime(new Date(now)), kind: "change", ...change, view: automatic ? null : this.clock.view(now) });
  }

  /** What every device noted from the month of `day` on, this one's latest visit included. */
  async read(day: string): Promise<UsageEntry[]> {
    // Ends the visit to the view left for the reader's, should its own event come later.
    this.showActive();
    await this.flush();
    const { adapter } = this.app.vault;
    const directory = normalizePath(this.getSettings().directory);
    if (!await adapter.exists(directory)) return [];
    const { files } = await adapter.list(directory);
    const wanted = files.filter((path) => (usageFileMonth(path.slice(path.lastIndexOf("/") + 1)) ?? "") >= day.slice(0, 7));
    return (await Promise.all(wanted.map(async (path) => parseUsageLines(await adapter.read(path))))).flat();
  }

  private follow(plugin: Plugin, target: Document): void {
    const touched = () => this.add(this.clock.touch(Date.now()));
    for (const event of ["pointerdown", "keydown", "wheel", "touchmove"] as const) {
      plugin.registerDomEvent(target, event, touched, { capture: true, passive: true });
    }
  }

  /**
   * Takes note of the view in front. Obsidian says so itself when another tab becomes the active one, but not when a
   * tab that was open already is only revealed, so whoever reveals one calls this.
   */
  showActive(): void {
    const type = document.hidden ? undefined : this.app.workspace.getMostRecentLeaf()?.view.getViewType();
    this.add(this.clock.show(usageView(type), Date.now()));
  }

  private add(entry: UsageEntry | null): void {
    if (!entry || !this.getSettings().enabled) return;
    this.waiting.push(entry);
    this.timer ??= window.setTimeout(() => void this.flush(), WRITE_DELAY);
  }

  private flush(): Promise<void> {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.writing = this.writing.then(() => this.write());
    return this.writing;
  }

  private async write(): Promise<void> {
    const entries = this.waiting;
    if (!entries.length) return;
    this.waiting = [];
    const files = new Map<string, string>();
    for (const entry of entries) {
      const path = normalizePath(usageFile(this.getSettings().directory, this.device(), entry.at));
      files.set(path, (files.get(path) ?? "") + usageLine(entry));
    }
    try {
      for (const [path, lines] of files) {
        await ensureFolder(this.app, parentPath(path));
        if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.append(path, lines);
        else await this.app.vault.adapter.write(path, lines);
      }
      this.failed = false;
    } catch (error) {
      // The log is never worth interrupting anyone for; said once in the console.
      if (!this.failed) console.error("[Dragonglass] The usage log could not be written.", error);
      this.failed = true;
    }
  }

  private device(): string {
    const stored = this.app.loadLocalStorage(DEVICE_KEY) as unknown;
    if (typeof stored === "string" && stored) return stored;
    const kind = Platform.isPhone ? "phone" : Platform.isTablet ? "tablet" : "desktop";
    const device = `${kind}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
    this.app.saveLocalStorage(DEVICE_KEY, device);
    return device;
  }
}
