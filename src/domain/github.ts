/**
 * GitHub pull requests waiting for the person's review. Dragonglass only ever reads from GitHub.
 *
 * Each request becomes a Next Action, or a Project when the change is too large for one go. Once
 * GitHub stops asking, it leaves the list: Done when the person reviewed it, Cancelled when the pull
 * request was merged or closed, or the request went to somebody else. With no requests there is nothing.
 */

import { linksPullRequest, pullRequestLabel, reviewActionTitle, type PullRequestLink } from "./pull-request";
import { mergeKeyed, recordMap } from "./merge";
import type { Action, Estimate } from "./types";

export const GITHUB_STORE_VERSION = 1;
export const GITHUB_ENDPOINT = "https://api.github.com/graphql";

/** GitHub's page for a new token, filled in with the one permission needed. */
export const GITHUB_NEW_TOKEN = "https://github.com/settings/personal-access-tokens/new?name=Dragonglass&expires_in=365&pull_requests=read";

export interface GithubSettings {
  enabled: boolean;
  /** The name of the secret holding the access token in this device's secret storage. */
  tokenSecret: string;
  /** Requests to a team the person is in count too, not only those to them by name. */
  teams: boolean;
  /** What comes in is put in focus, so that reviews come first. */
  focus: boolean;
  /** From this many changed lines on, a review is a Project; 0 for never. */
  projectLines: number;
  /** Minutes between automatic looks. Five is the floor. */
  refreshMinutes: number;
  /** The vault-relative JSON file that says which Action stands for which pull request. */
  storePath: string;
}

export const DEFAULT_GITHUB: GithubSettings = {
  enabled: false,
  tokenSecret: "",
  teams: true,
  focus: true,
  projectLines: 500,
  refreshMinutes: 10,
  storePath: "GTD/github.json",
};

export function parseGithubSettings(saved: unknown): GithubSettings {
  const value = record(saved);
  const path = text(value.storePath).trim().replace(/^\/+|\/+$/g, "");
  return {
    enabled: value.enabled === true,
    tokenSecret: text(value.tokenSecret),
    teams: value.teams !== false,
    focus: value.focus !== false,
    projectLines: whole(value.projectLines, 0) ?? DEFAULT_GITHUB.projectLines,
    refreshMinutes: whole(value.refreshMinutes, 5) ?? DEFAULT_GITHUB.refreshMinutes,
    storePath: path || DEFAULT_GITHUB.storePath,
  };
}

/** A review request that is on the person's list, by the pull request's GitHub id. */
export interface TrackedReview {
  url: string;
  actionId: string;
  /** The Project made for a large one. */
  projectId?: string;
  /** When the person had last reviewed it as this was noted (`""` for never), so a later review shows. */
  reviewedAt: string;
}

export interface GithubStoreData {
  version: number;
  reviews: Record<string, TrackedReview>;
}

export function emptyGithubStore(): GithubStoreData {
  return { version: GITHUB_STORE_VERSION, reviews: {} };
}

export function parseGithubStore(raw: unknown): GithubStoreData {
  const reviews: Record<string, TrackedReview> = {};
  for (const [id, value] of Object.entries(record(record(raw).reviews))) {
    const { url, actionId, projectId, reviewedAt } = record(value);
    if (!text(actionId)) continue;
    reviews[id] = { url: text(url), actionId: text(actionId), ...(text(projectId) ? { projectId: text(projectId) } : {}), reviewedAt: text(reviewedAt) };
  }
  return { version: GITHUB_STORE_VERSION, reviews };
}

/** One that a device took off stays off, unless another noted a later round of it meanwhile. */
export function mergeGithubStores(base: GithubStoreData, mine: GithubStoreData, theirs: GithubStoreData): GithubStoreData {
  return {
    version: GITHUB_STORE_VERSION,
    reviews: Object.fromEntries(mergeKeyed(recordMap(base.reviews), recordMap(mine.reviews), recordMap(theirs.reviews),
      (_base, my, their) => (my.reviewedAt > their.reviewedAt ? my : their))),
  };
}

// ASKING GITHUB
// Queries only: `tests/github.test.ts` checks that none of them could change anything.

export const GITHUB_QUERIES = {
  waiting: "query Waiting($search: String!, $after: String) { search(query: $search, type: ISSUE, first: 50, after: $after) "
    + "{ pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { id viewerLatestReview { submittedAt } } } } }",
  details: "query Details($id: ID!) { node(id: $id) { ... on PullRequest { id number title url additions deletions changedFiles "
    + "author { login } repository { name owner { login } } viewerLatestReview { submittedAt } files(first: 100) { nodes { path additions deletions } } } } }",
  /** `$ids` are GitHub's ids, at most 100. */
  left: "query Left($ids: [ID!]!) { viewer { login } nodes(ids: $ids) { ... on PullRequest { id state isDraft viewerLatestReview { submittedAt } "
    + "reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } } } } }",
} as const;

/** GitHub takes a request out of this search once the person has reviewed. */
export function waitingSearch(teams: boolean): string {
  return `is:open is:pr draft:false archived:false ${teams ? "review-requested" : "user-review-requested"}:@me`;
}

export interface WaitingReview {
  id: string;
  /** When the person last reviewed it, in an earlier round; `""` for never. */
  reviewedAt: string;
}

export function parseWaiting(nodes: unknown): WaitingReview[] {
  return list(nodes).flatMap((node) => (text(node.id) ? [{ id: text(node.id), reviewedAt: reviewedAt(node) }] : []));
}

interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface PullRequestDetails extends WaitingReview {
  link: PullRequestLink;
  title: string;
  author: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** The first hundred. */
  files: ChangedFile[];
}

const NAME = /^[A-Za-z0-9._-]+$/;

export function parseDetails(value: unknown): PullRequestDetails | null {
  const node = record(value);
  const repository = text(record(node.repository).name);
  const owner = text(record(record(node.repository).owner).login);
  const number = count(node.number);
  if (!text(node.id) || !number || !NAME.test(repository) || !NAME.test(owner)) return null;
  return {
    id: text(node.id),
    reviewedAt: reviewedAt(node),
    // Put together here, so that nothing but a pull request's own page is ever linked.
    link: { url: `https://github.com/${owner}/${repository}/pull/${number}`, owner, repository, number },
    title: text(node.title),
    author: text(record(node.author).login),
    additions: count(node.additions),
    deletions: count(node.deletions),
    changedFiles: count(node.changedFiles),
    files: list(record(node.files).nodes).map((file) => ({ path: text(file.path), additions: count(file.additions), deletions: count(file.deletions) })),
  };
}

/** Why a pull request is no longer waiting; `null` while that isn't certain, and then it stays on the list. */
export type ReviewEnd = "reviewed" | "gone";

export function reviewEnd(value: unknown, tracked: TrackedReview, login: string): ReviewEnd | null {
  const node = record(value);
  if (!text(node.id)) return null;
  if (reviewedAt(node) > tracked.reviewedAt) return "reviewed";
  if (node.state === "MERGED" || node.state === "CLOSED") return "gone";
  // Back in draft it may be asked for again, and a search can miss one that still is.
  if (node.state !== "OPEN" || node.isDraft === true || !login) return null;
  const asked = list(record(node.reviewRequests).nodes).some((request) => record(request.requestedReviewer).login === login);
  return asked ? null : "gone";
}

// WHAT A REVIEW BECOMES

/** Files nobody reads line by line: lock files, snapshots and build output. */
const GENERATED = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum|[^/]+\.lock|[^/]+\.snap|[^/]+\.map|[^/]+\.min\.(?:js|css))$/i;

/** Changed lines there are to read. */
export function linesToReview(pr: Pick<PullRequestDetails, "additions" | "deletions" | "files">): number {
  const generated = pr.files.filter((file) => GENERATED.test(file.path)).reduce((sum, file) => sum + file.additions + file.deletions, 0);
  return Math.max(0, pr.additions + pr.deletions - generated);
}

export function isProjectSized(pr: PullRequestDetails, projectLines: number): boolean {
  return projectLines > 0 && linesToReview(pr) >= projectLines;
}

/** A rough guess: some 400 lines an hour, which is about as fast as a careful review goes. */
export function reviewEstimate(lines: number): Estimate {
  if (lines <= 30) return 5;
  if (lines <= 100) return 15;
  if (lines <= 200) return 30;
  return lines <= 400 ? 60 : 120;
}

export function reviewTitle(pr: PullRequestDetails): string {
  return reviewActionTitle(pr.link, pr.title);
}

/** A Project's title is plain text: the link is on its first Action and in its Support Material. */
export function reviewProjectTitle(pr: PullRequestDetails): string {
  return reviewTitle(pr).replace(/\[([^\]]*)\]\([^)]*\)/, "$1");
}

/** The first step of a large review: finding out what its parts are. */
export function overviewTitle(pr: PullRequestDetails): string {
  return `Get an overview of [${pullRequestLabel(pr.link)}](${pr.link.url}) and decide what to read first`;
}

/** Who wrote it and how much there is to read. */
export function reviewFacts(pr: PullRequestDetails): string {
  const { owner, repository, number, url } = pr.link;
  return [
    `GitHub: [${owner}/${repository}#${number}](${url})`,
    ...(NAME.test(pr.author) ? [`by ${pr.author}`] : []),
    `${size(pr)} in ${pr.changedFiles} ${pr.changedFiles === 1 ? "file" : "files"}`,
  ].join(" · ");
}

const FOLDERS = 12;

/** The facts, then where the changes are, largest first, for deciding on the parts. */
export function reviewNotes(pr: PullRequestDetails): string {
  const folders = new Map<string, { files: number; additions: number; deletions: number }>();
  for (const file of pr.files) {
    const name = file.path.split("/").slice(0, -1).slice(0, 2).join("/").replace(/[`\r\n]/g, "") || "Top level";
    const folder = folders.get(name) ?? { files: 0, additions: 0, deletions: 0 };
    folders.set(name, { files: folder.files + 1, additions: folder.additions + file.additions, deletions: folder.deletions + file.deletions });
  }
  const sorted = [...folders].sort(([, left], [, right]) => right.additions + right.deletions - left.additions - left.deletions);
  const rest = sorted.length - FOLDERS;
  return [
    reviewFacts(pr),
    ...(sorted.length ? ["", pr.changedFiles > pr.files.length ? `Where the first ${pr.files.length} files are:` : "Where the changes are:", ""] : []),
    ...sorted.slice(0, FOLDERS).map(([name, folder]) => `- \`${name}\`: ${size(folder)} in ${folder.files} ${folder.files === 1 ? "file" : "files"}`),
    ...(rest > 0 ? [`- and ${rest} more ${rest === 1 ? "folder" : "folders"}`] : []),
  ].join("\n");
}

function size({ additions, deletions }: { additions: number; deletions: number }): string {
  return `+${additions} −${deletions}`;
}

/** An open Action that stands for the pull request already, e.g. made from GitHub's email. */
export function openReviewAction(actions: readonly Action[], link: PullRequestLink): Action | undefined {
  return actions.find((action) => action.status !== "done" && action.status !== "cancelled" && linksPullRequest(action.title, link));
}

/** What one look at GitHub changed. */
export interface GithubSyncResult {
  actions: number;
  projects: number;
  reviewed: number;
  gone: number;
}

export function describeGithubSync({ actions, projects, reviewed, gone }: GithubSyncResult): string {
  const parts = [
    ...(actions ? [`${actions} ${actions === 1 ? "review" : "reviews"} to do`] : []),
    ...(projects ? [`${projects} large ${projects === 1 ? "review as a Project" : "reviews as Projects"}`] : []),
    ...(reviewed ? [`${reviewed} ticked off`] : []),
    ...(gone ? [`${gone} no longer needed`] : []),
  ];
  return parts.length ? `From GitHub: ${parts.join(", ")}.` : "Nothing new from GitHub.";
}

function reviewedAt(node: Record<string, unknown>): string {
  return text(record(node.viewerLatestReview).submittedAt);
}

function whole(value: unknown, least: number): number | undefined {
  return Number.isInteger(value) && (value as number) >= least ? value as number : undefined;
}

function count(value: unknown): number {
  return whole(value, 0) ?? 0;
}

function list(value: unknown): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : []).map(record);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
