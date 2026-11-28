import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import { checklistItems, findRun } from "../domain/checklist";
import { projectBreadcrumb } from "../domain/project-hierarchy";
import type { ChecklistService } from "../checklists/checklist-service";
import type { PomodoroService } from "../pomodoro/pomodoro-service";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { openWebLink } from "../ui/open-link";
import { createUlid } from "../utils/ulid";
import { FOCUS_SESSION_TITLE } from "../domain/pomodoro";
import { assertNever } from "./elm-host";
import { executeSupportCommand, projectDetail } from "./project-detail";
import type { Project } from "../domain/types";
import {
  elmChecklistRun,
  elmPomodoro,
  elmSnapshot,
  parsePomodoroCommand,
  type ElmPomodoroChecklists,
  type ElmPomodoroCommand,
  type ElmPomodoroEvent,
  type ElmPomodoroDto, type ElmSnapshotDto,
} from "./protocol";

/** What a session can be spent on. */
export type PomodoroSubject = { kind: "project"; projectId: string } | { kind: "checklist"; path: string };

/** Hosts the Pomodoro view. The session itself lives in `PomodoroService`. */
export class ElmPomodoroHost extends ElmSurface<ElmPomodoroEvent> {
  /** Checklists as last read; the notes are read asynchronously, so the first state has none. */
  private checklistState: ElmPomodoroChecklists = { choices: [], run: null, focusReset: null };
  /**
   * Counts support reads, so the latest wins. A counter of its own: `latest` is taken by the
   * checklist reads, and a support read must not cancel one of those or the other way round.
   */
  private supportVersion = 0;
  /** The Project the support material was last sent for, so a session that stays put isn't re-sent needlessly. */
  private supportProjectId: string | null = null;

  constructor(
    node: HTMLElement,
    private readonly services: GtdServices,
    private readonly pomodoro: PomodoroService,
    private readonly checklists: ChecklistService,
    initial: PomodoroSubject | null,
  ) {
    super("Pomodoro");
    const app = Elm.Pomodoro.init({
      node,
      flags: {
        snapshot: this.snapshot(),
        pomodoro: this.state(),
        initialProjectId: initial?.kind === "project" ? initial.projectId : null,
        initialChecklistPath: initial?.kind === "checklist" ? initial.path : null,
        nowMs: Date.now(),
      },
    });
    this.connect({
      fromHost: app.ports.pomodoroFromHost,
      toHost: app.ports.pomodoroToHost,
      commands: {
        parse: parsePomodoroCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Pomodoro operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => {
      this.send({ type: "snapshot", snapshot: this.snapshot() });
      // Any vault change may be a support file added, edited or removed.
      void this.sendSessionSupport(true);
    }, "Pomodoro"));
    this.listen(pomodoro.subscribe(() => {
      // The clock updates at once; the checklist run follows once its note is read.
      this.send({ type: "pomodoro", pomodoro: this.state() });
      void this.readChecklists();
      void this.sendSessionSupport(false);
    }));
    this.listen(checklists.subscribe(() => void this.readChecklists()));
    void this.readChecklists();
    void this.sendSessionSupport(true);
  }

  refresh(): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    void this.readChecklists();
    void this.sendSessionSupport(true);
  }

  select(subject: PomodoroSubject): void {
    this.send(subject.kind === "project"
      ? { type: "select-project", projectId: subject.projectId }
      : { type: "select-checklist", path: subject.path });
  }

  /** Reads the checklists and the running session's run, then sends the whole state. */
  private readChecklists(): Promise<void> {
    return this.latest(async (): Promise<ElmPomodoroChecklists> => {
      const choices = [];
      for (const note of this.checklists.checklists()) {
        choices.push({ ...note, itemCount: checklistItems((await this.checklists.read(note.path)) ?? []).length });
      }
      const runId = this.pomodoro.getStore().active?.checklist?.runId;
      const store = this.checklists.getStore();
      const run = runId ? findRun(store, runId) : undefined;
      const focusReset = this.services.getSettings().checklists.focusReset;
      return {
        choices,
        run: run ? elmChecklistRun(run, await this.checklists.read(run.path), store) : null,
        focusReset: choices.some((choice) => choice.path === focusReset) ? focusReset : null,
      };
    }, (state) => {
      this.checklistState = state;
      this.send({ type: "pomodoro", pomodoro: this.state() });
    });
  }

  /**
   * Sends the running session's Support Material: its Project and the Active sub-projects below,
   * the tree whose Actions the session shows, with each file under the Project that owns it most
   * deeply. Nothing for a checklist session or between sessions. `changed` is false when only the
   * session's clock moved, which leaves the material as it was sent.
   */
  private async sendSessionSupport(changed: boolean): Promise<void> {
    const projectId = this.pomodoro.getStore().active?.projectId || null;
    if (!changed && projectId === this.supportProjectId) return;
    this.supportProjectId = projectId;
    const version = ++this.supportVersion;
    const snapshot = this.services.repository.index.getSnapshot();
    const root = projectId ? snapshot.projectsById.get(projectId) : undefined;
    const tree = root ? sessionTree(root, snapshot.projects) : [];
    const files = this.services.repository.supportFilesByProject(tree);
    const projects = await Promise.all(tree.map((project) => projectDetail(this.services, project, files.get(project.id) ?? [])));
    if (version === this.supportVersion) this.send({ type: "session-support", projects });
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  private state(): ElmPomodoroDto {
    const settings = this.services.getSettings().pomodoro;
    return elmPomodoro(this.pomodoro.getStore(), settings.focusMinutes, new Date(), this.checklistState, {
      sound: settings.sound,
      folder: settings.soundFolder,
    });
  }

  private async execute(command: ElmPomodoroCommand): Promise<unknown> {
    switch (command.type) {
      case "start-pomodoro": {
        const snapshot = this.services.repository.index.getSnapshot();
        const project = snapshot.projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        return this.pomodoro.begin({
          id: createUlid(),
          projectId: project.id,
          projectTitle: project.title,
          projectPath: projectBreadcrumb(project, snapshot.projectsById),
          intention: command.intention,
          focusActionIds: command.focusActionIds,
          plannedMinutes: command.minutes,
        });
      }
      case "log-pomodoro": {
        const snapshot = this.services.repository.index.getSnapshot();
        const project = snapshot.projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        return this.pomodoro.logPast({
          id: createUlid(),
          projectId: project.id,
          projectTitle: project.title,
          projectPath: projectBreadcrumb(project, snapshot.projectsById),
          intention: command.intention,
          // Without an offset, the date and time are read as local wall-clock time.
          startedAt: new Date(command.start),
          minutes: command.minutes,
          outcome: command.outcome,
          reflection: command.reflection,
        });
      }
      case "pause-pomodoro":
        return this.pomodoro.pause();
      case "resume-pomodoro":
        return this.pomodoro.resume();
      case "finish-pomodoro":
        return this.pomodoro.finish({ outcome: command.outcome, reflection: command.reflection });
      case "discard-pomodoro":
        return this.pomodoro.discard();
      case "set-pomodoro-notes":
        return this.pomodoro.setNotes(command.notes);
      case "set-pomodoro-sound": {
        const settings = this.services.getSettings();
        await this.services.saveSettings({ ...settings, pomodoro: { ...settings.pomodoro, sound: command.sound } }, false);
        this.pomodoro.soundChanged();
        this.send({ type: "pomodoro", pomodoro: this.state() });
        return;
      }
      case "start-checklist-pomodoro": {
        const run = await this.checklists.begin(command.path);
        return this.pomodoro.begin({
          id: createUlid(),
          projectId: "",
          projectTitle: run.title,
          projectPath: "",
          checklist: { runId: run.id, path: run.path },
          intention: command.intention,
          focusActionIds: [],
          plannedMinutes: command.minutes,
        });
      }
      case "start-focus-pomodoro": {
        const actionsById = this.services.repository.index.getSnapshot().actionsById;
        // Only Actions still in focus: one taken out of focus since the view drew is dropped.
        const picked = command.focusActionIds.filter((id) => actionsById.get(id)?.focus === true);
        return this.pomodoro.begin({
          id: createUlid(),
          projectId: "",
          projectTitle: FOCUS_SESSION_TITLE,
          projectPath: "",
          inFocus: true,
          intention: command.intention,
          focusActionIds: picked,
          plannedMinutes: command.minutes,
        });
      }
      case "mark-checklist-item":
        return this.checklists.mark(command.runId, command.key, command.state);
      case "open-checklist-run":
        this.services.openChecklists(command.runId);
        return;
      case "complete-pomodoro-action":
        await this.services.repository.setActionStatus(command.actionId, "done");
        return this.pomodoro.recordAction(command.actionId);
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-note-link":
        return this.services.app.workspace.openLinkText(command.link, command.sourcePath, false);
      case "open-file":
      case "create-support-note":
      case "create-support-folder":
      case "read-support-note":
      case "update-support-note":
      case "link-project-file":
      case "unlink-project-file":
      case "add-project-link":
      case "remove-project-link":
        return executeSupportCommand(this.services, command);
    }
    return assertNever(command);
  }
}

/** A session's Project and the Active sub-projects below it, reached through Active Projects only, as the view lists them. */
function sessionTree(root: Project, projects: readonly Project[]): Project[] {
  const tree: Project[] = [];
  const seen = new Set<string>();
  const visit = (project: Project) => {
    if (seen.has(project.id)) return;
    seen.add(project.id);
    tree.push(project);
    for (const child of projects) {
      if (child.parentProjectId === project.id && child.status === "active") visit(child);
    }
  };
  visit(root);
  return tree;
}
