import { normalizePath, requestUrl, type App } from "obsidian";
import {
  emptyLinearStore,
  issueReference,
  issuesToBringIn,
  issueNote,
  issueTitle,
  LINEAR_ENDPOINT,
  LINEAR_QUERIES,
  linearIssueView,
  linearLink,
  mergeLinearStores,
  parseIssue,
  parseLinearStore,
  projectStatusFor,
  selfAssigned,
  startedParts,
  storedIssue,
  type FetchedIssue,
  type LinearHandled,
  type LinearIssue,
  type LinearIssueView,
  type LinearSettings,
  type LinearStoreData,
  type LinearSyncResult,
} from "../domain/linear";
import { same } from "../domain/merge";
import type { Project } from "../domain/types";
import type { GtdRepository } from "../repository/gtd-repository";
import { SyncedJsonFile } from "../state/synced-json-file";

export type LinearRequest = (request: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  contentType: string;
  throw: boolean;
}) => Promise<{ status: number; text: string }>;

export interface LinearStatus {
  state: "idle" | "syncing" | "success" | "error";
  /** ISO, when this device last heard from Linear. */
  checkedAt?: string;
  error?: string;
}

/**
 * Reads the person's Linear issues: new assigned ones come in (`domain/linear.ts` says as what), and
 * the status of those that Projects are linked to is kept in `GTD/linear.json`, where devices without
 * the key read it too. It never writes to Linear.
 *
 * As with mail, what an issue becomes is written first and that it was handled second, so a crash in
 * between can bring one in twice but never loses one.
 */
export class LinearService {
  private store: LinearStoreData = emptyLinearStore();
  private loading: Promise<void> | null = null;
  private readonly file: SyncedJsonFile<LinearStoreData>;
  private status: LinearStatus = { state: "idle" };
  private readonly listeners = new Set<() => void>();
  private timer: number | null = null;
  private stopped = false;
  private settingsSeen = "";
  private active: Promise<LinearSyncResult> | null = null;

  constructor(
    private readonly app: App,
    private readonly repository: GtdRepository,
    private readonly getSettings: () => LinearSettings,
    /** Told of what an automatic look brought in. */
    private readonly onBroughtIn: (result: LinearSyncResult) => void = () => undefined,
    private readonly request: LinearRequest = requestUrl as unknown as LinearRequest,
  ) {
    this.file = new SyncedJsonFile(app, {
      path: () => normalizePath(this.getSettings().storePath),
      parse: parseLinearStore,
      empty: emptyLinearStore,
      merge: mergeLinearStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.notify();
      },
    });
  }

  start(): () => void {
    this.settingsSeen = JSON.stringify(this.getSettings());
    const watching = this.file.watch();
    void this.load().then(() => this.schedule(15_000));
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

  getStatus(): LinearStatus {
    return this.status;
  }

  /** Turned on, with a key on this device. */
  ready(): boolean {
    return this.getSettings().enabled && Boolean(this.apiKey());
  }

  /** The issue a Project is linked to, as last seen by any device. */
  view(project: Project): LinearIssueView | null {
    return linearIssueView(project, this.store);
  }

  /** Assigned issues that stayed out when Linear was connected, some of them finished by now. */
  leftOut(): number {
    return Object.values(this.store.handled).filter((what) => what === "before").length;
  }

  /** Called whenever any setting is saved; looks again only if one of Linear's changed. */
  settingsChanged(): void {
    const settings = JSON.stringify(this.getSettings());
    if (settings === this.settingsSeen) return;
    this.settingsSeen = settings;
    this.schedule();
  }

  /** Arms the timer for the next look. */
  schedule(delay = 1_000): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !this.ready()) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.sync()
        .then((result) => {
          if (result.projects || result.inbox || result.baselined !== null) this.onBroughtIn(result);
        })
        // The status says what went wrong; the next look tries again.
        .catch(() => undefined)
        .finally(() => this.schedule(Math.max(5, this.getSettings().refreshMinutes) * 60_000));
    }, delay);
  }

  /** `leftOut` also brings in what was assigned before Linear was connected. */
  async sync(options: { leftOut?: boolean } = {}): Promise<LinearSyncResult> {
    if (this.active) {
      if (!options.leftOut) return this.active;
      await this.active.catch(() => undefined);
    }
    this.setStatus({ ...this.status, state: "syncing" });
    this.active = this.look(options.leftOut === true)
      .then((result) => {
        this.setStatus({ state: "success", checkedAt: new Date().toISOString() });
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

  private async look(leftOut: boolean): Promise<LinearSyncResult> {
    await this.load();
    // What another device brought in since counts before anything is brought in here.
    await this.file.reload();
    const { viewerId, issues } = await this.assignedIssues();
    const assigned = await this.withParts(issues);
    const result: LinearSyncResult = { projects: 0, inbox: 0, baselined: null };

    if (!this.store.baselines.includes(viewerId)) {
      const before = assigned.filter((issue) => this.store.handled[issue.id] === undefined);
      result.baselined = before.length;
      const handled = { ...this.store.handled, ...Object.fromEntries(before.map((issue) => [issue.id, "before" as const])) };
      await this.save({ ...this.store, baselines: [...this.store.baselines, viewerId], handled });
      if (leftOut) result.baselined = null;
    }

    for (const issue of issuesToBringIn(assigned, this.store, this.inVault(), leftOut)) {
      const as = await this.bringIn(issue, viewerId);
      result[as === "project" ? "projects" : "inbox"] += 1;
      await this.save({
        ...this.store,
        handled: { ...this.store.handled, [issue.id]: as },
        issues: { ...this.store.issues, [issue.id]: storedIssue(issue) },
      });
    }

    await this.refreshLinked(assigned);
    return result;
  }

  private async bringIn(issue: FetchedIssue, viewerId: string): Promise<Extract<LinearHandled, "project" | "inbox">> {
    const link = { id: issue.id, link: linearLink(issue) };
    if (this.getSettings().createProjects && await this.isSelfAssigned(issue, viewerId)) {
      await this.repository.createLinearProject({ title: issueTitle(issue), status: projectStatusFor(issue), notes: issueNote(issue), linear: link }, { automatic: true });
      return "project";
    }
    await this.repository.createLinearInboxItem(issueTitle(issue), issueNote(issue), link);
    return "inbox";
  }

  /** The status of the issues that Projects are linked to or that wait in the Inbox. Finished Projects aren't asked about. */
  private async refreshLinked(assigned: readonly FetchedIssue[]): Promise<void> {
    const projects = this.repository.index.getSnapshot().projects.filter((project) => project.linearIssueId);
    const linked = this.inVault();
    const open = new Set(projects.filter((project) => project.status !== "completed" && project.status !== "cancelled").map((project) => project.linearIssueId!));
    const fresh = new Map(assigned.map((issue) => [issue.id, issue]));
    const others = [...open].filter((id) => !fresh.has(id));
    for (let from = 0; from < others.length; from += 100) {
      const ids = others.slice(from, from + 100);
      const data = await this.ask(LINEAR_QUERIES.byId, { ids });
      for (const issue of await this.withParts(issuesIn(data.issues, viewerOf(data)))) fresh.set(issue.id, issue);
      // Asked for and not there: deleted, or no longer visible to the person.
      for (const id of ids) if (!fresh.has(id) && this.store.issues[id]) fresh.set(id, gone(this.store.issues[id]!));
    }
    // What was brought in a moment ago may not be in the index yet.
    for (const { id } of assigned) if (this.store.handled[id] === "project" || this.store.handled[id] === "inbox") linked.add(id);
    const issues: Record<string, LinearIssue> = {};
    for (const id of new Set([...Object.keys(this.store.issues), ...open])) {
      const issue = fresh.has(id) ? storedIssue(fresh.get(id)!) : this.store.issues[id];
      if (issue && linked.has(id)) issues[id] = issue;
    }
    await this.save({ ...this.store, issues });
  }

  /** Links a Project to the issue named by its address or identifier. */
  async link(projectId: string, reference: string): Promise<LinearIssue> {
    const name = issueReference(reference);
    if (!name) throw new Error("Paste the address of a Linear issue, or its number such as ENG-123.");
    await this.load();
    const data = await this.ask(LINEAR_QUERIES.one, { id: name });
    const [issue] = await this.withParts(issuesIn({ nodes: [data.issue] }, viewerOf(data)));
    if (!issue) throw new Error(`Linear has no issue ${name} that you can see.`);
    const other = this.repository.index.getSnapshot().projects.find((project) => project.linearIssueId === issue.id && project.id !== projectId);
    if (other) throw new Error(`${issue.identifier} is already linked to “${other.title}”.`);
    await this.repository.setProjectLinearIssue(projectId, { id: issue.id, link: linearLink(issue) });
    await this.save({
      ...this.store,
      handled: { ...this.store.handled, [issue.id]: "project" },
      issues: { ...this.store.issues, [issue.id]: storedIssue(issue) },
    });
    return issue;
  }

  // READING

  private async assignedIssues(): Promise<{ viewerId: string; issues: FetchedIssue[] }> {
    const issues: FetchedIssue[] = [];
    let after: string | null = null;
    for (;;) {
      const data = await this.ask(LINEAR_QUERIES.assigned, { after });
      const viewerId = viewerOf(data);
      if (!viewerId) throw new Error("Linear didn't say whose key this is.");
      const connection = record(record(data.viewer).assignedIssues);
      issues.push(...issuesIn(connection, viewerId));
      const page = record(connection.pageInfo);
      if (page.hasNextPage !== true || typeof page.endCursor !== "string" || page.endCursor === after) return { viewerId, issues };
      after = page.endCursor;
    }
  }

  /** The issues with how full their status's symbol is. Without an answer they stay half full; that is no reason to fail. */
  private async withParts(issues: FetchedIssue[]): Promise<FetchedIssue[]> {
    if (!issues.some((issue) => issue.stateType === "started")) return issues;
    const data = await this.ask(LINEAR_QUERIES.started, {}).catch(() => ({}));
    const parts = startedParts(record(record(data).workflowStates).nodes);
    return issues.map((issue) => ({ ...issue, statePart: parts.get(issue.stateId) ?? issue.statePart }));
  }

  private async isSelfAssigned(issue: FetchedIssue, viewerId: string): Promise<boolean> {
    const data = await this.ask(LINEAR_QUERIES.history, { id: issue.id });
    return selfAssigned(record(data.issue).history, issue.creatorId, viewerId);
  }

  private async ask(query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
    const key = this.apiKey();
    if (!key) throw new Error("There is no Linear API key on this device.");
    let response: { status: number; text: string };
    try {
      response = await this.request({
        url: LINEAR_ENDPOINT,
        method: "POST",
        headers: { Authorization: key },
        contentType: "application/json",
        body: JSON.stringify({ query, variables }),
        throw: false,
      });
    } catch {
      throw new Error("Linear could not be reached.");
    }
    if (response.status === 401 || response.status === 403) throw new Error("Linear didn't accept the API key.");
    let body: Record<string, unknown> = {};
    try {
      body = record(JSON.parse(response.text));
    } catch {
      // Not JSON: told below by its status.
    }
    const [problem] = Array.isArray(body.errors) ? body.errors : [];
    if (problem) {
      const code = record(record(problem).extensions).code;
      if (code === "AUTHENTICATION_ERROR") throw new Error("Linear didn't accept the API key.");
      if (code === "RATELIMITED") throw new Error("Linear was asked too often; the next look tries again.");
      const message = record(problem).message;
      throw new Error(`Linear answered: ${typeof message === "string" ? message : "an unknown error"}`);
    }
    if (response.status >= 400 || !body.data) throw new Error(`Linear answered with status ${response.status}.`);
    return record(body.data);
  }

  private apiKey(): string {
    const name = this.getSettings().apiKeySecret;
    return (name ? this.app.secretStorage.getSecret(name) ?? "" : "").trim();
  }

  // KEEPING

  /** The issues that are in the vault already, linked to a Project or waiting in the Inbox. */
  private inVault(): Set<string> {
    const { projects, inboxItems } = this.repository.index.getSnapshot();
    return new Set([...projects, ...inboxItems].flatMap((entry) => entry.linearIssueId ?? []));
  }

  private load(): Promise<void> {
    return this.loading ??= this.file.load().then((store) => {
      this.store = store;
      this.notify();
    });
  }

  /** Written only when something changed, or every look would make the vault sync. */
  private async save(next: LinearStoreData): Promise<void> {
    if (same(next, this.store)) return;
    this.store = next;
    this.notify();
    await this.file.write(next);
  }

  private setStatus(status: LinearStatus): void {
    this.status = status;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function viewerOf(data: Record<string, unknown>): string {
  const id = record(data.viewer).id;
  return typeof id === "string" ? id : "";
}

function issuesIn(connection: unknown, viewerId: string): FetchedIssue[] {
  const nodes = record(connection).nodes;
  return (Array.isArray(nodes) ? nodes : []).flatMap((node) => parseIssue(node, viewerId) ?? []);
}

function gone(issue: LinearIssue): FetchedIssue {
  return { ...issue, state: "Not found in Linear", stateType: "canceled", stateColor: "", description: "", creatorId: "", stateId: "" };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
