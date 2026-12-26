import { Notice, Platform, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { ErrorBar, configureKit } from "obsidian-elm-kit";
import { CalendarReader } from "./calendar/calendar-reader";
import { GoogleCalendarSync, type CalendarSyncStatus, type CalendarSyncResult } from "./calendar/calendar-sync";
import { FeedService, type FeedFetchResult, type FeedSyncStatus } from "./feeds/feed-service";
import { MailService, type MailImportResult, type MailSyncStatus } from "./mail/mail-service";
import { isActionStatus, isProjectStatus } from "./domain/validation";
import { projectsDueForActivation } from "./domain/project-activation";
import { ancestorsToActivate } from "./domain/project-tree";
import type { MissingDetail } from "./domain/missing-details";
import { isBrainstormTopic } from "./domain/brainstorm-topics";
import { attention, type Attention, feedsDue, latestFeedCheck, nextFeedCheck, parseFeedCheckTimes } from "./domain/attention";
import { weeklyReviewFinished } from "./domain/weekly-review";
import { unreadItems } from "./domain/feed";
import { parseCodeAgentSettings } from "./domain/delegation";
import { NextMoveSource } from "./next-move/next-move-source";
import { DragonglassThemes, THEMES } from "./ui/themes";
import { keepNoticesClear, noticeUnlessSeen } from "./ui/notices";
import { RibbonAttention } from "./ui/ribbon-attention";
import { describeImport, normalizeMailPort } from "./domain/mail";
import { ATTACHMENT_LIMIT_MB } from "./domain/mail-attachments";
import { CleanupService } from "./state/cleanup-service";
import { PhysicalInboxService } from "./state/physical-inbox-service";
import { SavedViewService } from "./state/saved-view-service";
import { migrateSavedViews } from "./domain/saved-views";
import { SITTING_SOUNDS, PROCESSING_PARTNER_PROVIDERS, type ActionStatus, type ChecklistSettings, type GtdSettings, type MailAccountSettings, type SittingSettings, type SittingSound, type Project, type ProjectStatus, type SavedView } from "./domain/types";
import { GtdIndex } from "./repository/gtd-index";
import { GtdRepository } from "./repository/gtd-repository";
import { createDefaultViews, defaultSettings } from "./state/defaults";
import { GtdSettingTab } from "./settings";
import { ElmModal } from "./adapter/elm-modals";
import { OpenProjectModal } from "./ui/open-project";
import type { GtdServices, NewActionDetails } from "./ui/services";
import { localDate } from "./utils/date";
import { normalizeVaultPath } from "./utils/path";
import { createUlid } from "./utils/ulid";
import { setTimingLog } from "./utils/timing";
import { ActionBoardView, BOARD_VIEW_TYPE, BRAINSTORM_VIEW_TYPE, CHAT_VIEW_TYPE, CHECKLISTS_VIEW_TYPE, GtdChatView, GtdNextMoveView, NEXT_MOVE_VIEW_TYPE, FEEDS_VIEW_TYPE, GtdBrainstormView, GtdChecklistsView, GtdFeedsView, GtdInboxView, GtdProjectReviewView, GtdProjectsView, GtdSittingView, GtdSomedayReviewView, GtdStatisticsView, GtdTodayView, STATISTICS_VIEW_TYPE, TODAY_VIEW_TYPE, INBOX_VIEW_TYPE, SITTING_VIEW_TYPE, PROJECTS_VIEW_TYPE, REVIEW_VIEW_TYPE, SOMEDAY_VIEW_TYPE } from "./views";
import { registerObsidianMarkdown } from "./adapter/obsidian-markdown";
import { CHECK_IN_LINK, START_VIEW_KEY, VIEW_LINK_ACTION, VIEW_LINK_NAMES, captureRequest, startViewOn, viewLinkName, type ViewLinkName } from "./domain/view-links";
import { SittingService } from "./sitting/sitting-service";
import { ChecklistService } from "./checklists/checklist-service";
import { GithubService } from "./github/github-service";
import { SteamService } from "./steam/steam-service";
import { parseSteamSettings } from "./domain/steam";
import { LinearService } from "./linear/linear-service";
import { describeGithubSync, parseGithubSettings } from "./domain/github";
import { parseHandoffSettings } from "./domain/handoff";
import { describeLinearSync, parseLinearSettings } from "./domain/linear";
import { MiteSync } from "./sitting/mite-sync";
import { MailPasswords } from "./mail/mail-passwords";
import { CalendarSecret } from "./calendar/calendar-secret";
import { LIFE_ATLAS_VIEWS, LifeAtlasPart } from "./life-atlas-part";
import { parseMiteSettings } from "./domain/mite";
import { AgentService } from "./agent/agent-service";
import { HandoffService } from "./handoff/handoff-service";
import { checkDeviceCopy } from "./ui/check-device-copy";
import { limitReadingList } from "./ui/limit-reading-list";
import { READING_LIST_KEEP } from "./domain/reading-list";
import { exportProjectTree } from "./ui/export-project";
import { delegateProject } from "./ui/delegate";
import { confirmDeleteAgentRun } from "./ui/delete-agent-run";
import type { SittingSession } from "./domain/sitting";
import { parseTranscriptionSettings } from "./domain/transcription";
import { parseChatSettings } from "./domain/chat";
import { parseNextMoveSettings } from "./domain/next-move";
import { ChatGptPlan } from "./ai/chatgpt-plan";
import { ChatService } from "./chat/chat-service";
import { CheckInReminder } from "./check-ins/check-in-reminder";
import { CheckInService } from "./check-ins/check-in-service";
import { CheckInModal } from "./ui/check-in-modal";
import { readDayHealth } from "./next-move/day-context";
import { projectBriefReader } from "./chat/project-brief";
import { parseUsageLogSettings } from "./domain/usage-log";
import { UsageLog } from "./usage/usage-log";
import { TextReader } from "./inbox/text-reader";
import { Transcriber } from "./inbox/transcriber";

/** The view each Dragonglass link name opens. */
const LINKED_VIEWS: Record<ViewLinkName, string> = {
  inbox: INBOX_VIEW_TYPE,
  board: BOARD_VIEW_TYPE,
  projects: PROJECTS_VIEW_TYPE,
  review: REVIEW_VIEW_TYPE,
  someday: SOMEDAY_VIEW_TYPE,
  brainstorm: BRAINSTORM_VIEW_TYPE,
  sitting: SITTING_VIEW_TYPE,
  feeds: FEEDS_VIEW_TYPE,
  checklists: CHECKLISTS_VIEW_TYPE,
  next: NEXT_MOVE_VIEW_TYPE,
  statistics: STATISTICS_VIEW_TYPE,
  chat: CHAT_VIEW_TYPE,
  today: TODAY_VIEW_TYPE,
};

export default class DragonglassGtdPlugin extends Plugin {
  declare settings: GtdSettings;
  private index!: GtdIndex;
  private repository!: GtdRepository;
  private calendarSync!: GoogleCalendarSync;
  private calendarReader!: CalendarReader;
  private feeds!: FeedService;
  private ribbonAttention!: RibbonAttention;
  private feedCheckTimer: number | null = null;
  private mail!: MailService;
  private sitting!: SittingService;
  checklists!: ChecklistService;
  physicalInbox!: PhysicalInboxService;
  cleanup!: CleanupService;
  mite!: MiteSync;
  linear!: LinearService;
  github!: GithubService;
  steam!: SteamService;
  mailPasswords!: MailPasswords;
  calendarSecret!: CalendarSecret;
  agent!: AgentService;
  handoff!: HandoffService;
  lifeAtlas!: LifeAtlasPart;
  chatPlan!: ChatGptPlan;
  private chat!: ChatService;
  private checkIns!: CheckInService;
  private checkInReminder!: CheckInReminder;
  private usageLog!: UsageLog;
  private services!: GtdServices;
  themes!: DragonglassThemes;
  private activationRun: Promise<void> | null = null;
  savedViews!: SavedViewService;
  /**
   * The views and open view this device still had in its settings, from before they moved
   * to `GTD/views.json`; `null` when there were none. Kept in the settings file until the
   * views file has them.
   */
  private legacyViews: { views: SavedView[]; activeId: string | null } | null = null;
  private viewsMoved = false;

  async onload(): Promise<void> {
    // First: class names, notices and the error bar of the kit's helpers use it.
    configureKit({ pluginId: this.manifest.id, name: "Dragonglass", prefix: "dg" });
    await this.loadSettings();
    setTimingLog(this.settings.logTimings);
    if (Platform.isPhone) keepNoticesClear(this);
    this.savedViews = new SavedViewService(this.app, () => this.savedViewsChanged(), {
      views: this.settings.savedViews,
      activeId: this.legacyViews?.activeId ?? null,
    });
    this.mirrorSavedViews();
    this.mailPasswords = new MailPasswords(this.app, () => this.settings.mail);
    this.mailPasswords.migrate();
    this.calendarSecret = new CalendarSecret(this.app, () => this.settings.googleCalendar);
    this.calendarSecret.migrate();
    this.index = new GtdIndex(this.app.vault, this.app.metadataCache, () => this.settings.inboxDirectory);
    this.repository = new GtdRepository(this.app, this.index, () => this.settings);
    this.repository.onParentsActivated = (title, parents) => {
      new Notice(`Created “${title}” as Active, so ${quotedTitles(parents)} above it ${parents.length === 1 ? "is" : "are"} Active now too.`);
    };
    this.repository.onProjectsReopened = (actionTitle, projects) => {
      new Notice(`“${actionTitle}” is still to do, so ${quotedTitles(projects)} ${projects.length === 1 ? "is" : "are"} Active again.`);
    };
    this.usageLog = new UsageLog(this.app, () => this.settings.usageLog);
    this.repository.onChange = (change) => this.usageLog.record(change);
    this.calendarSync = new GoogleCalendarSync(this.app, this.index, () => this.calendarSecret.settings());
    this.calendarReader = new CalendarReader(() => this.calendarSecret.settings(), () => this.settings.nextMove.calendarIds);
    this.feeds = new FeedService(this.app, () => this.settings.feeds);
    this.mail = new MailService(
      this.app,
      this.repository,
      () => this.settings.mail,
      (accountId) => this.mailPasswords.get(accountId),
    );
    this.linear = new LinearService(this.app, this.repository, () => this.settings.linear, (result) => {
      new Notice(describeLinearSync(result), 10_000);
    });
    this.github = new GithubService(this.app, this.repository, () => this.settings.github, () => this.settings.mail.reviewContext, (result) => {
      new Notice(describeGithubSync(result), 10_000);
    }, (message) => {
      new Notice(`${message} Reviews don't come in until there is a new one in Dragonglass settings.`, 15_000);
    });
    this.steam = new SteamService(this.app, () => this.settings.steam);
    this.sitting = new SittingService(
      this.app,
      () => this.settings.sitting,
      (session) => this.sittingFinished(session),
      () => void this.openSitting(),
    );
    this.checklists = new ChecklistService(this.app, () => this.settings.checklists, async (oldPath, newPath) => {
      const settings = this.settings.checklists;
      if (settings.daily !== oldPath && settings.focusReset !== oldPath) return;
      if (settings.daily === oldPath) settings.daily = newPath;
      if (settings.focusReset === oldPath) settings.focusReset = newPath;
      await this.saveSettings(false);
    });
    this.physicalInbox = new PhysicalInboxService(this.app);
    this.cleanup = new CleanupService(this.app, {
      spots: () => this.settings.nextMove.cleanupSpots,
      everyDays: () => this.settings.nextMove.cleanupEveryDays,
    });
    this.mite = new MiteSync(this.app, this.sitting, () => this.settings.sitting.mite, () => this.index.getSnapshot().projects);
    this.agent = new AgentService(this.app, this.repository, () => this.settings.agent);
    this.handoff = new HandoffService(this.app, this.repository, () => this.settings.handoff, (message) => {
      new Notice(message, 10_000);
    });
    this.chatPlan = new ChatGptPlan(this.app);
    this.chat = new ChatService(this.app, this.chatPlan, () => this.settings.chat, projectBriefReader(this.index, this.repository));
    this.register(this.chat.start());
    this.checkIns = new CheckInService(this.app, () => this.settings.nextMove);
    this.checkInReminder = new CheckInReminder(this.app, this.checkIns, {
      times: () => this.settings.nextMove.checkInReminders,
      busy: () => this.sitting.isRunning(),
      open: () => this.checkIn(),
    });
    this.themes = new DragonglassThemes(this, LINKED_VIEWS, name => this.openNamedView(name), () => this.quickCapture(), this.sitting, {
      views: () => this.lifeAtlas?.views() ?? [],
      isReport: (path) => this.lifeAtlas?.isReport(path) ?? false,
    });
    this.services = {
      themes: this.themes,
      app: this.app,
      repository: this.repository,
      agent: this.agent,
      handoff: this.handoff,
      linear: this.linear,
      steam: this.steam,
      transcriber: new Transcriber(this.app, () => this.settings.transcription),
      textReader: new TextReader(this.app),
      getSettings: () => this.settings,
      savedViews: this.savedViews,
      saveSettings: async (settings, refreshViews = true) => {
        this.settings = settings;
        await this.saveSettings(refreshViews);
        if (refreshViews) this.index.reindex();
      },
      openFile: (file) => this.openFile(file),
      quickCapture: () => this.quickCapture(),
      openInbox: () => void this.activateView(INBOX_VIEW_TYPE),
      promptForText: (title, placeholder, value) => this.promptForText(title, placeholder, value),
      createAction: (projectId, details) => this.createAction(projectId, details),
      scheduleAction: (id) => this.scheduleAction(id),
      importActions: (projectId) => this.importActions(projectId),
      importSubprojects: (parentProjectId) => this.importSubprojects(parentProjectId),
      createProject: (openAfterCreate = true, parentProjectId, status) => this.createProject(openAfterCreate, parentProjectId, status),
      editAction: (id, allowProjectConversion, status) => this.editAction(id, allowProjectConversion, status),
      editProject: (id) => this.editProject(id),
      showProjectDetail: (id) => void this.openProjectDetail(id),
      showProjectIssues: () => void this.openProjectIssues(),
      openSomedayReview: () => void this.activateView(SOMEDAY_VIEW_TYPE),
      openSitting: (projectId) => void this.openSitting(projectId),
      openChecklistSitting: (path) => void this.openChecklistSitting(path),
      openChecklists: (runId) => void this.openChecklists(runId),
      delegateProject: (projectId) => delegateProject(this.services, projectId),
      planProject: (projectId) => this.planProject(projectId),
      chatAboutProject: (projectId) => this.chatAboutProject(projectId),
      showChat: (path) => this.showChat(path),
      finishedSittings: () => this.sitting.getStore().sessions,
      deleteAgentRun: (runId) => confirmDeleteAgentRun(this.app, this.agent, runId),
      rerunAgentRun: async (runId) => {
        const previous = await this.agent.rerunDefaults(runId);
        await delegateProject(this.services, previous.projectId, previous);
      },
    };

    // `obsidian://dragonglass?view=inbox` opens a view, from a note, a checklist or outside Obsidian.
    registerObsidianMarkdown(this.app, (link) => void this.followLink(link));
    this.registerObsidianProtocolHandler(VIEW_LINK_ACTION, (params) => void this.followLink(params));
    this.registerView(BOARD_VIEW_TYPE, (leaf) => new ActionBoardView(leaf, this.services, this.sitting));
    this.registerView(BRAINSTORM_VIEW_TYPE, (leaf) => new GtdBrainstormView(leaf, this.services));
    this.registerView(FEEDS_VIEW_TYPE, (leaf) => new GtdFeedsView(leaf, this.services, this.feeds));
    this.registerView(INBOX_VIEW_TYPE, (leaf) => new GtdInboxView(leaf, this.services));
    this.registerView(PROJECTS_VIEW_TYPE, (leaf) => new GtdProjectsView(leaf, this.services));
    this.registerView(REVIEW_VIEW_TYPE, (leaf) => new GtdProjectReviewView(leaf, this.services));
    this.registerView(SOMEDAY_VIEW_TYPE, (leaf) => new GtdSomedayReviewView(leaf, this.services, this.checklists));
    this.registerView(SITTING_VIEW_TYPE, (leaf) => new GtdSittingView(leaf, this.services, this.sitting, this.checklists, this.mite));
    this.registerView(CHECKLISTS_VIEW_TYPE, (leaf) => new GtdChecklistsView(leaf, this.services, this.checklists));
    this.registerView(CHAT_VIEW_TYPE, (leaf) => new GtdChatView(leaf, this.services, this.chat, this.chatPlan));
    this.registerView(NEXT_MOVE_VIEW_TYPE, (leaf) => new GtdNextMoveView(leaf, this.services, {
      checkIns: this.checkIns,
      plan: this.chatPlan,
      sitting: this.sitting,
      checklists: this.checklists,
      feeds: this.feeds,
      calendar: this.calendarReader,
      hooks: {
        processInbox: () => void this.processInbox(),
        openFeeds: () => void this.activateView(FEEDS_VIEW_TYPE),
        openActionBoard: (actionId) => void this.showOnBoard(actionId),
        checkIn: (save, chatGptReads) => {
          this.checkInReminder.opened();
          new CheckInModal(this.app, this.checkIns, { save, forSuggestions: { chatGptReads } }).open();
        },
        openMissing: (detail) => void this.showMissing(detail),
      },
    }));
    this.registerView(STATISTICS_VIEW_TYPE, (leaf) => new GtdStatisticsView(leaf, this.services, this.sitting, this.checkIns, this.usageLog));
    this.registerView(TODAY_VIEW_TYPE, (leaf) => new GtdTodayView(leaf, this.services, {
      suggestions: new NextMoveSource(this.services, this.checkIns, this.sitting, this.checklists, this.feeds, this.calendarReader),
      sitting: this.sitting,
      calendar: this.calendarReader,
      checklists: this.checklists,
      feeds: this.feeds,
      physicalInbox: this.physicalInbox,
      cleanup: this.cleanup,
      attention: () => this.attention(),
      openView: (view) => this.openNamedView(view),
      openOverview: () => void this.openOverview(),
      openSuggestion: (id) => void this.openNextMove(id),
      openContext: (context) => void this.showContext(context),
      processInboxItem: (itemId) => void this.processInbox(itemId),
      openMissing: (detail) => void this.showMissing(detail),
    }));
    // Uncaught errors from Dragonglass's code show above its views, not only in the console.
    new ErrorBar(this.app, [...Object.values(LINKED_VIEWS), ...LIFE_ATLAS_VIEWS]).register(this);
    this.register(this.sitting.start(this.addStatusBarItem()));
    this.addRibbonIcon("sun", "Open Today", () => void this.activateView(TODAY_VIEW_TYPE));
    const board = this.addRibbonIcon("list-checks", "Open GTD Action Board", () => void this.openList(BOARD_VIEW_TYPE));
    const inbox = this.addRibbonIcon("inbox", "Open GTD Inbox", () => void this.activateView(INBOX_VIEW_TYPE));
    // On the phone, Obsidian can put one ribbon item on the navigation bar: this one makes capture one tap.
    this.addRibbonIcon("pencil-line", "Quick Capture to Inbox", () => this.quickCapture());
    const projects = this.addRibbonIcon("folder-kanban", "Open GTD Projects", () => void this.openList(PROJECTS_VIEW_TYPE));
    const review = this.addRibbonIcon("clipboard-check", "Start GTD Project Review", () => void this.activateView(REVIEW_VIEW_TYPE));
    this.addRibbonIcon("lightbulb", "Open GTD Brainstorm", () => void this.activateView(BRAINSTORM_VIEW_TYPE));
    this.addRibbonIcon("timer", "Open GTD Sitting", () => void this.openSitting());
    const checklists = this.addRibbonIcon("clipboard-list", "Open GTD Checklists", () => void this.openChecklists());
    const feeds = this.addRibbonIcon("rss", "Open RSS Feeds", () => void this.openList(FEEDS_VIEW_TYPE));
    this.addRibbonIcon("messages-square", "Open Chat", () => void this.activateView(CHAT_VIEW_TYPE));
    this.addRibbonIcon("compass", "What to do next?", () => void this.openNextMove());
    this.addRibbonIcon("smile", "Check in", () => this.checkIn());
    this.addRibbonIcon("bar-chart-3", "Open Statistics", () => void this.activateView(STATISTICS_VIEW_TYPE));
    this.ribbonAttention = new RibbonAttention({ board, inbox, projects, review, feeds, checklists }, () => this.attention());
    this.register(() => this.ribbonAttention.stop());
    this.addSettingTab(new GtdSettingTab(this.app, this));
    this.registerCommands();
    await this.startLifeAtlas();

    this.app.workspace.onLayoutReady(() => void this.initializeIndex());
    this.app.workspace.onLayoutReady(() => this.usageLog.start(this));
    // Read ahead, so "What to do next?" usually opens knowing the next event.
    this.app.workspace.onLayoutReady(() => void this.calendarReader.refresh());
    // Sessions finished while offline, or on a device without the mite key, go out once the vault has settled.
    this.app.workspace.onLayoutReady(() => {
      const timer = window.setTimeout(() => void this.sendToMite(false), 30_000);
      this.register(() => window.clearTimeout(timer));
    });
  }

  /** The check-in for its own sake: how the person is right now, for the timeline, the reports and the next suggestions. */
  private checkIn(): void {
    this.checkInReminder.opened();
    new CheckInModal(this.app, this.checkIns, {
      save: async (said) => {
        await this.checkIns.recordMoment(said, readDayHealth(this.app, this.settings.nextMove, localDate()));
        new Notice("Checked in.");
      },
    }).open();
  }

  /** Last, since the GTD views don't need it: it tells its own problems and never throws. */
  private async startLifeAtlas(): Promise<void> {
    this.lifeAtlas = new LifeAtlasPart(this, {
      checkIn: () => this.checkIn(),
      themed: (view) => this.themes.mountView(view),
      changed: () => this.themes.sync(),
      shared: () => ({
        checkInsFile: this.settings.nextMove.checkInPath,
        sittingsFile: this.settings.sitting.storePath,
        usageFolder: this.settings.usageLog.directory,
        calendarEndpointUrl: this.settings.googleCalendar.endpointUrl,
        calendarSecret: this.calendarSecret.get(),
        calendarIds: this.settings.nextMove.calendarIds,
        dailyNoteFolder: this.settings.nextMove.dailyNoteFolder,
        dailyNoteFormat: this.settings.nextMove.dailyNoteFormat,
      }),
      dragonglassSide: () => ({
        calendarEndpointUrl: this.settings.googleCalendar.endpointUrl,
        calendarIds: this.settings.nextMove.calendarIds,
        dailyNoteFolder: this.settings.nextMove.dailyNoteFolder,
        dailyNoteFormat: this.settings.nextMove.dailyNoteFormat,
      }),
      saveDragonglassSide: async ({ calendarEndpointUrl, dailyNoteFolder, dailyNoteFormat }) => {
        this.settings.googleCalendar.endpointUrl = calendarEndpointUrl;
        Object.assign(this.settings.nextMove, { dailyNoteFolder, dailyNoteFormat });
        await this.saveData(this.persistedSettings());
      },
    });
    await this.lifeAtlas.start();
    this.calendarSecret.adopt(this.lifeAtlas.settings.calendarSecretName);
  }

  /** What waits in which view: the dots on the ribbon and in Today's list of views. */
  private attention(): Attention {
    return attention(
      this.index.getSnapshot(),
      feedsDue(unreadItems(this.feeds.getStore()).length, this.settings.feeds.lastViewed, this.settings.feeds.checkTimes),
      localDate(),
      this.checklists.dailyDue(),
    );
  }

  onunload(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(TODAY_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(BOARD_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(BRAINSTORM_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(FEEDS_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(INBOX_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(PROJECTS_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(SOMEDAY_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(SITTING_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) leaf.detach();
    for (const leaf of this.app.workspace.getLeavesOfType(NEXT_MOVE_VIEW_TYPE)) leaf.detach();
  }

  async loadSettings(): Promise<void> {
    const defaults = defaultSettings();
    const saved = (await this.loadData()) as Partial<GtdSettings> | null;
    this.legacyViews = Array.isArray(saved?.savedViews)
      ? { views: migrateSavedViews(saved.savedViews), activeId: typeof saved.activeSavedViewId === "string" ? saved.activeSavedViewId : null }
      : null;
    this.settings = {
      ...defaults,
      ...(saved ?? {}),
      referenceDirectory: saved?.referenceDirectory === "Reference"
        ? defaults.referenceDirectory
        : saved?.referenceDirectory ?? defaults.referenceDirectory,
      defaultProjectImage: typeof saved?.defaultProjectImage === "string"
        ? normalizeVaultPath(saved.defaultProjectImage)
        : defaults.defaultProjectImage,
      projectImageStyle: typeof saved?.projectImageStyle === "string" ? saved.projectImageStyle : defaults.projectImageStyle,
      savedViews: Array.isArray(saved?.savedViews) ? migrateSavedViews(saved.savedViews) : defaults.savedViews,
      activeSavedViewId: typeof saved?.activeSavedViewId === "string" ? saved.activeSavedViewId : null,
      defaultActionStatus: isActionStatus(saved?.defaultActionStatus) ? saved.defaultActionStatus : defaults.defaultActionStatus,
      projectBoardColumnsBy: saved?.projectBoardColumnsBy === "area" ? "area" : "status",
      // "Group by area" was the first form of area sections.
      projectBoardSections: saved?.projectBoardSections === "area" || saved?.projectBoardSections === "status"
        ? saved.projectBoardSections
        : (saved as { groupProjectBoardByArea?: unknown } | null)?.groupProjectBoardByArea === true ? "area" : "none",
      lastWeeklyReview: typeof saved?.lastWeeklyReview === "string" ? saved.lastWeeklyReview : defaults.lastWeeklyReview,
      lastOverview: typeof saved?.lastOverview === "string" ? saved.lastOverview : defaults.lastOverview,
      logTimings: saved?.logTimings === true,
      doneSound: saved?.doneSound === true,
      projectBoardColumns: Array.isArray(saved?.projectBoardColumns)
        ? saved.projectBoardColumns.filter((status) => isProjectStatus(status))
        : defaults.projectBoardColumns,
      schemaVersion: defaults.schemaVersion,
      mail: {
        ...defaults.mail,
        ...(saved?.mail ?? {}),
        storePath: normalizeVaultPath(saved?.mail?.storePath ?? "") || defaults.mail.storePath,
        refreshMinutes: Number.isInteger(saved?.mail?.refreshMinutes) && saved!.mail!.refreshMinutes >= 5
          ? saved!.mail!.refreshMinutes
          : defaults.mail.refreshMinutes,
        importCap: Number.isInteger(saved?.mail?.importCap) && saved!.mail!.importCap > 0
          ? saved!.mail!.importCap
          : defaults.mail.importCap,
        reviewContext: typeof saved?.mail?.reviewContext === "string" && saved.mail.reviewContext.trim()
          ? saved.mail.reviewContext.trim()
          : defaults.mail.reviewContext,
        importAttachments: typeof saved?.mail?.importAttachments === "boolean"
          ? saved.mail.importAttachments
          : defaults.mail.importAttachments,
        attachmentLimitMb: Number.isInteger(saved?.mail?.attachmentLimitMb)
          && saved!.mail!.attachmentLimitMb >= 1 && saved!.mail!.attachmentLimitMb <= ATTACHMENT_LIMIT_MB.max
          ? saved!.mail!.attachmentLimitMb
          : defaults.mail.attachmentLimitMb,
        accounts: Array.isArray(saved?.mail?.accounts) ? saved.mail.accounts.map(migrateMailAccount) : [],
        passwords: isStringMap(saved?.mail?.passwords) ? saved.mail.passwords : {},
      },
      linear: parseLinearSettings(saved?.linear),
      github: parseGithubSettings(saved?.github),
      handoff: parseHandoffSettings(saved?.handoff),
      steam: parseSteamSettings(saved?.steam),
      sitting: {
        ...defaults.sitting,
        ...(saved?.sitting ?? {}),
        storePath: normalizeVaultPath(saved?.sitting?.storePath ?? "") || defaults.sitting.storePath,
        focusMinutes: Number.isInteger(saved?.sitting?.focusMinutes)
          && saved!.sitting!.focusMinutes >= 1 && saved!.sitting!.focusMinutes <= 180
          ? saved!.sitting!.focusMinutes
          : defaults.sitting.focusMinutes,
        logToDiary: saved?.sitting?.logToDiary === true,
        ...sittingSound(saved?.sitting, defaults.sitting),
        mite: parseMiteSettings(saved?.sitting?.mite, localDate()),
      },
      brainstorm: {
        // The first default, `GTD/Brainstorm Inspiration`, lasted a day; a copy saved with it moves to the new one.
        imagesDirectory: [
          "",
          "GTD/Brainstorm Inspiration",
        ].includes(normalizeVaultPath(saved?.brainstorm?.imagesDirectory ?? ""))
          ? defaults.brainstorm.imagesDirectory
          : normalizeVaultPath(saved!.brainstorm!.imagesDirectory),
      },
      checklists: checklistSettings(saved?.checklists, defaults.checklists),
      transcription: parseTranscriptionSettings(saved?.transcription),
      chat: parseChatSettings(saved?.chat),
      nextMove: parseNextMoveSettings(saved?.nextMove),
      usageLog: parseUsageLogSettings(saved?.usageLog),
      processingPartner: {
        provider: PROCESSING_PARTNER_PROVIDERS.find((provider) => provider === saved?.processingPartner?.provider)
          ?? defaults.processingPartner.provider,
        openaiModel: typeof saved?.processingPartner?.openaiModel === "string"
          ? saved.processingPartner.openaiModel.trim()
          : defaults.processingPartner.openaiModel,
        openaiKeySecret: typeof saved?.processingPartner?.openaiKeySecret === "string"
          ? saved.processingPartner.openaiKeySecret
          : defaults.processingPartner.openaiKeySecret,
      },
      agent: {
        runsDirectory: typeof saved?.agent?.runsDirectory === "string" ? saved.agent.runsDirectory.trim() : defaults.agent.runsDirectory,
        kitDirectory: typeof saved?.agent?.kitDirectory === "string" ? saved.agent.kitDirectory.trim() : defaults.agent.kitDirectory,
        dockerPath: typeof saved?.agent?.dockerPath === "string" ? saved.agent.dockerPath.trim() : defaults.agent.dockerPath,
        keychainService: typeof saved?.agent?.keychainService === "string" && saved.agent.keychainService.trim()
          ? saved.agent.keychainService.trim()
          : defaults.agent.keychainService,
        defaultBudgetUsd: typeof saved?.agent?.defaultBudgetUsd === "number" && saved.agent.defaultBudgetUsd > 0
          ? saved.agent.defaultBudgetUsd
          : defaults.agent.defaultBudgetUsd,
        model: typeof saved?.agent?.model === "string" && saved.agent.model.trim() ? saved.agent.model.trim() : defaults.agent.model,
        localModel: typeof saved?.agent?.localModel === "string" ? saved.agent.localModel.trim() : defaults.agent.localModel,
        localModelUrl: typeof saved?.agent?.localModelUrl === "string" && saved.agent.localModelUrl.trim()
          ? saved.agent.localModelUrl.trim()
          : defaults.agent.localModelUrl,
        localKeychainService: typeof saved?.agent?.localKeychainService === "string"
          ? saved.agent.localKeychainService.trim()
          : defaults.agent.localKeychainService,
        localMaxMinutes: Number.isInteger(saved?.agent?.localMaxMinutes) && saved!.agent!.localMaxMinutes > 0
          ? saved!.agent!.localMaxMinutes
          : defaults.agent.localMaxMinutes,
        reportToInbox: saved?.agent?.reportToInbox !== false,
        maxTurns: Number.isInteger(saved?.agent?.maxTurns) && saved!.agent!.maxTurns > 0
          ? saved!.agent!.maxTurns
          : defaults.agent.maxTurns,
        codexHomeDirectory: typeof saved?.agent?.codexHomeDirectory === "string" ? saved.agent.codexHomeDirectory.trim() : "",
        codexModel: typeof saved?.agent?.codexModel === "string" ? saved.agent.codexModel.trim() : "",
        codexMaxMinutes: Number.isInteger(saved?.agent?.codexMaxMinutes) && saved!.agent!.codexMaxMinutes > 0
          ? saved!.agent!.codexMaxMinutes
          : defaults.agent.codexMaxMinutes,
        localMaxTurns: Number.isInteger(saved?.agent?.localMaxTurns) && saved!.agent!.localMaxTurns > 0
          ? saved!.agent!.localMaxTurns
          : defaults.agent.localMaxTurns,
        localMaxReplyTokens: Number.isInteger(saved?.agent?.localMaxReplyTokens) && saved!.agent!.localMaxReplyTokens >= 512
          ? saved!.agent!.localMaxReplyTokens
          : defaults.agent.localMaxReplyTokens,
        localContextTokens: Number.isInteger(saved?.agent?.localContextTokens) && saved!.agent!.localContextTokens >= 4096
          ? saved!.agent!.localContextTokens
          : defaults.agent.localContextTokens,
        lamdera: parseCodeAgentSettings(saved?.agent?.lamdera, defaults.agent.lamdera),
      },
      feeds: {
        ...defaults.feeds,
        ...(saved?.feeds ?? {}),
        storePath: normalizeVaultPath(saved?.feeds?.storePath ?? "") || defaults.feeds.storePath,
        refreshMinutes: Number.isInteger(saved?.feeds?.refreshMinutes) && saved!.feeds!.refreshMinutes >= 5
          ? saved!.feeds!.refreshMinutes
          : defaults.feeds.refreshMinutes,
        readingContext: typeof saved?.feeds?.readingContext === "string" && saved.feeds.readingContext.trim()
          ? saved.feeds.readingContext.trim()
          : defaults.feeds.readingContext,
        checkTimes: parseFeedCheckTimes(saved?.feeds?.checkTimes),
        lastViewed: typeof saved?.feeds?.lastViewed === "string" ? saved.feeds.lastViewed : "",
      },
      googleCalendar: {
        ...defaults.googleCalendar,
        ...(saved?.googleCalendar ?? {}),
        sourceId: typeof saved?.googleCalendar?.sourceId === "string" && saved.googleCalendar.sourceId.trim()
          ? saved.googleCalendar.sourceId.trim()
          : createUlid(),
        defaultDurationMinutes: Number.isInteger(saved?.googleCalendar?.defaultDurationMinutes)
          && saved!.googleCalendar!.defaultDurationMinutes > 0
          ? saved!.googleCalendar!.defaultDurationMinutes
          : defaults.googleCalendar.defaultDurationMinutes,
      },
    };
    if (!saved?.googleCalendar?.sourceId) await this.saveData(this.settings);
  }

  /**
   * Reads the shared views file, adds the views this device kept in its settings, and
   * only then drops them from the settings file, so a failed start loses nothing.
   */
  private async startSavedViews(): Promise<void> {
    try {
      const { refs, moved } = await this.savedViews.start(this.legacyViews?.views ?? null, createDefaultViews);
      for (const ref of refs) this.registerEvent(ref);
      // A views file still arriving from sync is read later; the settings keep their copy till then.
      if (!moved) return;
      this.viewsMoved = true;
      if (this.legacyViews) {
        this.legacyViews = null;
        await this.saveData(this.persistedSettings());
      }
    } catch (error) {
      new Notice(`Dragonglass could not read the saved views: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The settings as written to the settings file: the views live in `GTD/views.json` once moved. */
  private persistedSettings(): Partial<GtdSettings> {
    if (!this.viewsMoved) return this.settings;
    const { savedViews: _views, activeSavedViewId: _active, ...rest } = this.settings;
    return rest;
  }

  /** `settings.savedViews` and `activeSavedViewId` are what the views service holds, for the board to read. */
  private mirrorSavedViews(): void {
    if (!this.savedViews) return;
    this.settings.savedViews = this.savedViews.views();
    this.settings.activeSavedViewId = this.savedViews.activeId();
  }

  private savedViewsChanged(): void {
    this.mirrorSavedViews();
    for (const leaf of this.app.workspace.getLeavesOfType(BOARD_VIEW_TYPE)) {
      if (leaf.view instanceof ActionBoardView) leaf.view.refresh();
    }
  }

  async saveSettings(refreshViews = true): Promise<void> {
    setTimingLog(this.settings.logTimings);
    this.mirrorSavedViews();
    await this.saveData(this.persistedSettings());
    this.calendarSync?.schedule(0);
    this.feeds?.schedule(0);
    this.mail?.schedule(0);
    this.linear?.settingsChanged();
    this.github?.settingsChanged();
    this.steam?.settingsChanged();
    if (!refreshViews) return;
    for (const leaf of this.app.workspace.getLeavesOfType(BOARD_VIEW_TYPE)) {
      if (leaf.view instanceof ActionBoardView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(INBOX_VIEW_TYPE)) {
      if (leaf.view instanceof GtdInboxView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(PROJECTS_VIEW_TYPE)) {
      if (leaf.view instanceof GtdProjectsView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW_TYPE)) {
      if (leaf.view instanceof GtdProjectReviewView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(SOMEDAY_VIEW_TYPE)) {
      if (leaf.view instanceof GtdSomedayReviewView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(SITTING_VIEW_TYPE)) {
      if (leaf.view instanceof GtdSittingView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(BRAINSTORM_VIEW_TYPE)) {
      if (leaf.view instanceof GtdBrainstormView) leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(FEEDS_VIEW_TYPE)) {
      if (leaf.view instanceof GtdFeedsView) leaf.view.refresh();
    }
  }

  getGoogleCalendarStatus(): CalendarSyncStatus {
    return this.calendarSync.getStatus();
  }

  subscribeGoogleCalendarStatus(listener: () => void): () => void {
    return this.calendarSync.subscribe(listener);
  }

  async testGoogleCalendar(): Promise<CalendarSyncResult> {
    return this.calendarSync.testConnection();
  }

  async syncGoogleCalendar(): Promise<CalendarSyncResult> {
    return this.calendarSync.syncNow();
  }

  getFeedService(): FeedService {
    return this.feeds;
  }

  getMailService(): MailService {
    return this.mail;
  }

  getMailStatus(): MailSyncStatus {
    return this.mail.getStatus();
  }

  async importMail(): Promise<MailImportResult> {
    return this.mail.importAll();
  }

  getFeedStatus(): FeedSyncStatus {
    return this.feeds.getStatus();
  }

  async fetchFeeds(): Promise<FeedFetchResult> {
    return this.feeds.fetchAll();
  }

  promptForFeedUrl(): Promise<string> {
    return this.promptForText("Subscribe to a feed", "https://example.com/feed.xml");
  }

  private registerCommands(): void {
    this.addCommand({
      // Preserve shortcuts assigned to the original demo command.
      id: "toggle-horizon", name: "Cycle through Plain, Horizon and Shelter themes",
      callback: () => {
        this.themes.toggle();
        noticeUnlessSeen(`Dragonglass theme: ${THEMES[this.themes.current]}`, 1500);
      },
    });
    this.addCommand({ id: "open-today", name: "Open Today", callback: () => void this.activateView(TODAY_VIEW_TYPE) });
    this.addCommand({ id: "open-action-board", name: "Open Action Board", callback: () => void this.openList(BOARD_VIEW_TYPE) });
    this.addCommand({ id: "open-inbox", name: "Open Inbox", callback: () => void this.openInbox() });
    this.addCommand({ id: "process-inbox", name: "Process Inbox", callback: () => void this.processInbox() });
    this.addCommand({ id: "open-projects", name: "Open Projects", callback: () => void this.openList(PROJECTS_VIEW_TYPE) });
    this.addCommand({
      id: "open-project",
      name: "Open Project",
      // Mod+K is Obsidian's own "Insert Markdown link", which wins the conflict and leaves this dead.
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "o" }],
      callback: () => this.openProjectPicker(),
    });
    this.addCommand({ id: "start-project-review", name: "Start Project Review", callback: () => void this.activateView(REVIEW_VIEW_TYPE) });
    this.addCommand({ id: "start-someday-review", name: "Start Someday/Maybe Review", callback: () => void this.activateView(SOMEDAY_VIEW_TYPE) });
    this.addCommand({ id: "open-brainstorm", name: "Open Brainstorm", callback: () => void this.activateView(BRAINSTORM_VIEW_TYPE) });
    this.addCommand({ id: "open-sitting", name: "Open Sitting", callback: () => void this.openSitting() });
    this.addCommand({ id: "start-sitting", name: "Start Sitting…", callback: () => this.pickSittingProject() });
    this.addCommand({ id: "open-checklists", name: "Open Checklists", callback: () => void this.openChecklists() });
    this.addCommand({ id: "run-daily-checklist", name: "Run the daily checklist", callback: () => void this.runDailyChecklist() });
    this.addCommand({ id: "send-sittings-to-mite", name: "Send Sittings to mite", callback: () => void this.sendToMite(true) });
    this.addCommand({ id: "open-feeds", name: "Open RSS Feeds", callback: () => void this.openList(FEEDS_VIEW_TYPE) });
    this.addCommand({ id: "open-chat", name: "Open Chat", callback: () => void this.activateView(CHAT_VIEW_TYPE) });
    // The id is from when it was Life Atlas's mood check-in, so hotkeys and the phone's toolbar keep working.
    this.addCommand({ id: "atlas-check-in-mood", name: "Check in", callback: () => this.checkIn() });
    this.addCommand({ id: "what-to-do-next", name: "What to do next?", callback: () => void this.openNextMove() });
    this.addCommand({ id: "open-statistics", name: "Open Statistics", callback: () => void this.activateView(STATISTICS_VIEW_TYPE) });
    this.addCommand({ id: "fetch-feeds", name: "Fetch RSS Feeds", callback: () => void this.fetchFeedsWithNotice() });
    this.addCommand({
      id: "limit-reading-list",
      name: `Keep the newest ${READING_LIST_KEEP} on the reading list`,
      callback: () => void limitReadingList(this.services).catch((error: unknown) => new Notice(error instanceof Error ? error.message : String(error))),
    });
    this.addCommand({ id: "import-email", name: "Import Email", callback: () => void this.importMailWithNotice() });
    this.addCommand({ id: "sync-linear", name: "Sync Linear", callback: () => void this.syncLinearWithNotice() });
    this.addCommand({ id: "sync-github", name: "Sync GitHub reviews", callback: () => void this.syncGithubWithNotice() });
    this.addCommand({
      id: "quick-capture-inbox-item",
      name: "Quick Capture Inbox Item",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "c" }],
      callback: () => this.quickCapture(),
    });
    this.addCommand({ id: "new-action", name: "New Action", callback: () => this.createAction() });
    this.addCommand({ id: "import-actions", name: "Import Actions", callback: () => this.importActions() });
    this.addCommand({ id: "import-subprojects", name: "Import Sub-projects", callback: () => this.importSubprojects() });
    this.addCommand({ id: "new-project", name: "New Project", callback: () => this.createProject() });
    this.addCommand({ id: "export-project", name: "Export Project tree for reading…", callback: () => this.pickProjectToExport() });
    this.addCommand({ id: "check-device-copy", name: "Check this device's copy", callback: () => void checkDeviceCopy(this.app, this.index) });
  }

  private async initializeIndex(): Promise<void> {
    let migratedProjects = 0;
    let failedProjects = 0;
    let migratedActions = 0;
    let failedActions = 0;
    let stampedWaiting = 0;
    let failedWaiting = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (frontmatter?.type === "gtd-project" && frontmatter.status === "waiting") {
        try {
          await this.app.fileManager.processFrontMatter(file, (properties) => {
            if (properties.type === "gtd-project" && properties.status === "waiting") {
              properties.status = "active";
              properties.completed = null;
            }
          });
          migratedProjects += 1;
        } catch {
          failedProjects += 1;
        }
      } else if (frontmatter?.type === "gtd-action" && frontmatter.status === "someday") {
        try {
          await this.app.fileManager.processFrontMatter(file, (properties) => {
            if (properties.type === "gtd-action" && properties.status === "someday") {
              properties.status = "next";
              properties.completed = null;
            }
          });
          migratedActions += 1;
        } catch {
          failedActions += 1;
        }
      } else if (frontmatter?.type === "gtd-action" && frontmatter.status === "waiting" && !frontmatter.waiting_since) {
        // Actions already waiting predate the field, so today is when Dragonglass started counting.
        try {
          await this.app.fileManager.processFrontMatter(file, (properties) => {
            if (properties.type === "gtd-action" && properties.status === "waiting" && !properties.waiting_since) {
              properties.waiting_since = localDate();
            }
          });
          stampedWaiting += 1;
        } catch {
          failedWaiting += 1;
        }
      }
    }

    this.index.initialize(this);
    let correctedSupportPaths = 0;
    let failedSupportPaths = 0;
    try {
      const result = await this.repository.reconcileProjectSupportPaths();
      correctedSupportPaths = result.corrected;
      failedSupportPaths = result.failed;
    } catch {
      failedSupportPaths = 1;
    }
    await this.activateScheduledProjects();
    this.register(this.calendarSync.start());
    this.register(this.feeds.start());
    this.register(this.checklists.start());
    this.register(this.physicalInbox.start());
    this.register(this.cleanup.start());
    this.register(this.checkIns.start());
    this.checkInReminder.start(this);
    void this.startSavedViews();
    this.register(this.mail.start());
    this.register(this.linear.start());
    this.register(this.github.start());
    this.register(this.steam.start());
    this.register(this.agent.start());
    this.register(this.handoff.start());
    // Dots on the ribbon icons for views with something to do; the hourly pass catches a new day.
    this.register(this.index.subscribe(() => {
      this.ribbonAttention.schedule();
      void this.recordFinishedWeeklyReview();
    }, "Ribbon dots"));
    this.register(this.feeds.subscribe(() => this.ribbonAttention.schedule()));
    // The feeds dot comes on only at the check times and goes off once the Feeds view is seen.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf?.view.getViewType() === FEEDS_VIEW_TYPE) void this.markFeedsViewed();
    }));
    this.scheduleFeedCheck();
    this.register(() => {
      if (this.feedCheckTimer !== null) window.clearTimeout(this.feedCheckTimer);
    });
    this.register(this.checklists.subscribe(() => this.ribbonAttention.schedule()));
    this.registerInterval(window.setInterval(() => {
      this.ribbonAttention.schedule();
      void this.recordFinishedWeeklyReview();
    }, 60 * 60_000));
    await this.recordFinishedWeeklyReview();
    this.ribbonAttention.update();
    this.registerInterval(window.setInterval(() => this.calendarSync.schedule(0), 5 * 60_000));
    this.registerInterval(window.setInterval(() => void this.activateScheduledProjects(), 60_000));
    if (migratedProjects) new Notice(`Migrated ${migratedProjects} waiting Project${migratedProjects === 1 ? "" : "s"} to Active.`);
    if (failedProjects) new Notice(`Could not migrate ${failedProjects} waiting Project${failedProjects === 1 ? "" : "s"}.`);
    if (migratedActions) new Notice(`Migrated ${migratedActions} Someday Action${migratedActions === 1 ? "" : "s"} to Next.`);
    if (failedActions) new Notice(`Could not migrate ${failedActions} Someday Action${failedActions === 1 ? "" : "s"}.`);
    if (stampedWaiting) new Notice(`Dated ${stampedWaiting} Waiting Action${stampedWaiting === 1 ? "" : "s"} from today.`);
    if (failedWaiting) new Notice(`Could not date ${failedWaiting} Waiting Action${failedWaiting === 1 ? "" : "s"}.`);
    if (correctedSupportPaths) new Notice(`Nested support material for ${correctedSupportPaths} Project${correctedSupportPaths === 1 ? "" : "s"}.`);
    if (failedSupportPaths) new Notice(`Could not correct support material for ${failedSupportPaths} Project${failedSupportPaths === 1 ? "" : "s"}.`);
    const count = this.index.getSnapshot().issues.length;
    if (count) new Notice(`Dragonglass GTD found ${count} file${count === 1 ? "" : "s"} with problems.`);
    // After the index, so the first view opened already has the Actions to show.
    await this.openStartView();
  }

  private async activateScheduledProjects(): Promise<void> {
    if (this.activationRun) return this.activationRun;
    const run = (async () => {
      let activated = 0;
      let failed = 0;
      for (const project of projectsDueForActivation(this.index.getSnapshot().projects)) {
        try {
          // The date was chosen deliberately, so the Projects above follow it, even a
          // finished one; the notice says which, since nobody was asked.
          const parents = ancestorsToActivate(project.parentProjectId, this.index.getSnapshot().projectsById);
          // Keep activate_at as the calendar record of the automatic transition.
          await this.repository.updateProject(project.id, { status: "active" }, { reopenAncestors: true, automatic: true });
          activated += 1;
          if (parents.length) {
            const reopened = parents.filter((parent) => parent.status === "completed" || parent.status === "cancelled");
            new Notice(`Activated “${project.title}” on schedule, and above it ${quotedTitles(parents)}`
              + (reopened.length ? `, reopening ${quotedTitles(reopened)}.` : "."), 15_000);
          }
        } catch {
          failed += 1;
        }
      }
      if (activated) new Notice(`Activated ${activated} scheduled Project${activated === 1 ? "" : "s"}.`);
      if (failed) new Notice(`Could not activate ${failed} scheduled Project${failed === 1 ? "" : "s"}.`);
    })().finally(() => {
      this.activationRun = null;
    });
    this.activationRun = run;
    return run;
  }

  private quickCapture(): void {
    new ElmModal(this.services, { kind: "capture" }).open();
  }

  private createProject(openAfterCreate = true, parentProjectId = "", status?: ProjectStatus): void {
    new ElmModal(this.services, { kind: "new-project", ...(parentProjectId ? { parentProjectId } : {}), ...(status ? { status } : {}) }, {
      onProjectCreated: async (file) => {
        if (openAfterCreate) await this.openFile(file);
      },
    }).open();
  }

  private createAction(projectId = "", details: NewActionDetails = {}): void {
    new ElmModal(this.services, { kind: "new-action", ...details, ...(projectId ? { projectId } : {}) }).open();
  }

  private importActions(projectId = ""): void {
    new ElmModal(this.services, { kind: "import-actions", ...(projectId ? { projectId } : {}) }).open();
  }

  private importSubprojects(parentProjectId = ""): void {
    new ElmModal(this.services, { kind: "import-subprojects", ...(parentProjectId ? { parentProjectId } : {}) }).open();
  }

  private scheduleAction(id: string): void {
    if (!this.index.getSnapshot().actionsById.has(id)) return void new Notice("This Action is missing or has a duplicate ID.");
    new ElmModal(this.services, { kind: "schedule-action", actionId: id }).open();
  }

  private editAction(id: string, allowProjectConversion = false, status?: ActionStatus): void {
    if (!this.index.getSnapshot().actionsById.has(id)) return void new Notice("This Action is missing or has a duplicate ID.");
    new ElmModal(this.services, { kind: "edit-action", actionId: id, allowProjectConversion, ...(status ? { status } : {}) }).open();
  }

  private editProject(id: string): void {
    if (!this.index.getSnapshot().projectsById.has(id)) return void new Notice("This Project is missing or has a duplicate ID.");
    new ElmModal(this.services, { kind: "edit-project", projectId: id }).open();
  }

  /** Planning a Project starts as a Brainstorm session on it; organising follows on its page. */
  private async planProject(projectId: string): Promise<void> {
    const leaf = await this.activateView(BRAINSTORM_VIEW_TYPE);
    if (leaf.view instanceof GtdBrainstormView) leaf.view.plan(projectId);
  }

  /** A new chat with the Project attached, saved in its support folder once the first question is sent. */
  private async chatAboutProject(projectId: string): Promise<void> {
    const leaf = await this.activateView(CHAT_VIEW_TYPE);
    if (leaf.view instanceof GtdChatView) leaf.view.start({ kind: "about", projectId });
  }

  private async showChat(path: string): Promise<void> {
    const leaf = await this.activateView(CHAT_VIEW_TYPE);
    if (leaf.view instanceof GtdChatView) leaf.view.start({ kind: "chat", path });
  }

  private async openSitting(projectId?: string): Promise<void> {
    const leaf = await this.activateView(SITTING_VIEW_TYPE);
    if (projectId && leaf.view instanceof GtdSittingView) leaf.view.select({ kind: "project", projectId });
  }

  /** Opens the view a Dragonglass link names, or says which names there are. */
  /** An `obsidian://dragonglass` link: a capture when it has `capture`, else a view. */
  private async followLink(params: Readonly<Record<string, string | undefined>>): Promise<void> {
    const capture = captureRequest(params.capture);
    if (!capture) return this.openViewLink(params.view);
    if (capture.kind === "dialog") return this.quickCapture();
    try {
      await this.repository.createInboxItem(capture.title, capture.details);
      new Notice(`Captured to Inbox: “${capture.title}”`);
    } catch (error) {
      new Notice(`Dragonglass could not capture “${capture.title}”: ${error instanceof Error ? error.message : String(error)}`, 10_000);
    }
  }

  private openViewLink(view: unknown): void {
    if (typeof view === "string" && view.trim().toLowerCase() === CHECK_IN_LINK) return this.checkIn();
    const name = viewLinkName(view);
    if (!name) {
      new Notice(`Dragonglass has no view called “${typeof view === "string" ? view : ""}”. Links can open: ${[...VIEW_LINK_NAMES, CHECK_IN_LINK].join(", ")}.`, 10_000);
      return;
    }
    this.openNamedView(name);
  }

  private openNamedView(name: ViewLinkName): void {
    if (name === "next") return void this.openNextMove();
    void this.activateView(LINKED_VIEWS[name]);
  }

  /**
   * "What to do next?", on every device: the rules' column needs nothing but the vault, and only
   * ChatGPT's picks need the desktop app. A view already open gathers its quick look again, so
   * coming back to it later doesn't show the suggestions of hours ago. `lead` is the suggestion to
   * open on, tapped on Today.
   */
  private async openNextMove(lead = ""): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(NEXT_MOVE_VIEW_TYPE)[0];
    const leaf = await this.activateView(NEXT_MOVE_VIEW_TYPE);
    if ((existing || lead) && leaf.view instanceof GtdNextMoveView) leaf.view.freshen(lead);
  }

  /** The view this device opens on start (setting "Open on start"), or a running Sitting instead, which Today shows itself. */
  private async openStartView(): Promise<void> {
    const view = startViewOn(this.app.loadLocalStorage(START_VIEW_KEY), Platform.isPhone);
    if (!view) return;
    await this.sitting.load();
    if (this.sitting.getStore().active && view !== "today") return this.openSitting();
    if (view === "next") return this.openNextMove();
    await this.activateView(LINKED_VIEWS[view]);
  }

  /** All active Projects on one page: a page of the Project Review, whatever is due there. */
  private async openOverview(): Promise<void> {
    const leaf = await this.activateView(REVIEW_VIEW_TYPE);
    if (leaf.view instanceof GtdProjectReviewView) leaf.view.showOverview(true);
  }

  private async openChecklistSitting(path: string): Promise<void> {
    const leaf = await this.activateView(SITTING_VIEW_TYPE);
    if (leaf.view instanceof GtdSittingView) leaf.view.select({ kind: "checklist", path });
  }

  private async openChecklists(runId?: string): Promise<void> {
    const leaf = await this.activateView(CHECKLISTS_VIEW_TYPE);
    if (runId && leaf.view instanceof GtdChecklistsView) leaf.view.showRun(runId);
  }

  /** Starts the daily checklist, or goes on with today's run of it. */
  private async runDailyChecklist(): Promise<void> {
    const daily = this.settings.checklists.daily;
    if (!daily) return void new Notice("Choose a daily checklist in the Checklists settings first.");
    try {
      const run = await this.checklists.begin(daily);
      await this.openChecklists(run.id);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Could not start the daily checklist.");
    }
  }

  /** Picks the Project for a new session from those still open. */
  private pickProjectToExport(): void {
    const projects = this.index.getSnapshot().projects.filter((project) => project.status !== "cancelled");
    new OpenProjectModal(this.app, projects, (project) =>
      exportProjectTree(this.app, this.repository, project.id, this.settings.actionsDirectory)).open();
  }

  private pickSittingProject(): void {
    const projects = this.index.getSnapshot().projects.filter((project) => project.status !== "completed" && project.status !== "cancelled");
    if (!projects.length) return void new Notice("There are no open Projects to focus on.");
    new OpenProjectModal(this.app, projects, (project) => void this.openSitting(project.id)).open();
  }

  private async sittingFinished(session: SittingSession): Promise<void> {
    await this.logSitting(session);
    void this.sendToMite(false);
  }

  /** The settings changed the Sitting sound; a running session hears the change at once. */
  sittingSoundChanged(): void {
    this.sitting.soundChanged();
  }

  /** Every Project, for the settings' mite mapping. */
  projectList(): readonly Project[] {
    return this.index.getSnapshot().projects;
  }

  /**
   * Sends unsent Sittings to mite. Quiet when nothing happened, unless asked by hand;
   * a session whose Project has no mite project yet is named once so it isn't forgotten.
   */
  async sendToMite(announce: boolean): Promise<void> {
    const settings = this.settings.sitting.mite;
    if (!settings.enabled) {
      if (announce) new Notice("Turn on mite in the Sitting settings first.");
      return;
    }
    if (!this.mite.ready() && !announce) return;
    const result = await this.mite.sync();
    const parts = [
      result.sent ? `Sent ${result.sent} Sitting${result.sent === 1 ? "" : "s"} to mite.` : "",
      result.unmapped ? `${result.unmapped} wait${result.unmapped === 1 ? "s" : ""} for a mite project: set one for the Project in the Sitting settings.` : "",
      result.error ? `Not sent: ${result.error}` : "",
    ].filter(Boolean);
    if (parts.length) new Notice(parts.join(" "), result.error ? 10_000 : 5_000);
    else if (announce) new Notice("Every finished Sitting is already in mite.");
  }

  /** Optionally notes a finished session in its Project's Diary. */
  private async logSitting(session: SittingSession): Promise<void> {
    if (!this.settings.sitting.logToDiary || !this.index.getSnapshot().projectsById.has(session.projectId)) return;
    const outcome = session.outcome === "achieved" ? "achieved" : session.outcome === "partly" ? "partly achieved" : session.outcome === "missed" ? "not achieved" : "";
    const parts = [
      `🎯 ${Math.round(session.focusedSeconds / 60)} min: ${session.intention}`,
      outcome,
      session.reflection,
    ].filter(Boolean);
    try {
      await this.repository.addProjectDiaryEntry(session.projectId, parts.join(" — "));
    } catch {
      new Notice("The Sitting was saved, but could not be added to the Project Diary.");
    }
  }

  private openProjectPicker(): void {
    const projects = this.index.getSnapshot().projects;
    if (!projects.length) return void new Notice("There are no Projects to open.");
    new OpenProjectModal(this.app, projects, (project) => void this.openProjectDetail(project.id)).open();
  }

  private async openFile(file: TFile): Promise<void> {
    // An Action to brainstorm opens in the Brainstorm view on its session, from every view that opens Actions.
    const snapshot = this.index.getSnapshot();
    const action = snapshot.actions.find((item) => item.file.path === file.path);
    if (action && isBrainstormTopic(action, snapshot.projectsById)) return this.brainstormAction(action.id);
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  /** Starts a Brainstorm session on an Action that asks for one. */
  private async brainstormAction(actionId: string): Promise<void> {
    const leaf = await this.activateView(BRAINSTORM_VIEW_TYPE);
    if (leaf.view instanceof GtdBrainstormView) leaf.view.brainstorm(actionId);
  }

  /**
   * Records the day the last due Project was reviewed, for "What to do next?" to say so.
   * Only a read vault counts: before the first index pass everything looks reviewed.
   */
  private async recordFinishedWeeklyReview(): Promise<void> {
    const snapshot = this.index.getSnapshot();
    if (snapshot.revision === 0 || !weeklyReviewFinished(snapshot, this.settings.lastWeeklyReview)) return;
    this.settings.lastWeeklyReview = localDate();
    await this.saveSettings(false);
    this.ribbonAttention.schedule();
  }

  /** Records that the Feeds view was seen, which turns its dot off until the next check time. */
  private async markFeedsViewed(): Promise<void> {
    const viewed = Date.parse(this.settings.feeds.lastViewed);
    // Only the check times matter, so this writes the settings at most once per check time.
    if (!Number.isNaN(viewed) && viewed >= latestFeedCheck(this.settings.feeds.checkTimes).getTime()) return;
    this.settings.feeds.lastViewed = new Date().toISOString();
    // Not `saveSettings`, which would also start a fetch of every feed.
    await this.saveData(this.settings);
    this.ribbonAttention.schedule();
  }

  /** Wakes at each feed check time to put the dot on, unless the Feeds view is the one in front. */
  scheduleFeedCheck(): void {
    if (this.feedCheckTimer !== null) window.clearTimeout(this.feedCheckTimer);
    this.feedCheckTimer = window.setTimeout(() => {
      this.feedCheckTimer = null;
      if (this.app.workspace.getActiveViewOfType(GtdFeedsView)) void this.markFeedsViewed();
      this.scheduleFeedCheck();
    }, nextFeedCheck(this.settings.feeds.checkTimes).getTime() - Date.now() + 1_000);
    this.ribbonAttention.schedule();
  }

  private async activateView(type: string): Promise<WorkspaceLeaf> {
    let leaf = this.app.workspace.getLeavesOfType(type)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    this.usageLog.showActive();
    if (type === FEEDS_VIEW_TYPE) await this.markFeedsViewed();
    // A review left open for days asks for what is due today, also where the overview was left open.
    if (leaf.view instanceof GtdProjectReviewView) {
      leaf.view.showOverview(false);
      leaf.view.refresh();
    }
    if (leaf.view instanceof GtdStatisticsView) leaf.view.refreshUsage();
    return leaf;
  }

  private async showOnBoard(actionId: string): Promise<void> {
    const leaf = await this.activateView(BOARD_VIEW_TYPE);
    if (leaf.view instanceof ActionBoardView) leaf.view.pin(actionId);
  }

  private async showContext(context: string): Promise<void> {
    const leaf = await this.activateView(BOARD_VIEW_TYPE);
    if (leaf.view instanceof ActionBoardView) leaf.view.showContext(context);
  }

  /** The board that lists what lacks a detail; its own view is back once the list is closed. */
  private async showMissing(detail: MissingDetail): Promise<void> {
    const leaf = await this.activateView(detail === "outcome" ? PROJECTS_VIEW_TYPE : BOARD_VIEW_TYPE);
    if (detail === "outcome") {
      if (leaf.view instanceof GtdProjectsView) leaf.view.showMissingOutcomes();
    } else if (leaf.view instanceof ActionBoardView) leaf.view.showMissing(detail);
  }

  /** Opens a list with the focus in it, so its keys work at once. */
  private async openList(type: string): Promise<void> {
    const { view } = await this.activateView(type);
    if (!Platform.isMobile && (view instanceof GtdFeedsView || view instanceof ActionBoardView || view instanceof GtdProjectsView)) view.focusList();
  }

  private async openInbox(): Promise<void> {
    const leaf = await this.activateView(INBOX_VIEW_TYPE);
    if (leaf.view instanceof GtdInboxView) leaf.view.focusList();
  }

  private async processInbox(itemId?: string): Promise<void> {
    const leaf = await this.activateView(INBOX_VIEW_TYPE);
    if (leaf.view instanceof GtdInboxView) leaf.view.startProcessing(itemId);
  }

  /** Asks for one line of text. A dismissed prompt answers with `""` rather than hanging. */
  private promptForText(title: string, placeholder: string, value = ""): Promise<string> {
    return new Promise<string>((resolve) => {
      let answered = false;
      new ElmModal(this.services, { kind: "prompt", title, placeholder, value }, {
        onPrompt: (value) => {
          answered = true;
          resolve(value);
        },
        onDismissed: () => {
          if (!answered) resolve("");
        },
      }).open();
    });
  }

  /**
   * Reports an import in the terms that matter: what arrived, and what was held back.
   *
   * A baseline is called out explicitly, because "nothing was imported" is the
   * correct outcome on a mailbox's first sync and looks like a failure otherwise.
   */
  private async importMailWithNotice(): Promise<void> {
    if (!this.settings.mail.enabled) return void new Notice("Email import is switched off in Dragonglass settings.");
    if (!this.mail.available()) return void new Notice("Email can only be imported on the desktop app.");
    try {
      const result = await this.mail.importAll();
      new Notice(describeImport(result, this.mail.getStatus().error ?? ""), 10_000);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Email could not be imported.");
    }
  }

  private async syncLinearWithNotice(): Promise<void> {
    if (!this.settings.linear.enabled) return void new Notice("Linear is switched off in Dragonglass settings.");
    try {
      new Notice(describeLinearSync(await this.linear.sync()), 10_000);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Linear could not be read.");
    }
  }

  private async syncGithubWithNotice(): Promise<void> {
    if (!this.settings.github.enabled) return void new Notice("GitHub is switched off in Dragonglass settings.");
    try {
      new Notice(describeGithubSync(await this.github.sync()), 10_000);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "GitHub could not be read.");
    }
  }

  private async fetchFeedsWithNotice(): Promise<void> {
    if (!this.settings.feeds.enabled) return void new Notice("Feeds are switched off in Dragonglass settings.");
    const result = await this.feeds.fetchAll();
    new Notice(result.added ? `Fetched ${result.added} new Feed Item${result.added === 1 ? "" : "s"}.` : "No new Feed Items.");
  }

  private async openProjectIssues(): Promise<void> {
    const leaf = await this.activateView(PROJECTS_VIEW_TYPE);
    if (leaf.view instanceof GtdProjectsView) leaf.view.showIssues();
  }

  private async openProjectDetail(id: string): Promise<void> {
    const leaf = await this.activateView(PROJECTS_VIEW_TYPE);
    if (leaf.view instanceof GtdProjectsView) leaf.view.showProject(id);
  }
}

/**
 * The Sitting sound settings as saved, or as the first ticking switch saved them
 * (`tickSound`, `tickVolume`), which ticking-on carries over from.
 */
function sittingSound(saved: unknown, defaults: SittingSettings): Pick<SittingSettings, "sound" | "soundFolder" | "soundVolume"> {
  const value = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  const volume = Number.isInteger(value.soundVolume) ? value.soundVolume : value.tickVolume;
  return {
    sound: (SITTING_SOUNDS as readonly unknown[]).includes(value.sound)
      ? value.sound as SittingSound
      : value.tickSound === true ? "ticking" : defaults.sound,
    soundFolder: typeof value.soundFolder === "string" && normalizeVaultPath(value.soundFolder)
      ? normalizeVaultPath(value.soundFolder)
      : defaults.soundFolder,
    soundVolume: Number.isInteger(volume) && (volume as number) >= 0 && (volume as number) <= 100 ? volume as number : defaults.soundVolume,
  };
}

/** Repairs an account read back from the data file, so one bad field cannot break start-up. */
function migrateMailAccount(account: MailAccountSettings): MailAccountSettings {
  return {
    ...account,
    id: typeof account?.id === "string" && account.id ? account.id : createUlid(),
    label: typeof account?.label === "string" && account.label.trim() ? account.label : "Mail",
    host: typeof account?.host === "string" ? account.host.trim() : "",
    port: normalizeMailPort(account?.port),
    user: typeof account?.user === "string" ? account.user.trim() : "",
    mailboxes: Array.isArray(account?.mailboxes)
      ? account.mailboxes.filter((mailbox): mailbox is string => typeof mailbox === "string" && mailbox.trim().length > 0)
      : [],
    criterion: typeof account?.criterion === "string" && account.criterion.trim() ? account.criterion.trim() : "ALL",
    archiveMailbox: typeof account?.archiveMailbox === "string" ? account.archiveMailbox.trim() : "",
    appleMailLink: account?.appleMailLink === true,
    enabled: account?.enabled !== false,
  };
}

function isStringMap(value: unknown): value is Record<string, string> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
    && Object.values(value as Record<string, unknown>).every((entry) => typeof entry === "string");
}

function quotedTitles(projects: readonly Project[]): string {
  return projects.map((project) => `“${project.title}”`).join(", ");
}

/**
 * Reads the checklist settings. Settings saved before there was a Focus Reset checklist get the
 * one in the checklists folder, which is only offered once that note exists.
 */
function checklistSettings(saved: Partial<ChecklistSettings> | undefined, defaults: ChecklistSettings): ChecklistSettings {
  const directory = normalizeVaultPath(saved?.directory ?? "") || defaults.directory;
  return {
    directory,
    storePath: normalizeVaultPath(saved?.storePath ?? "") || defaults.storePath,
    daily: typeof saved?.daily === "string" ? normalizeVaultPath(saved.daily) : "",
    focusReset: typeof saved?.focusReset === "string"
      ? normalizeVaultPath(saved.focusReset)
      : normalizeVaultPath(`${directory}/Focus Reset.md`),
  };
}
