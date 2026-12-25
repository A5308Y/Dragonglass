import { ItemView, Platform, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { Elm, type ElmApp, type TimelineOut, type TimelinePorts } from "../elm/compiled.js";
import type { LifeAtlas } from "../life-atlas";
import { localDay } from "../vault";
import { zoneEras } from "../zone";

export const TIMELINE_VIEW = "atlas-timeline";

/** An element's width inside its padding, in whole pixels. */
function contentWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  return Math.floor(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
}

/** Hosts the Elm timeline (elm/src/TimelineView.elm) and feeds it a day's data. */
export class TimelineView extends ItemView {
  private day = localDay();
  private elm: ElmApp<TimelinePorts> | null = null;
  private loadToken = 0;
  private syncAction: HTMLElement | null = null;
  private hidden: string[] = [];
  private freshText = "";

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: LifeAtlas,
  ) {
    super(leaf);
  }

  override getViewType(): string {
    return TIMELINE_VIEW;
  }

  override getDisplayText(): string {
    return "Personal timeline";
  }

  override getIcon(): string {
    return "activity";
  }

  // Folded tracks are view state, so the phone and the desktop (separate
  // workspace files) each keep their own.
  override getState(): Record<string, unknown> {
    return { day: this.day, hidden: this.hidden };
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const { day, hidden } = (state ?? {}) as { day?: unknown; hidden?: unknown };
    if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) this.day = day;
    if (Array.isArray(hidden)) {
      this.hidden = hidden.filter((h): h is string => typeof h === "string");
      this.elm?.ports.timelineIn.send({ hidden: this.hidden });
    }
    await super.setState(state, result);
    await this.refresh();
  }

  override async onOpen(): Promise<void> {
    const node = this.contentEl.createDiv();
    const elm = Elm.TimelineView.init({
      node,
      flags: { width: contentWidth(this.contentEl), touch: Platform.isMobile },
    });
    this.elm = elm;

    const fromElm = (msg: TimelineOut) => this.handle(msg);
    elm.ports.timelineOut.subscribe(fromElm);
    this.register(() => elm.ports.timelineOut.unsubscribe(fromElm));
    elm.ports.timelineIn.send({ hidden: this.hidden });

    // Elm replaces the node with its root (.atlas-timeline). The chart gets the inner width of
    // the part that scrolls (.atlas-body), so it doesn't run past the padding (on a phone, off
    // the screen) or under a scrollbar. Elm keeps that element, whatever it shows in it.
    const body = this.contentEl.querySelector<HTMLElement>(".atlas-body") ?? this.contentEl;
    const observer = new ResizeObserver(() => elm.ports.timelineIn.send({ width: contentWidth(body) }));
    observer.observe(body);
    this.register(() => observer.disconnect());

    this.plugin.dragonglass.themed(this);
    // Used now and then, so they sit in the view's header (on a phone, its menu)
    // instead of taking room above the chart.
    this.addAction("smile", "Check in", () => this.plugin.dragonglass.checkIn());
    this.addAction("moon", "Create the sleep report", () => void this.plugin.openTagReport(true));
    this.addAction("list-checks", "Create the day report", () => void this.plugin.openDayReport(true));
    this.syncAction = this.addAction("refresh-cw", "Sync Oura data", () => {
      if (!this.plugin.isSyncing()) void this.plugin.sync();
    });

    this.registerEvent(this.plugin.tags.on("changed", () => void this.refresh()));
    this.showSyncing(this.plugin.isSyncing());
    this.showFreshness();
    // The line says "yesterday" and "last night", which change with the clock.
    this.registerInterval(window.setInterval(() => this.showFreshness(), 60_000));
    await this.refresh();
  }

  async showDay(day: string): Promise<void> {
    this.day = day;
    this.app.workspace.requestSaveLayout();
    await this.refresh();
  }

  showSyncing(syncing: boolean): void {
    const action = this.syncAction;
    if (!action) return;
    action.toggleClass("atlas-syncing", syncing);
    action.setAttribute("aria-label", syncing ? "Syncing Oura data…" : "Sync Oura data");
  }

  /** The quiet line under the numbers: when the data came in, and whether last night is in it. */
  showFreshness(): void {
    const line = this.plugin.freshnessLine();
    const text = line?.text ?? "";
    if (text === this.freshText) return;
    this.freshText = text;
    this.elm?.ports.timelineIn.send({ fresh: line });
  }

  /**
   * Send the day's month files, tags and time zone; the latest call wins. The
   * Elm side reaches about a day either side of the day's window for panning.
   */
  async refresh(): Promise<void> {
    const elm = this.elm;
    if (!elm) return;
    const token = ++this.loadToken;
    const day = this.day;
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    // Heart rate is filed by UTC date and sleeps by wake-up day, so read around the window.
    const from = new Date(y, m - 1, d - 2);
    const to = new Date(y, m - 1, d + 2);
    const months = await this.plugin.data.texts([localDay(from), day, localDay(to)].map((x) => x.slice(0, 7)));
    if (token !== this.loadToken) return;
    const first = localDay(from);
    const last = localDay(new Date(y, m - 1, d + 1));
    await this.plugin.refreshScreen();
    const location = await this.plugin.location.input(from.getTime(), to.getTime());
    const screen = await this.plugin.screen.input(from.getTime(), to.getTime());
    const food = await this.plugin.foodInput();
    const checkIns = await this.plugin.checkIns.input(from.getTime(), to.getTime());
    const calendar = this.plugin.calendar.enabled() ? await this.plugin.calendar.texts(from.getTime(), to.getTime()) : null;
    if (token !== this.loadToken) return;
    elm.ports.timelineIn.send({
      data: {
        day,
        today: localDay(),
        zone: zoneEras(from.getTime(), to.getTime()),
        months,
        tags: this.plugin.tags.all().filter((t) => t.day >= first && t.day <= last),
        location,
        locationPath: this.plugin.settings.locationLog,
        screen,
        food,
        checkIns,
        calendar,
      },
    });
  }

  private handle(msg: TimelineOut): void {
    const tags = this.plugin.tags;
    if ("navigate" in msg) void this.showDay(msg.navigate);
    else if ("pan" in msg) void this.showDay(msg.pan);
    else if ("today" in msg) void this.showDay(localDay());
    else if ("hidden" in msg) {
      this.hidden = msg.hidden;
      this.app.workspace.requestSaveLayout();
    }
    else if ("add" in msg) this.plugin.openTagDialog({ day: msg.add });
    else if ("tag" in msg) this.plugin.openTagDialog(msg.tag);
    else if ("edit" in msg) {
      const tag = tags.all().find((t) => t.id === msg.edit);
      if (tag) this.plugin.openTagDialog({ edit: tag });
    }
  }
}
