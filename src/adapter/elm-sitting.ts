import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import { checklistItems, findRun } from "../domain/checklist";
import { projectBreadcrumb } from "../domain/project-hierarchy";
import type { ChecklistService } from "../checklists/checklist-service";
import type { SittingService } from "../sitting/sitting-service";
import type { MiteSync } from "../sitting/mite-sync";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { openWebLink } from "../ui/open-link";
import { createUlid } from "../utils/ulid";
import { FOCUS_SESSION_TITLE } from "../domain/sitting";
import { assertNever } from "./elm-host";
import { executeSupportCommand, projectDetail } from "./project-detail";
import type { Project } from "../domain/types";
import { projectImageUrl } from "../ui/image-input";
import {
  elmChecklistRun,
  elmSitting,
  elmSnapshot,
  elmWorkBalance,
  parseSittingCommand,
  type ElmSittingChecklists,
  type ElmSittingCommand,
  type ElmSittingEvent,
  type ElmSittingDto, type ElmSnapshotDto,
} from "./protocol";

/** What a session can be spent on. */
export type SittingSubject = { kind: "project"; projectId: string } | { kind: "checklist"; path: string };

/** Hosts the Sitting view. The session itself lives in `SittingService`. */
export class ElmSittingHost extends ElmSurface<ElmSittingEvent> {
  /** Checklists as last read; the notes are read asynchronously, so the first state has none. */
  private checklistState: ElmSittingChecklists = { choices: [], run: null, focusReset: null };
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
    private readonly sitting: SittingService,
    private readonly checklists: ChecklistService,
    private readonly mite: MiteSync,
    initial: SittingSubject | null,
  ) {
    super("Sitting");
    const app = Elm.Sitting.init({
      node,
      flags: {
        snapshot: this.snapshot(),
        sitting: this.state(),
        initialProjectId: initial?.kind === "project" ? initial.projectId : null,
        initialChecklistPath: initial?.kind === "checklist" ? initial.path : null,
        nowMs: Date.now(),
      },
    });
    this.connect({
      fromHost: app.ports.sittingFromHost,
      toHost: app.ports.sittingToHost,
      commands: {
        parse: parseSittingCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Sitting operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => {
      this.send({ type: "snapshot", snapshot: this.snapshot() });
      // Any vault change may be a support file added, edited or removed.
      void this.sendSessionSupport(true);
    }, "Sitting"));
    this.listen(sitting.subscribe(() => {
      // The clock updates at once; the checklist run follows once its note is read.
      this.send({ type: "sitting", sitting: this.state() });
      void this.readChecklists();
      void this.sendSessionSupport(false);
    }));
    this.listen(checklists.subscribe(() => void this.readChecklists()));
    this.listen(mite.subscribeBalance(() => this.sendWorkBalance()));
    void this.readChecklists();
    void this.sendSessionSupport(true);
    this.sendWorkBalance();
  }

  refresh(): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    void this.readChecklists();
    void this.sendSessionSupport(true);
    this.sendWorkBalance();
  }

  /** The working time balance; asking for it reads mite when what was read is missing or old. */
  private sendWorkBalance(): void {
    this.send({ type: "work-balance", balance: elmWorkBalance(this.mite.workBalance()) });
  }

  select(subject: SittingSubject): void {
    this.send(subject.kind === "project"
      ? { type: "select-project", projectId: subject.projectId }
      : { type: "select-checklist", path: subject.path });
  }

  /** Reads the checklists and the running session's run, then sends the whole state. */
  private readChecklists(): Promise<void> {
    return this.latest(async (): Promise<ElmSittingChecklists> => {
      const choices = [];
      for (const note of this.checklists.checklists()) {
        choices.push({ ...note, itemCount: checklistItems((await this.checklists.read(note.path)) ?? []).length });
      }
      const runId = this.sitting.getStore().active?.checklist?.runId;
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
      this.send({ type: "sitting", sitting: this.state() });
    });
  }

  /**
   * Sends the running session's Support Material: its Project and the Active sub-projects below,
   * the tree whose Actions the session shows, with each file under the Project that owns it most
   * deeply. Nothing for a checklist session or between sessions. `changed` is false when only the
   * session's clock moved, which leaves the material as it was sent.
   */
  private async sendSessionSupport(changed: boolean): Promise<void> {
    const projectId = this.sitting.getStore().active?.projectId || null;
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

  private state(): ElmSittingDto {
    const settings = this.services.getSettings().sitting;
    const state = elmSitting(this.sitting.getStore(), settings.focusMinutes, new Date(), this.checklistState, {
      sound: settings.sound,
      folder: settings.soundFolder,
    });
    const project = state.active ? this.services.repository.index.getSnapshot().projectsById.get(state.active.projectId) : undefined;
    if (state.active && project) {
      state.active.imageUrl = projectImageUrl(this.services.app, project, this.services.getSettings().defaultProjectImage);
    }
    return state;
  }

  private async execute(command: ElmSittingCommand): Promise<unknown> {
    switch (command.type) {
      case "start-sitting": {
        const snapshot = this.services.repository.index.getSnapshot();
        const project = snapshot.projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        return this.sitting.begin({
          id: createUlid(),
          projectId: project.id,
          projectTitle: project.title,
          projectPath: projectBreadcrumb(project, snapshot.projectsById),
          intention: command.intention,
          focusActionIds: command.focusActionIds,
          plannedMinutes: command.minutes,
        });
      }
      case "log-sitting": {
        const snapshot = this.services.repository.index.getSnapshot();
        const project = snapshot.projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        return this.sitting.logPast({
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
      case "pause-sitting":
        return this.sitting.pause();
      case "resume-sitting":
        return this.sitting.resume();
      case "finish-sitting":
        return this.sitting.finish({ outcome: command.outcome, reflection: command.reflection });
      case "discard-sitting":
        return this.sitting.discard();
      case "set-sitting-notes":
        return this.sitting.setNotes(command.notes);
      case "set-sitting-sound": {
        const settings = this.services.getSettings();
        await this.services.saveSettings({ ...settings, sitting: { ...settings.sitting, sound: command.sound } }, false);
        this.sitting.soundChanged();
        this.send({ type: "sitting", sitting: this.state() });
        return;
      }
      case "refresh-work-balance": {
        const read = this.mite.refreshWorkBalance();
        // Shows that it is reading; the listener sends the result.
        this.sendWorkBalance();
        return read;
      }
      case "start-checklist-sitting": {
        const run = await this.checklists.begin(command.path);
        return this.sitting.begin({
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
      case "start-focus-sitting": {
        const actionsById = this.services.repository.index.getSnapshot().actionsById;
        // Only Actions still in focus: one taken out of focus since the view drew is dropped.
        const picked = command.focusActionIds.filter((id) => actionsById.get(id)?.focus === true);
        return this.sitting.begin({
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
      case "complete-sitting-action":
        await this.services.repository.setActionStatus(command.actionId, "done");
        return this.sitting.recordAction(command.actionId);
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-note-link":
        return this.services.app.workspace.openLinkText(command.link, command.sourcePath, false);
      case "open-file":
      case "show-chat":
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
