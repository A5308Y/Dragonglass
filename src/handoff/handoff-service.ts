import { normalizePath, requestUrl, TFile, type App } from "obsidian";
import { isTaskId, json, newTaskId, notesPath, runPath, safePath, taskPath } from "../../agent/handoff/layout.mjs";
import { HandoffRepository, HandoffTokenError, type RepositoryFiles, type RepositoryRequest } from "../../agent/handoff/repository.mjs";
import { beforeDelegation, takeBack } from "../domain/delegated-action";
import { agentActionTitle, agentQuestionTitle, resultsFolderName, runReportInboxItem, withoutEntityFrontmatter } from "../domain/delegation";
import {
  agentLabel,
  conversationNote,
  emptyHandoffStore,
  handoffRunStatus,
  handoffStatusText,
  isOver,
  mergeHandoffStores,
  openQuestions,
  parseHandoffStore,
  parseHelper,
  parseReport,
  reported,
  resultPath,
  waitsFor,
  withoutOldHandoffs,
  type Handoff,
  type HandoffAgent,
  type HandoffReport,
  type HandoffSettings,
  type HandoffStoreData,
} from "../domain/handoff";
import type { Action, Project } from "../domain/types";
import type { GtdRepository } from "../repository/gtd-repository";
import { SyncedJsonFile } from "../state/synced-json-file";
import { localDate } from "../utils/date";

/** While something is under way; nothing is asked otherwise. */
const LOOK_MS = 60_000;
/** Results another device began to bring in are taken over after this long without an end. */
const CLAIM_MS = 30 * 60_000;
const MAX_NOTE_BYTES = 10 * 1024 * 1024;
const MAX_NOTES_BYTES = 40 * 1024 * 1024;
const AGENTS_KEY = "dragonglass-handoff-agents";
const DEVICE_KEY = "dragonglass-handoff-device";

export interface HandoffRequest {
  agent: HandoffAgent;
  instructions: string;
  /** The message as the dialog showed it. */
  brief: string;
  notes: readonly TFile[];
  action?: Action;
  project?: Project;
}

export interface HandoffView {
  id: string;
  title: string;
  projectId: string;
  createdAt: string;
  status: ReturnType<typeof handoffRunStatus>;
  statusText: string;
  agent: string;
  questions: Handoff["questions"];
  /** The report in the vault, or `""`. */
  reportPath: string;
}

/** What the repository says before a task is sent. */
export interface HandoffOverview {
  agents: HandoffAgent[];
  /** The vault paths of the notes shared for this Project so far. */
  shared: string[];
}

/**
 * Hands tasks to agents on another machine through the private repository, and brings their questions
 * and results back. It works on every device, phones included: all it needs is GitHub's web API.
 *
 * `GTD/handoffs.json` remembers the tasks. Any device with the token looks after them; the one that
 * claims an ended task in the repository brings its results into the vault, so no two do.
 */
export class HandoffService {
  private store: HandoffStoreData = emptyHandoffStore();
  private loading: Promise<void> | null = null;
  private readonly file: SyncedJsonFile<HandoffStoreData>;
  private readonly listeners = new Set<() => void>();
  private timer: number | null = null;
  private stopped = false;
  private active: Promise<void> | null = null;
  /** The commit seen last, and for which tasks: while neither changes, there is nothing new. */
  private seen = "";
  private trouble = "";

  constructor(
    private readonly app: App,
    private readonly repository: GtdRepository,
    private readonly getSettings: () => HandoffSettings,
    /** Tells the person something they would otherwise miss. */
    private readonly tell: (message: string) => void = () => undefined,
    private readonly request: RepositoryRequest = askWithObsidian,
  ) {
    this.file = new SyncedJsonFile(app, {
      path: () => normalizePath(this.getSettings().storePath),
      parse: parseHandoffStore,
      empty: emptyHandoffStore,
      merge: mergeHandoffStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.notify();
        this.schedule();
      },
    });
  }

  start(): () => void {
    const watching = this.file.watch();
    // The person comes back to Obsidian to see how far it is.
    const back = () => {
      if (document.visibilityState === "visible" && this.underWay().length) this.schedule(1_000);
    };
    document.addEventListener("visibilitychange", back);
    void this.load().then(() => this.schedule(10_000));
    return () => {
      this.stopped = true;
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = null;
      document.removeEventListener("visibilitychange", back);
      for (const ref of watching) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Whether this device can hand tasks over: a repository is named, and its token is here. */
  ready(): boolean {
    return Boolean(this.getSettings().repository && this.token());
  }

  /** The agents the repository named last; `overview` asks again. */
  agents(): HandoffAgent[] {
    const kept = this.app.loadLocalStorage(AGENTS_KEY) as unknown;
    return (Array.isArray(kept) ? kept : []).flatMap((agent: HandoffAgent) =>
      parseHelper({ device: agent?.device, providers: [{ ...agent, id: agent?.provider }] }));
  }

  views(): HandoffView[] {
    return Object.values(this.store.tasks).sort((left, right) => right.createdAt.localeCompare(left.createdAt)).map((task) => {
      const report = task.folder ? `${task.folder}/REPORT.md` : "";
      return {
        id: task.id,
        title: task.title,
        projectId: task.projectId ?? "",
        createdAt: task.createdAt,
        status: handoffRunStatus(task),
        statusText: handoffStatusText(task),
        agent: agentLabel({ name: task.agent, device: task.device }),
        questions: openQuestions(task),
        reportPath: report && this.app.vault.getAbstractFileByPath(report) instanceof TFile ? report : "",
      };
    });
  }

  /** The hand-off an Action is waiting for. */
  forAction(actionId: string): HandoffView | undefined {
    const task = Object.values(this.store.tasks).find((candidate) => candidate.actionId === actionId && !candidate.settled);
    return task && this.views().find(({ id }) => id === task.id);
  }

  /** Which agents there are, and what is shared for a Project already. Also what the settings' test asks. */
  async overview(projectId?: string): Promise<HandoffOverview> {
    const remote = this.remote();
    await remote.check();
    const files = await remote.files(await remote.head());
    const agents: HandoffAgent[] = [];
    for (const [path, file] of files) if (/^helpers\/[^/]+\.json$/.test(path)) agents.push(...parseHelper(await remote.readJson(file)));
    this.app.saveLocalStorage(AGENTS_KEY, agents);
    const prefix = projectId ? notesPath(projectId) : "";
    return { agents, shared: prefix ? [...files.keys()].flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : [])) : [] };
  }

  /**
   * Sends a task: the message and the chosen notes, in one commit. The notes are what the Project's agent
   * has from now on, so one that isn't chosen any more is taken out of the repository. Answers the task's id.
   */
  async send({ agent, instructions, brief, notes, action, project }: HandoffRequest): Promise<string> {
    await this.load();
    if (!instructions.trim()) throw new Error("Say what you'd like the agent to do.");
    if (action && this.forAction(action.id)) throw new Error("An agent is working on this Action already.");
    const now = new Date();
    const id = newTaskId(now);
    const folder = project?.id ?? id;
    const prefix = notesPath(folder);
    const shared: Array<{ path: string; data: string | Uint8Array }> = [];
    let bytes = 0;
    for (const file of notes) {
      if (!safePath(file.path)) throw new Error(`“${file.path}” can't be shared: its name or folder has characters that don't work everywhere.`);
      const data = new Uint8Array(await this.app.vault.readBinary(file));
      bytes += data.length;
      if (data.length > MAX_NOTE_BYTES || bytes > MAX_NOTES_BYTES) throw new Error("That is too much at once: 10 MB for one file and 40 MB in all is the most.");
      shared.push({ path: `${prefix}${file.path}`, data: file.extension === "md" ? new TextDecoder().decode(data) : data });
    }
    const title = action?.title ?? (instructions.trim().split("\n")[0] ?? "").slice(0, 120);
    const paths = new Set(shared.map(({ path }) => path));
    const remote = this.remote();
    // Asked every time: a repository can be made public, and must not get notes then.
    await remote.check();
    await remote.commit(`${id}: new task`, (files) => ({
      write: [
        ...shared,
        { path: taskPath(id, "brief.md"), data: brief },
        {
          path: taskPath(id, "task.json"),
          data: json({
            id, device: agent.device, provider: agent.provider, title, folder,
            projectId: project?.id ?? "", projectTitle: project?.title ?? "", notes: notes.map(({ path }) => path), createdAt: now.toISOString(),
          }),
        },
      ],
      remove: [...files.keys()].filter((path) => path.startsWith(prefix) && !paths.has(path)),
    }));

    const task: Handoff = {
      id, title, provider: agent.provider, agent: agent.name, device: agent.device, createdAt: now.toISOString(),
      ...(project ? { projectId: project.id } : {}),
      ...(action ? { actionId: action.id, before: beforeDelegation(action) } : {}),
      state: "sent", questions: [], answered: [], updatedAt: now.toISOString(),
    };
    // Remembered before the Action changes, so that nothing that was sent can be forgotten.
    await this.keep(task);
    if (action) await this.repository.updateAction(action.id, { status: "waiting", delegatedTo: waitsFor(task), followUp: "" });
    else if (project) {
      const actionId = await this.repository.createAction({ title: agentActionTitle(instructions), status: "waiting", projectId: project.id, context: "", waitingSince: localDate() });
      await this.keep({ ...task, actionId });
    }
    this.schedule();
    return id;
  }

  async answer(id: string, questionId: string, answer: string): Promise<void> {
    const task = this.task(id);
    if (!answer.trim()) throw new Error("Write an answer first.");
    if (!openQuestions(task).some((question) => question.id === questionId)) throw new Error("This question isn't open any more.");
    await this.remote().commit(`${id}: answer`, () => ({
      write: [{ path: taskPath(id, `answers/${questionId}.json`), data: json({ id: questionId, answer: answer.trim(), answeredAt: new Date().toISOString() }) }],
    }));
    const current = this.task(id);
    await this.change(current, { ...current, answered: [...current.answered, questionId] });
    this.schedule();
  }

  /** Takes a task back. One that hasn't begun is over at once; a running one says so itself, with what it has made. */
  async stop(id: string): Promise<void> {
    const task = this.task(id);
    if (isOver(task) || task.state === "stopping") return;
    await this.remote().commit(`${id}: stop`, () => ({ write: [{ path: taskPath(id, "stop.json"), data: json({ stoppedAt: new Date().toISOString() }) }] }));
    const current = this.task(id);
    if (current.state === "sent" || current.state === "blocked") {
      await this.endAction({ ...current, state: "stopped" });
      await this.keep({ ...current, state: "stopped", questions: [], settled: true });
    } else await this.change(current, { ...current, state: "stopping" });
    this.schedule();
  }

  // LOOKING

  /** Asks how the open tasks are doing. */
  look(): Promise<void> {
    return this.active ??= this.lookNow().finally(() => {
      this.active = null;
    });
  }

  private schedule(delay = LOOK_MS): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !this.underWay().length || !this.ready()) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.look()
        .then(() => {
          this.trouble = "";
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          // GitHub can be out of reach for a while; a refused token stays refused until the person changes it.
          if (error instanceof HandoffTokenError && message !== this.trouble) this.tell(`${message} Answers from your agents don't come in until then.`);
          this.trouble = message;
        })
        .finally(() => this.schedule());
    }, delay);
  }

  private async lookNow(): Promise<void> {
    await this.load();
    await this.file.reload();
    if (!this.underWay().length) return;
    const remote = this.remote();
    const head = await remote.head();
    // A task from another device can arrive in the vault after its commits were seen here.
    const seeing = (): string => [head, ...this.underWay().map(({ id }) => id)].join(" ");
    if (seeing() === this.seen) return;
    const files = await remote.files(head);
    let later = false;
    let trouble: unknown;
    for (const { id } of this.underWay()) {
      try {
        const report = parseReport(await remote.readJson(files.get(runPath(id, "status.json"))));
        if (!report) continue;
        const task = this.task(id);
        await this.change(task, reported(task, report, new Date().toISOString()));
        if (isOver(this.task(id)) && !await this.settle(this.task(id), report, remote, files)) later = true;
      } catch (error) {
        // One that can't be read doesn't hold up the others.
        trouble ??= error;
      }
    }
    if (trouble) throw trouble;
    // Somebody else's claim has to be looked at again even if nothing changes in the repository.
    this.seen = later ? "" : seeing();
  }

  /** Stores a task's new state, and shows a question on its Action when one came up or went. */
  private async change(before: Handoff, after: Handoff): Promise<void> {
    if (after === before) return;
    await this.keep(after);
    const [had] = openQuestions(before);
    const [has] = openQuestions(after);
    if (had?.id === has?.id) return;
    if (has) this.tell(`${agentLabel({ name: after.agent, device: after.device })} asks about “${after.title}”: ${has.question}`);
    const action = this.waitingAction(after);
    if (!action) return;
    await this.repository.updateAction(action.id, {
      followUp: has ? localDate() : "",
      ...(after.before ? { delegatedTo: waitsFor(after) } : { title: has ? agentQuestionTitle(has.question) : agentActionTitle(after.title) }),
    }, { automatic: true });
  }

  // THE END

  /** Brings an ended task's results into the vault; false when another device is at it. */
  private async settle(task: Handoff, report: HandoffReport, remote: HandoffRepository, files: RepositoryFiles): Promise<boolean> {
    if (!await this.claim(task.id, remote)) return false;
    // The other device may have been done with it before this one's claim.
    await this.file.reload();
    let current = this.task(task.id);
    if (current.settled) return true;

    const project = current.projectId ? this.repository.index.getSnapshot().projectsById.get(current.projectId) : undefined;
    const prefix = runPath(current.id, "outbox/");
    const results = [...files].filter(([path]) => path.startsWith(prefix));
    let folder = current.folder ?? "";
    if (results.length && !folder) {
      const parent = project?.supportPath ? `${project.supportPath}/Agent runs` : this.getSettings().directory;
      folder = this.freeFolder(normalizePath(`${parent}/${resultsFolderName(new Date(current.createdAt), current.title.slice(0, 80))}`));
      // Kept first, so that a second try after a crash goes on in the same folder.
      current = { ...current, folder };
      await this.keep(current);
    }
    const left = [...report.left];
    let excerpt = "";
    for (const [path, file] of results) {
      const name = path.slice(prefix.length);
      const target = resultPath(folder, name);
      if (!target) {
        left.push(name);
        continue;
      }
      const data = await remote.read(file);
      if (!target.toLowerCase().endsWith(".md")) {
        await this.create(target, data);
        continue;
      }
      // A copied Project or Action note would be a second one with the same id; it arrives as a plain note.
      const { text } = withoutEntityFrontmatter(new TextDecoder().decode(data));
      if (name === "REPORT.md") excerpt = text;
      await this.create(target, text);
    }
    if (folder) await this.saveConversation(current, folder, remote, files);

    await this.endAction(current);
    await this.reportToInbox(current, project, folder, excerpt, left);
    await this.keep({ ...current, questions: [], settled: true });
    this.tell(`${agentLabel({ name: current.agent, device: current.device })}, “${current.title}”: ${handoffStatusText(current)}.`);
    return true;
  }

  /** GitHub takes only one of two commits made at once, so only one device gets to bring the results in. */
  private async claim(id: string, remote: HandoffRepository): Promise<boolean> {
    const path = taskPath(id, "received.json");
    const device = this.device();
    let mine = false;
    await remote.commit(`${id}: received`, async (files) => {
      const { device: by, at } = await remote.readJson(files.get(path)) ?? {};
      mine = by === device || !files.has(path) || !(Date.now() - Date.parse(String(at)) < CLAIM_MS);
      return mine && by !== device ? { write: [{ path, data: json({ device, at: new Date().toISOString() }) }] } : null;
    });
    return mine;
  }

  private async saveConversation(task: Handoff, folder: string, remote: HandoffRepository, files: RepositoryFiles): Promise<void> {
    const said = files.get(runPath(task.id, "conversation.jsonl"));
    const brief = files.get(taskPath(task.id, "brief.md"));
    if (!said) return;
    const read = async (file: typeof brief) => (file ? new TextDecoder().decode(await remote.read(file)) : "");
    const note = conversationNote(task.title, task.agent, await read(brief), await read(said));
    if (note) await this.create(`${folder}/Conversation.md`, note);
  }

  /**
   * An Action whose task is done is done; the report in the Inbox is what is left to look at. One whose task
   * failed or was taken back is the person's again. An Action they changed themselves meanwhile stays as it is.
   */
  private async endAction(task: Handoff): Promise<void> {
    const action = this.waitingAction(task);
    if (!action) return;
    const { before } = task;
    await this.repository.updateAction(action.id, before && task.state !== "finished"
      ? takeBack(before)
      : { status: "done", ...(before ? { delegatedTo: agentLabel({ name: task.agent, device: task.device }) } : { title: agentActionTitle(task.title) }) },
    { automatic: true });
  }

  private async reportToInbox(task: Handoff, project: Project | undefined, folder: string, excerpt: string, left: readonly string[]): Promise<void> {
    const action = task.actionId ? this.repository.index.getSnapshot().actionsById.get(task.actionId) : undefined;
    const about = task.before && action ? action : project;
    const { title, body } = runReportInboxItem({
      projectTitle: task.title,
      projectPath: about?.file.path ?? task.title,
      status: task.state === "finished" ? "finished" : task.state === "stopped" ? "stopped" : "failed",
      statusText: handoffStatusText(task),
      spent: `${agentLabel({ name: task.agent, device: task.device })}${task.model ? `: ${task.model}` : ""}`,
      resultsFolder: folder,
      hasReport: Boolean(excerpt),
      reportExcerpt: excerpt,
      again: "To try again, delegate it once more.",
    });
    const missing = left.length
      ? `\n\nStayed on ${task.device}, since ${left.length === 1 ? "it can't" : "they can't"} go into the vault: ${left.map((name) => `\`${name.replace(/[`\r\n]/g, " ")}\``).join(", ")}.`
      : "";
    await this.repository.createInboxItem(title, `${body}${missing}`, { automatic: true });
  }

  // THE VAULT

  /** Leaves a file that is there from a first try. */
  private async create(path: string, data: string | Uint8Array): Promise<void> {
    if (this.app.vault.getAbstractFileByPath(path)) return;
    let folder = "";
    for (const part of path.split("/").slice(0, -1)) {
      folder = folder ? `${folder}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    }
    if (typeof data === "string") await this.app.vault.create(path, data);
    else await this.app.vault.createBinary(path, data.slice().buffer);
  }

  private freeFolder(base: string): string {
    let folder = base;
    for (let suffix = 2; this.app.vault.getAbstractFileByPath(folder); suffix += 1) folder = `${base} ${suffix}`;
    return folder;
  }

  /** The task's Action while it still waits for it; one the person changed is theirs. */
  private waitingAction(task: Handoff): Action | undefined {
    const action = task.actionId ? this.repository.index.getSnapshot().actionsById.get(task.actionId) : undefined;
    return action?.status === "waiting" ? action : undefined;
  }

  // KEEPING

  private underWay(): Handoff[] {
    return Object.values(this.store.tasks).filter(({ settled }) => !settled);
  }

  private task(id: string): Handoff {
    const task = isTaskId(id) ? this.store.tasks[id] : undefined;
    if (!task) throw new Error("This hand-off no longer exists.");
    return task;
  }

  private load(): Promise<void> {
    return this.loading ??= this.file.load().then((store) => {
      this.store = store;
      this.notify();
    });
  }

  private async keep(task: Handoff): Promise<void> {
    const now = new Date();
    this.store = withoutOldHandoffs({ ...this.store, tasks: { ...this.store.tasks, [task.id]: { ...task, updatedAt: now.toISOString() } } }, now);
    await this.file.write(this.store);
    this.notify();
  }

  private remote(): HandoffRepository {
    const { repository } = this.getSettings();
    if (!repository) throw new Error("Name the private repository for hand-offs in Dragonglass settings first.");
    return new HandoffRepository({ name: repository, token: () => this.token(), request: this.request });
  }

  private token(): string {
    const name = this.getSettings().tokenSecret;
    return (name ? this.app.secretStorage.getSecret(name) ?? "" : "").trim();
  }

  private device(): string {
    const kept = this.app.loadLocalStorage(DEVICE_KEY) as unknown;
    if (typeof kept === "string" && kept) return kept;
    const device = newTaskId();
    this.app.saveLocalStorage(DEVICE_KEY, device);
    return device;
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

const askWithObsidian: RepositoryRequest = async ({ url, method, headers, body }) => {
  const { status, text } = await requestUrl({ url, method, headers, ...(body === undefined ? {} : { body }), throw: false });
  return { status, text };
};
