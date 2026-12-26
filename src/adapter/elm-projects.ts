import { exportProjectTree } from "../ui/export-project";
import { delegateActionByEmail } from "../ui/delegate-action";
import { handOverAction, handOverLabel } from "../ui/handoff";
import { Notice, Platform, type Menu } from "obsidian";
import { showUndoNotice, trashWithUndo } from "../ui/undo";
import { openWebLink } from "../ui/open-link";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import { activeDescendantCounts, projectBreadcrumbs } from "../domain/project-hierarchy";
import { activeProjectBlockers, projectActionIssue, projectsWithoutActions } from "../domain/project-board";
import type { Project } from "../domain/types";
import { moveProject, setProjectStatus } from "../ui/project-moves";
import { setProjectFocus } from "../ui/project-focus";
import { confirmDeleteProject, confirmDeleteProjects } from "../ui/delete-project";
import { createProjectImage } from "../ui/create-project-image";
import { projectImageUrl } from "../ui/image-input";
import { ElmModal } from "./elm-modals";
import { executeSupportCommand, isSupportCommand, projectDetail } from "./project-detail";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { noticeUnlessSeen } from "../ui/notices";
import { submenuOf, themedMenu } from "../ui/menus";
import {
  elmSnapshot,
  parseProjectsCommand,
  type ElmProjectsCommand,
  type ElmProjectsEvent,
  type ElmProjectsMenuEntry,
  type ElmProjectMetaDto,
  type ElmSnapshotDto,
} from "./protocol";

interface ProjectFlags {
  snapshot: ReturnType<typeof elmSnapshot>;
  projectMeta: ElmProjectMetaDto[];
  initialProjectId: string | null;
  isMac: boolean;
  /** A phone draws a Project's page its own way: one column, with the buttons under More. */
  isPhone: boolean;
}

export class ElmProjectsHost extends ElmSurface<ElmProjectsEvent> {
  constructor(
    node: HTMLElement,
    private readonly services: GtdServices,
    initialProjectId: string | null,
    private readonly onProjectChange: (projectId: string | null) => void,
  ) {
    super("Projects");
    const app = Elm.Projects.init({ node, flags: this.flags(initialProjectId) });
    this.connect({
      fromHost: app.ports.projectsFromHost,
      toHost: app.ports.projectsToHost,
      commands: {
        parse: parseProjectsCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Project operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => this.sendSnapshot(), "Projects"));
    this.listen(services.agent.subscribe(() => this.sendAgent()));
    this.listen(services.handoff.subscribe(() => this.sendAgent()));
    this.listen(services.linear.subscribe(() => this.sendMeta()));
    this.sendAgent();
  }

  refresh(): void {
    this.sendSnapshot();
  }

  showProject(projectId: string): void {
    this.setSelection(projectId);
  }

  /** For the keyboard: the first row has the focus, so the board's keys work at once. */
  focusList(): void {
    this.send({ type: "focus-list" });
  }

  showIssues(): void {
    this.onProjectChange(null);
    this.send({ type: "show-issues" });
  }

  /** Lists the Active Projects without a Desired outcome in place of the board, until closed there. */
  showMissingOutcomes(): void {
    this.onProjectChange(null);
    this.send({ type: "show-missing-outcomes" });
  }

  setSelection(projectId: string | null): void {
    this.onProjectChange(projectId);
    this.send({ type: "show-project", projectId });
  }

  private flags(initialProjectId: string | null): ProjectFlags {
    return {
      snapshot: this.snapshot(),
      projectMeta: this.projectMeta(),
      initialProjectId,
      isMac: /Mac|iPhone|iPad/.test(navigator.platform),
      isPhone: Platform.isPhone,
    };
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  private projectMeta(): ElmProjectMetaDto[] {
    const snapshot = this.services.repository.index.getSnapshot();
    const breadcrumbs = projectBreadcrumbs(snapshot.projects);
    const descendantCounts = activeDescendantCounts(snapshot.projects);
    const supportCounts = this.services.repository.supportFileCounts();
    const defaultImage = this.services.getSettings().defaultProjectImage;
    return snapshot.projects.map((project) => {
      const stuck = projectsWithoutActions(project, snapshot.projects, snapshot.actions);
      return {
        id: project.id,
        breadcrumb: breadcrumbs.get(project.id) ?? project.title,
        activeSubprojects: descendantCounts.get(project.id) ?? 0,
        supportFiles: supportCounts.get(project.id) ?? 0,
        imageUrl: projectImageUrl(this.services.app, project, defaultImage),
        actionIssue: projectActionIssue(project, snapshot.projects, snapshot.actions),
        issueProjectId: stuck.length === 1 ? stuck[0]!.id : null,
        blockers: activeProjectBlockers(project, snapshot.projectsById).map((blocker) => blocker.title),
        created: project.created,
        missingOutcome: this.services.repository.lacksDesiredOutcome(project),
        linear: this.services.linear.view(project),
        canLinkLinear: this.services.linear.ready(),
      };
    });
  }

  private sendSnapshot(): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    // Metadata includes vault resources that are deliberately not part of the shared snapshot.
    this.sendMeta();
  }

  private sendMeta(): void {
    this.send({ type: "project-meta", projectMeta: this.projectMeta() });
  }

  private sendAgent(): void {
    const { agent, handoff } = this.services;
    this.send({
      type: "agent",
      agent: {
        available: agent.available(),
        handoff: handoff.ready(),
        creatingImages: agent.creatingImages(),
        runs: [...agent.views().map((run) => ({
          id: run.id,
          projectId: run.projectId,
          createdAt: localDateTime(run.createdAt),
          status: run.status,
          statusText: run.statusText,
          costUsd: run.costUsd,
          budgetUsd: run.budgetUsd,
          runtime: run.runtime,
          harness: run.harness ?? "",
          model: run.model,
          offline: run.offline,
          wholeVault: run.wholeVault,
          reportPath: run.reportPath,
          canUpdate: run.canUpdate,
          questions: run.status === "waiting" ? run.openQuestions : [],
          activity: (run.activity ?? []).map((entry) => ({ ...entry, at: localTimeOfDay(entry.at) })),
          repository: run.repository ?? "",
          branch: run.branch ?? "",
          pullRequestUrl: run.pullRequestUrl ?? "",
          previewUrl: run.previewUrl ?? "",
        })), ...handoff.views().filter(({ projectId }) => projectId).map((task) => ({
          id: task.id,
          projectId: task.projectId,
          createdAt: localDateTime(task.createdAt),
          status: task.status,
          statusText: task.statusText,
          costUsd: null,
          budgetUsd: 0,
          runtime: "remote",
          harness: "",
          model: `${task.agent}: ${task.title}`,
          offline: false,
          wholeVault: false,
          reportPath: task.reportPath,
          canUpdate: false,
          questions: task.questions,
          activity: [],
          repository: "",
          branch: "",
          pullRequestUrl: "",
          previewUrl: "",
        }))].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
        costs: [...agent.costs()].map(([projectId, cost]) => ({ projectId, ...cost })),
      },
    });
  }

  private async execute(command: ElmProjectsCommand): Promise<unknown> {
    if (isSupportCommand(command)) return executeSupportCommand(this.services, command);

    switch (command.type) {
      case "create-action":
        this.services.createAction(command.projectId);
        return;
      case "create-project":
        this.services.createProject(false, command.parentProjectId, command.status);
        return;
      case "set-project-selection":
        this.onProjectChange(command.projectId ?? null);
        return;
      case "edit-action":
        this.services.editAction(command.actionId, true);
        return;
      case "set-action-status":
        await this.services.repository.setActionStatus(command.actionId, command.status);
        return;
      case "delegate-action":
        await delegateActionByEmail(this.services, command.actionId);
        return;
      case "delegate-action-to-agent":
        return handOverAction(this.services, command.actionId);
      case "update-action":
        await this.services.repository.updateAction(command.actionId, {
          ...(command.projectId !== undefined ? { projectId: command.projectId } : {}),
          ...(command.context !== undefined ? { context: command.context } : {}),
          ...(command.mode !== undefined ? { mode: command.mode } : {}),
          ...(command.focus !== undefined ? { focus: command.focus } : {}),
        });
        return;
      case "trash-action": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action no longer exists.");
        await trashWithUndo(this.services.app, action.file, `Deleted “${action.title}”.`,
          () => this.services.repository.trashAction(action.id));
        return;
      }
      case "edit-project":
        this.services.editProject(command.projectId);
        return;
      case "export-project":
        exportProjectTree(this.services.app, this.services.repository, command.projectId, this.services.getSettings().actionsDirectory);
        return;
      case "open-someday-review":
        this.services.openSomedayReview();
        return;
      case "open-sitting":
        this.services.openSitting(command.projectId);
        return;
      case "set-project-status":
        return setProjectStatus(this.services, command.projectId, command.status);
      case "set-project-focus":
        return setProjectFocus(this.services, command.projectId, command.focus);
      case "set-project-area":
        if (this.project(command.projectId).parentProjectId) throw new Error("Only top-level Projects have an area.");
        return this.services.repository.updateProject(command.projectId, { area: command.area.trim() });
      case "move-subproject":
        return moveProject(this.services, command.projectId, command.status, command.beforeId);
      case "trash-project":
        await confirmDeleteProject(this.services, command.projectId);
        return;
      case "trash-projects":
        return confirmDeleteProjects(this.services, command.projectIds);
      case "batch-project-tags":
        new ElmModal(this.services, { kind: "batch-tags", projectIds: command.projectIds }).open();
        return;
      case "batch-project-parent":
        new ElmModal(this.services, { kind: "batch-parent", projectIds: command.projectIds }).open();
        return;
      case "project-dependencies":
        new ElmModal(this.services, { kind: "dependencies", projectId: this.project(command.projectId).id }).open();
        return;
      case "import-actions":
        this.services.importActions(command.projectId);
        return;
      case "import-subprojects":
        this.services.importSubprojects(command.projectId);
        return;
      case "load-project-detail": {
        const detail = await projectDetail(this.services, this.project(command.projectId));
        this.send({ type: "project-detail", detail });
        return;
      }
      case "set-desired-outcome":
        await this.services.repository.setDesiredOutcome(command.projectId, command.body.trim());
        return;
      case "add-diary-entry":
        return this.services.repository.addProjectDiaryEntry(command.projectId, command.body.trim());
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-note-link":
        return this.services.app.workspace.openLinkText(command.link, command.sourcePath, false);
      case "save-project-preferences":
        await this.services.saveSettings({
          ...this.services.getSettings(),
          projectBoardColumns: command.columns,
          showProjectBoardImages: command.showImages,
          projectBoardColumnsBy: command.columnsBy,
          projectBoardSections: command.sections,
        }, false);
        return;
      case "show-menu":
        this.showMenu(command.x, command.y, command.entries);
        return;
      case "delegate-project":
        return this.services.delegateProject(command.projectId);
      case "answer-agent-question":
        return this.agentWith(command.runId).answer(command.runId, command.questionId, command.answer);
      case "stop-agent-run":
        return this.agentWith(command.runId).stop(command.runId);
      case "rerun-agent-run":
        return this.services.rerunAgentRun(command.runId);
      case "plan-project":
        return this.services.planProject(command.projectId);
      case "chat-about-project":
        return this.services.chatAboutProject(command.projectId);
      case "create-project-image":
        return createProjectImage(this.services, command.projectId);
      case "link-linear-issue": {
        const project = this.project(command.projectId);
        const linked = this.services.linear.view(project);
        const before = linked?.url || linked?.identifier || "";
        const reference = await this.services.promptForText(linked ? "Change the Linear issue" : "Link a Linear issue", "Its address, or its number such as ENG-123", before);
        if (!reference.trim() || reference.trim() === before) return;
        const issue = await this.services.linear.link(project.id, reference);
        noticeUnlessSeen(`Linked to ${issue.identifier}: ${issue.title}`);
        return;
      }
      case "unlink-linear-issue": {
        const project = this.project(command.projectId);
        const { linearIssueId: id, linearIssue: link = "" } = project;
        if (!id) return;
        await this.services.repository.setProjectLinearIssue(project.id, null);
        showUndoNotice(`“${project.title}” is no longer linked to Linear.`,
          () => this.services.repository.setProjectLinearIssue(project.id, { id, link }));
        return;
      }
      case "organise-idea":
        return this.organiseIdea(command);
      case "update-code-run": {
        const run = this.services.agent.views().find((candidate) => candidate.id === command.runId);
        if (!run) throw new Error("This run no longer exists.");
        await this.services.agent.updateCode(run.projectId);
        return;
      }
      case "delete-agent-run":
        return this.services.deleteAgentRun(command.runId);
    }
    return assertNever(command);
  }

  /**
   * One of a plan's ideas becomes what was chosen, and its box in the plan note is ticked once it has:
   * an Action or a Sub-project through their usual dialogs (prefilled, ticked only when saved), Someday
   * as a Someday Sub-project straight away, or nothing, for an idea that is done with.
   */
  private async organiseIdea(command: Extract<ElmProjectsCommand, { type: "organise-idea" }>): Promise<void> {
    const tick = () => this.services.repository.tickPlanIdea(command.path, command.text);
    switch (command.as) {
      case "action":
        new ElmModal(this.services, { kind: "new-action", projectId: command.projectId, title: command.text }, { onActionCreated: tick }).open();
        return;
      case "subproject":
        new ElmModal(this.services, { kind: "new-project", parentProjectId: command.projectId, status: "active", title: command.text }, {
          onProjectCreated: tick,
        }).open();
        return;
      case "someday":
        await this.services.repository.createProject({ title: command.text, status: "someday", parentProjectId: command.projectId });
        await tick();
        return;
      case "done":
        await tick();
        return;
    }
  }

  private project(id: string): Project {
    const project = this.services.repository.index.getSnapshot().projectsById.get(id);
    if (!project) throw new Error("This Project no longer exists.");
    return project;
  }

  /** Who looks after a run: this Mac, or the hand-off to another machine. */
  private agentWith(runId: string) {
    const { agent, handoff } = this.services;
    return handoff.views().some(({ id }) => id === runId) ? handoff : agent;
  }

  private showMenu(x: number, y: number, entries: ElmProjectsMenuEntry[]): void {
    const menu = themedMenu(this.services.themes);
    this.fillMenu(menu, entries);
    menu.showAtPosition({ x, y });
  }

  private fillMenu(menu: Menu, entries: ElmProjectsMenuEntry[]): void {
    for (const entry of entries) {
      if (entry.separator) menu.addSeparator();
      else if (entry.label && entry.entries) menu.addItem((item) => {
        this.fillMenu(submenuOf(menu, item.setTitle(entry.label!)), entry.entries!);
      });
      else if (entry.label && entry.command) {
        const label = entry.command.type === "delegate-action-to-agent" ? handOverLabel(this.services, entry.command.actionId) : entry.label;
        if (label) menu.addItem((item) => item.setTitle(label).onClick(() => {
          void this.execute(entry.command!).catch((error: unknown) => {
            new Notice(error instanceof Error ? error.message : "The Project operation failed.");
          });
        }));
      }
    }
  }
}

/** An ISO timestamp as a date and time in this device's time zone, or as given when it doesn't parse. */
function localDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localTimeOfDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
