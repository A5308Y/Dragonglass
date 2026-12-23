import { Notice, Platform, TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import { trashWithUndo } from "../ui/undo";
import { Elm } from "../../.generated/elm-runtime.js";
import { parsePutOff, putOffUntilTomorrow } from "../domain/decisions";
import { nextReviewDay, reviewedSince } from "../domain/weekly-review";
import { projectReviewHealth, projectReviewQueue, reviewLook, reviewRoots, type ProjectReviewHealth } from "../domain/project-review";
import type { Project } from "../domain/types";
import { projectImageUrl } from "../ui/image-input";
import { confirmDeleteProject } from "../ui/delete-project";
import { setProjectStatus } from "../ui/project-moves";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { elmSnapshot, parseProjectReviewCommand, type ElmProjectReviewCommand, type ElmProjectReviewEvent, type ElmReviewLookDto, type ElmReviewQueueDto, type ElmSnapshotDto } from "./protocol";

/** Which Projects this device put off with "Not now", by id, until which day. */
export const REVIEW_PUT_OFF_KEY = "dragonglass-review-put-off";

/** Where the review leads. */
export interface ProjectReviewExits {
  /** Puts the Someday/Maybe Review in this view's place. */
  someday: () => void;
  /** Back to Today. */
  today: () => void;
}

export class ElmProjectReviewHost extends ElmSurface<ElmProjectReviewEvent> {
  /** The review roots this session walks through, fixed when the review opens. */
  private queue: ElmReviewQueueDto;
  private day = localDate();
  /**
   * Whether the queue was taken from a read vault. A review left open is restored
   * when Obsidian starts, before the index has read anything, and an empty queue
   * would otherwise stand as "complete" for the whole session.
   */
  private queueFromVault: boolean;

  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly exits: ProjectReviewExits) {
    super("Project Review");
    this.queue = this.dueToday();
    this.queueFromVault = services.repository.index.getSnapshot().revision > 0;
    const app = Elm.ProjectReview.init({
      node,
      flags: {
        snapshot: this.snapshot(),
        ...this.queue,
        health: this.health(),
        ...this.looks(),
        isMobile: Platform.isMobile,
        supportCounts: [...services.repository.supportFileCounts()].map(([projectId, count]) => ({ projectId, count })),
      },
    });
    this.connect({
      fromHost: app.ports.reviewFromHost,
      toHost: app.ports.reviewToHost,
      commands: {
        parse: parseProjectReviewCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Project review operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => this.refresh(), "Project Review"));
  }

  refresh(): void {
    const indexed = this.services.repository.index.getSnapshot();
    const readNow = !this.queueFromVault && indexed.revision > 0;
    const newDay = this.queueFromVault && localDate() !== this.day;
    if (readNow || newDay) {
      this.queueFromVault = true;
      this.day = localDate();
      this.queue = this.dueToday();
    }
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    this.send({ type: "review-health", health: this.health() });
    this.send({ type: "review-looks", ...this.looks() });
    this.send({
      type: "support-counts",
      counts: [...this.services.repository.supportFileCounts()].map(([projectId, count]) => ({ projectId, count })),
    });
    // After the Projects it names, or the review would open on a tree it can't find yet.
    if (readNow || newDay) this.send({ type: "review-queue", ...this.queue });
  }

  /** The trees due today, those put off until tomorrow apart. */
  private dueToday(): ElmReviewQueueDto {
    const snapshot = this.services.repository.index.getSnapshot();
    const today = localDate();
    const putOff = this.putOff();
    const due = projectReviewQueue(snapshot, reviewedSince(today));
    const waits = (id: string) => (putOff[id] ?? "") > today;
    return { queue: due.filter((id) => !waits(id)), later: due.filter(waits), total: reviewRoots(snapshot).length };
  }

  private putOff(): Record<string, string> {
    return parsePutOff(this.services.app.loadLocalStorage(REVIEW_PUT_OFF_KEY));
  }

  /** What happened in each tree since it was last reviewed, and when the next one falls due. */
  private looks(): { looks: ElmReviewLookDto[]; nextDue: string } {
    const snapshot = this.services.repository.index.getSnapshot();
    const { defaultProjectImage } = this.services.getSettings();
    const today = localDate();
    const next = reviewRoots(snapshot).map((entry) => entry.look).filter((look) => look >= reviewedSince(today)).sort()[0];
    return {
      looks: [...this.queue.queue, ...this.queue.later].flatMap((id) => {
        const root = snapshot.projectsById.get(id);
        if (!root) return [];
        const look = reviewLook(root, snapshot);
        return [{ ...look, daysAgo: daysBetween(look.reviewed, today), imageUrl: projectImageUrl(this.services.app, root, defaultProjectImage) }];
      }),
      nextDue: next ? nextReviewDay(next) : "",
    };
  }

  private health(): ProjectReviewHealth {
    const snapshot = this.services.repository.index.getSnapshot();
    return projectReviewHealth(snapshot.projects, snapshot.actions, [...this.queue.queue, ...this.queue.later]);
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  private async execute(command: ElmProjectReviewCommand): Promise<unknown> {
    switch (command.type) {
      case "load-review-project": {
        const project = this.project(command.projectId);
        const [desiredOutcome, diary] = await Promise.all([
          this.services.repository.readDesiredOutcome(project),
          this.services.repository.readProjectDiary(project),
        ]);
        this.send({
          type: "review-project-data",
          data: { projectId: project.id, desiredOutcome, diary: diary.map((entry) => ({ timestamp: entry.timestamp ?? "", text: entry.text })) },
        });
        return;
      }
      case "create-review-action":
        await this.services.repository.createAction({
          title: command.title.trim(),
          status: "next",
          projectId: command.projectId,
          context: command.context.trim(),
          ...(command.mode?.trim() ? { mode: command.mode.trim() } : {}),
        });
        new Notice("Next Action created.", 2_000);
        return;
      case "add-diary-entry":
        return this.services.repository.addProjectDiaryEntry(command.projectId, command.body);
      case "complete-project-review":
        await this.saveOutcome(command);
        await this.services.repository.markProjectsReviewed(command.activeProjectIds);
        return;
      case "move-review-to-someday":
        await this.saveOutcome(command);
        await this.services.repository.updateProject(command.projectId, { status: "someday", reviewed: localDate() });
        await this.services.repository.markProjectsReviewed(command.activeProjectIds.filter((id) => id !== command.projectId));
        new Notice(`Moved “${this.project(command.projectId).title}” to Someday/Maybe.`);
        return;
      case "complete-review-project": {
        // The same checks and Undo as completing anywhere else; the review moves on only if it happened.
        if (!await setProjectStatus(this.services, command.projectId, "completed")) return false;
        await this.saveOutcome(command);
        await this.services.repository.updateProject(command.projectId, { reviewed: localDate() });
        return true;
      }
      case "trash-project":
        return confirmDeleteProject(this.services, command.projectId);
      case "set-project-status":
        return setProjectStatus(this.services, command.projectId, command.status);
      case "open-someday-review":
        this.exits.someday();
        return;
      case "leave-review":
        this.exits.today();
        return;
      case "put-off-review":
        this.services.app.saveLocalStorage(REVIEW_PUT_OFF_KEY, putOffUntilTomorrow(this.putOff(), command.projectId, localDate()));
        return;
      case "create-project":
        this.services.createProject(false, command.parentProjectId, command.status);
        return;
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error(`File '${command.path}' no longer exists.`);
        await this.services.openFile(file);
        return;
      }
      case "edit-action":
        this.services.editAction(command.actionId, true);
        return;
      case "set-action-status":
        await this.services.repository.setActionStatus(command.actionId, command.status);
        return;
      case "trash-action": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action no longer exists.");
        await trashWithUndo(this.services.app, action.file, `Deleted “${action.title}”.`,
          () => this.services.repository.trashAction(action.id));
        return;
      }
    }
    return assertNever(command);
  }

  /** Saves the outcome a decision carries; one without it was made before the note's own was loaded. */
  private async saveOutcome(command: { projectId: string; desiredOutcome?: string }): Promise<void> {
    if (command.desiredOutcome === undefined) return;
    await this.services.repository.setDesiredOutcome(command.projectId, command.desiredOutcome);
  }

  private project(id: string): Project {
    const project = this.services.repository.index.getSnapshot().projectsById.get(id);
    if (!project) throw new Error("This Project no longer exists.");
    return project;
  }
}

function daysBetween(from: string, to: string): number {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  return Number.isNaN(start) || Number.isNaN(end) ? 0 : Math.max(0, Math.round((end - start) / 86_400_000));
}
