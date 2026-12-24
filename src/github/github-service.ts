import { normalizePath, type App } from "obsidian";
import {
  emptyGithubStore,
  GITHUB_QUERIES,
  isProjectSized,
  linesToReview,
  mergeGithubStores,
  openReviewAction,
  overviewTitle,
  parseDetails,
  parseGithubStore,
  parseWaiting,
  reviewEnd,
  reviewEstimate,
  reviewFacts,
  reviewNotes,
  reviewProjectTitle,
  reviewTitle,
  waitingSearch,
  type GithubSettings,
  type GithubStoreData,
  type GithubSyncResult,
  type PullRequestDetails,
  type ReviewEnd,
  type TrackedReview,
  type WaitingReview,
} from "../domain/github";
import { same } from "../domain/merge";
import { projectInFocus, PROJECTS_IN_FOCUS } from "../domain/project-focus";
import type { Action } from "../domain/types";
import type { GtdRepository } from "../repository/gtd-repository";
import { SyncedJsonFile } from "../state/synced-json-file";
import { githubRequest, GithubTokenError, type GithubRequest } from "./github-request";

export interface GithubStatus {
  state: "idle" | "syncing" | "success" | "error";
  /** ISO, when this device last heard from GitHub. */
  checkedAt?: string;
  /** How many reviews were waiting then. */
  waiting?: number;
  error?: string;
}

/** With more than this many new at once, a star on each would say nothing about what comes first. */
const FOCUS_AT_ONCE = 5;

/**
 * Keeps the reviews GitHub is waiting for on the person's list (`domain/github.ts` says as what), and
 * takes them off once it no longer waits. `GTD/github.json` says which Action stands for which pull
 * request. It never writes to GitHub.
 *
 * What is on the list is written before the store says so. A crash in between makes no second Action,
 * since an open one that links the pull request is taken over.
 */
export class GithubService {
  private store: GithubStoreData = emptyGithubStore();
  private loading: Promise<void> | null = null;
  private readonly file: SyncedJsonFile<GithubStoreData>;
  private status: GithubStatus = { state: "idle" };
  private readonly listeners = new Set<() => void>();
  private timer: number | null = null;
  private stopped = false;
  private settingsSeen = "";
  private refused = false;
  private active: Promise<GithubSyncResult> | null = null;

  constructor(
    private readonly app: App,
    private readonly repository: GtdRepository,
    private readonly getSettings: () => GithubSettings,
    /** Where reviews are done; the context of the Actions. */
    private readonly getContext: () => string,
    /** Told of what an automatic look changed. */
    private readonly onChanged: (result: GithubSyncResult) => void = () => undefined,
    /** Told once when an automatic look fails for want of a good token: reviews would stay away unnoticed. */
    private readonly onTokenRefused: (message: string) => void = () => undefined,
    private readonly request: GithubRequest = githubRequest(() => this.token()),
  ) {
    this.file = new SyncedJsonFile(app, {
      path: () => normalizePath(this.getSettings().storePath),
      parse: parseGithubStore,
      empty: emptyGithubStore,
      merge: mergeGithubStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
      },
    });
  }

  start(): () => void {
    this.settingsSeen = JSON.stringify(this.getSettings());
    const watching = this.file.watch();
    void this.load().then(() => this.schedule(20_000));
    return () => {
      this.stopped = true;
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = null;
      for (const ref of watching) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStatus(): GithubStatus {
    return this.status;
  }

  /** Turned on, with a token on this device. */
  ready(): boolean {
    return this.getSettings().enabled && Boolean(this.token());
  }

  private token(): string {
    const name = this.getSettings().tokenSecret;
    return (name ? this.app.secretStorage.getSecret(name) ?? "" : "").trim();
  }

  /** Called whenever any setting is saved; looks again only if one of GitHub's changed. */
  settingsChanged(): void {
    const settings = JSON.stringify(this.getSettings());
    if (settings === this.settingsSeen) return;
    this.settingsSeen = settings;
    this.refused = false;
    // Not at once: a number or path may still be being typed.
    this.schedule(5_000);
  }

  /** Arms the timer for the next look. */
  private schedule(delay: number): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !this.ready()) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.sync()
        .then((result) => {
          this.refused = false;
          if (Object.values(result).some(Boolean)) this.onChanged(result);
        })
        // The status says what went wrong; the next look tries again.
        .catch((error: unknown) => {
          if (!(error instanceof GithubTokenError) || this.refused) return;
          this.refused = true;
          this.onTokenRefused(error.message);
        })
        .finally(() => this.schedule(Math.max(5, this.getSettings().refreshMinutes) * 60_000));
    }, delay);
  }

  async sync(): Promise<GithubSyncResult> {
    if (this.active) return this.active;
    this.setStatus({ ...this.status, state: "syncing" });
    this.active = this.look()
      .then(({ waiting, ...result }) => {
        this.setStatus({ state: "success", checkedAt: new Date().toISOString(), waiting });
        return result;
      }, (error: unknown) => {
        this.setStatus({ ...this.status, state: "error", error: error instanceof Error ? error.message : String(error) });
        throw error;
      })
      .finally(() => {
        this.active = null;
      });
    return this.active;
  }

  private async look(): Promise<GithubSyncResult & { waiting: number }> {
    await this.load();
    // What another device noted since counts before anything is added here.
    await this.file.reload();
    const waiting = await this.waiting();
    const result = { actions: 0, projects: 0, reviewed: 0, gone: 0, waiting: waiting.length };

    const fresh: WaitingReview[] = [];
    for (const review of waiting) {
      const tracked = this.store.reviews[review.id];
      // Reviewed since it was noted, and asked for again: a new round, unless the old one is still open here.
      if (tracked && (review.reviewedAt <= tracked.reviewedAt || this.isOpen(tracked.actionId))) {
        await this.note(review.id, { ...tracked, reviewedAt: review.reviewedAt });
      } else fresh.push(review);
    }
    const focus = this.getSettings().focus && fresh.length <= FOCUS_AT_ONCE;
    let unread: unknown;
    for (const { id } of fresh) {
      // One that GitHub can't give, as may happen with a huge one, doesn't hold up the others.
      const data = await this.request(GITHUB_QUERIES.details, { id }).catch((error: unknown) => {
        unread ??= error;
        return null;
      });
      const pr = parseDetails(data?.node);
      if (!pr) continue;
      const added = await this.add(pr, focus);
      await this.note(id, added.review);
      if (added.as) result[added.as] += 1;
    }

    const still = new Set(waiting.map(({ id }) => id));
    const left = Object.keys(this.store.reviews).filter((id) => !still.has(id));
    for (let from = 0; from < left.length; from += 100) {
      const data = await this.request(GITHUB_QUERIES.left, { ids: left.slice(from, from + 100) });
      const { login } = (data.viewer ?? {}) as { login?: string };
      for (const node of Array.isArray(data.nodes) ? data.nodes : []) {
        const id = (node as { id?: string } | null)?.id ?? "";
        const tracked = this.store.reviews[id];
        const end = tracked && reviewEnd(node, tracked, login ?? "");
        if (!end) continue;
        if (await this.settle(tracked, end)) result[end] += 1;
        await this.note(id, null);
      }
    }
    if (unread) throw unread;
    return result;
  }

  private async waiting(): Promise<WaitingReview[]> {
    const search = waitingSearch(this.getSettings().teams);
    const waiting: WaitingReview[] = [];
    let after: string | null = null;
    for (;;) {
      const data = await this.request(GITHUB_QUERIES.waiting, { search, after });
      const found = data.search as { nodes?: unknown; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } | null | undefined;
      if (!found) throw new Error("GitHub didn't say which reviews are waiting.");
      waiting.push(...parseWaiting(found.nodes));
      const next = found.pageInfo?.hasNextPage ? found.pageInfo.endCursor ?? null : null;
      if (!next || next === after) return waiting;
      after = next;
    }
  }

  /** Puts a review on the list; `as` is `null` when an open Action stood for it already. */
  private async add(pr: PullRequestDetails, focus: boolean): Promise<{ review: TrackedReview; as: "actions" | "projects" | null }> {
    const { actions, projects } = this.repository.index.getSnapshot();
    const noted = { url: pr.link.url, reviewedAt: pr.reviewedAt };
    const existing = openReviewAction(actions, pr.link);
    if (existing) return { review: { ...noted, actionId: existing.id }, as: null };

    const action = { status: "next", context: this.getContext().trim() || "Laptop" } as const;
    if (!isProjectSized(pr, this.getSettings().projectLines)) {
      const actionId = await this.repository.createAction({
        ...action, title: reviewTitle(pr), estimate: reviewEstimate(linesToReview(pr)), body: reviewFacts(pr), focus,
      }, { automatic: true });
      return { review: { ...noted, actionId }, as: "actions" };
    }
    // A third Project in focus is the person's to decide on, so then the star goes on the first step alone.
    const room = projects.filter(projectInFocus).length < PROJECTS_IN_FOCUS;
    const { projectId, actionId } = await this.repository.createProjectWithAction({
      title: reviewProjectTitle(pr),
      desiredOutcome: `${pr.link.owner}/${pr.link.repository}#${pr.link.number} is reviewed.`,
      notes: reviewNotes(pr),
      externalLinks: [`[${pr.link.repository}#${pr.link.number}](${pr.link.url})`],
      inFocus: focus && room,
    }, { ...action, title: overviewTitle(pr), estimate: 15, focus: focus && !room }, { automatic: true });
    return { review: { ...noted, actionId, projectId }, as: "projects" };
  }

  /** Takes a review off the list; false when the person had already done so. */
  private async settle({ actionId, projectId }: TrackedReview, end: ReviewEnd): Promise<boolean> {
    const { actions, projects, projectsById } = this.repository.index.getSnapshot();
    const reviewed = end === "reviewed";
    const project = projectId ? projectsById.get(projectId) : undefined;
    // What the person added to the Project is theirs to finish, so then it stays open.
    const finishes = project !== undefined && project.status !== "completed" && project.status !== "cancelled"
      && !actions.some((action) => action.projectId === project.id && action.id !== actionId && isOpenAction(action))
      && !projects.some((child) => child.parentProjectId === project.id && child.status !== "completed" && child.status !== "cancelled");
    const open = this.isOpen(actionId);
    if (open) await this.repository.updateAction(actionId, { status: reviewed ? "done" : "cancelled" }, { automatic: true });
    if (finishes) await this.repository.setProjectStatus(project.id, reviewed ? "completed" : "cancelled", { automatic: true });
    return open || finishes;
  }

  private isOpen(actionId: string): boolean {
    const action = this.repository.index.getSnapshot().actionsById.get(actionId);
    return action !== undefined && isOpenAction(action);
  }

  // KEEPING

  private load(): Promise<void> {
    return this.loading ??= this.file.load().then((store) => {
      this.store = store;
    });
  }

  /** Written only when something changed, or every look would make the vault sync. */
  private async note(id: string, review: TrackedReview | null): Promise<void> {
    const { [id]: before, ...others } = this.store.reviews;
    if (same(review ?? undefined, before)) return;
    this.store = { ...this.store, reviews: review ? { ...others, [id]: review } : others };
    await this.file.write(this.store);
  }

  private setStatus(status: GithubStatus): void {
    this.status = status;
    for (const listener of this.listeners) listener();
  }
}

function isOpenAction(action: Action): boolean {
  return action.status !== "done" && action.status !== "cancelled";
}
