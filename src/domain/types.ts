import type { TFile } from "obsidian";
import type { MiteSettings } from "./mite";
import type { GithubSettings } from "./github";
import type { HandoffSettings } from "./handoff";
import type { SteamSettings } from "./steam";
import type { LinearSettings } from "./linear";
import type { TranscriptionSettings } from "./transcription";
import type { ChatSettings } from "./chat";
import type { NextMoveSettings } from "./next-move";
import type { SupportLayout } from "./support-material";
import type { UsageLogSettings } from "./usage-log";

export const ACTION_STATUSES = [
  "next",
  "waiting",
  "scheduled",
  "done",
  "cancelled",
] as const;

export const PROJECT_STATUSES = [
  "active",
  "backlog",
  "someday",
  "completed",
  "cancelled",
] as const;

/** The Project statuses that can be board columns: all of them. */
export const BOARD_PROJECT_STATUSES = PROJECT_STATUSES;

/** The columns shown until the person picks their own; Cancelled is there to switch on. */
export const DEFAULT_PROJECT_BOARD_COLUMNS = [
  "active",
  "backlog",
  "someday",
  "completed",
] as const satisfies readonly (typeof PROJECT_STATUSES)[number][];

/**
 * How much energy an Action takes. `medium` is shown as "Normal": it says someone decided so, where
 * no level says nobody has yet (`missing-details.ts`). Everything but that list treats the two alike.
 * It is stored as `medium`, which older versions of the plugin read too; `normal` would make the
 * Action invalid on a device not updated yet.
 */
export const ENERGY_LEVELS = ["low", "medium", "high"] as const;

/** The steps an Action's time estimate takes, in minutes; see `estimate.ts`. */
export const ESTIMATE_MINUTES = [5, 15, 30, 60, 120] as const;

export type ActionStatus = (typeof ACTION_STATUSES)[number];
export type Estimate = (typeof ESTIMATE_MINUTES)[number];
export type Energy = (typeof ENERGY_LEVELS)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface InboxItem {
  type: "gtd-inbox-item";
  id: string;
  title: string;
  file: TFile;
  created: string;
  /** When it was captured, as an ISO timestamp (`created_at`); Items from before it was written have none. */
  createdAt?: string;
  legacyAction?: boolean;
  raw?: boolean;
  /** The `Message-ID` of the email this Item was imported from, which links back to it. */
  messageId?: string;
  /** The Linear issue it came from (`linear_issue_id`); see `linear.ts`. */
  linearIssueId?: string;
  /** That issue as a link (`linear_issue`), for people and Bases. */
  linearIssue?: string;
}

export interface Action {
  type: "gtd-action";
  id: string;
  title: string;
  file: TFile;
  status: ActionStatus;
  created: string;
  projectId?: string;
  projectLink?: string;
  context?: string;
  /** The inner state the Action fits (`mode`), next to the context's surroundings; optional. */
  mode?: string;
  /** Marked to work on for now (`focus: true`), so the board can show only these for a while. */
  focus?: boolean;
  energy?: Energy;
  /** Roughly how many minutes the Action takes (`estimate_minutes`). */
  estimate?: Estimate;
  due?: string;
  /** The day a Waiting Action started waiting. Every Waiting Action carries one. */
  waitingSince?: string;
  /** The day to chase up a Waiting Action. Only Waiting Actions carry one, and it is optional. */
  followUp?: string;
  /**
   * Who a Waiting Action was delegated to (`delegated_to`): an email address (`email-delegation.ts`), or an agent
   * on another machine and what it asks (`handoff.ts`).
   */
  delegatedTo?: string;
  scheduledStart?: string;
  durationMinutes?: number;
  completed?: string;
  /** Persistent, user-defined priority on the Actions Board. Lower comes first. */
  priority?: number;
}

export interface Project {
  type: "gtd-project";
  id: string;
  title: string;
  file: TFile;
  status: ProjectStatus;
  created: string;
  /** Only top-level Projects carry one; sub-projects share their top-level ancestor's (see `projectArea`). */
  area?: string;
  reviewed?: string;
  /** The day it was put in focus (`focus_since`), while it is; see `project-focus.ts`. */
  focusSince?: string;
  /** Local date on which a Someday/Maybe Project should become Active. */
  activateAt?: string;
  completed?: string;
  supportPath?: string;
  image?: string;
  tags?: string[];
  order?: number;
  blockedByProjectIds?: string[];
  parentProjectId?: string;
  parentProjectLink?: string;
  /**
   * Wikilinks to vault files the Project refers to without owning them, as written in
   * `linked_files`. Obsidian keeps them current when the files move, and deleting the
   * Project leaves the files alone.
   */
  linkedFiles?: string[];
  /** Web links as written in `external_links`: `[Title](https://…)` or a bare URL. */
  externalLinks?: string[];
  /** What is pinned and grouped in its Support Material; absent when nothing is. */
  supportLayout?: SupportLayout;
  /** The Linear issue this Project is (`linear_issue_id`); see `linear.ts`. */
  linearIssueId?: string;
  /** That issue as a link (`linear_issue`), for people and Bases; `linearIssueId` is what counts. */
  linearIssue?: string;
}

/** A Linear issue as a note's properties name it. */
export interface LinearIssueLink {
  id: string;
  /** `[ENG-123](https://linear.app/…)`. */
  link: string;
}

export interface ActionInput {
  title: string;
  status: ActionStatus;
  projectId?: string;
  context: string;
  mode?: string;
  /** Puts the new Action in focus. */
  focus?: boolean;
  energy?: Energy;
  estimate?: Estimate;
  due?: string;
  waitingSince?: string;
  followUp?: string;
  scheduledStart?: string;
  durationMinutes?: number;
  /** Markdown under the title of a new Action's note, e.g. the links an agent run left. */
  body?: string;
}

export interface ProjectInput {
  title: string;
  status?: ProjectStatus;
  activateAt?: string;
  area?: string;
  image?: string;
  tags?: string[];
  parentProjectId?: string;
}

export interface InboxProcessingInput {
  projectId?: string;
  projectTitle?: string;
  desiredOutcome?: string;
  nextAction?: string;
  /** The status for an Action created while clarifying this Inbox Item. */
  status?: ActionStatus;
  context?: string;
  mode?: string;
  energy?: Energy;
  estimate?: Estimate;
  waitingSince?: string;
  followUp?: string;
  scheduledStart?: string;
  durationMinutes?: number;
  /** Keeps the captured file as reference material instead of trashing it once it is processed. */
  fileOriginal?: boolean;
}

/** What one of several Inbox Items processed together becomes. */
export type InboxItemDecision =
  | { itemId: string; role: "action"; action: string; context: string }
  /** An idea still to organise on the Project page; needs a Project. */
  | { itemId: string; role: "idea" }
  /** The Project's support material, or General Reference without a Project. */
  | { itemId: string; role: "note" };

export type ActionChanges = Partial<
  Pick<Action, "title" | "status" | "projectId" | "context" | "mode" | "focus" | "due" | "waitingSince" | "followUp" | "scheduledStart" | "durationMinutes">
> & {
  /** Empty clears who the Action was delegated to. */
  delegatedTo?: string;
  /** Empty clears the energy level. */
  energy?: Energy | "";
  /** `null` clears the estimate. */
  estimate?: Estimate | null;
};

/** How a Project write treats the tree rules; see `GtdRepository.updateProject`. */
export interface ProjectWriteOptions {
  /** Reopens Completed or Cancelled parents of a Project that becomes Active. The views ask first. */
  reopenAncestors?: boolean;
  /** Puts an earlier state back exactly, as Undo does, without applying the tree rules. */
  restoring?: boolean;
  /** Nobody asked for it just now, so the usage log puts it down to no view. */
  automatic?: boolean;
}

export type ProjectChanges = Partial<
  Pick<Project, "title" | "status" | "area" | "reviewed" | "focusSince" | "activateAt" | "supportPath" | "image" | "tags" | "order" | "blockedByProjectIds" | "parentProjectId">
>;

export interface IndexIssue {
  path: string;
  message: string;
  kind: "invalid" | "duplicate-id" | "stranded";
}

export interface GtdSnapshot {
  revision: number;
  inboxItems: readonly InboxItem[];
  actions: readonly Action[];
  projects: readonly Project[];
  inboxItemsById: ReadonlyMap<string, InboxItem>;
  actionsById: ReadonlyMap<string, Action>;
  projectsById: ReadonlyMap<string, Project>;
  issues: readonly IndexIssue[];
}

export type ValueFilterField = "status" | "project" | "context" | "mode" | "energy" | "estimate" | "area";
export interface ValueFilter {
  kind: "value";
  field: ValueFilterField;
  operator: "in" | "notIn";
  values: string[];
}

export interface DueFilter {
  kind: "due";
  operator:
    | "before"
    | "onOrBefore"
    | "after"
    | "onOrAfter"
    | "withinNextDays"
    | "isEmpty"
    | "isNotEmpty";
  value?: string | number;
}

export type ActionFilter = ValueFilter | DueFilter;
export type GroupBy = "status" | "project" | "context" | "mode" | "energy" | "estimate";
/** `manual` is the order set by dragging cards, stored as each Action's `priority`. */
export type SortField = "manual" | "created" | "due" | "title" | "project";
export type SortDirection = "asc" | "desc";

export interface SortSpec {
  field: SortField;
  direction: SortDirection;
}

export interface SavedView {
  id: string;
  name: string;
  filters: ActionFilter[];
  groupBy: GroupBy;
  /** What splits each column into sections, if anything; never the same as `groupBy`. */
  sectionBy?: GroupBy | null;
  sort: SortSpec;
  visibleColumns: string[] | null;
}

export interface BoardConfiguration {
  filters: ActionFilter[];
  groupBy: GroupBy;
  sectionBy?: GroupBy | null;
  sort: SortSpec;
  visibleColumns: string[] | null;
}

/** What the Projects board's columns are: its statuses, or the areas of its Projects. */
export type ProjectBoardColumnsBy = "status" | "area";
/** What splits each Projects board column into sections. */
export type ProjectBoardSections = "none" | "area" | "status";

export interface GtdSettings {
  inboxDirectory: string;
  referenceDirectory: string;
  projectsDirectory: string;
  actionsDirectory: string;
  defaultProjectImage: string;
  /** How created Project images should look, in the user's words (`project-image.ts`); empty for the usual look. */
  projectImageStyle: string;
  showProjectBoardImages: boolean;
  projectBoardColumnsBy: ProjectBoardColumnsBy;
  projectBoardSections: ProjectBoardSections;
  defaultActionStatus: ActionStatus;
  showDoneColumn: boolean;
  /** A soft chime when an Action is ticked off on the Action Board. */
  doneSound: boolean;
  projectBoardColumns: ProjectStatus[];
  /**
   * The Action Board's saved views and the one open on this device, as `SavedViewService`
   * holds them (`GTD/views.json`, the open one per device). Not written to the settings file.
   */
  savedViews: SavedView[];
  activeSavedViewId: string | null;
  googleCalendar: GoogleCalendarSettings;
  feeds: FeedSettings;
  mail: MailSettings;
  /** Reading the person's Linear issues; see `linear.ts`. */
  linear: LinearSettings;
  /** Reading which GitHub pull requests wait for the person's review; see `github.ts`. */
  github: GithubSettings;
  /** Handing tasks to agents on another machine; see `handoff.ts`. */
  handoff: HandoffSettings;
  /** Suggesting the person's Steam games; see `steam.ts`. */
  steam: SteamSettings;
  sitting: SittingSettings;
  checklists: ChecklistSettings;
  brainstorm: BrainstormSettings;
  processingPartner: ProcessingPartnerSettings;
  /** Voice memos in the Inbox, transcribed with whisper.cpp while processing; see `transcription.ts`. */
  transcription: TranscriptionSettings;
  /** Conversations with the ChatGPT plan, each a note; see `chat.ts`. */
  chat: ChatSettings;
  /** "What to do next?": check-ins, list notes and the model that ranks; see `next-move.ts`. */
  nextMove: NextMoveSettings;
  agent: AgentSettings;
  /** Which views are used and what is changed from them, for Life Atlas; see `usage-log.ts`. */
  usageLog: UsageLogSettings;
  /** The last day no active Project was left to review, or `""` before the first one. */
  lastWeeklyReview: string;
  /** The last day all active Projects were seen together in the weekly overview, or `""`. */
  lastOverview: string;
  /** Writes how long clicks, index updates and redraws take to the developer console. */
  logTimings: boolean;
  schemaVersion: number;
}

/** Delegating a Project tree to an agent in a local container; see `agent/README.md`. */
export interface AgentSettings {
  /** Where run folders live, outside the vault. Empty means the platform default. */
  runsDirectory: string;
  /** The folder holding `compose.yaml` and the runner and proxy images: the repository's `agent/`. */
  kitDirectory: string;
  /** The `docker` binary. Empty means the usual install locations are tried. */
  dockerPath: string;
  /** The macOS Keychain item (service name) holding the Anthropic API key. */
  keychainService: string;
  /** The spending cap a new run starts with, in US dollars. */
  defaultBudgetUsd: number;
  model: string;
  /** How many turns (tool round trips) a Claude run may take before it is stopped. */
  maxTurns: number;
  /** Whether an ended run leaves an Inbox Item with its report, to be processed like anything else. */
  reportToInbox: boolean;
  /** The local model's id on the model server; empty uses whichever model is loaded. */
  localModel: string;
  /** The OpenAI-compatible model server as the containers see your Mac, e.g. LM Studio. */
  localModelUrl: string;
  /** The Keychain item holding the model server's API key, or empty when it needs none. */
  localKeychainService: string;
  /** How long a local run may take, in minutes. */
  localMaxMinutes: number;
  /** How many turns a local run may take; they cost nothing, so this can be much higher. */
  localMaxTurns: number;
  /**
   * The folder holding Codex's ChatGPT sign-in, Dragonglass's own rather than ~/.codex, so it
   * can be ended on its own. Empty means the default next to the runs folder.
   */
  codexHomeDirectory: string;
  /** The model Codex runs use; empty leaves the choice to Codex. */
  codexModel: string;
  /** How long a Codex run may take, in minutes. */
  codexMaxMinutes: number;
  /** The context length the local model is loaded with, in tokens; the run stays well below it. */
  localContextTokens: number;
  /** The longest single reply a local model may write, in tokens, thinking included. */
  localMaxReplyTokens: number;
  lamdera: CodeAgentSettings;
}

/**
 * Code runs: the coding agent (its own repository, lithic-coding-agent) changes one of your
 * repositories, a Lamdera app or another kind, and opens a pull request. Its sign-ins and its list of repositories
 * stay with that agent; Dragonglass only names a repository and starts a run.
 */
export interface CodeAgentSettings {
  /** The coding agent's checkout, holding its compose.yml. Empty turns code runs off. */
  kitDirectory: string;
  /** Its Compose env file, relative to the checkout: it sets the instance's project name and volumes. */
  envFile: string;
  /** Its repositories file, relative to the checkout, read for the names it knows. */
  repositoriesFile: string;
  /** Dragonglass Project id → repository name in that file. Sub-projects inherit it. */
  repositories: Record<string, string>;
  /** The context of the "Review PR" Next Action a finished code run leaves. */
  reviewContext: string;
}

export const SITTING_SOUNDS = ["off", "ticking", "folder"] as const;
export type SittingSound = (typeof SITTING_SOUNDS)[number];

export interface SittingSettings {
  /** The vault-relative JSON file holding the running session and the session log. */
  storePath: string;
  /** The length a new session starts with. */
  focusMinutes: number;
  /** Also add one line per finished session to the Project's Diary. */
  logToDiary: boolean;
  /** What plays while a session runs: nothing, a clock tick, or the sound folder's files. */
  sound: SittingSound;
  /** Vault folder whose audio files play, one after another at random, for `sound: "folder"`. */
  soundFolder: string;
  /** Volume of either sound, 0 to 100. */
  soundVolume: number;
  /** Sending finished sessions to mite as time entries. */
  mite: MiteSettings;
}

export const PROCESSING_PARTNER_PROVIDERS = ["local", "openai", "codex"] as const;
export type ProcessingPartnerProvider = (typeof PROCESSING_PARTNER_PROVIDERS)[number];

/** The Inbox's processing partner; see `src/domain/processing-partner.ts`. */
export interface ProcessingPartnerSettings {
  /** The local model server of the agent settings, OpenAI's API, or Codex on the ChatGPT plan. */
  provider: ProcessingPartnerProvider;
  /** Empty uses `agent.codexModel`. */
  openaiModel: string;
  /** The name of the secret holding the OpenAI API key in this device's secret storage. */
  openaiKeySecret: string;
}

export interface BrainstormSettings {
  /** The vault folder whose images the Brainstorm view shows, one at a time, as inspiration. */
  imagesDirectory: string;
}

/** Checklist notes and their runs; see `src/domain/checklist.ts`. */
export interface ChecklistSettings {
  /** The folder whose notes are checklists. */
  directory: string;
  /** The vault-relative JSON file holding the runs. */
  storePath: string;
  /** The path of the checklist to work through every day, or `""` for none. */
  daily: string;
  /**
   * The path of the checklist for regaining focus, or `""` for none. The Sitting view offers it
   * on its start screen, and more plainly after a session stopped early.
   */
  focusReset: string;
}

export interface FeedSettings {
  enabled: boolean;
  /** The vault-relative JSON file holding subscriptions and triage state. */
  storePath: string;
  /** Minutes between automatic fetches. Five is the floor. */
  refreshMinutes: number;
  /** The context of reading Actions made straight from a feed Item, or from a newsletter while processing. */
  readingContext: string;
  /** Local `HH:MM` times at which the ribbon dot may come on for unread Items. */
  checkTimes: string[];
  /** When the Feeds view was last opened (ISO), or `""`; it turns the dot off until the next check time. */
  lastViewed: string;
}

export interface MailSettings {
  enabled: boolean;
  /** The vault-relative JSON file holding sync watermarks, which syncs between devices. */
  storePath: string;
  /** Minutes between automatic imports. Five is the floor. */
  refreshMinutes: number;
  /** How many messages one import turns into Inbox Items before deferring the rest. */
  importCap: number;
  /** The context of review Actions made from a pull request while processing. */
  reviewContext: string;
  /** Saves a message's attachments as Inbox Items of their own; see `mail-attachments.ts`. */
  importAttachments: boolean;
  /** The largest attachment saved, in MB (at most `ATTACHMENT_LIMIT_MB.max`). */
  attachmentLimitMb: number;
  accounts: MailAccountSettings[];
  /**
   * Old copies of app passwords by account id, from before they moved to Obsidian's
   * secret storage (`MailPasswords`). Read only to migrate them; nothing new is written
   * here, and the person removes them in the settings once every computer has copied them.
   */
  passwords: Record<string, string>;
}

export interface MailAccountSettings {
  id: string;
  label: string;
  host: string;
  port: number;
  user: string;
  mailboxes: string[];
  /** An IMAP SEARCH criterion narrowing what counts, such as `ALL` or `UNSEEN`. */
  criterion: string;
  /** Where an imported message is moved, or `""` to leave the server untouched. */
  archiveMailbox: string;
  /** Adds a link to each imported note that opens the message in Apple Mail. */
  appleMailLink?: boolean;
  enabled: boolean;
}

export interface GoogleCalendarSettings {
  enabled: boolean;
  endpointUrl: string;
  /**
   * An old copy of the bridge's shared secret, from before it moved to Obsidian's secret
   * storage (`CalendarSecret`). Read only to migrate it; nothing new is written here.
   */
  sharedSecret: string;
  sourceId: string;
  defaultDurationMinutes: number;
}
