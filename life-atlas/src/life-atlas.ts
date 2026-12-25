import { type App, type Command, Component, type ItemView, normalizePath, Notice, type Plugin, TFile } from "obsidian";
import {
  dueOnReturn,
  freshnessLine,
  imported,
  NEVER_IMPORTED,
  nextImport,
  type Freshness,
  type FreshnessLine,
  type Source,
} from "./domain/freshness";
import { PROTOCOL_ACTION } from "./domain/oauth";
import { DEFAULT_SETTINGS, type LifeAtlasSettings, type SharedSettings } from "./domain/settings";
import { OuraApi } from "./oura/api";
import { OuraAuth, OuraAuthError } from "./oura/auth";
import { AuthorizationFlow } from "./oura/authFlow";
import { CalorieCatalog } from "./calorieCatalog";
import { CalorieStore } from "./calorieStore";
import { CheckInLog } from "./checkIns";
import { DailyNotes, daysBetween } from "./dailyNotes";
import { Core } from "./elm/core";
import { LocationLog } from "./location";
import { ScreenLog } from "./screen";
import { WeatherData } from "./weather";
import { CalendarData } from "./calendar";
import { OuraData } from "./ouraData";
import { runSync, type SyncResult } from "./sync";
import { buildDayReport } from "./dayReport";
import { readTagCues } from "./tagCues";
import { createTagReport } from "./tagReport";
import { MoodStore } from "./moodStore";
import { TagStore } from "./tagStore";
import { writeTodayNote } from "./todayNote";
import { CALORIES_VIEW, CaloriesView } from "./ui/caloriesView";
import { TagModal, type TagDialogOptions } from "./ui/tagModal";
import { TIMELINE_VIEW, TimelineView } from "./ui/timelineView";
import type { DayCues, FoodInput } from "./elm/core";
import { localDay, openReport } from "./vault";

/** Where each device keeps when it last imported, in Obsidian's local storage. */
const FRESHNESS_KEY = "life-atlas-freshness";
/** Failed automatic imports in a row before a notice; until then only the timeline says so. */
const FAILURES_BEFORE_NOTICE = 3;
/** Weather only feeds the light estimate, so automatic imports fetch it less often. */
const WEATHER_EVERY = 3 * 3_600_000;

/** The commands' ids start with this, as they share Dragonglass's. */
export const COMMAND_PREFIX = "atlas-";

/** What Dragonglass lends it. */
export interface DragonglassParts {
  shared: () => SharedSettings;
  /** Opens the check-in dialog. */
  checkIn: () => void;
  /** Gives a view the theme, with the icon that switches it. */
  themed: (view: ItemView) => void;
}

/**
 * Life Atlas, the health and daily life part of Dragonglass: Oura, tags, calories, moods, the timeline
 * and the reports. It is a component of its own, so Dragonglass can switch it off (`LifeAtlasPart`) and
 * runs on when it fails. Everything it adds to Obsidian goes when it unloads, except the views and the
 * sign-in link, which Obsidian ties to the plugin: `LifeAtlasPart` registers those once.
 */
export class LifeAtlas extends Component {
  readonly app: App;
  readonly auth: OuraAuth;
  readonly api: OuraApi;
  readonly core: Core;
  readonly tags: TagStore;
  readonly calories: CalorieStore;
  readonly calorieCatalog: CalorieCatalog;
  readonly data: OuraData;
  readonly dailyNotes: DailyNotes;
  readonly location: LocationLog;
  readonly screen: ScreenLog;
  readonly weather: WeatherData;
  readonly calendar: CalendarData;
  readonly moods: MoodStore;
  readonly checkIns: CheckInLog;
  private flow: AuthorizationFlow | null = null;
  private syncing = false;
  private running = true;
  private freshness: Freshness;

  constructor(
    private readonly host: Plugin,
    readonly settings: LifeAtlasSettings,
    readonly saveSettings: () => Promise<void>,
    readonly dragonglass: DragonglassParts,
  ) {
    super();
    this.app = host.app;
    this.freshness = { ...NEVER_IMPORTED, ...(this.app.loadLocalStorage(FRESHNESS_KEY) as Partial<Freshness> | null) };
    this.auth = new OuraAuth(this.app, () => this.settings, () => this.saveSettings());
    this.api = new OuraApi((force) => this.auth.accessToken(force));
    this.core = new Core();
    this.tags = new TagStore(this.app, this.core, () => this.settings.tagsFile);
    this.calories = new CalorieStore(this.app, this.core, () => this.settings.caloriesFile);
    this.calorieCatalog = new CalorieCatalog(this.app, this.core, () => this.settings);
    this.data = new OuraData(this.app, () => this.settings.dataFolder);
    this.weather = new WeatherData(this.app, this.core, () => this.settings);
    this.calendar = new CalendarData(this.app, this.core, () => this.settings, this.dragonglass.shared);
    this.location = new LocationLog(this.app, () => this.settings, this.weather);
    this.screen = new ScreenLog(this.app, this.core, () => this.settings);
    this.moods = new MoodStore(this.app, this.core, () => this.settings.moodsFile);
    this.checkIns = new CheckInLog(this.app, this.dragonglass.shared, this.moods);
    this.dailyNotes = new DailyNotes(
      this.app,
      this.core,
      () => this.settings,
      this.dragonglass.shared,
      this.data,
      this.tags,
      this.location,
      this.screen,
      () => this.foodInput(),
      this.checkIns,
    );
  }

  override onload(): void {
    // Tag edits made on another device are written to the notes by that device.
    this.registerEvent(
      this.tags.on("changed", (days, local) => {
        if (local) void this.updateDailyNotes(days);
      }),
    );
    // Likewise for food. A late snack logged after midnight belongs to the
    // evening before, so that day's note may change too.
    this.registerEvent(
      this.calories.on("changed", (days, local) => {
        this.refreshTimelines();
        if (local) void this.updateDailyNotes([...new Set(days.flatMap((d) => [previousDay(d), d]))]);
      }),
    );

    this.addRibbonIcon("activity", "Open personal timeline", () => void this.openTimeline());
    this.addRibbonIcon("utensils", "Open calorie log", () => void this.openCalories());

    this.addCommand({
      id: "import",
      name: "Import Oura data",
      callback: () => void this.sync(),
    });
    this.addCommand({
      id: "add-tag",
      name: "Add tag",
      callback: () => this.openTagDialog(),
    });
    this.addCommand({
      id: "open-timeline",
      name: "Open personal timeline",
      callback: () => void this.openTimeline(),
    });
    this.addCommand({
      id: "open-calories",
      name: "Open calorie log",
      callback: () => void this.openCalories(),
    });
    this.addCommand({
      id: "import-calories",
      name: "Import calories from the Lamdera export",
      callback: () => this.importCalories(),
    });
    this.addCommand({
      id: "update-daily-notes",
      name: "Update daily notes from Oura data",
      callback: () => void this.updateAllDailyNotes(),
    });
    this.addCommand({
      id: "sleep-report",
      name: "Create sleep report",
      callback: () => void this.openTagReport(),
    });
    this.addCommand({
      id: "day-report",
      name: "Create day report",
      callback: () => void this.openDayReport(),
    });
    this.addCommand({
      id: "copy-day-report-numbers",
      name: "Copy the day report's numbers",
      callback: () => void this.copyDayReportNumbers(),
    });
    this.addCommand({
      id: "connect",
      name: "Connect to Oura",
      callback: () => this.connect(),
    });

    // Files may change on disk through file sync: merge tags, redraw timelines.
    const onFileChange = (file: unknown) => {
      if (!(file instanceof TFile)) return;
      if (this.tags.isTagFile(file)) void this.loadTags();
      else if (this.calories.isLogFile(file)) void this.loadCalories();
      else if (this.calorieCatalog.isCatalogFile(file)) {
        this.refreshCalorieViews("catalog");
        this.refreshTimelines();
      }
      else if (this.data.isDataFile(file)) {
        this.refreshTimelines();
        this.refreshCalorieViews("oura");
      } else if (this.weather.isWeatherFile(file) || this.calendar.isCalendarFile(file)) this.refreshTimelines();
      else if (this.moods.isMoodFile(file)) void this.loadMoods().then(() => this.recentDaysChanged());
      else if (this.location.isLogFile(file) || this.screen.isLogFile(file) || this.checkIns.isLogFile(file)) {
        this.recentDaysChanged();
      }
    };
    this.app.workspace.onLayoutReady(() => {
      // Switched off before Obsidian was ready.
      if (!this.running) return;
      void this.loadTags();
      void this.loadMoods().then(() => this.refreshTimelines());
      void this.loadCalories();
      this.registerEvent(this.app.vault.on("create", onFileChange));
      this.registerEvent(this.app.vault.on("modify", onFileChange));
      this.registerEvent(this.app.vault.on("delete", onFileChange));
      // At startup, on coming back to Obsidian or online, and whenever the next import is due.
      this.autoSyncOnReturn();
      void this.refreshScreen(true);
      this.registerInterval(window.setInterval(() => this.autoSyncIfDue(), 60_000));
      this.registerDomEvent(window, "focus", () => this.autoSyncOnReturn());
      this.registerDomEvent(window, "online", () => this.autoSyncOnReturn());
      // On a phone, the app coming to the front is no focus event.
      this.registerDomEvent(document, "visibilitychange", () => {
        if (document.visibilityState === "visible") this.autoSyncOnReturn();
      });
      // The tag reminder: checked every minute, shown at most once a day.
      this.maybeRemind();
      this.registerInterval(window.setInterval(() => this.maybeRemind(), 60_000));
    });
  }

  private addRibbonIcon(icon: string, title: string, callback: () => void): void {
    const el = this.host.addRibbonIcon(icon, title, callback);
    this.register(() => el.remove());
  }

  private addCommand(command: Command): void {
    const id = COMMAND_PREFIX + command.id;
    this.host.addCommand({ ...command, id });
    this.register(() => this.host.removeCommand(id));
  }

  /** What the sign-in page sends back by `obsidian://`. */
  signInReturned(params: Record<string, string>): void {
    if (this.flow) void this.flow.handle(params);
    else new Notice("No Oura sign-in in progress.");
  }

  private async loadTags(): Promise<void> {
    try {
      await this.tags.load();
    } catch (e) {
      console.error("Life Atlas: could not read tags", e);
      new Notice(`Could not read ${this.settings.tagsFile}: ${(e as Error).message}`, 10_000);
    }
  }

  private async loadMoods(): Promise<void> {
    try {
      await this.moods.load();
    } catch (e) {
      console.error("Life Atlas: could not read the mood check-ins", e);
      new Notice(`Could not read ${this.settings.moodsFile}: ${(e as Error).message}`, 10_000);
    }
  }

  /** New events in a log concern today, or yesterday right after midnight. */
  private recentDaysChanged(): void {
    this.refreshTimelines();
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    void this.updateDailyNotes([localDay(yesterday), localDay(now)]);
  }

  private async loadCalories(): Promise<void> {
    try {
      await this.calories.load();
    } catch (e) {
      console.error("Life Atlas: could not read the calorie log", e);
      new Notice(`Could not read ${this.settings.caloriesFile}: ${(e as Error).message}`, 10_000);
    }
  }

  /** The calorie log and foods note for the timeline, notes and report. */
  foodInput(): Promise<FoodInput | null> {
    return this.calorieCatalog.foodInput(this.calories.current());
  }

  /** Opens the calorie log, or brings an open one to the front. */
  async openCalories(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(CALORIES_VIEW)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: CALORIES_VIEW, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  /** Merges the JSON exported by the Lamdera app into the log; importing it twice changes nothing. */
  private importCalories(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      void (async () => {
        try {
          await this.calories.edit({ import: await file.text() });
          new Notice(`Imported ${file.name} into ${this.settings.caloriesFile}.`);
        } catch (e) {
          console.error("Life Atlas: calorie import failed", e);
          new Notice(`Could not import ${file.name}: ${(e as Error).message}`, 10_000);
        }
      })();
    });
    input.click();
  }

  private refreshCalorieViews(what: "oura" | "catalog"): void {
    for (const leaf of this.app.workspace.getLeavesOfType(CALORIES_VIEW)) {
      if (!(leaf.view instanceof CaloriesView)) continue;
      void (what === "oura" ? leaf.view.refreshOura() : leaf.view.refreshCatalog());
    }
  }

  override onunload(): void {
    this.running = false;
    this.flow?.cancel();
  }

  connect(onDone?: () => void): void {
    this.flow?.cancel();
    try {
      this.flow = new AuthorizationFlow(this.app, this.auth, this.settings.redirectUri, this.settings.scopes, () => {
        this.flow = null;
        onDone?.();
      });
    } catch (e) {
      new Notice((e as Error).message);
      return;
    }
    this.flow.start();
  }

  /** On purpose, so the timeline doesn't ask to connect again. */
  async disconnect(): Promise<void> {
    await this.auth.disconnect();
    this.setFreshness(NEVER_IMPORTED);
  }

  openTagDialog(options: TagDialogOptions = {}): void {
    new TagModal(this.app, this.tags, this.settings.checkInTag, (day) => this.tagCues(day), options).open();
  }

  /** What the calendar, workouts and check-ins up to a day say, for suggesting tags; empty if they can't be read. */
  private async tagCues(day: string): Promise<DayCues[]> {
    try {
      return await readTagCues(this.core, this.data, this.calendar, this.checkIns, day);
    } catch (e) {
      console.error("Life Atlas: could not read the days for tag suggestions", e);
      return [];
    }
  }


  /**
   * Once a day, from the reminder time in the morning on: if yesterday has no
   * tag, a notice in Obsidian and a system notification, both opening the tag
   * dialog for yesterday.
   */
  private maybeRemind(): void {
    const s = this.settings;
    const now = new Date();
    const today = localDay(now);
    if (!s.tagReminder || s.lastReminderDay === today) return;
    const [hours, minutes] = s.yesterdayReminderTime.split(":").map(Number) as [number, number];
    if (now.getHours() * 60 + now.getMinutes() < hours * 60 + minutes) return;
    const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    if (this.tags.all().some((t) => t.day === yesterday)) return;

    s.lastReminderDay = today;
    void this.saveSettings();
    void this.remind(now, yesterday);
  }

  /** The reminder itself, naming the tags yesterday probably had (see Atlas.TagSuggestions). */
  private async remind(now: Date, yesterday: string): Promise<void> {
    const weekday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toLocaleDateString(undefined, {
      weekday: "long",
    });
    let maybe = "";
    try {
      const suggestions = await this.core.call("suggestTags", {
        day: yesterday,
        tags: this.tags.all(),
        checkInTag: this.settings.checkInTag,
        cues: await this.tagCues(yesterday),
      });
      if (suggestions.length) maybe = ` Maybe: ${suggestions.slice(0, 3).map((x) => x.type).join(", ")}?`;
    } catch (e) {
      console.error("Life Atlas: could not suggest tags", e);
    }
    const message = `Nothing tagged for yesterday (${weekday}) yet.${maybe}`;
    const notice = new Notice(`${message} Click here to add tags.`, 0);
    const open = () => {
      notice.hide();
      this.openTagDialog({ day: yesterday });
    };
    notice.messageEl.addEventListener("click", open);
    try {
      const notification = new Notification("Dragonglass: tag yesterday", { body: message });
      notification.onclick = () => {
        window.focus();
        open();
      };
    } catch {
      // No system notifications here; the notice in Obsidian is enough.
    }
  }

  isReport(path: string): boolean {
    const { reportFile, dayReportFile } = this.settings;
    return [reportFile, dayReportFile || DEFAULT_SETTINGS.dayReportFile].some((file) => normalizePath(file) === path);
  }

  /** Regenerates the sleep report and opens it; `newTab` keeps the current view open. */
  async openTagReport(newTab = false): Promise<void> {
    try {
      // No forced pmset read here (over 3 s): the report compares finished nights,
      // and startup, syncs and the timeline keep the screen log current.
      await createTagReport(
        this.app,
        this.core,
        this.settings,
        this.data,
        this.tags,
        this.location,
        this.screen,
        await this.foodInput(),
        newTab,
      );
    } catch (e) {
      console.error("Life Atlas: sleep report failed", e);
      new Notice(`Could not create the sleep report: ${(e as Error).message}`, 10_000);
    }
  }

  /** Regenerates the day report from Dragonglass's data and opens it. */
  async openDayReport(newTab = false): Promise<void> {
    await this.withDayReport(({ note }) => openReport(this.app, this.settings.dayReportFile || DEFAULT_SETTINGS.dayReportFile, note, newTab));
  }

  /** The report without titles, contexts or single days, for handing it to someone else. */
  async copyDayReportNumbers(): Promise<void> {
    await this.withDayReport(async ({ summary }) => {
      await navigator.clipboard.writeText(summary);
      new Notice("Copied the day report's numbers: totals and averages, with no titles, contexts, notes or single days.", 8_000);
    });
  }

  private async withDayReport(use: (report: { note: string; summary: string }) => Promise<void>): Promise<void> {
    try {
      await use(await buildDayReport(this.app, this.core, this.dragonglass.shared(), this.settings.minNights, this.data, this.moods.all()));
    } catch (e) {
      console.error("Life Atlas: day report failed", e);
      new Notice(`Could not create the day report: ${(e as Error).message}`, 10_000);
    }
  }

  /** Copies new display events from macOS's power log; at most hourly unless forced. */
  async refreshScreen(force = false): Promise<void> {
    try {
      await this.screen.refresh(force);
    } catch (e) {
      console.error("Life Atlas: could not read the Mac's power log", e);
    }
  }

  isSyncing(): boolean {
    return this.syncing;
  }

  private autoSyncIfDue(): void {
    if (Date.now() >= nextImport(this.freshness, new Date())) this.autoSync();
  }

  private autoSyncOnReturn(): void {
    if (dueOnReturn(this.freshness, new Date())) this.autoSync();
  }

  private autoSync(): void {
    if (!this.settings.autoSync || !this.auth.isConnected() || this.syncing) return;
    void this.sync({ automatic: true });
  }

  /** How fresh the data is, for the timeline and the settings; null when nothing was imported on this device. */
  freshnessLine(): FreshnessLine | null {
    const { autoSync, calendarEnabled } = this.settings;
    return freshnessLine(
      this.freshness,
      { connected: this.auth.isConnected(), automatic: autoSync, calendar: calendarEnabled },
      new Date(),
    );
  }

  /**
   * Oura first, then weather and calendar, which only add to it: each can fail without the others.
   * An automatic import is quiet, unless it keeps failing or the person has to sign in again.
   */
  async sync({ automatic = false }: { automatic?: boolean } = {}): Promise<void> {
    if (this.syncing) {
      if (!automatic) new Notice("Oura import is already running.");
      return;
    }
    if (!this.auth.isConnected()) {
      if (!automatic) new Notice("Not connected to Oura yet. Connect in the Dragonglass settings.");
      return;
    }
    this.setSyncing(true);
    const progress = automatic ? null : new Notice("Importing Oura data…", 0);
    const today = localDay();
    const ok: Source[] = [];
    const failed: Source[] = [];
    const problems: string[] = [];
    let result: SyncResult | null = null;
    let signInAgain = false;
    let why = "";
    try {
      try {
        result = await this.importOura(today, automatic);
        problems.push(...result.failed.map((f) => `${f.collection} failed: ${f.message}`));
        why ||= result.failed[0]?.message ?? "";
        (result.failed.length ? failed : ok).push("oura");
      } catch (e) {
        console.error("Oura import failed", e);
        why ||= (e as Error).message;
        problems.push(`Oura import failed: ${(e as Error).message}`);
        failed.push("oura");
        signInAgain = e instanceof OuraAuthError;
      }
      await this.refreshScreen(!automatic);
      const window = result?.window ?? { start: previousDay(today), end: today };
      if (!automatic || this.freshness.failed.includes("weather") || Date.now() - (this.freshness.at.weather ?? 0) >= WEATHER_EVERY) {
        try {
          await this.weather.sync(today, window);
          ok.push("weather");
        } catch (e) {
          console.error("Life Atlas: weather fetch failed", e);
          why ||= (e as Error).message;
          problems.push(`Weather failed: ${(e as Error).message}`);
          failed.push("weather");
        }
      }
      try {
        const calendar = await this.calendar.sync(today, window);
        const calendarProblems = calendar?.problems ?? [];
        problems.push(...calendarProblems.map((p) => `Calendar ${p}`));
        why ||= calendarProblems[0] ?? "";
        if (calendarProblems.length) failed.push("calendar");
        else if (calendar) ok.push("calendar");
      } catch (e) {
        console.error("Life Atlas: calendar fetch failed", e);
        why ||= (e as Error).message;
        problems.push(`Calendar failed: ${(e as Error).message}`);
        failed.push("calendar");
      }
      const notes = result ? await this.updateDays(daysBetween(result.days.start, result.days.end)) : 0;
      this.setFreshness(imported(this.freshness, { ok, failed, night: result?.nightIn ? today : null, why }, Date.now()));

      const tell = !automatic || (failed.length > 0 && (signInAgain || this.freshness.failures === FAILURES_BEFORE_NOTICE));
      if (tell) new Notice([...this.importedText(result, notes), ...problems].join("\n"), problems.length ? 15_000 : 6_000);
    } catch (e) {
      // Reading or writing the vault, not a source: the daily notes, say.
      console.error("Life Atlas: import failed", e);
      this.setFreshness(imported(this.freshness, { ok, failed: ["oura"], night: null, why: (e as Error).message }, Date.now()));
      if (!automatic || this.freshness.failures === FAILURES_BEFORE_NOTICE) {
        new Notice(`Import failed: ${(e as Error).message}`, 10_000);
      }
    } finally {
      progress?.hide();
      this.setSyncing(false);
    }
  }

  /** The first import of a day looks back over the last week; the automatic ones after it only fetch what is new. */
  private async importOura(today: string, automatic: boolean): Promise<SyncResult> {
    const { settings } = this;
    const saved = JSON.stringify([settings.lastSyncDay, settings.backfilled]);
    const firstMonth = this.data.months()[0];
    const light = automatic && settings.lastSyncDay === today;
    const result = await runSync(this.app, this.core, this.api, settings, today, firstMonth ? `${firstMonth}-01` : null, light);
    if (JSON.stringify([settings.lastSyncDay, settings.backfilled]) !== saved) await this.saveSettings();
    return result;
  }

  private importedText(result: SyncResult | null, notes: number): string[] {
    if (!result) return [];
    const counts = Object.entries(result.counts).map(([name, n]) => `${name}: ${n}`);
    return [
      `Oura ${result.window.start} → ${result.window.end}`,
      counts.join(", "),
      `${result.filesWritten} file(s) updated.`,
      ...(this.dailyNotes.enabled() ? [`${notes} daily note(s) updated.`] : []),
      ...(result.notShared.length
        ? [`Not shared by Oura: ${result.notShared.join(", ")}. Connect again in the settings to allow it.`]
        : []),
    ];
  }

  private setFreshness(freshness: Freshness): void {
    this.freshness = freshness;
    this.app.saveLocalStorage(FRESHNESS_KEY, freshness);
  }

  private setSyncing(syncing: boolean): void {
    this.syncing = syncing;
    for (const leaf of this.app.workspace.getLeavesOfType(TIMELINE_VIEW)) {
      if (!(leaf.view instanceof TimelineView)) continue;
      leaf.view.showSyncing(syncing);
      leaf.view.showFreshness();
    }
  }

  /** Opens the timeline, at the active daily note's day if there is one. */
  async openTimeline(): Promise<void> {
    const active = this.app.workspace.getActiveFile();
    const day = (active && this.dailyNotes.dayOfNote(active)) ?? localDay();
    const existing = this.app.workspace.getLeavesOfType(TIMELINE_VIEW)[0];
    if (existing?.view instanceof TimelineView) {
      await existing.view.showDay(day);
      await this.app.workspace.revealLeaf(existing);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: TIMELINE_VIEW, active: true, state: { day } });
    await this.app.workspace.revealLeaf(leaf);
  }

  private refreshTimelines(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(TIMELINE_VIEW)) {
      if (leaf.view instanceof TimelineView) void leaf.view.refresh();
    }
  }

  /** Writes the days' values into their daily notes, and today's into the note that is always there. */
  private async updateDays(days: string[]): Promise<number> {
    const today = localDay();
    if (days.includes(today)) {
      const values = await this.dailyNotes.values(today);
      if (values) await writeTodayNote(this.app, today, values);
    }
    return this.dailyNotes.update(days);
  }

  private async updateDailyNotes(days: string[]): Promise<void> {
    try {
      await this.updateDays(days);
    } catch (e) {
      console.error("Life Atlas: could not update daily notes", e);
      new Notice(`Could not update daily notes: ${(e as Error).message}`, 10_000);
    }
  }

  /** Backfill: every day from the first month with data, or the first tag, to today. */
  private async updateAllDailyNotes(): Promise<void> {
    if (!this.dailyNotes.enabled()) {
      new Notice("Daily note properties are turned off in the settings.");
      return;
    }
    const firstMonth = this.data.months()[0];
    const start = [firstMonth ? `${firstMonth}-01` : undefined, ...this.tags.all().map((t) => t.day)]
      .filter((d): d is string => d !== undefined)
      .sort()[0];
    if (start === undefined) {
      new Notice("No Oura data or tags yet.");
      return;
    }
    try {
      const n = await this.dailyNotes.update(daysBetween(start, localDay()));
      new Notice(`${n} daily note(s) updated.`);
    } catch (e) {
      console.error("Life Atlas: could not update daily notes", e);
      new Notice(`Could not update daily notes: ${(e as Error).message}`, 10_000);
    }
  }
}

function previousDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return localDay(new Date(y, m - 1, d - 1));
}
