/**
 * Linear issues beside Projects. Dragonglass only ever reads from Linear.
 *
 * One issue belongs to one Project (`linear_issue_id` in its note), never to an Action. The Project
 * is run here like any other; its issue's current status is shown on it and changes nothing.
 *
 * An issue newly assigned to the person comes in once: as a Project when they took it themselves,
 * else as an Inbox Item, since someone else's idea of your work is still to be decided on. What was
 * assigned before Linear was connected stays out until it is asked for.
 */

import { displayDate } from "../utils/date";
import { parseExternalLink } from "./external-links";
import { withoutActiveMarkup } from "./mail-safety";
import { mailItemTitle } from "./mail-note";
import { mergeKeyed, recordMap } from "./merge";
import type { Project, ProjectStatus } from "./types";

export const LINEAR_STORE_VERSION = 1;
export const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

export interface LinearSettings {
  enabled: boolean;
  /** The name of the secret holding the API key in this device's secret storage. */
  apiKeySecret: string;
  /** The vault-relative JSON file holding the issues' last known status and what has come in. */
  storePath: string;
  /** Minutes between automatic looks. Five is the floor. */
  refreshMinutes: number;
  /** Issues the person assigned to themselves become Projects at once; off, they go to the Inbox too. */
  createProjects: boolean;
}

export const DEFAULT_LINEAR: LinearSettings = {
  enabled: false,
  apiKeySecret: "",
  storePath: "GTD/linear.json",
  refreshMinutes: 10,
  createProjects: true,
};

export function parseLinearSettings(saved: unknown): LinearSettings {
  const value = isRecord(saved) ? saved : {};
  const path = typeof value.storePath === "string" ? value.storePath.trim().replace(/^\/+|\/+$/g, "") : "";
  return {
    enabled: value.enabled === true,
    apiKeySecret: typeof value.apiKeySecret === "string" ? value.apiKeySecret : "",
    storePath: path || DEFAULT_LINEAR.storePath,
    refreshMinutes: Number.isInteger(value.refreshMinutes) && (value.refreshMinutes as number) >= 5
      ? value.refreshMinutes as number
      : DEFAULT_LINEAR.refreshMinutes,
    createProjects: value.createProjects !== false,
  };
}

export interface LinearIssue {
  /** Linear's own id, which survives a move to another team; `identifier` doesn't. */
  id: string;
  /** What people call it, e.g. `ENG-123`. */
  identifier: string;
  title: string;
  url: string;
  /** The status as the team named it, e.g. "In Review". */
  state: string;
  /** What kind of status that is: `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled` or `duplicate`. */
  stateType: string;
  /** The status's color in Linear as `#rrggbb`, or `""`. */
  stateColor: string;
  /** How full the symbol of a `started` status is, in percent. */
  statePart: number;
  /** "Urgent", "High", "Medium" or "Low", or `""` without one. */
  priority: string;
  /** `YYYY-MM-DD`, or `""`. */
  due: string;
  /** Who it is assigned to: `""` for nobody. */
  assignee: string;
  /** Whether that is the person whose key is used. */
  mine: boolean;
  updatedAt: string;
}

/** An issue as fetched, with what only matters while it comes in. */
export interface FetchedIssue extends LinearIssue {
  description: string;
  creatorId: string;
  stateId: string;
}

/** What became of an assigned issue: `before` was there when Linear was connected and stayed out. */
export type LinearHandled = "before" | "project" | "inbox";

export interface LinearStoreData {
  version: number;
  /** The Linear users (one per workspace) whose existing issues have been recorded as the starting point. */
  baselines: string[];
  handled: Record<string, LinearHandled>;
  /** The last known state of the issues Projects are linked to, by id. */
  issues: Record<string, LinearIssue>;
}

export function emptyLinearStore(): LinearStoreData {
  return { version: LINEAR_STORE_VERSION, baselines: [], handled: {}, issues: {} };
}

export function parseLinearStore(raw: unknown): LinearStoreData {
  if (!isRecord(raw)) return emptyLinearStore();
  const handled: Record<string, LinearHandled> = {};
  for (const [id, what] of Object.entries(isRecord(raw.handled) ? raw.handled : {})) {
    if (what === "before" || what === "project" || what === "inbox") handled[id] = what;
  }
  const issues: Record<string, LinearIssue> = {};
  for (const [id, value] of Object.entries(isRecord(raw.issues) ? raw.issues : {})) {
    if (!isRecord(value) || !text(value.identifier)) continue;
    issues[id] = {
      id,
      identifier: text(value.identifier),
      title: text(value.title),
      url: linearUrl(value.url),
      state: text(value.state),
      stateType: text(value.stateType),
      stateColor: hexColor(value.stateColor),
      statePart: typeof value.statePart === "number" ? value.statePart : HALF,
      priority: text(value.priority),
      due: text(value.due),
      assignee: text(value.assignee),
      mine: value.mine === true,
      updatedAt: text(value.updatedAt),
    };
  }
  return {
    version: LINEAR_STORE_VERSION,
    baselines: Array.isArray(raw.baselines) ? raw.baselines.filter((id): id is string => typeof id === "string") : [],
    handled,
    issues,
  };
}

/** What has come in only grows, so no device brings an issue in twice; of two states of an issue the newer one counts. */
export function mergeLinearStores(base: LinearStoreData, mine: LinearStoreData, theirs: LinearStoreData): LinearStoreData {
  const handled = { ...theirs.handled };
  for (const [id, what] of Object.entries(mine.handled)) {
    if (!handled[id] || handled[id] === "before") handled[id] = what;
  }
  return {
    version: LINEAR_STORE_VERSION,
    baselines: [...new Set([...theirs.baselines, ...mine.baselines])],
    handled,
    issues: Object.fromEntries(mergeKeyed(recordMap(base.issues), recordMap(mine.issues), recordMap(theirs.issues),
      (_base, my, their) => (my.updatedAt >= their.updatedAt ? my : their))),
  };
}

// ASKING LINEAR
// Queries only: `tests/linear.test.ts` checks that none of them could change anything.

const ISSUE_FIELDS = "id identifier title url description priority priorityLabel dueDate updatedAt "
  + "state { id name type color } assignee { id displayName } creator { id }";

export const LINEAR_QUERIES = {
  assigned: `query Assigned($after: String) { viewer { id assignedIssues(first: 100, after: $after, `
    + `filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }) `
    + `{ nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } } }`,
  /** `$ids` are Linear's ids, at most 100. An issue that is gone, or no longer visible to the person, is left out. */
  byId: `query Linked($ids: [ID!]) { viewer { id } issues(first: 100, includeArchived: true, filter: { id: { in: $ids } }) { nodes { ${ISSUE_FIELDS} } } }`,
  /** `$id` may be the identifier too. */
  one: `query One($id: String!) { viewer { id } issue(id: $id) { ${ISSUE_FIELDS} } }`,
  /** Where each team's started statuses stand, which is how full Linear draws their symbols. */
  started: `query Started { workflowStates(first: 250, filter: { type: { eq: "started" } }) { nodes { id position team { id } } } }`,
  history: `query History($id: String!) { issue(id: $id) { history(first: 100) `
    + `{ nodes { createdAt actorId toAssigneeId triageResponsibilityAutoAssigned botActor { id } } pageInfo { hasNextPage } } } }`,
} as const;

export function parseIssue(node: unknown, viewerId: string): FetchedIssue | null {
  if (!isRecord(node) || !text(node.id) || !text(node.identifier)) return null;
  const state = isRecord(node.state) ? node.state : {};
  const assignee = isRecord(node.assignee) ? node.assignee : {};
  return {
    id: text(node.id),
    identifier: text(node.identifier),
    title: text(node.title) || text(node.identifier),
    url: linearUrl(node.url),
    state: text(state.name),
    stateType: text(state.type),
    stateColor: hexColor(state.color),
    statePart: HALF,
    stateId: text(state.id),
    priority: typeof node.priority === "number" && node.priority > 0 ? text(node.priorityLabel) : "",
    due: text(node.dueDate),
    assignee: text(assignee.displayName),
    mine: Boolean(viewerId) && assignee.id === viewerId,
    updatedAt: text(node.updatedAt),
    description: text(node.description),
    creatorId: isRecord(node.creator) ? text(node.creator.id) : "",
  };
}

/** The part of a fetched issue that is kept. */
export function storedIssue({ description: _description, creatorId: _creatorId, stateId: _stateId, ...issue }: FetchedIssue): LinearIssue {
  return issue;
}

const HALF = 50;

/**
 * How full the symbol of each started status is, by its id: half for a team's only one, half and three
 * quarters for two, and even steps for more.
 */
export function startedParts(nodes: unknown): Map<string, number> {
  const teams = new Map<string, { id: string; position: number }[]>();
  for (const node of (Array.isArray(nodes) ? nodes : []).filter(isRecord)) {
    const team = isRecord(node.team) ? text(node.team.id) : "";
    teams.set(team, [...teams.get(team) ?? [], { id: text(node.id), position: Number(node.position) || 0 }]);
  }
  return new Map([...teams.values()].flatMap((states) => states
    .sort((left, right) => left.position - right.position)
    .map(({ id }, index) => [id, states.length <= 2 ? HALF + index * 25 : Math.round(((index + 1) / (states.length + 1)) * 100)] as const)));
}

/**
 * Whether the person assigned the issue to themselves, by the last time it became theirs. An issue
 * created with its assignee has no such change, so then it is theirs if they created it. Whatever
 * Linear doesn't say for certain (an automation, a history too long to see its start) counts as no.
 */
export function selfAssigned(history: unknown, creatorId: string, viewerId: string): boolean {
  if (!viewerId || !isRecord(history)) return false;
  const nodes = (Array.isArray(history.nodes) ? history.nodes : []).filter(isRecord);
  const last = nodes
    .filter((entry) => entry.toAssigneeId === viewerId)
    .sort((left, right) => text(right.createdAt).localeCompare(text(left.createdAt)))[0];
  if (last) return last.actorId === viewerId && !last.botActor && last.triageResponsibilityAutoAssigned !== true;
  const wholeHistory = !(isRecord(history.pageInfo) && history.pageInfo.hasNextPage === true);
  return wholeHistory && creatorId === viewerId;
}

/**
 * The assigned issues to bring in: those not dealt with yet, oldest change first. On the first look
 * at a workspace that is none of them. `waiting` also takes those that stayed out then.
 */
export function issuesToBringIn(assigned: readonly FetchedIssue[], store: LinearStoreData, known: ReadonlySet<string>, waiting: boolean): FetchedIssue[] {
  return assigned
    .filter((issue) => !known.has(issue.id) && (store.handled[issue.id] === undefined || (waiting && store.handled[issue.id] === "before")))
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
}

// WHAT AN ISSUE BECOMES

/** What isn't started in Linear isn't here either. */
export function projectStatusFor(issue: Pick<LinearIssue, "stateType">): ProjectStatus {
  return issue.stateType === "backlog" || issue.stateType === "triage" ? "backlog" : "active";
}

export function issueTitle(issue: Pick<LinearIssue, "title">): string {
  return mailItemTitle({ subject: issue.title.replace(/\s+/g, " ") });
}

/** `linear_issue` as written into a note, for people and Bases; the id beside it is what counts. */
export function linearLink(issue: Pick<LinearIssue, "identifier" | "url">): string {
  return issue.url ? `[${issue.identifier}](${issue.url})` : issue.identifier;
}

/**
 * The issue as a note's text: a line of facts, then its description, quoted and without anything
 * that could act or join the vault's graph, since others wrote it.
 */
export function issueNote(issue: FetchedIssue): string {
  const facts = [linearLink(issue), issue.state, ...issueFacts(issue)].filter(Boolean).map((fact, index) => (index ? harmless(fact) : fact));
  const description = harmless(issue.description.replace(/\r\n?/g, "\n").trim());
  return [
    `Linear: ${facts.join(" · ")}`,
    ...(description ? ["", ...description.split("\n").map((line) => (line ? `> ${line}` : ">"))] : []),
  ].join("\n");
}

function harmless(value: string): string {
  return withoutActiveMarkup(value)
    .replace(/(?<!\\)\[\[/g, "\\[\\[")
    .replace(/(^|\s)#(?=[^\s#])/g, "$1\\#")
    // An open box in a note could be taken for one of a plan's steps.
    .replace(/^(\s*[-*+]\s+)\[(?=.\])/gm, "$1\\[");
}

function issueFacts(issue: Pick<LinearIssue, "priority" | "due">): string[] {
  return [
    ...(issue.priority ? [`${issue.priority} priority`] : []),
    ...(issue.due ? [`Due ${displayDate(issue.due)}`] : []),
  ];
}

const STATE_KINDS = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"] as const;
export type LinearStateKind = typeof STATE_KINDS[number];

/** An issue as a Project's page and row show it. */
export interface LinearIssueView {
  identifier: string;
  /** `""` when it isn't known. */
  url: string;
  /** The status as Linear names it, or that it isn't known yet. */
  state: string;
  /** Linear's symbol for the status: its kind, its color (`""` for the kind's usual one) and how full it is; `null` when it isn't known. */
  icon: { kind: LinearStateKind; color: string; part: number } | null;
  /** Priority, due day, and who has it if that isn't the person. */
  facts: string[];
}

/** The issue a Project is linked to; without a stored state (never fetched, or gone from Linear) from its note alone. */
export function linearIssueView(project: Pick<Project, "linearIssueId" | "linearIssue">, store: LinearStoreData): LinearIssueView | null {
  if (!project.linearIssueId) return null;
  const issue = store.issues[project.linearIssueId];
  if (!issue) {
    const link = parseExternalLink(project.linearIssue ?? "");
    return { identifier: link && link.title !== link.url ? link.title : "Linear issue", url: linearUrl(link?.url), state: "Status not known", icon: null, facts: [] };
  }
  const kind = STATE_KINDS.find((known) => known === issue.stateType);
  const open = !["completed", "canceled", "duplicate"].includes(issue.stateType);
  return {
    identifier: issue.identifier,
    url: issue.url,
    state: issue.state,
    icon: kind ? { kind, color: issue.stateColor, part: issue.statePart } : null,
    facts: open ? [...issueFacts(issue), ...(issue.mine ? [] : [issue.assignee ? `Assigned to ${issue.assignee}` : "Assigned to nobody"])] : [],
  };
}

/** What someone pastes to name an issue: its address, or its identifier. */
export function issueReference(input: string): string | null {
  const value = input.trim();
  const match = /^https:\/\/linear\.app\/[^/\s]+\/issue\/([A-Za-z0-9]+-\d+)(?:[/?#]|$)/.exec(value) ?? /^([A-Za-z0-9]+-\d+)$/.exec(value);
  return match ? match[1]!.toUpperCase() : null;
}

export interface LinearSyncResult {
  projects: number;
  inbox: number;
  /** How many issues stayed out because they were assigned before Linear was connected; only on the first look. */
  baselined: number | null;
}

export function describeLinearSync({ projects, inbox, baselined }: LinearSyncResult): string {
  if (baselined !== null) {
    return baselined
      ? `Linear is connected. ${baselined} assigned ${baselined === 1 ? "issue" : "issues"} stayed out; the settings can bring them in.`
      : "Linear is connected. New issues assigned to you come in from now on.";
  }
  const parts = [
    ...(projects ? [`${projects} new ${projects === 1 ? "Project" : "Projects"}`] : []),
    ...(inbox ? [`${inbox} new Inbox ${inbox === 1 ? "Item" : "Items"}`] : []),
  ];
  return parts.length ? `From Linear: ${parts.join(" and ")}.` : "Nothing new in Linear; the issues' status is up to date.";
}

/** Only Linear's own pages are ever linked to. */
function linearUrl(value: unknown): string {
  return typeof value === "string" && /^https:\/\/linear\.app\/[^\s()<>[\]"\\]+$/.test(value) ? value : "";
}

function hexColor(value: unknown): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "";
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
