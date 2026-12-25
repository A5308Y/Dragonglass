import { Platform, type WorkspaceLeaf } from "obsidian";
import { ElmItemView, type ElmItemViewOptions, type Surface } from "obsidian-elm-kit";
import { ElmActionBoardHost } from "./adapter/elm-action-board";
import { ElmBrainstormHost } from "./adapter/elm-brainstorm";
import { ElmFeedsHost } from "./adapter/elm-feeds";
import { ElmInboxHost } from "./adapter/elm-inbox";
import { ElmProjectsHost } from "./adapter/elm-projects";
import { ElmProjectReviewHost } from "./adapter/elm-project-review";
import { ElmSomedayReviewHost } from "./adapter/elm-someday-review";
import { ElmSittingHost, type SittingSubject } from "./adapter/elm-sitting";
import { ElmChecklistsHost } from "./adapter/elm-checklists";
import { ElmStatisticsHost } from "./adapter/elm-statistics";
import { ElmChatHost, type ChatStart } from "./adapter/elm-chat";
import type { CalendarReader } from "./calendar/calendar-reader";
import { ElmTodayHost, type TodayHooks } from "./adapter/elm-today";
import { ElmNextMoveHost, type NextMoveHooks } from "./adapter/elm-next-move";
import type { CheckInService } from "./check-ins/check-in-service";
import type { ChecklistService } from "./checklists/checklist-service";
import type { ChatService } from "./chat/chat-service";
import type { ChatGptPlan } from "./ai/chatgpt-plan";
import type { ActionDetail } from "./domain/missing-details";
import type { SittingService } from "./sitting/sitting-service";
import type { MiteSync } from "./sitting/mite-sync";
import type { FeedService } from "./feeds/feed-service";
import { keepFieldInView } from "./ui/field-in-view";
import type { GtdServices } from "./ui/services";
import type { UsageLog } from "./usage/usage-log";

export const BOARD_VIEW_TYPE = "dragonglass-action-board";
export const BRAINSTORM_VIEW_TYPE = "dragonglass-brainstorm";
export const FEEDS_VIEW_TYPE = "dragonglass-feeds";
export const INBOX_VIEW_TYPE = "dragonglass-inbox";
export const PROJECTS_VIEW_TYPE = "dragonglass-projects";
export const REVIEW_VIEW_TYPE = "dragonglass-project-review";
export const SOMEDAY_VIEW_TYPE = "dragonglass-someday-review";
export const SITTING_VIEW_TYPE = "dragonglass-sitting";
export const CHECKLISTS_VIEW_TYPE = "dragonglass-checklists";
export const CHAT_VIEW_TYPE = "dragonglass-chat";
export const NEXT_MOVE_VIEW_TYPE = "dragonglass-next-move";
export const STATISTICS_VIEW_TYPE = "dragonglass-statistics";
export const TODAY_VIEW_TYPE = "dragonglass-today";

/**
 * A Dragonglass tab: one Elm surface (obsidian-elm-kit's `ElmItemView`), rendered into a
 * child of `contentEl`. Elm takes over the node it is given, class and all, so rendering
 * straight into `contentEl` lost its `view-content` class and with it the room the styles
 * leave for Obsidian's title bar, navigation bar and status bar.
 */
abstract class GtdView<S extends Surface> extends ElmItemView<S> {
  private readonly themeSwitcher: HTMLElement;
  private unmountTheme: (() => void) | undefined;

  protected override elmNode(): HTMLElement {
    const node = super.elmNode();
    this.unmountTheme = this.services.themes?.mount(this.contentEl, this.getViewType(), this.themeSwitcher, () => this.refresh());
    return node;
  }

  override async onClose(): Promise<void> {
    this.unmountTheme?.();
    this.unmountTheme = undefined;
    await super.onClose();
  }

  constructor(leaf: WorkspaceLeaf, protected readonly services: GtdServices, options: ElmItemViewOptions = {}) {
    super(leaf, options);
    this.themeSwitcher = this.addAction("palette", "Switch Dragonglass theme", () => this.services.themes?.toggle());
    if (Platform.isMobile) keepFieldInView(this, this.contentEl);
  }
}

export class GtdBrainstormView extends GtdView<ElmBrainstormHost> {
  constructor(leaf: WorkspaceLeaf, services: GtdServices) {
    super(leaf, services, { modEnter: true });
  }

  getViewType(): string { return BRAINSTORM_VIEW_TYPE; }
  getDisplayText(): string { return "Brainstorm"; }
  getIcon(): string { return "lightbulb"; }
  protected mount(node: HTMLElement): ElmBrainstormHost { return new ElmBrainstormHost(node, this.services); }

  /** Starts a session on a Project, to plan it. */
  plan(projectId: string): void {
    if (!this.surface) this.refresh();
    this.surface?.plan(projectId);
  }

  /** Starts a session on an Action that asks to be brainstormed. */
  brainstorm(actionId: string): void {
    if (!this.surface) this.refresh();
    this.surface?.brainstorm(actionId);
  }
}

export class GtdProjectReviewView extends GtdView<ElmProjectReviewHost> {
  getViewType(): string { return REVIEW_VIEW_TYPE; }
  getDisplayText(): string { return "Project Review"; }
  getIcon(): string { return "clipboard-check"; }
  protected mount(node: HTMLElement): ElmProjectReviewHost {
    return new ElmProjectReviewHost(node, this.services, {
      // Same tab: the Someday/Maybe Review is the next step of the same review.
      someday: () => void this.leaf.setViewState({ type: SOMEDAY_VIEW_TYPE, active: true }),
      today: () => void this.leaveForToday(),
    });
  }

  /** Shows all active Projects together, or goes back to the review itself. */
  showOverview(shown: boolean): void { this.surface?.showOverview(shown); }

  /** Back to Today, in this tab unless Today is open in another. */
  private async leaveForToday(): Promise<void> {
    const open = this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE)[0];
    if (!open) return this.leaf.setViewState({ type: TODAY_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(open);
    this.leaf.detach();
  }
}

export class GtdSomedayReviewView extends GtdView<ElmSomedayReviewHost> {
  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly checklists: ChecklistService) { super(leaf, services); }
  getViewType(): string { return SOMEDAY_VIEW_TYPE; }
  getDisplayText(): string { return "Someday/Maybe Review"; }
  getIcon(): string { return "cloud"; }
  protected mount(node: HTMLElement): ElmSomedayReviewHost { return new ElmSomedayReviewHost(node, this.services, this.checklists); }
}

export class GtdSittingView extends GtdView<ElmSittingHost> {
  private pending: SittingSubject | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    services: GtdServices,
    private readonly sitting: SittingService,
    private readonly checklists: ChecklistService,
    private readonly mite: MiteSync,
  ) {
    super(leaf, services, { modEnter: true });
  }
  getViewType(): string { return SITTING_VIEW_TYPE; }
  getDisplayText(): string { return "Sitting"; }
  getIcon(): string { return "timer"; }

  /** Chooses the Project or checklist for the next session; a running session is left alone. */
  select(subject: SittingSubject): void {
    if (this.surface) this.surface.select(subject);
    else this.pending = subject;
  }

  protected mount(node: HTMLElement): ElmSittingHost {
    const host = new ElmSittingHost(node, this.services, this.sitting, this.checklists, this.mite, this.pending);
    this.pending = null;
    return host;
  }
}

export class GtdChecklistsView extends GtdView<ElmChecklistsHost> {
  private pendingRunId: string | null = null;

  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly checklists: ChecklistService) { super(leaf, services); }
  getViewType(): string { return CHECKLISTS_VIEW_TYPE; }
  getDisplayText(): string { return "Checklists"; }
  getIcon(): string { return "clipboard-list"; }

  /** Shows a run, or the list of checklists for `null`. */
  showRun(runId: string | null): void {
    if (this.surface) this.surface.showRun(runId);
    else this.pendingRunId = runId;
  }

  protected mount(node: HTMLElement): ElmChecklistsHost {
    const host = new ElmChecklistsHost(node, this.services, this.checklists, this.pendingRunId);
    this.pendingRunId = null;
    return host;
  }
}

export class GtdChatView extends GtdView<ElmChatHost> {
  private pending: ChatStart | null = null;

  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly chat: ChatService, private readonly plan: ChatGptPlan) {
    super(leaf, services, { modEnter: true });
  }
  getViewType(): string { return CHAT_VIEW_TYPE; }
  getDisplayText(): string { return "Chat"; }
  getIcon(): string { return "messages-square"; }

  /** Shows a conversation, or starts a new one about a Project. */
  start(start: ChatStart): void {
    if (this.surface) this.surface.start(start);
    else this.pending = start;
  }

  protected mount(node: HTMLElement): ElmChatHost {
    const host = new ElmChatHost(node, this.services, this.chat, this.plan, this.pending);
    this.pending = null;
    return host;
  }
}

/** "What to do next?": a check-in, then suggestions for the next move. */
export class GtdNextMoveView extends GtdView<ElmNextMoveHost> {
  constructor(
    leaf: WorkspaceLeaf,
    services: GtdServices,
    private readonly deps: {
      checkIns: CheckInService;
      plan: ChatGptPlan;
      sitting: SittingService;
      checklists: ChecklistService;
      feeds: FeedService;
      calendar: CalendarReader;
      hooks: NextMoveHooks;
    },
  ) {
    super(leaf, services, { modEnter: true });
  }
  getViewType(): string { return NEXT_MOVE_VIEW_TYPE; }
  getDisplayText(): string { return "What to do next?"; }
  getIcon(): string { return "compass"; }
  protected mount(node: HTMLElement): ElmNextMoveHost {
    const { checkIns, plan, sitting, checklists, feeds, calendar, hooks } = this.deps;
    return new ElmNextMoveHost(node, this.services, checkIns, plan, sitting, checklists, feeds, calendar, hooks);
  }

  /** Opened again from a ribbon, command or link: an old quick look is gathered again. */
  freshen(lead = ""): void {
    this.surface?.freshen(lead);
  }
}

export class GtdTodayView extends GtdView<ElmTodayHost> {
  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly hooks: TodayHooks) {
    super(leaf, services);
    // What was put off in the Project Review is in no note, so nothing else tells Today of it.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (active) => { if (active === this.leaf) this.surface?.refresh(); }));
  }
  getViewType(): string { return TODAY_VIEW_TYPE; }
  getDisplayText(): string { return "Today"; }
  getIcon(): string { return "sun"; }
  protected mount(node: HTMLElement): ElmTodayHost { return new ElmTodayHost(node, this.services, this.hooks); }
}

export class GtdStatisticsView extends GtdView<ElmStatisticsHost> {
  constructor(
    leaf: WorkspaceLeaf,
    services: GtdServices,
    private readonly sitting: SittingService,
    private readonly checkIns: CheckInService,
    private readonly usageLog: UsageLog,
  ) {
    super(leaf, services);
    // The usage log grows while other views are open, and tells nobody.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (active) => { if (active === this.leaf) this.refreshUsage(); }));
  }
  /** Also called when an open tab is revealed, which Obsidian doesn't count as a change of leaf. */
  refreshUsage(): void { void this.surface?.refreshUsage(); }
  getViewType(): string { return STATISTICS_VIEW_TYPE; }
  getDisplayText(): string { return "Statistics"; }
  getIcon(): string { return "bar-chart-3"; }
  protected mount(node: HTMLElement): ElmStatisticsHost {
    return new ElmStatisticsHost(node, this.services, this.sitting, this.checkIns, this.usageLog);
  }
}

export class GtdFeedsView extends GtdView<ElmFeedsHost> {
  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly feeds: FeedService) { super(leaf, services); }
  getViewType(): string { return FEEDS_VIEW_TYPE; }
  getDisplayText(): string { return "RSS Feeds"; }
  getIcon(): string { return "rss"; }
  focusList(): void { this.surface?.focusList(); }
  protected mount(node: HTMLElement): ElmFeedsHost { return new ElmFeedsHost(node, this.services, this.feeds); }
}

export class GtdInboxView extends GtdView<ElmInboxHost> {
  private processing = false;
  private processingItemId: string | undefined;

  constructor(leaf: WorkspaceLeaf, services: GtdServices) { super(leaf, services, { modEnter: true }); }
  getViewType(): string { return INBOX_VIEW_TYPE; }
  getDisplayText(): string { return "Inbox"; }
  getIcon(): string { return "inbox"; }

  /** For the keyboard: the list has the focus, so its keys work at once. */
  focusList(): void {
    this.surface?.focusList();
  }

  startProcessing(itemId?: string): void {
    this.processing = true;
    this.processingItemId = itemId;
    this.refresh();
  }

  override refresh(): void {
    if (this.surface) {
      this.surface.refresh(this.processing, this.processingItemId);
    } else {
      super.refresh();
      // A named Item arrives as an event, because the program is only told once at start-up.
      const mounted = this.surface as ElmInboxHost | null;
      if (this.processing && this.processingItemId) mounted?.refresh(true, this.processingItemId);
    }
    this.processing = false;
    this.processingItemId = undefined;
  }

  protected mount(node: HTMLElement): ElmInboxHost { return new ElmInboxHost(node, this.services, this.processing); }
}

export class ActionBoardView extends GtdView<ElmActionBoardHost> {
  private pendingPin: string | null = null;

  constructor(leaf: WorkspaceLeaf, services: GtdServices, private readonly sitting: SittingService) { super(leaf, services); }
  getViewType(): string { return BOARD_VIEW_TYPE; }
  getDisplayText(): string { return "Actions"; }
  getIcon(): string { return "list-checks"; }

  /** Shows an Action above the columns, whatever the view filters or hides. */
  pin(actionId: string): void {
    if (this.surface) this.surface.pin(actionId);
    else this.pendingPin = actionId;
  }

  focusList(): void { this.surface?.focusList(); }

  /** Lists the Next Actions lacking a detail, whatever the view filters or hides. */
  showMissing(detail: ActionDetail): void {
    if (!this.surface) this.refresh();
    this.surface?.showMissing(detail);
  }

  /** Shows only one context's Actions, until "Show all" there. */
  showContext(context: string): void {
    if (!this.surface) this.refresh();
    this.surface?.showContext(context);
  }

  protected mount(node: HTMLElement): ElmActionBoardHost {
    const host = new ElmActionBoardHost(node, this.services, this.sitting, this.pendingPin);
    this.pendingPin = null;
    return host;
  }
}

export class GtdProjectsView extends GtdView<ElmProjectsHost> {
  private projectId: string | null = null;

  constructor(leaf: WorkspaceLeaf, services: GtdServices) { super(leaf, services, { modEnter: true }); }
  getViewType(): string { return PROJECTS_VIEW_TYPE; }
  getDisplayText(): string { return "Projects"; }
  getIcon(): string { return "folder-kanban"; }

  override async setState(state: unknown, result: { history: boolean }): Promise<void> {
    if (state && typeof state === "object" && "projectId" in state && typeof state.projectId === "string") this.projectId = state.projectId;
    else this.projectId = null;
    await super.setState(state, result);
    if (this.surface) this.surface.setSelection(this.projectId);
    else this.refresh();
  }

  override getState(): Record<string, unknown> { return this.projectId ? { projectId: this.projectId } : {}; }

  showProject(projectId: string): void {
    this.projectId = projectId;
    if (this.surface) this.surface.showProject(projectId);
    else this.refresh();
  }

  focusList(): void { this.surface?.focusList(); }

  /** The board with only the Projects that have an issue. */
  showIssues(): void {
    this.projectId = null;
    if (!this.surface) this.refresh();
    this.surface?.showIssues();
  }

  /** The Active Projects without a Desired outcome, whatever the board filters or hides. */
  showMissingOutcomes(): void {
    this.projectId = null;
    if (!this.surface) this.refresh();
    this.surface?.showMissingOutcomes();
  }

  protected mount(node: HTMLElement): ElmProjectsHost {
    return new ElmProjectsHost(node, this.services, this.projectId, (projectId) => { this.projectId = projectId; });
  }
}
