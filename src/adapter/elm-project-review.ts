import { Notice, Platform, TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import { trashWithUndo } from "../ui/undo";
import { Elm } from "../../.generated/elm-runtime.js";
import { dueReviews, nextReviewDay, reviewedSince } from "../domain/weekly-review";
import { overview, overviewDue } from "../domain/overview";
import { projectReviewHealth, projectReviewMembers, reviewLook, reviewRoots, type ProjectReviewHealth } from "../domain/project-review";
import type { Project } from "../domain/types";
import { askTomorrow, readPutOff, REVIEW_PUT_OFF_KEY } from "../state/put-off";
import { projectImageUrl } from "../ui/image-input";
import { confirmDeleteProject } from "../ui/delete-project";
import { setProjectFocus } from "../ui/project-focus";
import { setProjectStatus } from "../ui/project-moves";
import type { GtdServices } from "../ui/services";
import { daysBetween, localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { elmSnapshot, parseProjectReviewCommand, type ElmProjectReviewCommand, type ElmProjectReviewEvent, type ElmOverviewDto, type ElmReviewLookDto, type ElmReviewQueueDto, type ElmSnapshotDto } from "./protocol";
import { noticeUnlessSeen } from "../ui/notices";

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
  /** The active Projects of each tree the overview moved to Someday/Maybe, as they were, for its Undo. */
  private readonly parked = new Map<string, Project[]>();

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
        overview: this.overview(),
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
    this.send({ type: "review-overview", ...this.overview() });
    this.send({
      type: "support-counts",
      counts: [...this.services.repository.supportFileCounts()].map(([projectId, count]) => ({ projectId, count })),
    });
    // After the Projects it names, or the review would open on a tree it can't find yet.
    if (readNow || newDay) this.send({ type: "review-queue", ...this.queue });
  }

  /** Shows all active Projects together, or goes back to the review itself. */
  showOverview(shown: boolean): void {
    this.send({ type: "show-overview", shown });
  }

  /** The trees due today, those put off until tomorrow apart. */
  private dueToday(): ElmReviewQueueDto {
    const snapshot = this.services.repository.index.getSnapshot();
    const { due, later } = dueReviews(snapshot, readPutOff(this.services.app, REVIEW_PUT_OFF_KEY), localDate());
    return { queue: due, later, total: reviewRoots(snapshot).length };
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

  private overview(): ElmOverviewDto {
    const snapshot = this.services.repository.index.getSnapshot();
    const { defaultProjectImage, lastOverview } = this.services.getSettings();
    const today = localDate();
    const { projects, added, completed } = overview(snapshot, lastOverview, today);
    return {
      due: overviewDue(lastOverview, today),
      projects: projects.map((entry) => ({ ...entry, imageUrl: projectImageUrl(this.services.app, snapshot.projectsById.get(entry.id)!, defaultProjectImage) })),
      added,
      completed,
    };
  }

  /**
   * Moves a whole tree to Someday/Maybe, from the bottom up, since nothing below a parked Project may
   * stay Active. Written as a restore: the rule holds for the tree, but not yet for a half-read index.
   */
  private async parkTree(id: string): Promise<void> {
    const active = projectReviewMembers(this.project(id), this.services.repository.index.getSnapshot().projects)
      .filter((project) => project.status === "active");
    this.parked.set(id, active);
    for (const project of [...active].reverse()) await this.services.repository.updateProject(project.id, { status: "someday" }, { restoring: true });
  }

  private async unparkTree(id: string): Promise<void> {
    for (const project of this.parked.get(id) ?? []) {
      await this.services.repository.updateProject(project.id, {
        status: "active", activateAt: project.activateAt ?? "", ...(project.focusSince ? { focusSince: project.focusSince } : {}),
      }, { restoring: true });
    }
    this.parked.delete(id);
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
        noticeUnlessSeen("Next Action created.", 2_000);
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
        noticeUnlessSeen(`Moved “${this.project(command.projectId).title}” to Someday/Maybe.`);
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
      case "set-project-focus":
        return setProjectFocus(this.services, command.projectId, command.focus);
      case "park-project":
        return this.parkTree(command.projectId);
      case "unpark-project":
        return this.unparkTree(command.projectId);
      case "capture-inbox-item":
        await this.services.repository.createInboxItem(command.title);
        return;
      case "finish-overview":
        await this.services.saveSettings({ ...this.services.getSettings(), lastOverview: localDate() }, false);
        this.refresh();
        return;
      case "put-off-review":
        askTomorrow(this.services.app, REVIEW_PUT_OFF_KEY, command.projectId);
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
