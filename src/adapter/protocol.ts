import type { NotePreview } from "../domain/mail-note";
import { DECISION_CHOICES, type Decision, type DecisionChoice } from "../domain/decisions";
import { isViewLinkName, type ViewLinkName } from "../domain/view-links";
import {
  PROTOCOL_VERSION,
  isOneOf,
  isRecord,
  isStringArray,
  parserFor,
  type CommandValidator,
  type ElmClosedEvent,
  type ElmCommandResultEvent,
} from "obsidian-elm-kit";
import { ageSuggestion, openFor } from "../domain/action-age";
import { inboxCreatedTime } from "../domain/inbox-processing";
import { isEstimate } from "../domain/estimate";
import type { Upkeep } from "../domain/upkeep";
import { CLEANUP_ANSWERS, type CleanupAnswer, type CleanupOffer } from "../domain/cleanup";
import type { FeedStoreData } from "../domain/feed";
import { SITTING_OUTCOMES, type SittingOutcome, type SittingStore } from "../domain/sitting";
import { isSavedView } from "../domain/saved-views";
import { isChatEffort, type ChatEffort } from "../domain/chat";
import type { TodaySuggestions } from "../domain/next-move";
import type { TodayLine } from "../domain/already-today";
import type { Feelings, Scale } from "../domain/check-in";
import { TIME_CHOICES, type TimeChoice } from "../domain/commitments";
import type { Celebration, Progress } from "../domain/progress";
import type { Statistics } from "../domain/statistics";
import type { PlanPart, PlanStep, ProjectPlan } from "../domain/project-plan";
import { ITEM_KINDS, type ProcessingRequest } from "../domain/processing-partner";
import {
  MARK_STATES,
  SHORT_CHECKLIST_ITEMS,
  checklistItems,
  lastFinished,
  openRun,
  repeatedlySkipped,
  type ChecklistBlock,
  type ChecklistRun,
  type ChecklistStore,
  type MarkState,
} from "../domain/checklist";
import { addLocalDays, localDate, localDateTime } from "../utils/date";
import type { WorkBalanceReport } from "../sitting/mite-sync";
import { feedItemAge } from "../domain/feed-triage";
import { isAllDaySchedule } from "../domain/schedule";
import { ACTION_STATUSES, BOARD_PROJECT_STATUSES, ENERGY_LEVELS, SITTING_SOUNDS, PROJECT_STATUSES, type Energy, type Estimate, type SittingSound } from "../domain/types";
import type { ActionDetail, FillIn } from "../domain/missing-details";
import { broughtAlong, focusedProjects, projectInFocus } from "../domain/project-focus";
import type { ProjectReviewHealth, ReviewLook } from "../domain/project-review";
import type { PhysicalInboxState } from "../domain/physical-inbox";
import type { Overview, OverviewProject } from "../domain/overview";
import type { LinearIssueView } from "../domain/linear";
import type {
  Action,
  GtdSettings,
  GtdSnapshot,
  InboxItem,
  InboxItemDecision,
  InboxProcessingInput,
  Project,
  ProjectBoardColumnsBy,
  ProjectBoardSections,
  SavedView,
} from "../domain/types";

/** The envelope's version; the envelope itself (`Kit.Host`, `parserFor`) is obsidian-elm-kit's. */
export const ELM_PROTOCOL_VERSION = PROTOCOL_VERSION;
export type { ElmClosedEvent, ElmCommandEnvelope, ElmCommandResultEvent } from "obsidian-elm-kit";

export interface ElmFileDto {
  path: string;
  name: string;
  basename: string;
  extension: string;
}

export interface ElmActionDto extends Omit<Action, "file"> {
  file: ElmFileDto;
  /**
   * A timed `scheduledStart` as local wall-clock `YYYY-MM-DDTHH:mm`.
   * Only the host knows the vault's zone, so the editor is given the reading it shows.
   */
  scheduledLocal?: string;
  /** How long an old Next Action has been open, and what might get it moving; see `action-age.ts`. */
  openFor?: string;
  ageSuggestion?: string;
  /** The step a Project in focus brings along (`broughtAlong` in `project-focus.ts`). */
  along?: true;
}

export interface ElmProjectDto extends Omit<Project, "file"> {
  file: ElmFileDto;
  /** Active and starred. */
  focus: boolean;
}

export interface ElmProjectMetaDto {
  id: string;
  breadcrumb: string;
  activeSubprojects: number;
  supportFiles: number;
  imageUrl: string;
  actionIssue: string | null;
  /** The one Project an Action would unstick; null without an issue, or when several lack one. */
  issueProjectId: string | null;
  blockers: string[];
  /** The day the Project was created. */
  created: string;
  /** An Active Project whose note has no Desired outcome. */
  missingOutcome: boolean;
  /** The Linear issue this Project is, with its last known status. */
  linear: LinearIssueView | null;
  /** Whether an issue can be linked: Linear is set up on this device. */
  canLinkLinear: boolean;
}

/** One piece of Support Material; see `src/domain/support-material.ts` for how it is grouped. */
export interface ElmSupportItemDto {
  /** Names the item in commands (`supportItemId`). */
  id: string;
  title: string;
  /** `chat` is a conversation note, which also opens in the Chat view; `linked` a file elsewhere in the vault. */
  kind: "note" | "chat" | "image" | "attachment" | "linked" | "link";
  /** The file's path; `""` for a web link, and for a linked file that no longer exists. */
  path: string;
  /** A web link's address, or `""`. */
  url: string;
  /** What a file is, where its kind doesn't say it: its extension, such as `PDF`. */
  extension: string;
  /** The same for a support file wherever it is moved or renamed to; `""` for anything else. */
  fileKey: string;
  /** What stands beside the title: a note's first words, a page's host, a linked file's folder. */
  excerpt: string;
  /** The start of a note as Markdown, for its card. */
  preview: string;
  resourceUrl: string;
  /** When it changed: milliseconds for sorting (0 when unknown) and the day as shown. */
  changed: number;
  changedOn: string;
}

export interface ElmSupportDto {
  sort: ElmSupportSort;
  pinned: ElmSupportItemDto[];
  recent: ElmSupportItemDto[];
  groups: Array<{ key: string; label: string; kind: "loose" | "folder" | "project"; items: ElmSupportItemDto[] }>;
}

export type ElmSupportSort = "recent" | "name";

export interface ElmDiaryEntryDto {
  timestamp: string;
  text: string;
}

/** Agent runs and their costs, for the Project pages; see `src/agent/agent-service.ts`. */
export interface ElmAgentDto {
  /** Whether this device can delegate at all: the desktop app on macOS. */
  available: boolean;
  /** Whether it can hand tasks to an agent on another machine. */
  handoff: boolean;
  /** The Projects a main image is being created for. */
  creatingImages: string[];
  runs: Array<{
    id: string;
    projectId: string;
    /** When the run was started, in this device's time zone: "2026-09-26 14:05". */
    createdAt: string;
    status: string;
    statusText: string;
    costUsd: number | null;
    budgetUsd: number;
    /** "remote" for one on another machine, named in `model`. */
    runtime: string;
    /** For local runs: "loop" or "smolagents". */
    harness: string;
    model: string;
    offline: boolean;
    wholeVault: boolean;
    reportPath: string;
    /** A code run whose open pull request "Update branch" can bring up to date now. */
    canUpdate: boolean;
    questions: Array<{ id: string; question: string; askedAt: string }>;
    /** Newest first; `at` is the time of day in this device's time zone: "14:05:12". */
    activity: Array<{ at: string; kind: string; text: string }>;
    /** Code runs: the repository's name, the branch, and the https links the run published; `""` otherwise. */
    repository: string;
    branch: string;
    pullRequestUrl: string;
    previewUrl: string;
  }>;
  costs: Array<{ projectId: string; own: number; tree: number }>;
}

export interface ElmProjectDetailDto {
  projectId: string;
  /** The `## Purpose` section a plan writes (a Brainstorm session on the Project), or `""`. */
  purpose: string;
  desiredOutcome: string;
  /** A plan's ideas still to organise: the open boxes of its plan notes (`src/domain/project-plan.ts`). */
  ideas: Array<{ path: string; text: string }>;
  /** The later steps of its plans and its sub-projects' plans, in order, each with the Project it is for. */
  steps: Array<{ projectId: string; path: string; text: string }>;
  diary: ElmDiaryEntryDto[];
  support: ElmSupportDto;
}

/** The trees due for a review, and those "Not now" put off until tomorrow. */
export interface ElmReviewQueueDto {
  queue: string[];
  later: string[];
  /** Every active tree, due or not. */
  total: number;
}

/** All active Projects on one page, once a week; see `src/domain/overview.ts`. */
export interface ElmOverviewDto extends Overview {
  due: boolean;
  projects: (OverviewProject & { imageUrl: string })[];
}

export interface ElmReviewLookDto extends ReviewLook {
  /** Whole days since it was last reviewed; 0 when it never was. */
  daysAgo: number;
  imageUrl: string;
}

export interface ElmReviewProjectDataDto {
  projectId: string;
  desiredOutcome: string;
  diary: ElmDiaryEntryDto[];
}

export interface ElmInboxItemDto extends Omit<InboxItem, "file"> {
  file: ElmFileDto;
  resourceUrl: string;
  /** The local time of day it was captured, `HH:mm`, or `""` when unknown (`inboxCreatedTime`). */
  createdTime: string;
}

export interface ElmFeedItemDto {
  key: string;
  title: string;
  link: string;
  /** The discussion page for this Item, when the feed names one separately from `link`. */
  commentsUrl: string;
  published: string;
  /** How old the Item reads on a row, computed by the host so Elm needs no clock. */
  age: string;
  author: string;
  summary: string;
}

export interface ElmFeedDto {
  id: string;
  title: string;
  url: string;
  enabled: boolean;
  /** When this feed was last fetched, or `""`. */
  fetched: string;
  /** Why this feed's last fetch failed, or `""`. */
  error: string;
  items: ElmFeedItemDto[];
}

/**
 * The Feeds surface is fed separately from the GTD snapshot.
 *
 * Feed Items are not vault entities, so they never travel in a snapshot; a fetch
 * that adds two hundred rows must not look like two hundred Projects changing.
 */
export interface ElmFeedsDto {
  protocolVersion: typeof ELM_PROTOCOL_VERSION;
  /** False while the integration is switched off, which is what the empty state explains. */
  enabled: boolean;
  state: "disabled" | "idle" | "fetching" | "success" | "error";
  lastFetch: string;
  error: string;
  /** How many Items the last sweep took, and therefore what Undo would put back. */
  undoCount: number;
  feeds: ElmFeedDto[];
}

/** The running session, with times as epoch milliseconds so Elm can count down without parsing dates. */
export interface ElmActiveSittingDto {
  id: string;
  /** Empty for a session on a checklist run or on the Actions in focus. */
  projectId: string;
  projectTitle: string;
  checklist: { runId: string; path: string } | null;
  /** Spent on the Actions in focus rather than a Project or a checklist. */
  inFocus: boolean;
  intention: string;
  /** Thoughts written down during the session, offered as its reflection. */
  notes: string;
  focusActionIds: string[];
  completedActionIds: string[];
  plannedMinutes: number;
  /** Seconds focused before the current running stretch. */
  focusedBefore: number;
  /** When the current running stretch began, or `null` while paused. */
  resumedAtMs: number | null;
  /** Local wall-clock start, e.g. `14:05`. */
  startedTime: string;
  /** The Project's cover image, shown faintly behind the running screen; empty without one. */
  imageUrl: string;
}

/** A finished session, already placed on the local calendar for grouping. */
export interface ElmSittingSessionDto {
  id: string;
  projectId: string;
  projectTitle: string;
  projectPath: string;
  /** The checklist note a checklist session was spent on. */
  checklistPath: string | null;
  /** Spent on the Actions in focus rather than a Project or a checklist. */
  inFocus: boolean;
  intention: string;
  /** Local `YYYY-MM-DD`. */
  day: string;
  /** Local wall-clock start and end, e.g. `14:05`. */
  startedTime: string;
  endedTime: string;
  focusedMinutes: number;
  status: "completed" | "stopped";
  outcome: SittingOutcome | null;
  reflection: string;
  completedActions: number;
  /** Logged afterwards rather than timed. */
  manual: boolean;
}

export interface ElmSittingDto {
  focusMinutes: number;
  active: ElmActiveSittingDto | null;
  sessions: ElmSittingSessionDto[];
  today: string;
  /** The Monday that starts the current week, local `YYYY-MM-DD`. */
  weekStart: string;
  /** The checklists a session can be spent on. */
  checklists: ElmChecklistChoiceDto[];
  /** The run the running session is spent on, if it is a checklist session. */
  checklistRun: ElmChecklistRunDto | null;
  /** The Focus Reset checklist's path, when it is one of `checklists` (setting `checklists.focusReset`). */
  focusReset: string | null;
  /** What plays while a session runs (setting `sitting.sound`). */
  sound: SittingSound;
  /** The sound folder's name, for the timer's choice. */
  soundFolder: string;
}

export interface ElmChecklistChoiceDto {
  path: string;
  title: string;
  itemCount: number;
}

/** What the Sitting view is told about checklists. */
export interface ElmSittingChecklists {
  choices: ElmChecklistChoiceDto[];
  run: ElmChecklistRunDto | null;
  focusReset: string | null;
}

/** How many finished sessions the view is sent; the log itself keeps more. */
const SITTING_HISTORY_LIMIT = 500;

/** The working time balance for the Sitting History; days are ISO, `checkedTime` is `HH:MM`. */
export type ElmWorkBalanceDto =
  | { state: "off" }
  | { state: "loading" }
  | { state: "error"; message: string }
  | {
    state: "ready";
    balanceMinutes: number;
    through: string | null;
    start: string;
    todayWorkedMinutes: number;
    todayTargetMinutes: number;
    todayOff: string | null;
    unsent: number;
    checkedTime: string;
    refreshing: boolean;
  };

export function elmWorkBalance(report: WorkBalanceReport): ElmWorkBalanceDto {
  if (report.state !== "ready") return report;
  const { balance } = report;
  return {
    state: "ready",
    balanceMinutes: balance.balanceMinutes,
    through: balance.through,
    start: balance.start,
    todayWorkedMinutes: balance.today.workedMinutes,
    todayTargetMinutes: balance.today.targetMinutes,
    todayOff: balance.today.off,
    unsent: report.unsent,
    checkedTime: localDateTime(report.checkedAt).slice(11),
    refreshing: report.refreshing,
  };
}

export function elmSitting(
  store: SittingStore,
  focusMinutes: number,
  now = new Date(),
  checklists: ElmSittingChecklists = { choices: [], run: null, focusReset: null },
  sound: { sound: SittingSound; folder: string } = { sound: "off", folder: "" },
): ElmSittingDto {
  const today = localDate(now);
  const active = store.active;
  return {
    focusMinutes,
    active: active
      ? {
        id: active.id,
        projectId: active.projectId,
        projectTitle: active.projectTitle,
        checklist: active.checklist ? { ...active.checklist } : null,
        inFocus: active.inFocus === true,
        intention: active.intention,
        notes: active.notes,
        focusActionIds: [...active.focusActionIds],
        completedActionIds: [...active.completedActionIds],
        plannedMinutes: active.plannedMinutes,
        focusedBefore: active.focusedBefore,
        resumedAtMs: active.resumedAt ? Date.parse(active.resumedAt) : null,
        startedTime: clockTime(active.startedAt),
        // Vault resources stay out of the pure state; the host fills this in.
        imageUrl: "",
      }
      : null,
    sessions: store.sessions.slice(0, SITTING_HISTORY_LIMIT).map((session) => ({
      id: session.id,
      projectId: session.projectId,
      projectTitle: session.projectTitle,
      projectPath: session.projectPath,
      checklistPath: session.checklist?.path ?? null,
      inFocus: session.inFocus === true,
      intention: session.intention,
      day: localDate(new Date(session.startedAt)),
      startedTime: clockTime(session.startedAt),
      endedTime: clockTime(session.endedAt),
      focusedMinutes: Math.round(session.focusedSeconds / 60),
      status: session.status,
      outcome: session.outcome,
      reflection: session.reflection,
      completedActions: session.completedActionIds.length,
      manual: session.manual === true,
    })),
    today,
    weekStart: addLocalDays(today, -((now.getDay() + 6) % 7)),
    checklists: checklists.choices,
    checklistRun: checklists.run,
    focusReset: checklists.focusReset,
    sound: sound.sound,
    soundFolder: sound.folder.slice(sound.folder.lastIndexOf("/") + 1),
  };
}

/** A checklist run, with the note as it is now to show it by. */
export interface ElmChecklistRunDto {
  id: string;
  path: string;
  title: string;
  /** Local `YYYY-MM-DD` and wall-clock time. */
  startedDay: string;
  startedTime: string;
  finished: boolean;
  /** The note's items and the Markdown between them; the recorded items when the note is gone. */
  blocks: ChecklistBlock[];
  noteMissing: boolean;
  marks: Array<{ key: string; state: MarkState }>;
  /** Items marked in this run that are no longer in the note. */
  removed: Array<{ key: string; text: string; state: MarkState }>;
  /** Items skipped in each of the last few runs, to ask whether they are still needed. */
  repeatedlySkipped: string[];
}

export interface ElmChecklistSummaryDto {
  path: string;
  title: string;
  itemCount: number;
  /** The local day a run of it was last finished, or `""`. */
  lastFinished: string;
  openRunId: string | null;
}

export interface ElmChecklistRecentRunDto {
  id: string;
  title: string;
  day: string;
  done: number;
  skipped: number;
  open: number;
}

export interface ElmChecklistsDto {
  directory: string;
  /** The daily checklist's path, or `""`. */
  daily: string;
  dailyDone: boolean;
  today: string;
  /** Past this many items the view suggests shortening a checklist. */
  shortLimit: number;
  checklists: ElmChecklistSummaryDto[];
  recent: ElmChecklistRecentRunDto[];
  run: ElmChecklistRunDto | null;
}

/** A checklist note with its content, as the host read it. */
export interface ChecklistNoteContent {
  path: string;
  title: string;
  blocks: ChecklistBlock[];
}

const RECENT_RUNS = 10;

export function elmChecklistRun(run: ChecklistRun, blocks: ChecklistBlock[] | null, store: ChecklistStore): ElmChecklistRunDto {
  const shown: ChecklistBlock[] = blocks ?? run.items.map((item) => ({ kind: "item", key: item.key, text: item.text, depth: 0 }));
  const current = new Set(checklistItems(shown).map((item) => item.key));
  const recorded = new Map(run.items.map((item) => [item.key, item.text]));
  return {
    id: run.id,
    path: run.path,
    title: run.title,
    startedDay: localDate(new Date(run.startedAt)),
    startedTime: clockTime(run.startedAt),
    finished: run.finishedAt !== null,
    blocks: shown,
    noteMissing: blocks === null,
    marks: Object.entries(run.marks).map(([key, mark]) => ({ key, state: mark.state })),
    removed: Object.entries(run.marks)
      .filter(([key, mark]) => !current.has(key) && mark.state !== "open")
      .map(([key, mark]) => ({ key, text: recorded.get(key) ?? key.replace(/#\d+$/, ""), state: mark.state })),
    repeatedlySkipped: run.finishedAt !== null ? repeatedlySkipped(store, run.path, checklistItems(shown)) : [],
  };
}

export function elmChecklists(
  notes: readonly ChecklistNoteContent[],
  store: ChecklistStore,
  daily: string,
  directory: string,
  shown: ElmChecklistRunDto | null,
  now = new Date(),
): ElmChecklistsDto {
  const today = localDate(now);
  const finishedDay = (run: ChecklistRun | undefined) => (run?.finishedAt ? localDate(new Date(run.finishedAt)) : "");
  return {
    directory,
    daily,
    dailyDone: Boolean(daily) && finishedDay(lastFinished(store, daily)) === today,
    today,
    shortLimit: SHORT_CHECKLIST_ITEMS,
    checklists: notes.map((note) => ({
      path: note.path,
      title: note.title,
      itemCount: checklistItems(note.blocks).length,
      lastFinished: finishedDay(lastFinished(store, note.path)),
      openRunId: openRun(store, note.path)?.id ?? null,
    })),
    recent: store.runs.filter((run) => run.finishedAt !== null).slice(0, RECENT_RUNS).map((run) => {
      const state = (key: string) => run.marks[key]?.state ?? "open";
      return {
        id: run.id,
        title: run.title,
        day: finishedDay(run),
        done: run.items.filter((item) => state(item.key) === "done").length,
        skipped: run.items.filter((item) => state(item.key) === "skipped").length,
        open: run.items.filter((item) => state(item.key) === "open").length,
      };
    }),
    run: shown,
  };
}

function clockTime(timestamp: string): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export interface ElmSnapshotDto {
  protocolVersion: typeof ELM_PROTOCOL_VERSION;
  revision: number;
  today: string;
  inboxItems: ElmInboxItemDto[];
  actions: ElmActionDto[];
  projects: ElmProjectDto[];
  issues: Array<{ path: string; message: string; kind: string }>;
  settings: ElmSettingsDto;
}

export interface ElmSettingsDto {
  showProjectBoardImages: boolean;
  projectBoardColumnsBy: ProjectBoardColumnsBy;
  projectBoardSections: ProjectBoardSections;
  defaultActionStatus: Action["status"];
  showDoneColumn: boolean;
  projectBoardColumns: Project["status"][];
  savedViews: SavedView[];
  activeSavedViewId: string | null;
  defaultDurationMinutes: number;
  /** The context of the reading list (`feeds.readingContext`). */
  readingContext: string;
}

/** The Feeds payload, built from the store and the fetcher's status. */
export function elmFeeds(
  store: FeedStoreData,
  status: { state: ElmFeedsDto["state"]; lastFetch?: string; error?: string },
  options: { enabled: boolean; undoCount: number; now?: Date },
): ElmFeedsDto {
  const now = options.now ?? new Date();
  return {
    protocolVersion: ELM_PROTOCOL_VERSION,
    enabled: options.enabled,
    state: status.state,
    // Local time for reading; the view writes it the German way.
    lastFetch: status.lastFetch ? localDateTime(new Date(status.lastFetch)) : "",
    error: status.error ?? "",
    undoCount: options.undoCount,
    feeds: store.sources.map((source) => {
      const state = store.states[source.id];
      return {
        id: source.id,
        title: source.title,
        url: source.url,
        enabled: source.enabled,
        fetched: state?.fetched ?? "",
        error: state?.error ?? "",
        items: (state?.unread ?? []).map((item) => ({
          key: item.key,
          title: item.title,
          link: item.link,
          commentsUrl: item.commentsUrl,
          published: item.published,
          age: feedItemAge(item.published, now),
          author: item.author,
          summary: item.summary,
        })),
      };
    }),
  };
}

export function elmSnapshot(
  snapshot: GtdSnapshot,
  settings: GtdSettings,
  today: string,
  resourceUrl: (file: InboxItem["file"]) => string = () => "",
): ElmSnapshotDto {
  const along = broughtAlong(focusedProjects(snapshot));
  return {
    protocolVersion: ELM_PROTOCOL_VERSION,
    revision: snapshot.revision,
    today,
    inboxItems: snapshot.inboxItems.map((item) => ({
      ...item,
      file: fileDto(item.file),
      resourceUrl: resourceUrl(item.file),
      createdTime: inboxCreatedTime(item, item.file.stat?.ctime),
    })),
    actions: snapshot.actions.map((action) => ({
      ...action,
      file: fileDto(action.file),
      ...(action.scheduledStart && !isAllDaySchedule(action.scheduledStart)
        ? { scheduledLocal: dateTimeLocal(action.scheduledStart) }
        : {}),
      ...withAge(action, today),
      ...(along.has(action.id) ? { along: true as const } : {}),
    })),
    projects: snapshot.projects.map((project) => ({ ...project, file: fileDto(project.file), focus: projectInFocus(project) })),
    issues: snapshot.issues.map((issue) => ({ ...issue })),
    settings: {
      showProjectBoardImages: settings.showProjectBoardImages,
      projectBoardColumnsBy: settings.projectBoardColumnsBy,
      projectBoardSections: settings.projectBoardSections,
      defaultActionStatus: settings.defaultActionStatus,
      showDoneColumn: settings.showDoneColumn,
      projectBoardColumns: [...settings.projectBoardColumns],
      savedViews: structuredClone(settings.savedViews),
      activeSavedViewId: settings.activeSavedViewId,
      defaultDurationMinutes: settings.googleCalendar.defaultDurationMinutes,
      readingContext: settings.feeds.readingContext.trim() || "Read/Review",
    },
  };
}

function withAge(action: Action, today: string): Pick<ElmActionDto, "openFor" | "ageSuggestion"> {
  const age = openFor(action, today);
  const suggestion = ageSuggestion(action, today);
  return { ...(age ? { openFor: age } : {}), ...(suggestion ? { ageSuggestion: suggestion } : {}) };
}

/** The `datetime-local` reading of an absolute timestamp, or empty when it is not one. */
function dateTimeLocal(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fileDto(file: Action["file"] | Project["file"]): ElmFileDto {
  return {
    path: file.path,
    name: file.name,
    basename: file.basename,
    extension: file.extension,
  };
}

/** What a Scheduled Action reserves, as the Elm editor stated it. */
export type ElmScheduleInput =
  | { kind: "all-day"; date: string }
  | { kind: "timed"; localStart: string; durationMinutes: number };

export interface ElmNewActionInput {
  title: string;
  status: Action["status"];
  projectId?: string;
  context: string;
  /** Empty or missing: no mode. */
  mode?: string;
  /** Puts the new Action in focus. */
  focus?: boolean;
  /** Empty or missing: normal energy. */
  energy?: Energy | "";
  /** Empty or missing: no due date. */
  due?: string;
  waitingSince?: string;
  followUp?: string;
  /** Minutes, one of `ESTIMATE_MINUTES`. */
  estimate?: number;
  schedule?: ElmScheduleInput;
}

export interface ElmActionChanges extends Omit<ElmNewActionInput, "projectId" | "followUp" | "estimate" | "energy" | "due"> {
  projectId: string;
  /** Empty clears the energy level. */
  energy: Energy | "";
  /** Minutes, one of `ESTIMATE_MINUTES`; 0 clears the estimate. */
  estimate: number;
  due: string;
  /** Empty clears the follow-up day. */
  followUp: string;
  /** Missing leaves the focus mark as it is. */
  focus?: boolean;
}

/** Inbox processing adds an editor-local schedule which the desktop host resolves to vault time. */
export interface ElmInboxProcessingInput extends Omit<InboxProcessingInput, "scheduledStart" | "durationMinutes"> {
  schedule?: ElmScheduleInput;
}

export type InboxOperation = "next-action" | "file" | "someday" | "backlog";

/** The Project several Items processed together go to: an existing one, a new name, or none. */
export type ElmInboxProject = Pick<InboxProcessingInput, "projectId" | "projectTitle" | "desiredOutcome">;

export interface ElmNewProjectInput {
  title: string;
  status: Project["status"];
  area: string;
  image: string;
  tags: string[];
  desiredOutcome: string;
  parentProjectId?: string;
}

export interface ElmProjectChanges {
  title: string;
  status: Project["status"];
  activateAt: string;
  area: string;
  image: string;
  tags: string[];
  reviewed: string;
  parentProjectId: string;
}

/** One row of a pasted list, normalized so Elm reads Actions and Sub-projects alike. */
export interface ElmImportedRow {
  title: string;
  tags: string[];
  done: boolean;
}

export type ElmNonMenuCommand =
  | { type: "create-action"; projectId?: string }
  | { type: "create-project"; parentProjectId?: string; status: Project["status"] }
  | { type: "set-project-selection"; projectId?: string }
  | { type: "quick-capture" }
  | { type: "open-inbox" }
  | { type: "show-project"; projectId: string }
  | { type: "edit-action"; actionId: string }
  | { type: "set-action-status"; actionId: string; status: Action["status"] }
  | { type: "set-action-priorities"; actionIds: string[] }
  | { type: "update-action"; actionId: string; projectId?: string; context?: string; mode?: string; focus?: boolean }
  /** One detail an Action lacked, chosen in the board's list of those (`missing-details.ts`); taken back with Undo. */
  | { type: "fill-in-detail"; actionId: string; energy?: Energy; mode?: string; estimate?: Estimate }
  | { type: "clear-focus" }
  /** Cancels the reading list's Next Actions past the newest five, after asking. */
  | { type: "limit-reading-list" }
  | { type: "set-focus-only"; on: boolean }
  | { type: "set-quick-wins"; on: boolean }
  | { type: "trash-action"; actionId: string }
  | { type: "delegate-action"; actionId: string }
  /** To an agent on another machine, or to see how far it is. */
  | { type: "delegate-action-to-agent"; actionId: string }
  | { type: "move-action-to-inbox"; actionId: string }
  | { type: "export-project"; projectId: string }
  | { type: "edit-project"; projectId: string }
  | { type: "set-project-status"; projectId: string; status: Project["status"] }
  | { type: "set-project-focus"; projectId: string; focus: boolean }
  | { type: "set-project-area"; projectId: string; area: string }
  | { type: "move-subproject"; projectId: string; status: Project["status"]; beforeId?: string }
  | { type: "trash-project"; projectId: string }
  | { type: "trash-projects"; projectIds: string[] }
  | { type: "batch-project-tags"; projectIds: string[] }
  | { type: "batch-project-parent"; projectIds: string[] }
  | { type: "project-dependencies"; projectId: string }
  | { type: "import-actions"; projectId: string }
  | { type: "import-subprojects"; projectId: string }
  | { type: "load-project-detail"; projectId: string }
  | { type: "link-project-file"; projectId: string }
  | { type: "add-project-link"; projectId: string; url: string; title: string }
  | { type: "set-desired-outcome"; projectId: string; body: string }
  | { type: "add-diary-entry"; projectId: string; body: string }
  | { type: "create-support-note"; projectId: string; title: string }
  /** Asks for a name, then creates the group. */
  | { type: "create-support-group"; projectId: string }
  | { type: "show-support-menu"; projectId: string; itemId: string; x: number; y: number }
  | { type: "show-support-group-menu"; projectId: string; group: string; x: number; y: number }
  /** Drops an item on a group (`group` is its key, or "pinned"), before another pinned one if named. */
  | { type: "move-support-item"; projectId: string; itemId: string; group: string; beforeId?: string }
  | { type: "move-support-group"; projectId: string; group: string; before?: string }
  | { type: "set-support-sort"; sort: ElmSupportSort }
  | { type: "read-support-note"; projectId: string; path: string }
  | { type: "update-support-note"; projectId: string; path: string; body: string }
  | {
    type: "save-project-preferences";
    columns: Project["status"][];
    showImages: boolean;
    columnsBy: ProjectBoardColumnsBy;
    sections: ProjectBoardSections;
  }
  | { type: "review-someday-project"; projectId: string; activateAt: string }
  | { type: "open-someday-review" }
  | { type: "open-sitting"; projectId: string }
  | { type: "delegate-project"; projectId: string }
  | { type: "answer-agent-question"; runId: string; questionId: string; answer: string }
  | { type: "stop-agent-run"; runId: string }
  | { type: "rerun-agent-run"; runId: string }
  | { type: "update-code-run"; runId: string }
  // Planning a Project: opens the Brainstorm view on it, from the Project page.
  | { type: "plan-project"; projectId: string }
  // A new chat about a Project: the Chat view with it attached, saved in its support folder.
  | { type: "chat-about-project"; projectId: string }
  /** Has Codex draw the Project's main image, on the ChatGPT plan. */
  | { type: "create-project-image"; projectId: string }
  | { type: "link-linear-issue"; projectId: string }
  | { type: "unlink-linear-issue"; projectId: string }
  // Turns one of a plan's ideas into an Action, a Sub-project or Someday, or ticks it off.
  | { type: "organise-idea"; projectId: string; path: string; text: string; as: "action" | "subproject" | "someday" | "done" }
  | { type: "delete-agent-run"; runId: string }
  | { type: "start-sitting"; projectId: string; intention: string; focusActionIds: string[]; minutes: number }
  | { type: "pause-sitting" }
  | { type: "resume-sitting" }
  | { type: "finish-sitting"; outcome: SittingOutcome | null; reflection: string }
  /** `start` is local wall-clock time, `YYYY-MM-DDTHH:MM`. */
  | { type: "log-sitting"; projectId: string; start: string; minutes: number; intention: string; outcome: SittingOutcome | null; reflection: string }
  | { type: "discard-sitting" }
  | { type: "set-sitting-notes"; notes: string }
  | { type: "set-sitting-sound"; sound: SittingSound }
  /** Reads the working time balance from mite again. */
  | { type: "refresh-work-balance" }
  | { type: "complete-sitting-action"; actionId: string }
  | { type: "start-checklist-sitting"; path: string; intention: string; minutes: number }
  | { type: "start-focus-sitting"; intention: string; focusActionIds: string[]; minutes: number }
  | { type: "open-checklist-sitting"; path: string }
  | { type: "open-checklist-run"; runId: string }
  | { type: "start-checklist-run"; path: string }
  | { type: "show-checklist-run"; runId: string | null }
  | { type: "mark-checklist-item"; runId: string; key: string; state: MarkState }
  | { type: "finish-checklist-run"; runId: string }
  | { type: "discard-checklist-run"; runId: string }
  | { type: "capture-from-checklist"; path: string; text: string }
  /** Chat (`src/chat/chat-service.ts`): sign in to the ChatGPT plan on this device. */
  | { type: "chat-sign-in" }
  | { type: "open-chat"; path: string }
  | { type: "new-chat" }
  /** A question to the conversation at `path`, or to a new one for an empty path. */
  | { type: "send-chat"; path: string; text: string; model: string }
  | { type: "retry-chat"; path: string; model: string }
  | { type: "stop-chat" }
  | { type: "set-chat-model"; model: string }
  | { type: "set-chat-effort"; effort: ChatEffort | "" }
  /** Picks a note to attach to the conversation at `path` (empty: the one not saved yet). */
  | { type: "attach-chat-note"; path: string }
  | { type: "detach-chat-note"; path: string; link: string }
  /** Picks a Project, then moves the chat into its support folder with the Project attached. */
  | { type: "move-chat-to-project"; path: string }
  /** "What to do next?" (`src/adapter/elm-next-move.ts`): gathers the suggestions again for an energy level, time, mode and contexts; recorded only once something is taken or set aside. */
  | { type: "quick-look"; energy: "low" | "normal" | "high"; available: TimeChoice; mode: string; contexts: string[] }
  /** "Too much": a few small things instead of the rules' column (`calmRank`), or back to it. */
  | { type: "calm"; on: boolean }
  /** Records the suggestion as chosen (`wildcard` for the model's own one) and opens what it points at; an Action stays in the view. */
  | { type: "take-suggestion"; checkInId: string; id: string }
  | { type: "dismiss-suggestion"; checkInId: string; id: string }
  /** Marks a suggested Action done, with Undo. */
  | { type: "finish-suggestion"; checkInId: string; id: string }
  /** Opens a suggested Action where it lives: its Project page, the board, or Brainstorm. */
  | { type: "open-suggestion"; id: string }
  /** Gathers the suggestions again for the same check-in and asks the model once more. */
  | { type: "rank-again" }
  /** Opens the check-in dialog. */
  | { type: "new-check-in" }
  /** Opens the list "Fill in details" names, or sets the card aside; either way it is gone for the day. */
  | { type: "open-fill-in" }
  | { type: "dismiss-fill-in" }
  /** Today and Decide (`src/adapter/elm-today.ts`): one decision made, with the words and context it asked for. */
  | { type: "decide"; key: string; choice: DecisionChoice; words: string; context: string }
  /** "Not now": asks again tomorrow. */
  | { type: "put-off-decision"; key: string }
  /** Whether the tray on the desk is empty, or that is left for tomorrow; `words` is one more thing from it for the Inbox. */
  | { type: "answer-physical-inbox"; empty: boolean; words: string }
  /** Chooses photos and saves each as an Inbox Item; answers how many. */
  | { type: "add-photos" }
  /** Takes back the latest decision, then the one before it. */
  | { type: "undo-decision" }
  | { type: "open-view"; view: ViewLinkName }
  /** "What to do next?" on the suggestion tapped on Today, or on its own first one when `id` is empty. */
  | { type: "open-today-suggestion"; id: string }
  /** Opens the piece of upkeep Today offers, other than a decision, which Today asks itself. */
  | { type: "open-upkeep" }
  /** The spot Today offers to clean: cleaned, fine already, or left for tomorrow. */
  | { type: "answer-cleanup"; spot: string; answer: CleanupAnswer }
  /** Starts the Sitting suggested on Today: the Action is what it is about. */
  | { type: "start-action-sitting"; actionId: string; minutes: number }
  /** Files the Sitting on one Action, and marks the Action done if it is. */
  | { type: "finish-action-sitting"; done: boolean }
  /** The Action board with only this context. */
  | { type: "open-context"; context: string }
  | { type: "load-review-project"; projectId: string }
  | { type: "put-off-review"; projectId: string }
  | { type: "leave-review" }
  | { type: "open-overview" }
  | { type: "finish-overview" }
  | { type: "park-project"; projectId: string }
  | { type: "unpark-project"; projectId: string }
  | { type: "create-review-action"; title: string; projectId: string; context: string; mode?: string }
  | { type: "complete-project-review"; projectId: string; desiredOutcome?: string; activeProjectIds: string[] }
  | { type: "move-review-to-someday"; projectId: string; desiredOutcome?: string; activeProjectIds: string[] }
  | { type: "complete-review-project"; projectId: string; desiredOutcome?: string }
  | { type: "save-brainstorm"; actionId: string; ideas: string; desiredOutcome?: string; purpose?: string }
  | { type: "save-project-brainstorm"; projectId: string; purpose: string; desiredOutcome: string; ideas: string }
  | { type: "save-standalone-brainstorm"; topic: string; ideas: string }
  // A whole plan made from a Brainstorm session (`src/domain/project-plan.ts`), for a new Project or an existing one.
  | { type: "save-plan"; plan: ProjectPlan }
  | { type: "shuffle-brainstorm-words" }
  // Images and a note excerpt for a Brainstorm session, from the Project's material when `projectId` isn't empty.
  | { type: "brainstorm-material"; projectId: string }
  | { type: "focus-brainstorm-ideas"; start: number; end: number }
  | { type: "suggest-brainstorm-ideas"; topic: string; desiredOutcome: string; ideas: string; offered: string[] }
  | { type: "open-file"; path: string }
  /** Opens a conversation note in the Chat view (from Support Material). */
  | { type: "show-chat"; path: string }
  | { type: "read-inbox-body"; itemId: string }
  | { type: "trash-inbox-item"; itemId: string }
  | { type: "trash-inbox-items"; itemIds: string[] }
  | { type: "process-inbox"; itemId: string; operation: InboxOperation; input: ElmInboxProcessingInput }
  | { type: "combine-inbox-items"; itemIds: string[]; operation: InboxOperation; input: ElmInboxProcessingInput }
  | { type: "process-inbox-items"; project: ElmInboxProject; decisions: Array<InboxItemDecision | { itemId: string; role: "delete" }> }
  | { type: "open-mail"; itemId: string }
  | { type: "review-pull-request"; itemId: string }
  | { type: "read-newsletter"; itemId: string }
  | { type: "create-linear-project"; itemId: string }
  | { type: "read-desired-outcome"; projectId: string }
  | { type: "show-project-issues" }
  | { type: "suggest-processing"; request: ProcessingRequest }
  | { type: "transcribe-inbox-item"; itemId: string }
  /** Reads the text in a photo; answers with it. */
  | { type: "read-photo-text"; itemId: string }
  /** The text as corrected; it goes where the photo goes. */
  | { type: "keep-photo-text"; itemId: string; text: string }
  | { type: "save-new-action"; input: ElmNewActionInput }
  | { type: "save-action"; actionId: string; changes: ElmActionChanges }
  | { type: "schedule-action"; actionId: string; schedule: ElmScheduleInput }
  | { type: "convert-action-to-subproject"; actionId: string; title: string; parentProjectId: string }
  | { type: "save-new-project"; input: ElmNewProjectInput }
  | { type: "save-project"; projectId: string; changes: ElmProjectChanges }
  | { type: "add-project-tags"; projectIds: string[]; tags: string[] }
  | { type: "set-projects-parent"; projectIds: string[]; parentProjectId: string }
  | { type: "set-project-blockers"; projectId: string; blockedByProjectIds: string[] }
  | { type: "parse-import-list"; kind: ElmImportKind; text: string }
  | { type: "import-action-list"; projectId?: string; text: string }
  | { type: "import-subproject-list"; parentProjectId: string; text: string }
  | { type: "capture-inbox-item"; title: string }
  | { type: "submit-prompt"; value: string }
  | { type: "close-modal" }
  | { type: "set-active-saved-view"; savedViewId: string | null }
  | { type: "upsert-saved-view"; view: SavedView; activate: boolean }
  | { type: "delete-saved-view"; savedViewId: string }
  | { type: "prompt"; title: string; placeholder: string }
  | { type: "refresh-feeds" }
  | { type: "add-feed" }
  | { type: "open-settings" }
  | { type: "keep-feed-items"; keys: string[] }
  | { type: "discard-feed-items"; keys: string[] }
  | { type: "undo-feed-discard" }
  | { type: "open-link"; url: string }
  | { type: "open-note-link"; link: string; sourcePath: string }
  | { type: "read-feed-item"; key: string; comments: boolean };

export type ElmImportKind = "actions" | "subprojects";

export interface ElmMenuEntry<C> {
  label?: string;
  separator?: boolean;
  command?: C;
  /** The entries of a submenu, which has a label but no command of its own. */
  entries?: ElmMenuEntry<C>[];
}

interface ElmActionBoardMenuCommand {
  type: "show-menu";
  x: number;
  y: number;
  entries: ElmMenuEntry<Exclude<ElmActionBoardCommand, ElmActionBoardMenuCommand>>[];
}

interface ElmProjectsMenuCommand {
  type: "show-menu";
  x: number;
  y: number;
  entries: ElmMenuEntry<Exclude<ElmProjectsCommand, ElmProjectsMenuCommand>>[];
}

/**
 * The commands each surface may send. Each list is the one source for both the
 * surface's command type and its runtime allow-list, and `elm-protocol.test.ts`
 * checks it against the constructors the matching `Gtd.Command.*` Elm module uses.
 */
export const SURFACE_COMMANDS = {
  actionBoard: [
    "create-action", "quick-capture", "open-inbox", "show-project", "edit-action", "set-action-status", "update-action",
    "set-action-priorities", "trash-action", "delegate-action", "delegate-action-to-agent", "move-action-to-inbox", "set-active-saved-view", "upsert-saved-view", "delete-saved-view", "prompt",
    "clear-focus", "limit-reading-list", "set-focus-only", "set-quick-wins", "fill-in-detail",
    "show-menu", "open-file", "open-link", "open-note-link",
  ],
  projects: [
    "create-action", "create-project", "set-project-selection", "edit-action", "set-action-status", "trash-action", "delegate-action", "delegate-action-to-agent",
    "update-action", "edit-project", "set-project-status", "set-project-focus", "set-project-area", "move-subproject", "trash-project", "trash-projects", "batch-project-tags",
    "batch-project-parent", "project-dependencies", "import-actions", "import-subprojects", "load-project-detail",
    "link-project-file", "add-project-link", "open-link",
    "set-desired-outcome", "add-diary-entry", "create-support-note", "create-support-group", "show-support-menu", "show-support-group-menu", "move-support-item", "move-support-group", "set-support-sort", "read-support-note",
    "update-support-note", "save-project-preferences", "open-file", "show-chat", "open-someday-review", "open-sitting", "show-menu",
    "delegate-project", "export-project", "answer-agent-question", "stop-agent-run", "rerun-agent-run", "update-code-run", "delete-agent-run", "plan-project", "chat-about-project", "create-project-image", "link-linear-issue", "unlink-linear-issue", "organise-idea",
    "open-note-link",
  ],
  inbox: [
    "quick-capture", "open-file", "read-inbox-body", "trash-inbox-item", "trash-inbox-items", "process-inbox", "combine-inbox-items", "process-inbox-items", "open-mail", "review-pull-request", "read-newsletter", "create-linear-project",
    "read-desired-outcome", "show-project-issues", "suggest-processing", "transcribe-inbox-item", "read-photo-text", "keep-photo-text",
  ],
  feeds: [
    "refresh-feeds", "add-feed", "open-settings", "keep-feed-items", "read-feed-item", "discard-feed-items", "undo-feed-discard", "open-link",
    "open-inbox",
  ],
  projectReview: [
    "load-review-project", "create-review-action", "add-diary-entry", "complete-project-review", "move-review-to-someday", "complete-review-project",
    "trash-project", "create-project", "open-file", "edit-action", "set-action-status", "trash-action", "set-project-status",
    "open-someday-review", "show-project", "put-off-review", "leave-review",
    "finish-overview", "set-project-focus", "park-project", "unpark-project", "capture-inbox-item",
  ],
  brainstorm: [
    "load-project-detail", "save-brainstorm", "save-project-brainstorm", "save-standalone-brainstorm", "save-plan", "shuffle-brainstorm-words", "brainstorm-material",
    "focus-brainstorm-ideas", "show-project", "suggest-brainstorm-ideas", "open-file", "show-chat", "open-link",
    "create-support-note", "create-support-group", "show-support-menu", "show-support-group-menu", "move-support-item", "move-support-group", "set-support-sort", "read-support-note", "update-support-note",
    "link-project-file", "add-project-link",
  ],
  somedayReview: ["set-project-status", "move-subproject", "review-someday-project", "show-project", "open-file"],
  sitting: [
    "start-sitting", "pause-sitting", "resume-sitting", "finish-sitting", "discard-sitting", "log-sitting", "set-sitting-notes",
    "complete-sitting-action", "show-project", "start-checklist-sitting", "start-focus-sitting", "mark-checklist-item", "open-checklist-run",
    "set-sitting-sound", "refresh-work-balance", "open-link", "open-note-link",
    // The session's Support Material, as on the Project page (`src/adapter/project-detail.ts`).
    "open-file", "show-chat", "create-support-note", "create-support-group", "show-support-menu", "show-support-group-menu", "move-support-item", "move-support-group", "set-support-sort", "read-support-note", "update-support-note",
    "link-project-file", "add-project-link",
  ],
  checklists: [
    "start-checklist-run", "show-checklist-run", "mark-checklist-item", "finish-checklist-run", "discard-checklist-run",
    "capture-from-checklist", "open-checklist-sitting", "open-file",
  ],
  chat: [
    "chat-sign-in",
    "open-chat",
    "new-chat",
    "send-chat",
    "retry-chat",
    "stop-chat",
    "set-chat-model",
    "set-chat-effort",
    "attach-chat-note",
    "detach-chat-note",
    "move-chat-to-project",
    "open-file",
  ],
  nextMove: ["quick-look", "calm", "take-suggestion", "dismiss-suggestion", "finish-suggestion", "open-suggestion", "open-link", "open-note-link", "rank-again", "new-check-in", "open-fill-in", "dismiss-fill-in"],
  today: ["create-action", "decide", "put-off-decision", "undo-decision", "answer-physical-inbox", "add-photos", "read-photo-text", "keep-photo-text", "open-file", "open-view", "open-overview", "open-today-suggestion", "open-upkeep", "answer-cleanup", "start-action-sitting", "finish-action-sitting", "pause-sitting", "resume-sitting", "open-context", "capture-inbox-item", "set-action-status", "edit-action", "open-mail"],
  modals: [
    "save-new-action", "save-action", "schedule-action", "convert-action-to-subproject", "save-new-project", "save-project",
    "trash-project", "add-project-tags", "set-projects-parent", "set-project-blockers", "parse-import-list",
    "import-action-list", "import-subproject-list", "capture-inbox-item", "submit-prompt", "close-modal",
  ],
} as const satisfies Record<string, readonly (ElmNonMenuCommand["type"] | "show-menu")[]>;

type SurfaceCommand<S extends keyof typeof SURFACE_COMMANDS> =
  Extract<ElmNonMenuCommand, { type: (typeof SURFACE_COMMANDS)[S][number] }>;

export type ElmActionBoardCommand = SurfaceCommand<"actionBoard"> | ElmActionBoardMenuCommand;
export type ElmProjectsCommand = SurfaceCommand<"projects"> | ElmProjectsMenuCommand;
export type ElmInboxCommand = SurfaceCommand<"inbox">;
export type ElmFeedsCommand = SurfaceCommand<"feeds">;
export type ElmProjectReviewCommand = SurfaceCommand<"projectReview">;
export type ElmBrainstormCommand = SurfaceCommand<"brainstorm">;
export type ElmModalCommand = SurfaceCommand<"modals">;
export type ElmSomedayReviewCommand = SurfaceCommand<"somedayReview">;
export type ElmSittingCommand = SurfaceCommand<"sitting">;
export type ElmChecklistsCommand = SurfaceCommand<"checklists">;
export type ElmChatCommand = SurfaceCommand<"chat">;
export type ElmNextMoveCommand = SurfaceCommand<"nextMove">;
export type ElmTodayCommand = SurfaceCommand<"today">;

export type ElmActionBoardMenuEntry = ElmMenuEntry<Exclude<ElmActionBoardCommand, { type: "show-menu" }>>;
export type ElmProjectsMenuEntry = ElmMenuEntry<Exclude<ElmProjectsCommand, { type: "show-menu" }>>;

export const parseActionBoardCommand = parserFor<ElmActionBoardCommand>(isActionBoardCommand);
export const parseProjectsCommand = parserFor<ElmProjectsCommand>(isProjectsCommand);
export const parseInboxCommand = parserFor<ElmInboxCommand>(isInboxCommand);
export const parseFeedsCommand = parserFor<ElmFeedsCommand>(isFeedsCommand);
export const parseProjectReviewCommand = parserFor<ElmProjectReviewCommand>(isProjectReviewCommand);
export const parseBrainstormCommand = parserFor<ElmBrainstormCommand>(isBrainstormCommand);
export const parseModalCommand = parserFor<ElmModalCommand>(isModalCommand);
export const parseSomedayReviewCommand = parserFor<ElmSomedayReviewCommand>(
  (value): value is ElmSomedayReviewCommand => isSurfaceCommand(value, SOMEDAY_REVIEW_COMMANDS),
);
export const parseSittingCommand = parserFor<ElmSittingCommand>(
  (value): value is ElmSittingCommand => isSurfaceCommand(value, SITTING_COMMANDS),
);
export const parseChecklistsCommand = parserFor<ElmChecklistsCommand>(
  (value): value is ElmChecklistsCommand => isSurfaceCommand(value, CHECKLISTS_COMMANDS),
);
export const parseChatCommand = parserFor<ElmChatCommand>(
  (value): value is ElmChatCommand => isSurfaceCommand(value, CHAT_COMMANDS),
);
export const parseNextMoveCommand = parserFor<ElmNextMoveCommand>(
  (value): value is ElmNextMoveCommand => isSurfaceCommand(value, NEXT_MOVE_COMMANDS),
);
export const parseTodayCommand = parserFor<ElmTodayCommand>(
  (value): value is ElmTodayCommand => isSurfaceCommand(value, TODAY_COMMANDS),
);

function isActionBoardCommand(value: unknown): value is ElmActionBoardCommand {
  return isSurfaceCommand(value, ACTION_BOARD_COMMANDS, isActionBoardMenuItemCommand);
}

function isProjectsCommand(value: unknown): value is ElmProjectsCommand {
  return isSurfaceCommand(value, PROJECTS_COMMANDS, isProjectsMenuItemCommand);
}

function isActionBoardMenuItemCommand(value: unknown): value is Exclude<ElmActionBoardCommand, { type: "show-menu" }> {
  return isSurfaceCommand(value, ACTION_BOARD_MENU_COMMANDS);
}

function isProjectsMenuItemCommand(value: unknown): value is Exclude<ElmProjectsCommand, { type: "show-menu" }> {
  return isSurfaceCommand(value, PROJECTS_MENU_COMMANDS);
}

function isProjectPlan(value: unknown): value is ProjectPlan {
  return isRecord(value)
    && [value.projectId, value.title, value.purpose, value.desiredOutcome, value.actionId, value.ideas].every((text) => typeof text === "string")
    && [value.later, value.notes, value.someday, value.undecided].every(isStringArray)
    && Array.isArray(value.next) && value.next.every(isPlanStep)
    && Array.isArray(value.parts) && value.parts.every(isPlanPart)
    && Array.isArray(value.taken) && value.taken.every((idea) => isRecord(idea) && typeof idea.path === "string" && typeof idea.text === "string");
}

function isPlanStep(value: unknown): value is PlanStep {
  return isRecord(value) && typeof value.text === "string" && typeof value.context === "string";
}

function isPlanPart(value: unknown): value is PlanPart {
  return isRecord(value)
    && [value.key, value.projectId, value.title, value.after].every((text) => typeof text === "string")
    && Array.isArray(value.next) && value.next.every(isPlanStep)
    && isStringArray(value.later);
}

function isProcessingRequest(value: unknown): value is ProcessingRequest {
  if (!isRecord(value) || !isRecord(value.item) || !isRecord(value.form)) return false;
  const { item, form } = value;
  return typeof item.title === "string"
    && typeof item.body === "string"
    && ITEM_KINDS.includes(item.kind as ProcessingRequest["item"]["kind"])
    && ["project", "vision", "action", "status", "context"].every((key) => typeof form[key] === "string")
    && isOptionalString(form.mode)
    && typeof form.projectIsNew === "boolean"
    && Array.isArray(value.projects)
    && value.projects.every((project) => isRecord(project) && typeof project.name === "string" && typeof project.status === "string")
    && isStringArray(value.contexts)
    && (value.modes === undefined || isStringArray(value.modes));
}

function isInboxCommand(value: unknown): value is ElmInboxCommand {
  return isSurfaceCommand(value, INBOX_COMMANDS);
}

function isFeedsCommand(value: unknown): value is ElmFeedsCommand {
  return isSurfaceCommand(value, FEEDS_COMMANDS);
}

function isProjectReviewCommand(value: unknown): value is ElmProjectReviewCommand {
  return isSurfaceCommand(value, PROJECT_REVIEW_COMMANDS);
}

function isBrainstormCommand(value: unknown): value is ElmBrainstormCommand {
  return isSurfaceCommand(value, BRAINSTORM_COMMANDS);
}

function isModalCommand(value: unknown): value is ElmModalCommand {
  return isSurfaceCommand(value, MODAL_COMMANDS);
}

const ACTION_BOARD_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.actionBoard);
const ACTION_BOARD_MENU_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.actionBoard.filter((type) => type !== "show-menu"));
const PROJECTS_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.projects);
const PROJECTS_MENU_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.projects.filter((type) => type !== "show-menu"));
const INBOX_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.inbox);
const FEEDS_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.feeds);
const PROJECT_REVIEW_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.projectReview);
const BRAINSTORM_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.brainstorm);
const MODAL_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.modals);
const SOMEDAY_REVIEW_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.somedayReview);
const SITTING_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.sitting);
const CHECKLISTS_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.checklists);
const CHAT_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.chat);
const NEXT_MOVE_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.nextMove);
const TODAY_COMMANDS: ReadonlySet<string> = new Set(SURFACE_COMMANDS.today);

function isSurfaceCommand(value: unknown, allowed: ReadonlySet<string>, nested?: CommandValidator<unknown>): boolean {
  if (!isRecord(value) || typeof value.type !== "string" || !allowed.has(value.type)) return false;
  if (value.type === "show-menu") return nested !== undefined && isMenuCommand(value, nested);
  return isNonMenuCommand(value);
}

function isMenuCommand(value: Record<string, unknown>, commandValidator: CommandValidator<unknown>): boolean {
  return typeof value.x === "number"
    && Number.isFinite(value.x)
    && typeof value.y === "number"
    && Number.isFinite(value.y)
    && Array.isArray(value.entries)
    && value.entries.every((entry) => isMenuEntry(entry, commandValidator));
}

function isMenuEntry(value: unknown, commandValidator: CommandValidator<unknown>): boolean {
  if (!isRecord(value)) return false;
  if (value.separator === true) return value.label === undefined && value.command === undefined;
  if (value.entries !== undefined) {
    return typeof value.label === "string" && value.command === undefined
      && Array.isArray(value.entries) && value.entries.every((entry) => isMenuEntry(entry, commandValidator));
  }
  return typeof value.label === "string" && commandValidator(value.command)
    && isRecord(value.command) && value.command.type !== "show-menu";
}

function isNonMenuCommand(value: unknown): value is ElmNonMenuCommand {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "create-action":
      return value.projectId === undefined || typeof value.projectId === "string";
    case "create-project":
      return (value.parentProjectId === undefined || typeof value.parentProjectId === "string")
        && isOneOf(PROJECT_STATUSES, value.status);
    case "set-project-selection":
      return value.projectId === undefined || typeof value.projectId === "string";
    case "quick-capture":
    case "show-project-issues":
    case "open-inbox":
    case "open-someday-review":
    case "leave-review":
    case "open-overview":
    case "finish-overview":
    case "add-photos":
    case "pause-sitting":
    case "resume-sitting":
    case "discard-sitting":
    case "refresh-work-balance":
      return true;
    case "set-sitting-sound":
      return isOneOf(SITTING_SOUNDS, value.sound);
    case "open-sitting":
    case "delegate-project":
      return typeof value.projectId === "string";
    case "answer-agent-question":
      return typeof value.runId === "string" && typeof value.questionId === "string" && typeof value.answer === "string";
    case "plan-project":
    case "chat-about-project":
    case "create-project-image":
    case "link-linear-issue":
    case "unlink-linear-issue":
      return typeof value.projectId === "string";
    case "organise-idea":
      return typeof value.projectId === "string"
        && typeof value.path === "string"
        && typeof value.text === "string"
        && (value.as === "action" || value.as === "subproject" || value.as === "someday" || value.as === "done");
    case "stop-agent-run":
    case "rerun-agent-run":
    case "update-code-run":
    case "delete-agent-run":
      return typeof value.runId === "string";
    case "start-sitting":
      return typeof value.projectId === "string"
        && typeof value.intention === "string"
        && isStringArray(value.focusActionIds)
        && Number.isInteger(value.minutes)
        && Number(value.minutes) >= 1
        && Number(value.minutes) <= 180;
    case "finish-sitting":
      return (value.outcome === null || isOneOf(SITTING_OUTCOMES, value.outcome)) && typeof value.reflection === "string";
    case "log-sitting":
      return typeof value.projectId === "string"
        && typeof value.start === "string"
        && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.start)
        && Number.isInteger(value.minutes)
        && Number(value.minutes) >= 1
        && Number(value.minutes) <= 180
        && typeof value.intention === "string"
        && (value.outcome === null || isOneOf(SITTING_OUTCOMES, value.outcome))
        && typeof value.reflection === "string";
    case "complete-sitting-action":
      return typeof value.actionId === "string";
    case "start-checklist-sitting":
      return typeof value.path === "string"
        && typeof value.intention === "string"
        && Number.isInteger(value.minutes)
        && Number(value.minutes) >= 1
        && Number(value.minutes) <= 180;
    case "set-sitting-notes":
      return typeof value.notes === "string";
    case "start-focus-sitting":
      return typeof value.intention === "string"
        && isStringArray(value.focusActionIds)
        && Number.isInteger(value.minutes)
        && Number(value.minutes) >= 1
        && Number(value.minutes) <= 180;
    case "open-checklist-sitting":
    case "start-checklist-run":
      return typeof value.path === "string";
    case "show-checklist-run":
      return value.runId === null || typeof value.runId === "string";
    case "open-checklist-run":
    case "finish-checklist-run":
    case "discard-checklist-run":
      return typeof value.runId === "string";
    case "mark-checklist-item":
      return typeof value.runId === "string" && typeof value.key === "string" && isOneOf(MARK_STATES, value.state);
    case "capture-from-checklist":
      return typeof value.path === "string" && typeof value.text === "string";
    case "chat-sign-in":
    case "new-chat":
    case "stop-chat":
      return true;
    case "open-chat":
      return typeof value.path === "string";
    case "send-chat":
      return typeof value.path === "string" && typeof value.text === "string" && typeof value.model === "string";
    case "retry-chat":
      return typeof value.path === "string" && typeof value.model === "string";
    case "set-chat-model":
      return typeof value.model === "string";
    case "set-chat-effort":
      return value.effort === "" || isChatEffort(value.effort);
    case "attach-chat-note":
      return typeof value.path === "string";
    case "move-chat-to-project":
      return typeof value.path === "string" && value.path !== "";
    case "detach-chat-note":
      return typeof value.path === "string" && typeof value.link === "string";
    case "quick-look":
      return isOneOf(["low", "normal", "high"] as const, value.energy) && isOneOf(TIME_CHOICES, value.available)
        && typeof value.mode === "string" && isStringArray(value.contexts);
    case "calm":
      return typeof value.on === "boolean";
    case "take-suggestion":
    case "dismiss-suggestion":
    case "finish-suggestion":
      return typeof value.checkInId === "string" && typeof value.id === "string";
    case "open-suggestion":
      return typeof value.id === "string";
    case "rank-again":
    case "new-check-in":
    case "open-fill-in":
    case "dismiss-fill-in":
      return true;
    case "show-project":
      return typeof value.projectId === "string";
    case "edit-action":
    case "trash-action":
    case "delegate-action":
    case "delegate-action-to-agent":
    case "move-action-to-inbox":
      return typeof value.actionId === "string";
    case "edit-project":
    case "export-project":
    case "trash-project":
    case "project-dependencies":
    case "import-actions":
    case "import-subprojects":
    case "load-project-detail":
    case "link-project-file":
      return typeof value.projectId === "string";
    case "add-project-link":
      return typeof value.projectId === "string" && typeof value.url === "string" && typeof value.title === "string";
    case "set-project-status":
      return typeof value.projectId === "string"
        && isOneOf(PROJECT_STATUSES, value.status);
    case "set-project-focus":
      return typeof value.projectId === "string" && typeof value.focus === "boolean";
    case "set-project-area":
      return typeof value.projectId === "string" && typeof value.area === "string";
    case "move-subproject":
      return typeof value.projectId === "string"
        && isOneOf(BOARD_PROJECT_STATUSES, value.status)
        && (value.beforeId === undefined || typeof value.beforeId === "string");
    case "trash-projects":
    case "batch-project-tags":
    case "batch-project-parent":
      return Array.isArray(value.projectIds) && value.projectIds.every((id) => typeof id === "string");
    case "set-desired-outcome":
    case "add-diary-entry":
      return typeof value.projectId === "string" && typeof value.body === "string";
    case "create-support-note":
      return typeof value.projectId === "string" && typeof value.title === "string";
    case "create-support-group":
      return typeof value.projectId === "string";
    case "show-support-menu":
      return typeof value.projectId === "string" && typeof value.itemId === "string" && Number.isFinite(value.x) && Number.isFinite(value.y);
    case "show-support-group-menu":
      return typeof value.projectId === "string" && typeof value.group === "string" && Number.isFinite(value.x) && Number.isFinite(value.y);
    case "move-support-item":
      return typeof value.projectId === "string" && typeof value.itemId === "string" && typeof value.group === "string"
        && isOptionalString(value.beforeId);
    case "move-support-group":
      return typeof value.projectId === "string" && typeof value.group === "string" && isOptionalString(value.before);
    case "set-support-sort":
      return value.sort === "recent" || value.sort === "name";
    case "read-support-note":
      return typeof value.projectId === "string" && typeof value.path === "string";
    case "update-support-note":
      return typeof value.projectId === "string" && typeof value.path === "string" && typeof value.body === "string";
    case "review-someday-project":
      return typeof value.projectId === "string" && typeof value.activateAt === "string";
    case "save-project-preferences":
      return Array.isArray(value.columns)
        && value.columns.length > 0
        && value.columns.every((status) => isOneOf(BOARD_PROJECT_STATUSES, status))
        && typeof value.showImages === "boolean"
        && (value.columnsBy === "status" || value.columnsBy === "area")
        && ["none", "area", "status"].includes(String(value.sections));
    case "load-review-project":
    case "put-off-review":
    case "park-project":
    case "unpark-project":
    case "read-desired-outcome":
      return typeof value.projectId === "string";
    case "create-review-action":
      return typeof value.title === "string"
        && typeof value.projectId === "string"
        && typeof value.context === "string"
        && isOptionalString(value.mode);
    case "complete-review-project":
      return typeof value.projectId === "string" && isOptionalString(value.desiredOutcome);
    case "complete-project-review":
    case "move-review-to-someday":
      return typeof value.projectId === "string"
        && isOptionalString(value.desiredOutcome)
        && Array.isArray(value.activeProjectIds)
        && value.activeProjectIds.every((id) => typeof id === "string");
    case "save-brainstorm":
      return typeof value.actionId === "string"
        && typeof value.ideas === "string"
        && (value.desiredOutcome === undefined || typeof value.desiredOutcome === "string")
        && (value.purpose === undefined || typeof value.purpose === "string");
    case "save-project-brainstorm":
      return typeof value.projectId === "string"
        && typeof value.purpose === "string"
        && typeof value.desiredOutcome === "string"
        && typeof value.ideas === "string";
    case "save-standalone-brainstorm":
      return typeof value.topic === "string" && typeof value.ideas === "string";
    case "save-plan":
      return isProjectPlan(value.plan);
    case "shuffle-brainstorm-words":
      return true;
    case "brainstorm-material":
      return typeof value.projectId === "string";
    case "suggest-processing":
      return isProcessingRequest(value.request);
    case "keep-photo-text":
      return typeof value.itemId === "string" && typeof value.text === "string";
    case "read-photo-text":
    case "transcribe-inbox-item":
      return typeof value.itemId === "string";
    case "suggest-brainstorm-ideas":
      return typeof value.topic === "string"
        && typeof value.desiredOutcome === "string"
        && typeof value.ideas === "string"
        && isStringArray(value.offered);
    case "focus-brainstorm-ideas":
      return Number.isInteger(value.start)
        && Number.isInteger(value.end)
        && Number(value.start) >= 0
        && Number(value.end) >= Number(value.start);
    case "set-action-status":
      return typeof value.actionId === "string"
        && isOneOf(ACTION_STATUSES, value.status);
    case "set-action-priorities":
      return isStringArray(value.actionIds) && value.actionIds.length > 0;
    case "update-action":
      return typeof value.actionId === "string"
        && (value.projectId === undefined || typeof value.projectId === "string")
        && (value.context === undefined || typeof value.context === "string")
        && (value.mode === undefined || typeof value.mode === "string")
        && isOptionalBoolean(value.focus);
    case "fill-in-detail":
      return typeof value.actionId === "string"
        && [value.energy, value.mode, value.estimate].filter((detail) => detail !== undefined).length === 1
        && (value.energy === undefined || isOneOf(ENERGY_LEVELS, value.energy))
        && (value.mode === undefined || (typeof value.mode === "string" && value.mode.trim() !== ""))
        && (value.estimate === undefined || isEstimate(value.estimate));
    case "clear-focus":
    case "limit-reading-list":
      return true;
    case "set-focus-only":
    case "set-quick-wins":
      return typeof value.on === "boolean";
    case "open-file":
    case "show-chat":
      return typeof value.path === "string";
    case "trash-inbox-items":
      return isStringArray(value.itemIds) && value.itemIds.length > 0;
    case "read-inbox-body":
    case "trash-inbox-item":
    case "open-mail":
    case "review-pull-request":
    case "read-newsletter":
    case "create-linear-project":
      return typeof value.itemId === "string";
    case "process-inbox":
      return typeof value.itemId === "string"
        && isInboxOperation(value.operation)
        && isInboxInput(value.input);
    case "combine-inbox-items":
      return isStringArray(value.itemIds) && value.itemIds.length > 1
        && isInboxOperation(value.operation)
        && isInboxInput(value.input);
    case "process-inbox-items":
      return isInboxInput(value.project)
        && Array.isArray(value.decisions) && value.decisions.length > 0 && value.decisions.every(isInboxItemDecision);
    case "save-new-action":
      return isNewActionInput(value.input);
    case "save-action":
      return typeof value.actionId === "string" && isActionChanges(value.changes);
    case "schedule-action":
      return typeof value.actionId === "string" && isScheduleInput(value.schedule);
    case "convert-action-to-subproject":
      return typeof value.actionId === "string"
        && typeof value.title === "string"
        && typeof value.parentProjectId === "string";
    case "save-new-project":
      return isNewProjectInput(value.input);
    case "save-project":
      return typeof value.projectId === "string" && isProjectChanges(value.changes);
    case "add-project-tags":
      return isStringArray(value.projectIds) && isStringArray(value.tags);
    case "set-projects-parent":
      return isStringArray(value.projectIds) && typeof value.parentProjectId === "string";
    case "set-project-blockers":
      return typeof value.projectId === "string" && isStringArray(value.blockedByProjectIds);
    case "parse-import-list":
      return (value.kind === "actions" || value.kind === "subprojects") && typeof value.text === "string";
    case "import-action-list":
      return typeof value.text === "string" && (value.projectId === undefined || typeof value.projectId === "string");
    case "import-subproject-list":
      return typeof value.parentProjectId === "string" && typeof value.text === "string";
    case "decide":
      return typeof value.key === "string" && isOneOf(DECISION_CHOICES, value.choice)
        && typeof value.words === "string" && typeof value.context === "string";
    case "put-off-decision":
      return typeof value.key === "string";
    case "undo-decision":
    case "open-upkeep":
      return true;
    case "answer-cleanup":
      return typeof value.spot === "string" && CLEANUP_ANSWERS.includes(value.answer as CleanupAnswer);
    case "open-today-suggestion":
      return typeof value.id === "string";
    case "start-action-sitting":
      return typeof value.actionId === "string" && Number.isInteger(value.minutes) && Number(value.minutes) >= 1 && Number(value.minutes) <= 180;
    case "answer-physical-inbox":
      return typeof value.empty === "boolean" && typeof value.words === "string";
    case "finish-action-sitting":
      return typeof value.done === "boolean";
    case "open-view":
      return isViewLinkName(value.view);
    case "open-context":
      return typeof value.context === "string" && value.context.trim() !== "";
    case "capture-inbox-item":
      return typeof value.title === "string";
    case "submit-prompt":
      return typeof value.value === "string";
    case "close-modal":
      return true;
    case "set-active-saved-view":
      return value.savedViewId === null || typeof value.savedViewId === "string";
    case "upsert-saved-view":
      return isSavedView(value.view) && typeof value.activate === "boolean";
    case "delete-saved-view":
      return typeof value.savedViewId === "string";
    case "prompt":
      return typeof value.title === "string" && typeof value.placeholder === "string";
    case "refresh-feeds":
    case "add-feed":
    case "open-settings":
    case "undo-feed-discard":
      return true;
    case "keep-feed-items":
    case "discard-feed-items":
      return isStringArray(value.keys);
    case "open-link":
      return typeof value.url === "string";
    case "open-note-link":
      return typeof value.link === "string" && typeof value.sourcePath === "string";
    case "read-feed-item":
      return typeof value.key === "string" && typeof value.comments === "boolean";
    default:
      return false;
  }
}

function isInboxOperation(value: unknown): value is InboxOperation {
  return ["next-action", "file", "someday", "backlog"].includes(String(value));
}

function isInboxItemDecision(value: unknown): boolean {
  if (!isRecord(value) || typeof value.itemId !== "string") return false;
  if (value.role === "action") return typeof value.action === "string" && typeof value.context === "string";
  return value.role === "idea" || value.role === "note" || value.role === "delete";
}

function isInboxInput(value: unknown): value is ElmInboxProcessingInput {
  return isRecord(value)
    && isOptionalString(value.projectId)
    && isOptionalString(value.projectTitle)
    && isOptionalString(value.desiredOutcome)
    && isOptionalString(value.nextAction)
    && (value.status === undefined || isOneOf(ACTION_STATUSES, value.status))
    && isOptionalString(value.context)
    && isOptionalString(value.mode)
    && (value.energy === undefined || isOneOf(ENERGY_LEVELS, value.energy))
    && (value.estimate === undefined || isEstimate(value.estimate))
    && isOptionalString(value.waitingSince)
    && isOptionalString(value.followUp)
    && isOptionalSchedule(value.schedule)
    && isOptionalBoolean(value.fileOriginal);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isScheduleInput(value: unknown): value is ElmScheduleInput {
  if (!isRecord(value)) return false;
  if (value.kind === "all-day") return typeof value.date === "string";
  return value.kind === "timed"
    && typeof value.localStart === "string"
    && Number.isInteger(value.durationMinutes)
    && Number(value.durationMinutes) > 0;
}

function isOptionalSchedule(value: unknown): boolean {
  return value === undefined || isScheduleInput(value);
}

function isNewActionInput(value: unknown): value is ElmNewActionInput {
  return isRecord(value)
    && typeof value.title === "string"
    && isOneOf(ACTION_STATUSES, value.status)
    && typeof value.context === "string"
    && isOptionalString(value.mode)
    && isOptionalBoolean(value.focus)
    && (value.energy === undefined || value.energy === "" || isOneOf(ENERGY_LEVELS, value.energy))
    && isOptionalString(value.due)
    && (value.projectId === undefined || typeof value.projectId === "string")
    && (value.waitingSince === undefined || typeof value.waitingSince === "string")
    && (value.followUp === undefined || typeof value.followUp === "string")
    && (value.estimate === undefined || value.estimate === 0 || isEstimate(value.estimate))
    && isOptionalSchedule(value.schedule);
}

function isActionChanges(value: unknown): value is ElmActionChanges {
  return isNewActionInput(value)
    && typeof (value as ElmActionChanges).projectId === "string"
    && ((value as ElmActionChanges).energy === "" || isOneOf(ENERGY_LEVELS, (value as ElmActionChanges).energy))
    && ((value as ElmActionChanges).estimate === 0 || isEstimate((value as ElmActionChanges).estimate))
    && typeof (value as ElmActionChanges).due === "string"
    && typeof (value as ElmActionChanges).followUp === "string"
    && isOptionalBoolean((value as ElmActionChanges).focus);
}

function isNewProjectInput(value: unknown): value is ElmNewProjectInput {
  return isRecord(value)
    && typeof value.title === "string"
    && isOneOf(PROJECT_STATUSES, value.status)
    && typeof value.area === "string"
    && typeof value.image === "string"
    && isStringArray(value.tags)
    && typeof value.desiredOutcome === "string"
    && (value.parentProjectId === undefined || typeof value.parentProjectId === "string");
}

function isProjectChanges(value: unknown): value is ElmProjectChanges {
  return isRecord(value)
    && typeof value.title === "string"
    && isOneOf(PROJECT_STATUSES, value.status)
    && typeof value.activateAt === "string"
    && typeof value.area === "string"
    && typeof value.image === "string"
    && isStringArray(value.tags)
    && typeof value.reviewed === "string"
    && typeof value.parentProjectId === "string";
}

export type ElmActionBoardEvent =
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "progress"; progress: Progress }
  /** The picture beside a Project's Actions, by the Project's id; those without one are missing. */
  | { type: "images"; images: Record<string, string> }
  | { type: "celebrate"; celebration: Celebration }
  | { type: "pin-action"; actionId: string }
  | { type: "focus-list" }
  /** Lists the Next Actions lacking this detail in place of the board; its view stays as it was. */
  | { type: "show-missing"; detail: ActionDetail }
  /** Only the Actions of this context, until "Show all" there. */
  | { type: "show-context"; context: string }
  | ElmClosedEvent
  | ElmCommandResultEvent;
export type ElmProjectsEvent =
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "project-meta"; projectMeta: ElmProjectMetaDto[] }
  | { type: "project-detail"; detail: ElmProjectDetailDto }
  | { type: "agent"; agent: ElmAgentDto }
  | { type: "show-project"; projectId: string | null }
  | { type: "show-issues" }
  | { type: "focus-list" }
  /** Lists the Active Projects without a Desired outcome in place of the board. */
  | { type: "show-missing-outcomes" }
  | ElmCommandResultEvent;
export type ElmInboxEvent =
  | ElmClosedEvent
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "focus-list" }
  | { type: "start-processing"; itemId?: string }
  | { type: "project-issues"; count: number }
  /** Whether the processing partner can be asked on this device with the current settings. */
  | { type: "partner-available"; available: boolean }
  /** Whether voice memos can be transcribed on this device with the current settings. */
  | { type: "transcribe-available"; available: boolean }
  | ElmCommandResultEvent;
export type ElmProjectReviewEvent =
  | ElmClosedEvent
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "support-counts"; counts: Array<{ projectId: string; count: number }> }
  | { type: "review-project-data"; data: ElmReviewProjectDataDto }
  | { type: "review-health"; health: ProjectReviewHealth }
  | { type: "review-looks"; looks: ElmReviewLookDto[]; nextDue: string }
  | ({ type: "review-overview" } & ElmOverviewDto)
  /** Shows the overview whatever is due, or goes back to the review. */
  | { type: "show-overview"; shown: boolean }
  | ({ type: "review-queue" } & ElmReviewQueueDto)
  | ElmCommandResultEvent;
export type ElmBrainstormEvent =
  | ElmClosedEvent
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "brainstorm-project-detail"; detail: ElmProjectDetailDto }
  /** Starts a session on a Project: planning it (Purpose, Desired outcome, ideas). */
  | { type: "plan-project"; projectId: string }
  /** Starts a session on an Action that asks to be brainstormed (`isBrainstormTopic`). */
  | { type: "brainstorm-action"; actionId: string }
  | { type: "inspirations"; urls: string[] }
  | ElmCommandResultEvent;
export type ElmFeedsEvent = { type: "feeds"; feeds: ElmFeedsDto } | { type: "focus-list" } | ElmCommandResultEvent;
export type ElmModalEvent = ElmCommandResultEvent;
export type ElmSomedayReviewEvent =
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "checklists"; checklists: ElmReviewChecklistDto[] }
  | ElmCommandResultEvent;

/** A checklist to look over at the end of the Weekly Review. */
export interface ElmReviewChecklistDto {
  path: string;
  title: string;
  /** Local `YYYY-MM-DD` of the last finished run, or `null`. */
  lastRun: string | null;
  /** What the settings use it for, if anything. */
  role: "daily" | "focus-reset" | null;
}
export type ElmSittingEvent =
  | ElmClosedEvent
  | { type: "snapshot"; snapshot: ElmSnapshotDto }
  | { type: "sitting"; sitting: ElmSittingDto }
  | { type: "select-project"; projectId: string }
  | { type: "select-checklist"; path: string }
  /** The running session's Project tree's Support Material: the root and its Active sub-projects. */
  | { type: "session-support"; projects: ElmProjectDetailDto[] }
  | { type: "work-balance"; balance: ElmWorkBalanceDto }
  | ElmCommandResultEvent;
export interface ElmTodaySuggestionsDto {
  sitting: { id: string; actionId: string; title: string; focus: boolean; detail: string; imageUrl: string; minutes: number } | null;
  /** `actionId` is empty for anything but an Action, which can't be ticked off here. */
  other: { id: string; actionId: string; title: string; focus: boolean; detail: string; imageUrl: string; kind: TodaySuggestions["otherKind"] } | null;
  /** In place of `other` when nothing easy is open. */
  upkeep: Pick<Upkeep, "step" | "title" | "detail"> | null;
  /** In place of both when it is time to clean something. */
  cleanup: (Pick<CleanupOffer, "spot"> & { detail: string }) | null;
  /** The check-in says that something easy fits now. */
  easyFits: boolean;
  /** The sleep score they are light for, or `null`. */
  poorNight: number | null;
}

export interface ElmTodaySittingDto {
  title: string;
  project: string;
  /** Whether it is on one Action, which is finished here; any other is wrapped up in the Sitting view. */
  onAction: boolean;
  plannedMinutes: number;
  /** Seconds focused before the current stretch, which began at `resumedAtMs`; `null` while paused. */
  focusedBefore: number;
  resumedAtMs: number | null;
  nowMs: number;
  /** When it ends, or empty while paused. */
  until: string;
}

/** What Today and Decide show; built in `src/adapter/elm-today.ts`. */
export interface ElmTodayDto {
  /** Null in Plain. An empty list means Horizon has no scheduled events. */
  horizon: import("../domain/commitments").HorizonSlot[] | null;
  /** Whether the vault was read yet: before that, nothing waiting means nothing known. */
  read: boolean;
  /** Whether the physical inbox was called empty today, left for tomorrow, or is still to ask about. */
  physicalInbox: PhysicalInboxState;
  /** The open decisions, the one asked now first. */
  decisions: Decision[];
  minutes: number;
  /** How many were put off to a later day, Projects put off in the Project Review among them. */
  putOff: number;
  /** What the note behind the first decision says, in plain words, once it is read. */
  note: NotePreview;
  /** That note's Item when it is an email, which Mail can open; empty otherwise. */
  mailItemId: string;
  /**
   * That Item when it is a picture: its address to show and its path to open, all empty otherwise. `readable`: its text
   * can be read on this device; `text` is what was read already.
   */
  picture: { url: string; path: string; itemId: string; readable: boolean; text: string };
  /** How many chosen photos are still being saved. */
  savingPhotos: number;
  /** The decisions made today since the view opened, the oldest first. */
  log: { title: string; result: string }[];
  /** Whether the latest can be taken back. */
  canUndo: boolean;
  /** `focus` is a star of the Action's own; a ★ in `detail` stands before the Project in focus. `imageUrl` is its Project's picture or empty. */
  forToday: { id: string; title: string; focus: boolean; detail: string; imageUrl: string }[];
  /** The Projects in focus that can't move: `actionId` is what they wait for, empty when a next step is missing. */
  stalled: { projectId: string; actionId: string; title: string; detail: string }[];
  fixed: { time: string; title: string; when: string }[];
  /** Something to sit down to and something else, each `null` when there is nothing; missing while they are gathered. */
  suggestions?: ElmTodaySuggestionsDto;
  /** The running Sitting, which takes the place of the rest. */
  sitting: ElmTodaySittingDto | null;
  /** Why Google Calendar couldn't be read, or empty. */
  calendarProblem: string;
  /** The contexts with Next Actions, the fullest first. */
  contexts: { name: string; count: number }[];
  /** The active Project trees: those to look at today, those looked at within the week, and all. */
  review: { due: number; done: number; total: number };
  /** When all Projects were last seen together; `daysAgo` is -1 before the first time. */
  overview: { due: boolean; daysAgo: number };
  /** Every view and what it is for; `dot` marks one with something waiting. */
  guide: { question: string; views: { view: string; name: string; about: string; dot: boolean }[] }[];
}

export type ElmTodayEvent = { type: "today"; today: ElmTodayDto } | ElmCommandResultEvent;

/** The Statistics view only shows, so nothing but its numbers is sent. */
export type ElmStatisticsEvent = { type: "statistics"; statistics: Statistics };
export type ElmChecklistsEvent = { type: "checklists"; checklists: ElmChecklistsDto } | ElmCommandResultEvent;

/** What the Chat view shows; built in `src/adapter/elm-chat.ts`. */
export interface ElmChatDto {
  /** Whether this device can chat (the desktop app, for now). */
  available: boolean;
  signedIn: boolean;
  account: string;
  models: string[];
  /** The model the next question goes to. */
  model: string;
  /** Why the models couldn't be listed, or empty. */
  modelsError: string;
  /** How hard the model thinks for the next question; empty is the model's default. */
  effort: ChatEffort | "";
  conversations: { path: string; title: string; updated: string }[];
  current: { path: string; title: string; turns: { role: "user" | "assistant"; text: string; model: string }[] } | null;
  /**
   * The notes attached to the conversation shown (or to the new one): what each link points to now
   * (`path` empty when no note has that name) and about how many tokens it adds to every reply.
   */
  attached: {
    link: string;
    title: string;
    path: string;
    kind: "note" | "project" | "image";
    /** Pictures embedded in the note and sent with it. */
    images: number;
    /** Pictures left out as too large (the picture itself, for an attached picture). */
    tooLarge: number;
    tokens: number;
    /** A small picture for the chip: the attached picture, or the Project's cover; empty otherwise. */
    thumbnail: string;
  }[];
  /** Where a new conversation's note is saved, as the view says it ("Chats", a Project's support folder). */
  newChatFolder: string;
  /** The conversation a reply is being written to, or empty. */
  sending: string;
}

export type ElmChatEvent =
  | { type: "chat"; chat: ElmChatDto }
  /** All of the reply so far, while it arrives. */
  | { type: "chat-stream"; path: string; text: string }
  /** A question that failed before its note held it, so the view puts it back in the field; the error follows. */
  | { type: "chat-unsent"; text: string }
  | ElmCommandResultEvent;

/** What was said in a check-in; a scale nobody answered is `null`. */
export interface ElmSaidDto extends Record<Scale, number | null>, Feelings {
  hungry: boolean;
  thirsty: boolean;
  restless: boolean;
}

/** One suggestion as "What to do next?" shows it; built from a `Candidate`. */
export interface ElmSuggestionDto {
  id: string;
  bucket: string;
  label: string;
  title: string;
  /** 0 when there is no estimate. */
  minutes: number;
  /** How long to give it now, within the time there is. */
  slice: number;
  energy: string;
  facts: string[];
  project: string;
  context: string;
  mode: string;
  focus: boolean;
  /** The Project in focus it belongs to, or empty. */
  focusProject: string;
  /** Whether it is the step that Project brings along. */
  along: boolean;
  /** Where an Action opens from here; empty for anything that is not an Action, which can't be finished here either. */
  place: "" | "project" | "board" | "brainstorm";
  /** An Action's note, which the note links in its title start from; or empty. */
  path: string;
  /** An Action's Project cover as a resource URL, or empty. */
  cover: string;
}

/** What "What to do next?" shows; built in `src/adapter/elm-next-move.ts`. */
export interface ElmNextMoveDto {
  /** "Already today": what was done today, one line per kind (`already-today.ts`); empty on an empty day. */
  today: TodayLine[];
  /** Whether the ChatGPT plan can rank on this device. */
  planReady: boolean;
  session: ElmNextMoveSessionDto | null;
  calendar: {
    /** The commitment under way, with its end as `HH:MM`. */
    now: { title: string; until: string } | null;
    /** The next one, if it is near enough to limit the time, with its start as `HH:MM`. */
    next: { title: string; at: string } | null;
    /** Why Google Calendar couldn't be read, or empty. */
    problem: string;
  };
  /** The modes to choose from: those the open Actions have, the most used first. */
  modes: string[];
  /** Their contexts likewise, without the reading list's. */
  contexts: string[];
  /** The details offered to fill in today (`fillInFor`), or `null`. */
  fillIn: FillIn | null;
}

export interface ElmNextMoveSessionDto {
  /** Empty for a quick look not recorded yet. */
  checkInId: string;
  /** "Too much" is on: `suggestions` are only the few `calmRank` left. */
  calm: boolean;
  /** The energy level, as the rules read the answers. */
  level: "low" | "normal" | "high";
  /** The time there is; `next` is until the next commitment. */
  available: TimeChoice;
  mode: string;
  contexts: string[];
  /** The check-in made from the view that the suggestions are for, for its summary. */
  said: ElmSaidDto | null;
  /** The health values read for it, as lines ("Readiness 82"). */
  health: string[];
  /** The sleep score its low energy is guessed from, or `null` when the person gave the energy. */
  poorNight: number | null;
  /**
   * The ChatGPT column: `asking` while the model is asked, `model` once it answered, `none` when it
   * has nothing to show (`rankingNote` says why: an error, not signed in).
   */
  ranking: "asking" | "model" | "none";
  rankingNote: string;
  /** The model's picks (ids among `suggestions`), its slice and its own idea. */
  picks: { id: string; reason: string }[];
  modelSlice: { minutes: number; line: string } | null;
  wildcard: { title: string; reason: string } | null;
  /** Every suggestion in the rules' order; it never changes while the session is shown. */
  suggestions: ElmSuggestionDto[];
  /** The id chosen (`wildcard` for the model's own), or empty. */
  chosen: string;
  dismissed: string[];
}

export type ElmNextMoveEvent = { type: "next-move"; nextMove: ElmNextMoveDto } | ElmCommandResultEvent;
