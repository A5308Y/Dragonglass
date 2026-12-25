import {
  PLAN_NOTE_KEY, PLAN_NOTE_VALUE, ideaHoldsText, ideasFromText, inboxIdea, openPlanIdeas, openPlanSteps, partsInOrder, planNoteBody, planProblem, tickPlanIdea,
  type PlanStep, type ProjectPlan,
} from "../domain/project-plan";
import {
  App,
  normalizePath,
  stringifyYaml,
  TFile,
  TFolder,
} from "obsidian";
import type {
  Action,
  ActionChanges,
  ActionInput,
  GtdSettings,
  InboxItem,
  InboxItemDecision,
  InboxProcessingInput,
  Project,
  ProjectChanges,
  ProjectWriteOptions,
  ProjectInput,
  LinearIssueLink,
} from "../domain/types";
import { isProjectSupportMaterialPath, normalizeProjectTags, projectSupportFileCounts, projectSupportFiles, wouldCreateProjectDependencyCycle } from "../domain/project-board";
import { photoNote, photoTextBlock } from "../domain/photo-text";
import { ranksForOrder } from "../domain/ranking";
import { externalLinksInNote, formatExternalLink, parseExternalLink } from "../domain/external-links";
import { mailPreview, mailProcessingBody, type NotePreview } from "../domain/mail-note";
import { plainMarkdown, plainTitle } from "../domain/text";
import { actionKeepsContext, actionKeepsFocus, actionRequiresContext, followUpFor, waitingSinceFor } from "../domain/action-status";
import { parseProjectPath, projectBreadcrumb, projectHierarchyIssue, wouldCreateProjectCycle } from "../domain/project-hierarchy";
import { ancestorsToActivate, finishedAncestors, projectDescendants, projectStatusLabel, projectsReopenedByOpenAction, statusChangeProblem } from "../domain/project-tree";
import { withGroupRenamed, type SupportLayout } from "../domain/support-material";
import { linkedFileEntry, normalizeScheduledStart, supportLayout } from "../domain/validation";
import { isAllDaySchedule } from "../domain/schedule";
import type { GtdChange } from "../domain/usage-log";
import { displayDate, localDate, parseDateOnly } from "../utils/date";
import { diaryEntryMarkdown, noteBody, parseDiaryEntries, prependMarkdownSectionLine, readMarkdownSection, cachedSectionHasText, replaceNoteBody, setMarkdownSection, setMarkdownSectionBefore, type DiaryEntry } from "../utils/markdown";
import { PROJECT_IMAGES_DIRECTORY, imageExtension } from "../domain/project-image";
import { baseName, generatedFolderNames, normalizeVaultPath, parentPath, rawInboxId, safeName } from "../utils/path";
import { createUlid } from "../utils/ulid";
import { PhotoTexts } from "../state/photo-texts";
import { GtdIndex } from "./gtd-index";

const PROJECT_SUPPORT_ROOT = "Project Support Material";

export class GtdRepository {
  /**
   * Told when creating an Active sub-project activated the Projects above it, which
   * no view asked about; the plugin reports it. Status changes report their own.
   */
  onParentsActivated: ((title: string, parents: readonly Project[]) => void) | undefined;
  /**
   * Told when an open Action reopened a Completed or Cancelled Project (and the Projects
   * above it that weren't Active), which no view asked about; the plugin reports it.
   */
  onProjectsReopened: ((actionTitle: string, projects: readonly Project[]) => void) | undefined;

  /** Told about every change written here, for the usage log. Files edited by hand or synced in don't count. */
  onChange: ((change: GtdChange) => void) | undefined;

  /** What was read from photos still in the Inbox; it goes wherever their Items go. */
  readonly photoTexts = new PhotoTexts();

  private queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly app: App,
    readonly index: GtdIndex,
    private readonly getSettings: () => GtdSettings,
  ) {}

  /** `automatic`: nobody is adding it just now, it came from an agent's run. */
  async createInboxItem(title: string, details = "", options: { automatic?: boolean } = {}): Promise<TFile> {
    return (await this.createInboxRecord(title, details, "", options.automatic)).file;
  }

  /**
   * Creates an Inbox Item and hands back the record.
   *
   * The ULID is minted here rather than read back from the index, so a caller that
   * wants to address the Item immediately does not have to wait for the metadata
   * cache to catch up with the file it just wrote.
   */
  /** An Inbox Item from an outside source; `messageId` marks one imported from email. */
  async createIdentifiedInboxItem(
    title: string,
    details = "",
    messageId = "",
    options: { automatic?: boolean } = {},
  ): Promise<InboxItem> {
    return this.createInboxRecord(title, details, messageId, options.automatic);
  }

  /**
   * Saves a file into the Inbox folder, where it is an Inbox Item of its own (as a
   * recording or a scan dropped there is). `fileName` must already be safe; see
   * `attachmentFileName`. Returns the vault path it was saved under.
   */
  async createInboxFile(fileName: string, data: Uint8Array, options: { automatic: boolean } = { automatic: true }): Promise<string> {
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().inboxDirectory) || "GTD/Inbox");
    const dot = fileName.lastIndexOf(".");
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
    const extension = dot > 0 ? fileName.slice(dot) : "";
    let path = normalizePath(`${directory}/${stem}${extension}`);
    for (let counter = 2; this.app.vault.getAbstractFileByPath(path); counter += 1) {
      path = normalizePath(`${directory}/${stem} ${counter}${extension}`);
    }
    const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    const file = await this.app.vault.createBinary(path, buffer);
    this.changed({ entity: "inbox-item", id: rawInboxId(file.path), change: "created", ...(options.automatic ? { automatic: true } : {}) });
    return file.path;
  }

  /** Creates one Action file directly, without an Inbox Item, and returns its id. */
  async createAction(input: ActionInput, options: { automatic?: boolean } = {}): Promise<string> {
    const project = input.projectId ? this.requireProject(input.projectId) : undefined;
    const id = createUlid();
    await this.createActionFile(input.title, input, localDate(), project, id, options.automatic);
    await this.reopenForOpenAction(input.projectId, input.status, input.title);
    return id;
  }

  /** Creates Action files straight from a pasted list. Returns how many were written. */
  async importActions(inputs: readonly ActionInput[]): Promise<number> {
    if (inputs.some((input) => input.title.trim() && actionRequiresContext(input.status) && !input.context.trim())) {
      throw new Error("Every imported Action needs a context.");
    }
    for (const input of inputs) validateActionSchedule(input.status, input.scheduledStart, input.durationMinutes);
    const captured = localDate();
    let created = 0;
    const reopening = new Map<string, { title: string; status: Action["status"] }>();
    for (const input of inputs) {
      const title = input.title.trim();
      if (!title) continue;
      const project = input.projectId ? this.index.getSnapshot().projectsById.get(input.projectId) : undefined;
      if (input.projectId && !project) throw new Error("The selected Project no longer exists.");
      await this.createActionFile(title, input, captured, project);
      if (input.projectId && input.status !== "done" && input.status !== "cancelled" && !reopening.has(input.projectId)) {
        reopening.set(input.projectId, { title, status: input.status });
      }
      created += 1;
    }
    // Once per Project, after the list: the index may not show the first reopen yet.
    for (const [projectId, { title, status }] of reopening) await this.reopenForOpenAction(projectId, status, title);
    return created;
  }

  private changed(change: GtdChange): void {
    this.onChange?.(change);
  }

  private async createInboxRecord(title: string, details = "", messageId = "", automatic = false, linear?: LinearIssueLink): Promise<InboxItem> {
    const id = createUlid();
    const cleanTitle = title.trim();
    if (!cleanTitle) throw new Error("An Inbox Item title is required.");
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().inboxDirectory) || "GTD/Inbox");
    const path = this.uniqueMarkdownPath(directory, cleanTitle, id);
    const now = new Date();
    const frontmatter: Record<string, unknown> = {
      type: "gtd-inbox-item",
      id,
      title: cleanTitle,
      created: localDate(now),
      created_at: now.toISOString(),
      ...(messageId ? { message_id: messageId } : {}),
      ...(linear ? linearFrontmatter(linear) : {}),
    };
    const body = `# ${cleanTitle}\n\n${details.trim()}${details.trim() ? "\n" : ""}`;
    const file = await this.app.vault.create(path, markdown(frontmatter, body));
    this.changed({ entity: "inbox-item", id, change: "created", ...(automatic ? { automatic } : {}) });
    return {
      type: "gtd-inbox-item", id, title: cleanTitle, created: String(frontmatter.created), createdAt: String(frontmatter.created_at), file,
      ...(messageId ? { messageId } : {}),
      ...(linear ? { linearIssueId: linear.id, linearIssue: linear.link } : {}),
    };
  }

  /** Returns the Action's file: the Item's own, or a new one when the Item isn't Markdown. */
  private async convertInboxItemToAction(item: InboxItem, input: ActionInput, resolvedProject?: Project): Promise<TFile> {
    const project = resolvedProject ?? (input.projectId ? this.index.getSnapshot().projectsById.get(input.projectId) : undefined);
    if (input.projectId && !project) throw new Error("The selected Project no longer exists.");
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().actionsDirectory) || "GTD/Actions");
    const title = input.title.trim();
    if (!title) throw new Error("An Action title is required.");
    const context = input.context.trim();
    if (actionRequiresContext(input.status) && !context) throw new Error("A context is required.");
    validateActionSchedule(input.status, input.scheduledStart, input.durationMinutes);
    if (item.file.extension !== "md") {
      const text = this.photoText(item);
      const created = await this.createActionFile(title, text ? { ...input, body: text } : input, item.created, project);
      // A Markdown capture becomes the Action itself; anything else has been consumed by it.
      // Keeping the original is the caller's explicit choice, made through the reference disposition.
      await this.consumeInboxItem(item, "action");
      return created;
    }
    const actionId = item.raw ? createUlid() : item.id;
    await this.enqueue(item.file.path, async () => {
      const oldTitle = item.title;
      await this.app.fileManager.processFrontMatter(item.file, (frontmatter) => {
        frontmatter.type = "gtd-action";
        frontmatter.id = actionId;
        frontmatter.title = title;
        frontmatter.status = input.status;
        frontmatter.project_id = input.projectId ?? null;
        frontmatter.project = project ? wikiLink(project) : null;
        frontmatter.context = actionKeepsContext(input.status) ? context || null : null;
        frontmatter.mode = actionKeepsContext(input.status) ? input.mode?.trim() || null : null;
        frontmatter.energy = actionKeepsContext(input.status) ? input.energy || null : null;
        frontmatter.estimate_minutes = actionKeepsContext(input.status) ? input.estimate ?? null : null;
        frontmatter.due = input.due || null;
        frontmatter.waiting_since = waitingSinceFor(input.status, undefined, input.waitingSince);
        frontmatter.follow_up = followUpFor(input.status, undefined, input.followUp);
        frontmatter.scheduled_start = input.scheduledStart || null;
        frontmatter.duration_minutes = scheduledDuration(input);
        frontmatter.captured = item.created;
        delete frontmatter.created_at;
        // An issue belongs to a Project; the note's text still links it.
        delete frontmatter.linear_issue_id;
        delete frontmatter.linear_issue;
        frontmatter.created = localDate();
        // Something done on the spot while processing is an Action finished now.
        frontmatter.completed = input.status === "done" ? new Date().toISOString() : null;
      });
      // Heading and Done-when section in one write, and none when both are already right.
      const body = (content: string) => withDoneWhenSection(title === oldTitle ? content : retitledHeading(content, oldTitle, title));
      const content = await this.app.vault.read(item.file);
      if (body(content) !== content) await this.app.vault.process(item.file, body);
      const target = this.uniqueMarkdownPath(directory, title, actionId);
      if (target !== item.file.path) await this.app.fileManager.renameFile(item.file, target);
    });
    this.changed({ entity: "inbox-item", id: item.id, change: "processed", to: "action" });
    this.changed({ entity: "action", id: actionId, change: "created", to: input.status });
    return item.file;
  }

  private async fileInboxItemToProject(item: InboxItem, project: Project): Promise<void> {
    await this.moveInboxItemTo(await this.ensureProjectSupportPath(project), item);
    this.changed({ entity: "inbox-item", id: item.id, change: "processed", to: "project" });
  }

  private async fileInboxItemToGeneralReference(item: InboxItem): Promise<void> {
    await this.moveInboxItemTo(await this.ensureFolder(normalizeVaultPath(this.getSettings().referenceDirectory) || "General Reference"), item);
    this.changed({ entity: "inbox-item", id: item.id, change: "processed", to: "reference" });
  }

  /** Files the Item as reference. The text read from a photo goes into a note beside it, which shows the photo. */
  private async moveInboxItemTo(directory: string, item: InboxItem): Promise<void> {
    const text = item.file.extension === "md" ? "" : this.photoTexts.get(item.file);
    await this.enqueue(item.file.path, async () => {
      if (this.hasGtdFrontmatter(item.file)) await this.clearEntityFrontmatter(item.file);
      const target = this.uniqueInboxDestination(directory, item);
      if (target !== item.file.path) await this.app.fileManager.renameFile(item.file, target);
    });
    if (!text.trim()) return;
    await this.app.vault.create(this.freeFilePath(directory, item.file.basename, "md"), photoNote(item.file.path, text));
  }

  /** The text read from a photo as it stands in an Action's note, or `""`. */
  private photoText(item: InboxItem): string {
    return item.file.extension === "md" ? "" : photoTextBlock(this.photoTexts.get(item.file));
  }

  async trashInboxItem(itemOrId: InboxItem | string): Promise<void> {
    const item = this.resolveInboxItem(itemOrId);
    await this.app.fileManager.trashFile(item.file);
    this.changed({ entity: "inbox-item", id: item.id, change: "deleted" });
  }

  /** The Item became something else, so its own file goes. */
  private async consumeInboxItem(item: InboxItem, to: "action" | "project"): Promise<void> {
    await this.app.fileManager.trashFile(item.file);
    this.changed({ entity: "inbox-item", id: item.id, change: "processed", to });
  }

  async trashAction(id: string): Promise<void> {
    const action = this.requireAction(id);
    await this.app.fileManager.trashFile(action.file);
    this.changed({ entity: "action", id, change: "deleted", from: action.status });
  }

  /**
   * Turns an Action back into an Inbox Item, to be clarified again: the note keeps its text and
   * id, loses what made it an Action (status, Project, context, dates) and moves to the Inbox
   * folder. Returns how to put the Action back exactly as it was, for Undo.
   */
  async moveActionToInbox(id: string): Promise<() => Promise<void>> {
    const action = this.requireAction(id);
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().inboxDirectory) || "GTD/Inbox");
    const undo = await this.enqueue(action.file.path, async () => {
      const originalPath = action.file.path;
      const original = await this.app.vault.read(action.file);
      await this.app.fileManager.processFrontMatter(action.file, (frontmatter) => {
        const captured = typeof frontmatter.captured === "string" ? frontmatter.captured : undefined;
        for (const key of ACTION_ONLY_KEYS) delete frontmatter[key];
        frontmatter.type = "gtd-inbox-item";
        frontmatter.title = action.title;
        // It was captured once already; the Inbox shows when.
        frontmatter.created = captured ?? action.created;
      });
      const target = this.uniqueMarkdownPath(directory, action.title, action.id);
      if (target !== action.file.path) await this.app.fileManager.renameFile(action.file, target);
      const moved = action.file;
      return async () => {
        if (!this.app.vault.getAbstractFileByPath(moved.path)) throw new Error(`“${action.title}” is no longer in the Inbox.`);
        if (moved.path !== originalPath) {
          if (this.app.vault.getAbstractFileByPath(originalPath)) throw new Error(`“${originalPath}” exists again.`);
          await this.app.fileManager.renameFile(moved, originalPath);
        }
        await this.app.vault.modify(moved, original);
        this.changed({ entity: "action", id, change: "status", from: "inbox", to: action.status });
      };
    });
    this.changed({ entity: "action", id, change: "status", from: action.status, to: "inbox" });
    return undo;
  }

  async convertActionToSubproject(id: string, title: string, parentProjectId: string): Promise<Project> {
    const action = this.requireAction(id);
    const parent = this.index.getSnapshot().projectsById.get(parentProjectId);
    if (!parent) throw new Error("The selected parent Project no longer exists.");
    const cleanTitle = title.trim();
    if (!cleanTitle) throw new Error("A sub-project title is required.");
    const content = await this.app.vault.cachedRead(action.file);
    const project = await this.createProjectRecord({
      title: cleanTitle,
      status: "active",
      parentProjectId: parent.id,
      notes: projectNotesFromAction(content, action.title),
    });
    try {
      await this.app.fileManager.trashFile(action.file);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Created the sub-project, but could not trash the original Action: ${reason}`);
    }
    this.changed({ entity: "action", id, change: "deleted", from: action.status, to: "project" });
    return project;
  }

  async trashProject(id: string): Promise<void> {
    const project = this.requireProject(id);
    const snapshot = this.index.getSnapshot();
    const children = snapshot.projects.filter((candidate) => candidate.parentProjectId === project.id);
    if (children.length) {
      throw new Error(`Move or delete ${children.length} sub-project${children.length === 1 ? "" : "s"} before deleting this Project.`);
    }

    const actions = snapshot.actions.filter((action) => action.projectId === project.id);
    const supportPath = normalizeVaultPath(project.supportPath ?? "");
    const supportEntry = supportPath ? this.app.vault.getAbstractFileByPath(supportPath) : null;
    if (supportEntry && !(supportEntry instanceof TFolder)) {
      throw new Error(`Project support path is not a folder: ${supportPath}`);
    }

    if (supportEntry instanceof TFolder) {
      const unrelatedProjects = snapshot.projects.filter((candidate) =>
        candidate.id !== project.id && pathIsWithin(candidate.file.path, supportPath)
      );
      const unrelatedActions = snapshot.actions.filter((action) =>
        action.projectId !== project.id && pathIsWithin(action.file.path, supportPath)
      );
      const inboxItems = snapshot.inboxItems.filter((item) => pathIsWithin(item.file.path, supportPath));
      if (unrelatedProjects.length || unrelatedActions.length || inboxItems.length) {
        throw new Error("The support folder contains unrelated GTD entities. Move them before deleting this Project.");
      }
    }

    for (const dependent of snapshot.projects.filter((candidate) => candidate.blockedByProjectIds?.includes(project.id))) {
      await this.updateProject(dependent.id, {
        blockedByProjectIds: dependent.blockedByProjectIds!.filter((blockerId) => blockerId !== project.id),
      });
    }
    for (const action of actions) {
      if (!supportPath || !pathIsWithin(action.file.path, supportPath)) {
        await this.app.fileManager.trashFile(action.file);
      }
    }
    if (supportEntry instanceof TFolder) await this.app.fileManager.trashFile(supportEntry);
    if (!supportPath || !pathIsWithin(project.file.path, supportPath)) {
      await this.app.fileManager.trashFile(project.file);
    }
    for (const action of actions) this.changed({ entity: "action", id: action.id, change: "deleted", from: action.status });
    this.changed({ entity: "project", id: project.id, change: "deleted", from: project.status });
  }

  async processInboxAsNextAction(itemOrId: InboxItem | string, input: InboxProcessingInput): Promise<TFile> {
    const item = this.resolveInboxItem(itemOrId);
    const title = requiredProcessingValue(input.nextAction, "An Action is required.");
    const status = input.status ?? "next";
    const context = actionRequiresContext(status) ? requiredProcessingValue(input.context, "A context is required.") : input.context?.trim() ?? "";
    const project = await this.prepareProcessingProject([item], input, "active");
    const file = await this.convertInboxItemToAction(item, processingActionInput(title, context, input, project), project);
    await this.reopenForOpenAction(project?.id, status, title);
    return file;
  }

  /**
   * Makes a Next Action of a picture, which says what the words leave out (the letter itself may be in the bin by now):
   * it moves to the reference folder under the Action's name, and the Action's note shows it.
   */
  async processInboxPictureAsNextAction(item: InboxItem, input: { nextAction: string; context: string }): Promise<TFile> {
    const title = requiredProcessingValue(input.nextAction, "An Action is required.");
    const context = requiredProcessingValue(input.context, "A context is required.");
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().referenceDirectory) || "General Reference");
    const from = item.file.path;
    const text = this.photoText(item);
    const target = this.freeFilePath(directory, safeName(plainTitle(title)), item.file.extension);
    await this.app.fileManager.renameFile(item.file, target);
    let action: TFile;
    try {
      action = await this.createActionFile(title, { title, context, status: "next", body: [`![[${target}]]`, text].filter(Boolean).join("\n\n") }, item.created);
    } catch (error) {
      await this.app.fileManager.renameFile(item.file, from);
      throw error;
    }
    this.changed({ entity: "inbox-item", id: item.id, change: "processed", to: "action" });
    return action;
  }

  async processInboxAsReference(itemOrId: InboxItem | string, input: InboxProcessingInput): Promise<void> {
    const item = this.resolveInboxItem(itemOrId);
    const title = input.nextAction?.trim() ?? "";
    const context = input.context?.trim() ?? "";
    if (title && actionRequiresContext(input.status ?? "next") && !context) throw new Error("A context is required when creating an Action.");
    const project = await this.prepareProcessingProject([item], input, "active");

    if (title) {
      await this.createActionFile(title, processingActionInput(title, context, input, project), item.created, project);
      await this.reopenForOpenAction(project?.id, input.status ?? "next", title);
    }
    if (project) await this.fileInboxItemToProject(item, project);
    else await this.fileInboxItemToGeneralReference(item);
  }

  async processInboxAsSomedayProject(itemOrId: InboxItem | string, input: InboxProcessingInput): Promise<Project> {
    return this.processInboxAsParkedProject(itemOrId, input, "someday");
  }

  /**
   * Parks the Item as a Project that is not Active yet: Someday/Maybe for what is not
   * committed to, Backlog for what is committed to but not started. An existing Project
   * moves to that status; without one, the Item's own title names the new Project.
   */
  async processInboxAsParkedProject(
    itemOrId: InboxItem | string,
    input: InboxProcessingInput,
    status: "someday" | "backlog",
  ): Promise<Project> {
    const item = this.resolveInboxItem(itemOrId);
    const title = input.nextAction?.trim() ?? "";
    const context = input.context?.trim() ?? "";
    if (title && actionRequiresContext(input.status ?? "next") && !context) throw new Error("A context is required when creating an Action.");
    const project = await this.prepareProcessingProject([item], input, status, title || item.title, true);
    if (!project) throw new Error(`Could not create the ${status === "someday" ? "Someday/Maybe" : "Backlog"} Project.`);

    if (title) await this.createActionFile(title, processingActionInput(title, context, input, project), item.created, project);
    // Without an Action there is no note to hold the text read from a photo, so the photo stays with it.
    if (input.fileOriginal || (!title && this.photoText(item))) await this.fileInboxItemToProject(item, project);
    else await this.consumeInboxItem(item, "project");
    return project;
  }

  /**
   * Makes one thing of several Items: an Action whose note holds the text of all of them, a parked
   * Project, or reference. With `fileOriginal` the notes are kept as reference instead, and the
   * Action is a note of its own, as for a single Item. Parked without an Action, there is no note
   * to hold the texts, so the notes become the Project's support material.
   */
  async combineInboxItems(itemIds: readonly string[], input: InboxProcessingInput, operation: "next-action" | "file" | "someday" | "backlog"): Promise<void> {
    const items = this.resolveInboxItems(itemIds);
    const title = input.nextAction?.trim() ?? "";
    const context = input.context?.trim() ?? "";
    const status = input.status ?? "next";
    const parking = operation === "someday" || operation === "backlog";
    const keep = operation === "file" || input.fileOriginal || (parking && !title);
    if (operation === "next-action" && !title) throw new Error("An Action is required.");
    if (title && actionRequiresContext(status) && !context) throw new Error("A context is required when creating an Action.");
    if (parking && !input.projectId && !input.projectTitle?.trim()) throw new Error("Name the Project these Items become.");
    // Everything is read before anything is written, so an unreadable note stops it in time.
    const body = !keep ? await this.combinedInboxText(items) : "";
    const project = await this.prepareProcessingProject(items, input, parking ? operation : "active", "", parking);

    if (title) {
      const captured = items.map((item) => item.created).sort()[0]!;
      await this.createActionFile(title, { ...processingActionInput(title, context, input, project), ...(body ? { body } : {}) }, captured, project);
      if (!parking) await this.reopenForOpenAction(project?.id, status, title);
    }
    for (const item of items) {
      if (!keep) await this.consumeInboxItem(item, parking ? "project" : "action");
      else if (project) await this.fileInboxItemToProject(item, project);
      else await this.fileInboxItemToGeneralReference(item);
    }
  }

  /** Processes several Items at once, each into what was decided for it, all in one Project or in none. */
  async processInboxItems(
    decisions: readonly InboxItemDecision[],
    input: Pick<InboxProcessingInput, "projectId" | "projectTitle" | "desiredOutcome">,
  ): Promise<void> {
    const items = this.resolveInboxItems(decisions.map((decision) => decision.itemId));
    const hasProject = Boolean(input.projectId || input.projectTitle?.trim());
    for (const decision of decisions) {
      if (decision.role === "idea" && !hasProject) throw new Error("An idea needs a Project.");
      if (decision.role !== "action") continue;
      requiredProcessingValue(decision.action, "An Action is required.");
      requiredProcessingValue(decision.context, "A context is required.");
    }
    const texts = await Promise.all(items.map((item) => this.inboxNoteText(item)));
    const project = await this.prepareProcessingProject(items, input, "active");

    const ideas: string[] = [];
    for (const [index, decision] of decisions.entries()) {
      const item = items[index]!;
      if (decision.role === "action") {
        const title = decision.action.trim();
        await this.convertInboxItemToAction(item, processingActionInput(title, decision.context.trim(), {}, project), project);
        await this.reopenForOpenAction(project?.id, "next", title);
      } else if (decision.role === "note") {
        if (project) await this.fileInboxItemToProject(item, project);
        else await this.fileInboxItemToGeneralReference(item);
      } else {
        ideas.push(inboxIdea(item.title, texts[index]!));
      }
    }
    // The ideas are written before their Items go; one with more text than an idea holds stays as support material.
    if (!project || !ideas.length) return;
    await this.addPlanIdeas(project, ideas);
    for (const [index, decision] of decisions.entries()) {
      if (decision.role !== "idea") continue;
      const item = items[index]!;
      if (item.file.extension === "md" && ideaHoldsText(texts[index]!)) await this.consumeInboxItem(item, "project");
      else await this.fileInboxItemToProject(item, project);
    }
  }

  private resolveInboxItems(itemIds: readonly string[]): InboxItem[] {
    if (new Set(itemIds).size !== itemIds.length) throw new Error("An Inbox Item was chosen twice.");
    return itemIds.map((id) => this.resolveInboxItem(id));
  }

  /** An Item's own words, without its frontmatter and heading; a recording or picture has none. */
  private async inboxNoteText(item: InboxItem): Promise<string> {
    return item.file.extension === "md" ? noteBody(await this.app.vault.read(item.file), item.title) : "";
  }

  private async combinedInboxText(items: readonly InboxItem[]): Promise<string> {
    const texts = await Promise.all(items.map(async (item) => this.photoText(item) || await this.inboxNoteText(item)));
    return items.map((item, index) => `## ${item.title}\n\n${texts[index]!}`.trim()).join("\n\n");
  }

  async createProject(input: ProjectInput & { desiredOutcome?: string }): Promise<TFile> {
    return (await this.createProjectRecord(input)).file;
  }

  /** Creates a Project, e.g. a Sub-project a plan decided on, and returns its id. */
  async createProjectWithId(input: ProjectInput & { desiredOutcome?: string }): Promise<string> {
    return (await this.createProjectRecord(input)).id;
  }

  /** Creates a Project with its first Action, in one go since the index hasn't read the new Project yet. */
  async createProjectWithAction(
    input: ProjectInput & { desiredOutcome?: string; notes?: string; externalLinks?: string[]; inFocus?: boolean },
    action: ActionInput,
    options: { automatic?: boolean } = {},
  ): Promise<{ projectId: string; actionId: string }> {
    const project = await this.createProjectRecord({ ...input, ...options });
    const actionId = createUlid();
    await this.createActionFile(action.title, action, localDate(), project, actionId, options.automatic);
    return { projectId: project.id, actionId };
  }

  /** The Project that a Linear issue is; `notes` is the issue's text. */
  async createLinearProject(input: { title: string; status: Project["status"]; notes: string; linear: LinearIssueLink }, options: { automatic?: boolean } = {}): Promise<Project> {
    return this.createProjectRecord({ ...input, ...options });
  }

  /** An Inbox Item for a Linear issue somebody else assigned. */
  async createLinearInboxItem(title: string, details: string, linear: LinearIssueLink): Promise<InboxItem> {
    return this.createInboxRecord(title, details, "", true, linear);
  }

  /**
   * Makes the Project that an Inbox Item's Linear issue is, with the Item's text as its notes. The Item stays;
   * whoever asked removes it. A Project that is this issue already is returned instead of a second one.
   */
  async createProjectFromLinearItem(item: InboxItem, status: Project["status"]): Promise<{ project: Project; created: boolean }> {
    const linear = linearLinkOf(item);
    if (!linear) throw new Error("This Inbox Item isn't a Linear issue.");
    const existing = this.projectOfLinearIssue(linear.id);
    if (existing) return { project: existing, created: false };
    const notes = noteBody(await this.app.vault.cachedRead(item.file), item.title);
    return { project: await this.createProjectRecord({ title: item.title, status, notes, linear }), created: true };
  }

  /** Links a Project to a Linear issue, or with `null` to none. */
  async setProjectLinearIssue(projectId: string, linear: LinearIssueLink | null): Promise<void> {
    const project = this.requireProject(projectId);
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      if (linear) Object.assign(frontmatter, linearFrontmatter(linear));
      else {
        delete frontmatter.linear_issue_id;
        delete frontmatter.linear_issue;
      }
    }));
  }

  private projectOfLinearIssue(issueId: string): Project | undefined {
    return this.index.getSnapshot().projects.find((project) => project.linearIssueId === issueId);
  }

  /** Creates immediate children in list order. Returns how many were written. */
  async importSubprojects(parentProjectId: string, inputs: readonly ProjectInput[]): Promise<number> {
    const snapshot = this.index.getSnapshot();
    const parent = snapshot.projectsById.get(parentProjectId);
    if (!parent) throw new Error("The selected parent Project no longer exists.");
    if (projectHierarchyIssue(parent, snapshot.projectsById)) {
      throw new Error("The selected parent Project has an invalid hierarchy.");
    }
    const siblingOrders = snapshot.projects
      .filter((candidate) => candidate.parentProjectId === parent.id)
      .map((candidate) => candidate.order ?? 0);
    let order = Math.max(0, ...siblingOrders) + 1_000;
    let created = 0;
    for (const input of inputs) {
      if (!input.title.trim()) continue;
      await this.createProjectRecord({ ...input, parentProjectId: parent.id, order });
      order += 1_000;
      created += 1;
    }
    return created;
  }

  private async createProjectRecord(
    input: ProjectInput & {
      purpose?: string; desiredOutcome?: string; notes?: string; order?: number; externalLinks?: string[]; blockedByProjectIds?: string[];
      linear?: LinearIssueLink;
      /** Puts it in focus from the start. */
      inFocus?: boolean;
      /** Nobody asked for it just now. */
      automatic?: boolean;
      /** The parent itself, when it was created a moment ago and the index may not have it yet. */
      parent?: Project;
    },
  ): Promise<Project> {
    const id = createUlid();
    const title = input.title.trim();
    if (!title) throw new Error("A Project title is required.");
    const parent = input.parent ?? (input.parentProjectId ? this.index.getSnapshot().projectsById.get(input.parentProjectId) : undefined);
    if (input.parentProjectId && !parent) throw new Error("The selected parent Project no longer exists.");
    if (parent && projectHierarchyIssue(parent, this.index.getSnapshot().projectsById)) {
      throw new Error("The selected parent Project has an invalid hierarchy.");
    }
    // An Active sub-project makes its parents Active; a finished parent must be reopened by hand.
    const activating = (input.status ?? "active") === "active" && parent ? this.ancestorsToActivate(parent.id, title, {}) : [];
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().projectsDirectory) || "GTD/Projects");
    const path = this.uniqueMarkdownPath(directory, title, id);
    const supportRoot = parent ? await this.ensureProjectSupportPath(parent) : await this.ensureFolder(PROJECT_SUPPORT_ROOT);
    const supportPath = this.uniqueFolderPath(supportRoot, title, id);
    await this.ensureFolder(supportPath);
    const status = input.status ?? "active";
    if (input.activateAt && !parseDateOnly(input.activateAt)) throw new Error("Choose a valid activation date.");
    if (input.activateAt && status !== "someday") throw new Error("Only Someday/Maybe Projects can schedule activation.");
    const created = localDate();
    const completed = status === "completed" ? new Date().toISOString() : undefined;
    const tags = normalizeProjectTags(input.tags ?? []);
    const siblingOrders = parent
      ? this.index.getSnapshot().projects.filter((candidate) => candidate.parentProjectId === parent.id).map((candidate) => candidate.order ?? 0)
      : [];
    const order = parent ? input.order ?? Math.max(0, ...siblingOrders) + 1_000 : undefined;
    const frontmatter: Record<string, unknown> = {
      type: "gtd-project",
      id,
      title,
      status,
      area: parent ? null : input.area || null,
      created,
      reviewed: null,
      activate_at: input.activateAt || null,
      completed: completed ?? null,
      support_path: supportPath,
      image: input.image?.trim() || null,
      tags: tags.length ? tags : null,
      order: order ?? null,
      blocked_by_project_ids: input.blockedByProjectIds?.length ? input.blockedByProjectIds : null,
      parent_project_id: parent?.id ?? null,
      parent_project: parent ? wikiLink(parent) : null,
      external_links: input.externalLinks?.length ? input.externalLinks : null,
      ...(input.linear ? linearFrontmatter(input.linear) : {}),
      ...(input.inFocus && status === "active" ? { focus_since: created } : {}),
    };
    const purpose = input.purpose?.trim() ? `## Purpose\n\n${input.purpose.trim()}\n\n` : "";
    const body = `# ${title}\n\n${purpose}## Desired outcome\n\n${input.desiredOutcome?.trim() ?? ""}\n\n## Notes\n\n${input.notes?.trim() ?? ""}\n\n## Support material\n\n\`${supportPath}/\`\n`;
    const file = await this.app.vault.create(path, markdown(frontmatter, body));
    this.changed({ entity: "project", id, change: "created", to: status, ...(input.automatic ? { automatic: true } : {}) });
    for (const ancestor of activating) await this.activateProjectFile(ancestor);
    if (activating.length) this.onParentsActivated?.(title, activating);
    const project: Project = { type: "gtd-project", id, title, status, created, file, supportPath };
    if (input.activateAt) project.activateAt = input.activateAt;
    if (completed) project.completed = completed;
    if (!parent && input.area?.trim()) project.area = input.area.trim();
    if (input.image?.trim()) project.image = input.image.trim();
    if (tags.length) project.tags = tags;
    if (order !== undefined) project.order = order;
    if (input.externalLinks?.length) project.externalLinks = input.externalLinks;
    if (input.blockedByProjectIds?.length) project.blockedByProjectIds = input.blockedByProjectIds;
    if (input.linear) Object.assign(project, { linearIssueId: input.linear.id, linearIssue: input.linear.link });
    if (parent) {
      project.parentProjectId = parent.id;
      project.parentProjectLink = wikiLink(parent);
    }
    return project;
  }

  async updateAction(id: string, changes: ActionChanges, options: { automatic?: boolean } = {}): Promise<void> {
    const action = this.requireAction(id);
    const resolvedStatus = changes.status ?? action.status;
    const resolvedContext = changes.context !== undefined ? changes.context.trim() : action.context?.trim() ?? "";
    // Only a change of status or context is held to the rule: marking an Action that lacks one
    // (focus, a title) shouldn't fail on what the change didn't touch.
    const touchesContext = changes.status !== undefined || changes.context !== undefined;
    if (touchesContext && actionRequiresContext(resolvedStatus) && !resolvedContext) throw new Error("A context is required.");
    validateActionSchedule(
      changes.status ?? action.status,
      changes.scheduledStart ?? action.scheduledStart,
      changes.durationMinutes ?? action.durationMinutes,
    );
    await this.enqueue(action.file.path, async () => {
      const oldTitle = action.title;
      const project = changes.projectId ? this.index.getSnapshot().projectsById.get(changes.projectId) : undefined;
      if (changes.projectId && !project) throw new Error("The selected Project no longer exists.");
      await this.app.fileManager.processFrontMatter(action.file, (frontmatter) => {
        if (changes.title !== undefined) frontmatter.title = changes.title.trim();
        if (changes.status !== undefined) {
          frontmatter.status = changes.status;
          // When it ended, Done or Cancelled: "Already today" counts commitments let go of too.
          // Progress and the Project story read it only on Done Actions.
          if (changes.status !== action.status) {
            frontmatter.completed = changes.status === "done" || changes.status === "cancelled" ? new Date().toISOString() : null;
          }
        }
        // Waiting owns this date, so only touch the key when the wait itself starts, moves, or ends.
        const waitingSince = waitingSinceFor(changes.status ?? action.status, action.waitingSince, changes.waitingSince);
        if (waitingSince !== (action.waitingSince ?? null)) frontmatter.waiting_since = waitingSince;
        const followUp = followUpFor(changes.status ?? action.status, action.followUp, changes.followUp);
        if (followUp !== (action.followUp ?? null)) frontmatter.follow_up = followUp;
        if (changes.projectId !== undefined) {
          frontmatter.project_id = changes.projectId || null;
          frontmatter.project = project ? wikiLink(project) : null;
        }
        // A Waiting Action keeps neither a context nor an energy level.
        if (!actionKeepsContext(resolvedStatus)) {
          if (frontmatter.context != null) frontmatter.context = null;
          if (frontmatter.mode != null) frontmatter.mode = null;
          if (frontmatter.energy != null) frontmatter.energy = null;
          if (frontmatter.estimate_minutes != null) frontmatter.estimate_minutes = null;
        } else {
          if (changes.context !== undefined) frontmatter.context = changes.context.trim() || null;
          if (changes.mode !== undefined) frontmatter.mode = changes.mode.trim() || null;
          if (changes.energy !== undefined) frontmatter.energy = changes.energy || null;
          if (changes.estimate !== undefined) frontmatter.estimate_minutes = changes.estimate;
        }
        // A finished Action leaves focus.
        if (!actionKeepsFocus(resolvedStatus)) {
          if (frontmatter.focus != null) frontmatter.focus = null;
        } else if (changes.focus !== undefined) frontmatter.focus = changes.focus ? true : null;
        if (changes.due !== undefined) frontmatter.due = changes.due || null;
        if (changes.delegatedTo !== undefined) frontmatter.delegated_to = changes.delegatedTo.trim() || null;
        if (changes.scheduledStart !== undefined) frontmatter.scheduled_start = changes.scheduledStart || null;
        if (changes.durationMinutes !== undefined) frontmatter.duration_minutes = changes.durationMinutes;
        // An all-day schedule has no length, so a duration from an earlier time of day must not survive.
        const resolvedStart = changes.scheduledStart ?? action.scheduledStart;
        if (resolvedStart && isAllDaySchedule(resolvedStart)) frontmatter.duration_minutes = null;
      });
      if (changes.title && changes.title.trim() !== oldTitle) {
        await this.updateGeneratedHeading(action.file, oldTitle, changes.title.trim());
        await this.renameMarkdownFile(action.file, changes.title.trim(), action.id);
      }
    });
    this.changed({
      entity: "action",
      id,
      ...(resolvedStatus !== action.status
        ? { change: "status", from: action.status, to: resolvedStatus }
        : changes.focus !== undefined && changes.focus !== (action.focus === true)
          ? { change: "focus", to: changes.focus ? "on" : "off" }
          : { change: "edited" }),
      ...(options.automatic ? { automatic: true } : {}),
    });
    // An open Action moved into a finished Project, or one there opened again, reopens it.
    const projectId = changes.projectId !== undefined ? changes.projectId || undefined : action.projectId;
    const moved = changes.projectId !== undefined && (changes.projectId || undefined) !== action.projectId;
    if (moved || resolvedStatus !== action.status) {
      await this.reopenForOpenAction(projectId, resolvedStatus, changes.title?.trim() || action.title);
    }
  }

  /** Reopens what `projectsReopenedByOpenAction` names, and reports it. */
  private async reopenForOpenAction(projectId: string | undefined, status: Action["status"], actionTitle: string): Promise<void> {
    const reopening = projectsReopenedByOpenAction(projectId, status, this.index.getSnapshot().projectsById);
    for (const project of reopening) await this.activateProjectFile(project);
    if (reopening.length) this.onProjectsReopened?.(actionTitle, reopening);
  }

  async setActionStatus(id: string, status: Action["status"]): Promise<void> {
    return this.updateAction(id, { status });
  }

  /** Rewrites the supplied complete priority sequence at roomy numeric intervals. */
  /** Puts these Actions in this order, rewriting only the ones whose priority has to change. */
  async setActionPriorities(actionIds: readonly string[]): Promise<void> {
    const actions = [...new Set(actionIds)].map((id) => this.requireAction(id));
    const ranks = ranksForOrder(actions.map((action) => ({ id: action.id, ...(action.priority === undefined ? {} : { rank: action.priority }) })));
    await Promise.all(actions.filter((action) => ranks.has(action.id)).map((action) => this.enqueue(action.file.path, () =>
      this.app.fileManager.processFrontMatter(action.file, (frontmatter) => {
        frontmatter.priority = ranks.get(action.id);
      })
    )));
    // One move, however many Actions made room for it.
    const [first] = ranks.keys();
    if (first !== undefined) this.changed({ entity: "action", id: first, change: "ordered" });
  }

  async reopenAction(id: string): Promise<void> {
    return this.updateAction(id, { status: "next" });
  }

  /**
   * Writes Project changes, keeping the tree consistent (see `src/domain/project-tree.ts`):
   * a status the tree does not allow is refused, and a Project that ends up Active
   * activates every Project above it. Completed or Cancelled parents are only
   * reopened with `reopenAncestors`, which the views set after asking; Undo sets
   * `restoring` to put an earlier state back exactly.
   */
  async updateProject(id: string, changes: ProjectChanges, options: ProjectWriteOptions = {}): Promise<void> {
    const project = this.requireProject(id);
    const snapshot = this.index.getSnapshot();
    const parent = changes.parentProjectId
      ? snapshot.projectsById.get(changes.parentProjectId)
      : undefined;
    if (changes.parentProjectId && !parent) throw new Error("The selected parent Project no longer exists.");
    if (parent && projectHierarchyIssue(parent, snapshot.projectsById)) {
      throw new Error("The selected parent Project has an invalid hierarchy.");
    }
    if (parent && wouldCreateProjectCycle(project.id, parent.id, snapshot.projectsById)) {
      throw new Error("A Project cannot be its own parent or a descendant of itself.");
    }
    const tags = changes.tags === undefined ? undefined : normalizeProjectTags(changes.tags);
    if (changes.activateAt && !parseDateOnly(changes.activateAt)) throw new Error("Choose a valid activation date.");
    if (changes.focusSince && !parseDateOnly(changes.focusSince)) throw new Error("Choose a valid day for the focus.");
    if (changes.order !== undefined && !Number.isFinite(changes.order)) throw new Error("Project order must be a finite number.");
    const blockers = changes.blockedByProjectIds === undefined
      ? undefined
      : [...new Set(changes.blockedByProjectIds.filter(Boolean))];
    if (blockers?.some((blockerId) => !snapshot.projectsById.has(blockerId))) {
      throw new Error("A blocking Project no longer exists.");
    }
    if (blockers && wouldCreateProjectDependencyCycle(project.id, blockers, snapshot.projectsById)) {
      throw new Error("Project dependencies cannot contain a cycle.");
    }
    const activating = options.restoring ? [] : this.treeChangesFor(project, changes, parent, options);
    await this.enqueue(project.file.path, async () => {
      const oldTitle = project.title;
      const newTitle = changes.title?.trim() || oldTitle;
      let supportPath = changes.supportPath ?? project.supportPath;
      // Only folders this plugin generated follow the Project; a hand-picked one stays put.
      const generated = Boolean(supportPath)
        && changes.supportPath === undefined
        && this.isGeneratedSupportFolder(supportPath!, oldTitle, project.id);

      if (generated && newTitle !== oldTitle) {
        supportPath = await this.moveSupportFolder(supportPath!, this.uniqueFolderPath(parentPath(supportPath!), newTitle, project.id, supportPath!));
      }
      if (generated && changes.parentProjectId !== undefined && (parent?.id ?? "") !== (project.parentProjectId ?? "")) {
        const desiredRoot = parent ? await this.ensureProjectSupportPath(parent) : await this.ensureFolder(PROJECT_SUPPORT_ROOT);
        if (parentPath(supportPath!) !== desiredRoot) {
          supportPath = await this.moveSupportFolder(supportPath!, this.uniqueFolderPath(desiredRoot, newTitle, project.id, supportPath!));
        }
      }
      await this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
        if (changes.title !== undefined) frontmatter.title = changes.title.trim();
        if (changes.status !== undefined) {
          frontmatter.status = changes.status;
          if (changes.status !== project.status) frontmatter.completed = changes.status === "completed" ? new Date().toISOString() : null;
        }
        // Only top-level Projects carry an area, so a sub-project's stored one is cleared here.
        const topLevel = changes.parentProjectId !== undefined ? !parent : !project.parentProjectId;
        if (!topLevel) {
          if (frontmatter.area != null) frontmatter.area = null;
        }
        else if (changes.area !== undefined) frontmatter.area = changes.area || null;
        if (changes.reviewed !== undefined) frontmatter.reviewed = changes.reviewed || null;
        // A Project that is parked or finished leaves focus, as a finished Action does.
        if ((changes.status ?? project.status) !== "active") {
          if (frontmatter.focus_since != null) frontmatter.focus_since = null;
        } else if (changes.focusSince !== undefined) frontmatter.focus_since = changes.focusSince || null;
        if (changes.activateAt !== undefined) frontmatter.activate_at = changes.activateAt || null;
        if (changes.image !== undefined) frontmatter.image = changes.image.trim() || null;
        if (tags !== undefined) frontmatter.tags = tags.length ? tags : null;
        if (changes.order !== undefined) frontmatter.order = changes.order;
        if (blockers !== undefined) frontmatter.blocked_by_project_ids = blockers.length ? blockers : null;
        if (changes.parentProjectId !== undefined) {
          frontmatter.parent_project_id = parent?.id ?? null;
          frontmatter.parent_project = parent ? wikiLink(parent) : null;
        }
        if (supportPath !== undefined) frontmatter.support_path = supportPath || null;
      });
      if (project.supportPath && supportPath && project.supportPath !== supportPath) {
        await this.updateSupportPathInBody(project.file, project.supportPath, supportPath);
      }
      if (changes.title && changes.title.trim() !== oldTitle) {
        await this.updateGeneratedHeading(project.file, oldTitle, changes.title.trim());
        await this.renameMarkdownFile(project.file, changes.title.trim(), project.id);
      }
    });
    const status = changes.status ?? project.status;
    this.changed({
      entity: "project",
      id,
      ...(status !== project.status
        ? { change: "status", from: project.status, to: status }
        : changes.focusSince !== undefined
          ? { change: "focus", to: changes.focusSince ? "on" : "off" }
          : { change: changes.reviewed ? "reviewed" : "edited" }),
      ...(options.automatic ? { automatic: true } : {}),
    });
    for (const ancestor of activating) await this.activateProjectFile(ancestor);
  }

  /** Checks a change against the tree rules and returns the parents it activates, topmost first. */
  private treeChangesFor(project: Project, changes: ProjectChanges, parent: Project | undefined, options: ProjectWriteOptions): Project[] {
    const snapshot = this.index.getSnapshot();
    const statusChanged = changes.status !== undefined && changes.status !== project.status;
    const parentId = changes.parentProjectId !== undefined ? parent?.id : project.parentProjectId;
    const parentChanged = changes.parentProjectId !== undefined && (parentId ?? "") !== (project.parentProjectId ?? "");
    if (statusChanged) {
      const problem = statusChangeProblem(project, changes.status!, snapshot.projects);
      if (problem) throw new Error(problem);
    }
    if ((changes.status ?? project.status) !== "active" || !(statusChanged || parentChanged)) return [];
    return this.ancestorsToActivate(parentId, project.title, options);
  }

  private ancestorsToActivate(parentId: string | undefined, title: string, options: ProjectWriteOptions): Project[] {
    const activating = ancestorsToActivate(parentId, this.index.getSnapshot().projectsById);
    const finished = activating.find((ancestor) => ancestor.status === "completed" || ancestor.status === "cancelled");
    if (finished && !options.reopenAncestors) {
      throw new Error(`“${finished.title}” is ${projectStatusLabel(finished.status)}. Reopen it before making “${title}” Active.`);
    }
    return activating;
  }

  /** Makes a parent Active because a Project below it became Active. */
  private async activateProjectFile(project: Project): Promise<void> {
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      frontmatter.status = "active";
      frontmatter.completed = null;
      frontmatter.activate_at = null;
    }));
    this.changed({ entity: "project", id: project.id, change: "status", from: project.status, to: "active", automatic: true });
  }

  async setProjectStatus(id: string, status: Project["status"], options: ProjectWriteOptions = {}): Promise<void> {
    return this.updateProject(id, { status, ...(status === "someday" ? {} : { activateAt: "" }) }, options);
  }

  async readDesiredOutcome(project: Project): Promise<string> {
    const content = await this.app.vault.cachedRead(project.file);
    return readMarkdownSection(content, "Desired outcome");
  }

  /**
   * Whether an Active Project's note has no Desired outcome, from Obsidian's cache rather than the
   * file, since the boards ask about every Project on every change. A note not read yet lacks nothing.
   */
  lacksDesiredOutcome(project: Project): boolean {
    if (project.status !== "active") return false;
    const cache = this.app.metadataCache.getFileCache(project.file);
    return cache !== null && !cachedSectionHasText(cache, "Desired outcome");
  }

  async setDesiredOutcome(projectId: string, desiredOutcome: string): Promise<void> {
    const project = this.requireProject(projectId);
    // Unchanged text is not written again: every write refreshes every open view.
    const current = await this.app.vault.read(project.file);
    if (setMarkdownSection(current, "Desired outcome", desiredOutcome) === current) return;
    await this.enqueue(project.file.path, () => this.app.vault.process(
      project.file,
      (content) => setMarkdownSection(content, "Desired outcome", desiredOutcome),
    ));
  }

  /** Saves a created picture under a name of its own and makes it the Project's main image; returns its path. */
  async setProjectImage(projectId: string, data: Uint8Array): Promise<string> {
    const project = this.requireProject(projectId);
    const extension = imageExtension(data);
    if (!extension) throw new Error("What came back isn't an image Dragonglass can show.");
    const directory = await this.ensureFolder(PROJECT_IMAGES_DIRECTORY);
    const stem = safeName(project.title);
    let path = normalizePath(`${directory}/${stem}.${extension}`);
    for (let counter = 2; this.app.vault.getAbstractFileByPath(path); counter += 1) {
      path = normalizePath(`${directory}/${stem} ${counter}.${extension}`);
    }
    await this.app.vault.createBinary(path, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    await this.updateProject(projectId, { image: path });
    return path;
  }

  /** Why the Project exists: the `## Purpose` section planning writes, or `""`. */
  async readProjectPurpose(project: Project): Promise<string> {
    return readMarkdownSection(await this.app.vault.cachedRead(project.file), "Purpose");
  }

  /** Writes the Purpose, before the Desired outcome when the note has none yet; unchanged text isn't written. */
  async setProjectPurpose(projectId: string, purpose: string): Promise<void> {
    const project = this.requireProject(projectId);
    const write = (content: string) => setMarkdownSectionBefore(content, "Purpose", purpose, "Desired outcome");
    const current = await this.app.vault.read(project.file);
    if (!purpose.trim() && !readMarkdownSection(current, "Purpose")) return;
    if (write(current) === current) return;
    await this.enqueue(project.file.path, () => this.app.vault.process(project.file, write));
  }

  async readInboxBody(item: InboxItem): Promise<string> {
    if (item.file.extension !== "md") return `${item.file.name}\n\nOpen the file to inspect it before processing.`;
    const { body, isMail } = await this.inboxNote(item);
    return isMail ? mailProcessingBody(body) : body;
  }

  /** The Item in plain words, for a preview; an email's sender is apart from its text. */
  async readInboxPreview(item: InboxItem): Promise<NotePreview> {
    if (item.file.extension !== "md") return { from: "", text: await this.readInboxBody(item) };
    const { body, isMail } = await this.inboxNote(item);
    return isMail ? mailPreview(body, item.title) : { from: "", text: plainMarkdown(body) };
  }

  /**
   * Whether it is an email is read from the note too: one just written is in the index as a
   * plain file at first, and a sender's text must not be rendered as your own even then.
   */
  private async inboxNote(item: InboxItem): Promise<{ body: string; isMail: boolean }> {
    const content = await this.app.vault.cachedRead(item.file);
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? "";
    return { body: noteBody(content, item.title), isMail: Boolean(item.messageId) || /^message_id:/m.test(frontmatter) };
  }

  async readProjectDiary(project: Project): Promise<DiaryEntry[]> {
    return parseDiaryEntries(await this.app.vault.cachedRead(project.file));
  }

  async addProjectDiaryEntry(projectId: string, text: string): Promise<DiaryEntry> {
    const project = this.requireProject(projectId);
    const clean = text.trim();
    if (!clean) throw new Error("A diary entry is required.");
    const timestamp = localDateTime();
    await this.enqueue(project.file.path, () => this.app.vault.process(
      project.file,
      (content) => prependMarkdownSectionLine(content, "Diary", diaryEntryMarkdown(timestamp, clean)),
    ));
    return { timestamp, text: clean };
  }

  /** Marks Projects reviewed today, writing only those not already marked, in parallel. */
  async markProjectsReviewed(projectIds: readonly string[]): Promise<void> {
    const today = localDate();
    await Promise.all(projectIds
      .filter((id) => this.requireProject(id).reviewed !== today)
      .map((id) => this.updateProject(id, { reviewed: today })));
  }

  async markProjectReviewed(projectId: string): Promise<void> {
    await this.markProjectsReviewed([projectId]);
  }

  async saveBrainstorm(actionId: string, ideas: string, desiredOutcome?: string, purpose?: string): Promise<TFile> {
    const action = this.requireAction(actionId);
    const cleanIdeas = ideas.trim();
    if (!cleanIdeas) throw new Error("Brainstorming notes are required.");
    const project = action.projectId ? this.index.getSnapshot().projectsById.get(action.projectId) : undefined;
    const date = localDate();
    const title = `Brainstorm - ${action.title}`;
    const visionBlock = desiredOutcome?.trim() ? `\n## Desired outcome\n\n${desiredOutcome.trim()}\n` : "";
    let file: TFile;
    if (project) {
      const supportPath = await this.ensureProjectSupportPath(project);
      const path = this.uniqueMarkdownPath(supportPath, `${title} ${date}`, action.id);
      const body = `# ${title}\n\n*${displayDate(date)}*\n${visionBlock}\n## Ideas\n\n${cleanIdeas}\n`;
      file = await this.app.vault.create(path, body);
      if (purpose !== undefined) await this.setProjectPurpose(project.id, purpose);
      if (desiredOutcome !== undefined) await this.setDesiredOutcome(project.id, desiredOutcome);
    } else {
      file = await this.createInboxItem(title, `${visionBlock}\n## Ideas\n\n${cleanIdeas}`);
    }
    await this.updateAction(action.id, { status: "done" });
    return file;
  }

  /**
   * Saves a Brainstorm session on a Project, the first part of planning it: Purpose and Desired
   * outcome go into the Project note, the ideas into a plan note in its support folder as open boxes,
   * to be organised on the Project page. Returns the plan note, or `null` when there were no ideas.
   */
  async saveProjectBrainstorm(projectId: string, purpose: string, desiredOutcome: string, ideas: string): Promise<TFile | null> {
    const project = this.requireProject(projectId);
    await this.setProjectPurpose(project.id, purpose);
    await this.setDesiredOutcome(project.id, desiredOutcome);
    const list = ideasFromText(ideas);
    return list.length ? this.addPlanIdeas(project, list) : null;
  }

  /** Writes ideas still to organise into a new plan note in the Project's support folder. */
  private async addPlanIdeas(project: Project, list: readonly string[], steps: readonly string[] = []): Promise<TFile> {
    const date = localDate();
    const supportPath = await this.ensureProjectSupportPath(project);
    const title = `Plan - ${project.title}`;
    const path = this.uniqueMarkdownPath(supportPath, `${title} ${date}`, project.id);
    return this.app.vault.create(path, markdown({ [PLAN_NOTE_KEY]: PLAN_NOTE_VALUE }, planNoteBody(title, date, list, steps)));
  }

  /**
   * Writes a whole plan (`ProjectPlan`): the Project if it is new, its parts as sub-projects, the Next
   * Actions, the later steps and undecided ideas as plan notes, and the rest. For an existing Project it
   * only adds; besides, its Purpose and Desired outcome are written if they changed. What is new is created
   * first and thrown away again if a write fails, so saving again doesn't make anything twice. What existed
   * is changed last. Returns the Project's id.
   */
  async savePlan(plan: ProjectPlan): Promise<string> {
    const problem = planProblem(plan);
    if (problem) throw new Error(problem);
    const { projects, projectsById } = this.index.getSnapshot();
    const existing = plan.projectId ? this.requireProject(plan.projectId) : undefined;
    if (existing) this.requirePlannable(existing, plan);
    if (plan.actionId) this.requireAction(plan.actionId);

    const today = localDate();
    const created: Array<{ path: string; undone?: GtdChange }> = [];
    let project: Project;
    try {
      if (existing) project = existing;
      else {
        const path = parseProjectPath(plan.title.trim(), projects);
        if (path.problem) throw new Error(path.problem);
        project = await this.createProjectRecord({
          title: path.title, purpose: plan.purpose, desiredOutcome: plan.desiredOutcome, ...(path.parentId ? { parentProjectId: path.parentId } : {}),
        });
        created.push(...createdProject(project));
      }

      const addActions = async (steps: readonly PlanStep[], owner: Project) => {
        for (const step of steps) {
          const id = createUlid();
          const title = step.text.trim();
          const file = await this.createActionFile(title, { title, status: "next", context: step.context }, today, owner, id);
          created.push({ path: file.path, undone: { entity: "action", id, change: "deleted", from: "next" } });
        }
      };
      const addSteps = async (owner: Project, steps: readonly string[], ideas: readonly string[] = []) => {
        if (steps.length || ideas.length) created.push({ path: (await this.addPlanIdeas(owner, ideas, steps)).path });
      };

      if (plan.ideas.trim()) created.push({ path: (await this.createBrainstormNote(project, plan.ideas)).path });
      await addActions(plan.next, project);
      await addSteps(project, plan.later, plan.undecided);

      // Given here, not left to the index, which may not show the sub-projects created just before.
      let order = Math.max(0, ...projects.filter((candidate) => candidate.parentProjectId === project.id).map((candidate) => candidate.order ?? 0));
      const addSubproject = async (title: string, status: Project["status"], blockedByProjectIds: string[] = []) => {
        order += 1_000;
        const child = await this.createProjectRecord({ title, status, parentProjectId: project.id, parent: project, order, blockedByProjectIds });
        created.push(...createdProject(child));
        return child;
      };
      const parts = new Map<string, Project>();
      for (const part of partsInOrder(plan.parts)!) {
        const blocker = parts.get(part.after);
        const owner = part.projectId
          ? projectsById.get(part.projectId)!
          : await addSubproject(part.title, blocker ? "backlog" : "active", blocker ? [blocker.id] : []);
        parts.set(part.key, owner);
        await addActions(part.next, owner);
        await addSteps(owner, part.later);
      }
      for (const title of plan.someday) await addSubproject(title, "someday");
      for (const note of plan.notes) created.push({ path: (await this.createSupportNote(project, note)).path });
    } catch (error) {
      await this.discardCreated(created);
      throw error;
    }

    if (existing) {
      await this.setProjectPurpose(existing.id, plan.purpose);
      await this.setDesiredOutcome(existing.id, plan.desiredOutcome);
    }
    for (const idea of plan.taken) await this.tickPlanIdea(idea.path, idea.text);
    if (plan.actionId) await this.updateAction(plan.actionId, { status: "done" });
    return project.id;
  }

  /** Refuses a plan its Project can't take, before anything is written. */
  private requirePlannable(project: Project, plan: ProjectPlan): void {
    const { projectsById } = this.index.getSnapshot();
    const finished = [project, ...finishedAncestors(project.parentProjectId, projectsById)]
      .find((candidate) => candidate.status === "completed" || candidate.status === "cancelled");
    if (finished) throw new Error(`“${finished.title}” is ${projectStatusLabel(finished.status)}. Reopen it before planning more work.`);
    for (const part of plan.parts) {
      if (part.projectId && projectsById.get(part.projectId)?.parentProjectId !== project.id) {
        throw new Error(`“${part.title}” is no longer a sub-project of “${project.title}”.`);
      }
    }
  }

  private async createBrainstormNote(project: Project, ideas: string): Promise<TFile> {
    const date = localDate();
    const title = `Brainstorm - ${project.title}`;
    const path = this.uniqueMarkdownPath(await this.ensureProjectSupportPath(project), `${title} ${date}`, createUlid());
    return this.app.vault.create(path, `# ${title}\n\n*${displayDate(date)}*\n\n## Ideas\n\n${ideas.trim()}\n`);
  }

  /** Puts what a failed plan had created in the trash, the newest first; what can't go is left. */
  private async discardCreated(created: ReadonlyArray<{ path: string; undone?: GtdChange }>): Promise<void> {
    for (const { path, undone } of [...created].reverse()) {
      const entry = this.app.vault.getAbstractFileByPath(path);
      // A folder is only thrown away once empty: it may have been there before, under another spelling.
      if (!entry || (entry instanceof TFolder && entry.children.length)) continue;
      try {
        await this.app.fileManager.trashFile(entry);
        if (undone) this.changed(undone);
      } catch (error) {
        console.error("Dragonglass couldn't discard part of a plan that failed.", path, error);
      }
    }
  }

  /** The ideas a Project's plan notes still hold open, oldest note first. */
  async planIdeas(project: Project): Promise<Array<{ path: string; text: string }>> {
    return this.openPlanBoxes(this.supportFiles(project), openPlanIdeas);
  }

  /** The later steps waiting in the plan notes of a Project and the Projects below it, each with the Project it is for. */
  async planSteps(project: Project): Promise<Array<{ projectId: string; path: string; text: string }>> {
    const files = new Map(this.supportFiles(project).map((file) => [file.path, file]));
    const tree = [project, ...projectDescendants(project.id, this.index.getSnapshot().projects)];
    const owners = projectSupportFiles(tree.flatMap(({ id, supportPath }) => supportPath ? [{ id, path: supportPath }] : []), files.keys());
    const steps = await Promise.all([...owners].map(async ([projectId, paths]) =>
      (await this.openPlanBoxes(paths.map((path) => files.get(path)!), openPlanSteps)).map((step) => ({ projectId, ...step }))));
    return steps.flat();
  }

  private async openPlanBoxes(files: readonly TFile[], open: (content: string) => string[]): Promise<Array<{ path: string; text: string }>> {
    const notes = files
      .filter((file) => file.extension === "md" && this.app.metadataCache.getFileCache(file)?.frontmatter?.[PLAN_NOTE_KEY] === PLAN_NOTE_VALUE)
      .sort((left, right) => left.stat.ctime - right.stat.ctime);
    const boxes: Array<{ path: string; text: string }> = [];
    for (const note of notes) {
      for (const text of open(await this.app.vault.cachedRead(note))) boxes.push({ path: note.path, text });
    }
    return boxes;
  }

  /** Ticks an idea in its plan note: it has been organised, or let go. */
  async tickPlanIdea(path: string, idea: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error("The plan note no longer exists.");
    await this.enqueue(file.path, () => this.app.vault.process(file, (content) => tickPlanIdea(content, idea)));
  }

  async saveStandaloneBrainstorm(topic: string, ideas: string): Promise<TFile> {
    const cleanTopic = topic.trim();
    const cleanIdeas = ideas.trim();
    if (!cleanTopic) throw new Error("A brainstorming topic is required.");
    if (!cleanIdeas) throw new Error("Brainstorming notes are required.");
    return this.createInboxItem(`Brainstorm - ${cleanTopic}`, `## Ideas\n\n${cleanIdeas}`);
  }

  private async createActionFile(title: string, input: ActionInput, captured: string, project?: Project, id = createUlid(), automatic = false): Promise<TFile> {
    const context = input.context.trim();
    if (actionRequiresContext(input.status) && !context) throw new Error("A context is required.");
    validateActionSchedule(input.status, input.scheduledStart, input.durationMinutes);
    const directory = await this.ensureFolder(normalizeVaultPath(this.getSettings().actionsDirectory) || "GTD/Actions");
    const path = this.uniqueMarkdownPath(directory, title, id);
    const status = input.status ?? "next";
    const frontmatter: Record<string, unknown> = {
      type: "gtd-action",
      id,
      title,
      status,
      project_id: project?.id ?? null,
      project: project ? wikiLink(project) : null,
      context: actionKeepsContext(status) ? context || null : null,
      mode: actionKeepsContext(status) ? input.mode?.trim() || null : null,
      ...(input.focus && actionKeepsFocus(status) ? { focus: true } : {}),
      energy: actionKeepsContext(status) ? input.energy || null : null,
      estimate_minutes: actionKeepsContext(status) ? input.estimate ?? null : null,
      due: input.due || null,
      waiting_since: waitingSinceFor(status, undefined, input.waitingSince),
      follow_up: followUpFor(status, undefined, input.followUp),
      scheduled_start: input.scheduledStart || null,
      duration_minutes: scheduledDuration(input),
      captured,
      created: localDate(),
      completed: status === "done" ? new Date().toISOString() : null,
    };
    const body = input.body?.trim() ? `${input.body.trim()}\n\n` : "";
    const file = await this.app.vault.create(path, markdown(frontmatter, `# ${title}\n\n${body}## Done when\n\n`));
    this.changed({ entity: "action", id, change: "created", to: status, ...(automatic ? { automatic } : {}) });
    return file;
  }

  private async prepareProcessingProject(
    items: readonly InboxItem[],
    input: InboxProcessingInput,
    newProjectStatus: Project["status"],
    fallbackTitle = "",
    updateExistingStatus = false,
  ): Promise<Project | undefined> {
    const snapshot = this.index.getSnapshot();
    let project: Project | undefined;
    if (input.projectId) {
      project = snapshot.projectsById.get(input.projectId);
      if (!project) throw new Error("The selected Project no longer exists.");
    } else if (input.projectTitle?.trim()) {
      const normalized = input.projectTitle.trim().toLocaleLowerCase();
      project = snapshot.projects.find((candidate) =>
        candidate.title.toLocaleLowerCase() === normalized
        || projectBreadcrumb(candidate, snapshot.projectsById).toLocaleLowerCase() === normalized
      );
    }

    const desiredOutcome = input.desiredOutcome?.trim() ?? "";
    if (project) {
      if (updateExistingStatus && project.status !== newProjectStatus) {
        await this.updateProject(project.id, { status: newProjectStatus });
        project = { ...project, status: newProjectStatus };
      }
      if (desiredOutcome) await this.setDesiredOutcomeForProject(project, desiredOutcome);
      return project;
    }

    const title = input.projectTitle?.trim() || fallbackTitle.trim();
    if (!title) return undefined;
    // An unmatched name may still be a path into the hierarchy, naming the parent to create under.
    const path = parseProjectPath(title, snapshot.projects);
    if (path.problem) throw new Error(path.problem);
    // A new Project keeps the web links its Items' notes refer to.
    const notes = items.filter((item) => item.file.extension === "md");
    const links = await Promise.all(notes.map(async (item) => externalLinksInNote(await this.app.vault.cachedRead(item.file))));
    // A new Project made of one Linear issue is that issue. An existing one isn't: the issue may be only a part of it.
    const issues = items.flatMap((item) => linearLinkOf(item) ?? []);
    const linear = issues.length === 1 && !this.projectOfLinearIssue(issues[0]!.id) ? issues[0] : undefined;
    const externalLinks = [...new Set(links.flat())].filter((link) => link !== linear?.link);
    return this.createProjectRecord({
      title: path.title,
      status: newProjectStatus,
      ...(path.parentId ? { parentProjectId: path.parentId } : {}),
      ...(desiredOutcome ? { desiredOutcome } : {}),
      ...(externalLinks.length ? { externalLinks } : {}),
      ...(linear ? { linear } : {}),
    });
  }

  private async setDesiredOutcomeForProject(project: Project, desiredOutcome: string): Promise<void> {
    // Processing shows an existing Project's vision and sends it back as it is, most often unchanged.
    const current = await this.app.vault.read(project.file);
    if (setMarkdownSection(current, "Desired outcome", desiredOutcome) === current) return;
    await this.enqueue(project.file.path, () => this.app.vault.process(
      project.file,
      (content) => setMarkdownSection(content, "Desired outcome", desiredOutcome),
    ));
  }

  supportFiles(project: Project): TFile[] {
    if (!project.supportPath) return [];
    const supportPath = normalizeVaultPath(project.supportPath);
    // Project Details is the full subtree overview, including support owned by sub-projects.
    return this.app.vault.getFiles().filter((file) => isProjectSupportMaterialPath(file.path, supportPath));
  }

  /** The Project's linked files, each with the vault file it resolves to, if it still exists. */
  linkedFiles(project: Project): Array<{ link: string; file: TFile | null }> {
    return (project.linkedFiles ?? []).map((link) => ({
      link,
      file: this.app.metadataCache.getFirstLinkpathDest(linkpath(link), project.file.path),
    }));
  }

  /** Links a vault file to a Project without moving it; linking it twice does nothing. */
  async linkProjectFile(projectId: string, file: TFile): Promise<void> {
    const project = this.requireProject(projectId);
    if (this.linkedFiles(project).some((linked) => linked.file?.path === file.path)) return;
    const link = `[[${this.app.metadataCache.fileToLinktext(file, project.file.path, true)}]]`;
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      const current = Array.isArray(frontmatter.linked_files) ? frontmatter.linked_files : [];
      frontmatter.linked_files = [...current, link];
    }));
  }

  /** Adds a web link to a Project; the same URL twice is kept once. */
  async addProjectLink(projectId: string, url: string, title = ""): Promise<void> {
    const project = this.requireProject(projectId);
    const entry = formatExternalLink(url, title);
    const target = parseExternalLink(entry)!.url;
    if ((project.externalLinks ?? []).some((existing) => parseExternalLink(existing)?.url === target)) return;
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      const current = Array.isArray(frontmatter.external_links) ? frontmatter.external_links : [];
      frontmatter.external_links = [...current, entry];
    }));
  }

  /** Removes one web link from a Project, identified by the entry as written. */
  async removeProjectLink(projectId: string, entry: string): Promise<void> {
    const project = this.requireProject(projectId);
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      const remaining = (Array.isArray(frontmatter.external_links) ? frontmatter.external_links : [])
        .filter((existing: unknown) => typeof existing !== "string" || existing.trim() !== entry);
      frontmatter.external_links = remaining.length ? remaining : null;
    }));
  }

  /** Removes one link from a Project. The file itself is not touched. */
  async unlinkProjectFile(projectId: string, link: string): Promise<void> {
    const project = this.requireProject(projectId);
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      const remaining = (Array.isArray(frontmatter.linked_files) ? frontmatter.linked_files : [])
        .filter((entry: unknown) => linkedFileEntry(entry) !== link);
      frontmatter.linked_files = remaining.length ? remaining : null;
    }));
  }

  /**
   * Counts support material for every Project in one vault pass, keyed by Project ID.
   * Board cards need all of these at once, and {@link supportFiles} rescans the vault per Project.
   */
  /**
   * The support files of a set of Projects, each file under the Project that owns it most
   * deeply: a sub-project's nested folder is listed under it, not again under its ancestors.
   */
  supportFilesByProject(projects: readonly Project[]): Map<string, TFile[]> {
    const folders = projects
      .filter((project) => project.supportPath)
      .map((project) => ({ id: project.id, path: normalizeVaultPath(project.supportPath!) }));
    const byPath = new Map(this.app.vault.getFiles().map((file) => [file.path, file]));
    const owned = projectSupportFiles(folders, byPath.keys());
    return new Map(projects.map((project) => [project.id, (owned.get(project.id) ?? []).map((path) => byPath.get(path)!)]));
  }

  supportFileCounts(): Map<string, number> {
    const folders = this.index.getSnapshot().projects
      .filter((project) => project.supportPath)
      .map((project) => ({ id: project.id, path: normalizeVaultPath(project.supportPath!) }));
    if (!folders.length) return new Map();
    return projectSupportFileCounts(folders, this.app.vault.getFiles().map((file) => file.path));
  }

  /** Repairs generated support folders so their physical nesting matches the Project hierarchy. */
  async reconcileProjectSupportPaths(): Promise<{ corrected: number; failed: number }> {
    const snapshot = this.index.getSnapshot();
    const validProjects = snapshot.projects.filter((project) => !projectHierarchyIssue(project, snapshot.projectsById));
    const originalPaths = new Map(validProjects.flatMap((project) => {
      const path = normalizeVaultPath(project.supportPath ?? "");
      return path ? [[project.id, path] as const] : [];
    }));
    const actualPaths = new Map(originalPaths);
    const generatedProjects = new Set(validProjects
      .filter((project) => {
        const path = originalPaths.get(project.id);
        return !path || this.isGeneratedSupportFolder(path, project.title, project.id);
      })
      .map((project) => project.id));
    const supportRoot = await this.ensureFolder(PROJECT_SUPPORT_ROOT);
    const failedProjects = new Set<string>();

    for (const project of [...validProjects].sort((left, right) =>
      projectDepth(left, snapshot.projectsById) - projectDepth(right, snapshot.projectsById)
    )) {
      if (!generatedProjects.has(project.id)) continue;
      const desiredRoot = project.parentProjectId ? actualPaths.get(project.parentProjectId) : supportRoot;
      if (!desiredRoot) {
        failedProjects.add(project.id);
        continue;
      }
      const currentPath = actualPaths.get(project.id);
      const desiredPath = this.uniqueFolderPath(desiredRoot, project.title, project.id, currentPath);
      try {
        if (!currentPath) {
          actualPaths.set(project.id, await this.ensureFolder(desiredPath));
          continue;
        }
        if (currentPath === desiredPath) {
          await this.ensureFolder(currentPath);
          continue;
        }

        const currentFolder = this.app.vault.getAbstractFileByPath(currentPath);
        const movedPath = currentFolder instanceof TFolder
          ? await this.moveSupportFolder(currentPath, desiredPath)
          : await this.ensureFolder(desiredPath);
        for (const [candidateId, candidatePath] of actualPaths) {
          if (candidateId !== project.id && pathIsWithin(candidatePath, currentPath)) {
            actualPaths.set(candidateId, normalizePath(`${movedPath}/${candidatePath.slice(currentPath.length + 1)}`));
          }
        }
        actualPaths.set(project.id, movedPath);
      } catch {
        failedProjects.add(project.id);
      }
    }

    let corrected = 0;
    for (const project of validProjects) {
      const oldPath = originalPaths.get(project.id);
      const newPath = actualPaths.get(project.id);
      if (!newPath || newPath === oldPath || failedProjects.has(project.id)) continue;
      try {
        await this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
          frontmatter.support_path = newPath;
        });
        if (oldPath) await this.updateSupportPathInBody(project.file, oldPath, newPath);
        corrected += 1;
      } catch {
        failedProjects.add(project.id);
      }
    }
    return { corrected, failed: failedProjects.size };
  }

  async createProjectSupportNote(projectId: string, title: string): Promise<TFile> {
    return this.createSupportNote(this.requireProject(projectId), title);
  }

  private async createSupportNote(project: Project, title: string): Promise<TFile> {
    const cleanTitle = title.trim().replace(/\.md$/i, "").trim();
    if (!cleanTitle) throw new Error("A note title is required.");
    const supportPath = await this.ensureProjectSupportPath(project);
    const path = this.uniqueMarkdownPath(supportPath, cleanTitle, createUlid());
    return this.app.vault.create(path, `# ${cleanTitle}\n\n`);
  }

  /** Creates a group: a folder in the support folder, remembered so it shows while it is still empty. */
  async createSupportGroup(projectId: string, name: string): Promise<string> {
    const project = this.requireProject(projectId);
    const folder = supportFolderRelativePath(name);
    const target = normalizePath(`${await this.ensureProjectSupportPath(project)}/${folder}`);
    this.requireFreePath(target, folder);
    await this.ensureFolder(target);
    await this.updateSupportLayout(projectId, (layout) => ({ ...layout, groups: [...layout.groups, folder] }));
    return folder;
  }

  /** Renames a group's folder, and carries its links and its place in the order along. */
  async renameSupportGroup(projectId: string, folder: string, name: string): Promise<void> {
    const project = this.requireProject(projectId);
    const renamed = supportFolderRelativePath(name);
    if (renamed === folder) return;
    const supportPath = await this.ensureProjectSupportPath(project);
    const from = normalizePath(`${supportPath}/${folder}`);
    const to = normalizePath(`${supportPath}/${renamed}`);
    if (to.startsWith(`${from}/`)) throw new Error("A group can't be moved into itself.");
    // A change of case alone is the same folder on a Mac.
    if (to.toLocaleLowerCase() !== from.toLocaleLowerCase()) this.requireFreePath(to, renamed);
    const parent = parentPath(to);
    if (parent) await this.ensureFolder(parent);
    // As files are moved, so that links to them follow.
    const entry = this.app.vault.getAbstractFileByPath(from);
    if (entry instanceof TFolder) {
      this.requireNoProjectFolder(from);
      const files = this.app.vault.getFiles().filter((file) => pathIsWithin(file.path, from));
      await this.keepingPins(files, () => this.app.fileManager.renameFile(entry, to));
    }
    await this.updateSupportLayout(projectId, (layout) => withGroupRenamed(layout, folder, renamed));
  }

  /** Removes an empty group: its folder goes to the trash and its links to no group. */
  async removeSupportGroup(projectId: string, folder: string): Promise<void> {
    const project = this.requireProject(projectId);
    const entry = this.app.vault.getAbstractFileByPath(normalizePath(`${project.supportPath ?? ""}/${folder}`));
    if (project.supportPath && entry instanceof TFolder) {
      if (this.app.vault.getFiles().some((file) => pathIsWithin(file.path, entry.path))) throw new Error("This group still has files in it.");
      this.requireNoProjectFolder(entry.path);
      await this.app.fileManager.trashFile(entry);
    }
    await this.updateSupportLayout(projectId, (layout) => {
      const { [folder]: _removed, ...linkGroups } = layout.linkGroups;
      return { ...layout, groups: layout.groups.filter((group) => group !== folder), linkGroups };
    });
  }

  /** The remembered groups that still are one: their folder exists, or links are shown in them. */
  supportGroups(project: Project): string[] {
    const { groups, linkGroups }: Omit<SupportLayout, "pinned"> = project.supportLayout ?? { groups: [], linkGroups: {} };
    return groups.filter((folder) =>
      linkGroups[folder]?.length
      || project.supportPath && this.app.vault.getAbstractFileByPath(normalizePath(`${project.supportPath}/${folder}`)) instanceof TFolder);
  }

  /** The support file a pin names, or `null` for a web link and for a file that is gone. */
  supportPinFile(project: Project, pin: string): TFile | null {
    return pin.startsWith("[[") ? this.app.metadataCache.getFirstLinkpathDest(linkpath(pin), project.file.path) : null;
  }

  /** A file as a wikilink in a Project note. */
  supportFileLink(project: Project, file: TFile): string {
    return `[[${this.app.metadataCache.fileToLinktext(file, project.file.path, true)}]]`;
  }

  /** Changes what is pinned and grouped, from what the note says at that moment. */
  async updateSupportLayout(projectId: string, change: (layout: SupportLayout) => SupportLayout): Promise<void> {
    const project = this.requireProject(projectId);
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      const next = change(supportLayout(frontmatter));
      const write = (key: string, value: unknown, filled: boolean) => {
        if (filled) frontmatter[key] = value;
        else delete frontmatter[key];
      };
      write("support_pinned", next.pinned, next.pinned.length > 0);
      write("support_groups", next.groups, next.groups.length > 0);
      write("support_link_groups", next.linkGroups, Object.keys(next.linkGroups).length > 0);
    }));
  }

  /** Moves a support file into a group of a Project (`""`: the support folder itself); returns whether it moved. */
  async moveSupportFile(file: TFile, projectId: string, folder: string): Promise<boolean> {
    this.requireSupportFile(file);
    const supportPath = await this.ensureProjectSupportPath(this.requireProject(projectId));
    const directory = folder ? normalizePath(`${supportPath}/${supportFolderRelativePath(folder)}`) : supportPath;
    if (parentPath(file.path) === directory) return false;
    await this.ensureFolder(directory);
    const target = this.freeFilePath(directory, file.basename, file.extension);
    await this.keepingPins([file], () => this.app.fileManager.renameFile(file, target));
    return true;
  }

  /** Renames a support file in place; a note's heading follows when it was its title. */
  async renameSupportFile(file: TFile, name: string): Promise<void> {
    this.requireSupportFile(file);
    const ending = `.${file.extension}`;
    const typed = name.trim();
    const clean = (typed.toLocaleLowerCase().endsWith(ending.toLocaleLowerCase()) ? typed.slice(0, -ending.length) : typed).trim();
    if (!clean) throw new Error("A name is required.");
    const title = safeName(clean);
    if (title === file.basename) return;
    const old = file.basename;
    const directory = parentPath(file.path);
    const target = title.toLocaleLowerCase() === old.toLocaleLowerCase()
      ? normalizePath(`${directory}/${title}${ending}`)
      : this.freeFilePath(directory, title, file.extension);
    await this.keepingPins([file], () => this.app.fileManager.renameFile(file, target));
    if (file.extension === "md") await this.updateGeneratedHeading(file, old, clean);
  }

  /** Gives a web link another title, in its place and wherever it is pinned or grouped. */
  async renameProjectLink(projectId: string, entry: string, title: string): Promise<void> {
    const project = this.requireProject(projectId);
    const link = parseExternalLink(entry);
    if (!link) throw new Error("This link no longer exists.");
    const renamed = formatExternalLink(link.url, title);
    const swap = (entries: string[]) => entries.map((other) => other === entry ? renamed : other);
    await this.enqueue(project.file.path, () => this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      if (Array.isArray(frontmatter.external_links)) {
        frontmatter.external_links = frontmatter.external_links.map((other: unknown) => typeof other === "string" && other.trim() === entry ? renamed : other);
      }
    }));
    await this.updateSupportLayout(projectId, (layout) => ({
      ...layout,
      pinned: swap(layout.pinned),
      linkGroups: Object.fromEntries(Object.entries(layout.linkGroups).map(([group, entries]) => [group, swap(entries)])),
    }));
  }

  /** Whether a file in a support folder is plain material, rather than an Action or Project kept there. */
  isPlainSupportFile(file: TFile): boolean {
    return !this.hasGtdFrontmatter(file);
  }

  /** Moves a support file to Obsidian's trash. A pin on it stays unseen, so Undo brings it back pinned. */
  async trashSupportFile(file: TFile): Promise<void> {
    this.requireSupportFile(file);
    await this.app.fileManager.trashFile(file);
  }

  private requireSupportFile(file: TFile): void {
    if (this.hasGtdFrontmatter(file)) throw new Error("Actions and Projects can't be changed as Support Material.");
    const owned = this.index.getSnapshot().projects.some((project) =>
      project.supportPath && pathIsWithin(file.path, normalizeVaultPath(project.supportPath)));
    if (!owned) throw new Error("This file is not Support Material.");
  }

  private requireNoProjectFolder(folder: string): void {
    const inside = this.index.getSnapshot().projects.find((project) =>
      project.supportPath && pathIsWithin(normalizeVaultPath(project.supportPath), folder));
    if (inside) throw new Error(`The support folder of “${inside.title}” is in this group.`);
  }

  private requireFreePath(target: string, label: string): void {
    const existing = this.app.vault.getAllLoadedFiles().some((entry) => entry.path.toLocaleLowerCase() === target.toLocaleLowerCase());
    if (existing) throw new Error(`“${label}” already exists in Project Support Material.`);
  }

  /** A free path for a file, counted up from its name. Case doesn't tell names apart, as on a Mac. */
  private freeFilePath(directory: string, name: string, extension: string): string {
    const taken = new Set(this.app.vault.getAllLoadedFiles().map((entry) => entry.path.toLocaleLowerCase()));
    for (let counter = 1; ; counter += 1) {
      const path = normalizePath(`${directory}/${name}${counter > 1 ? ` ${counter}` : ""}${extension ? `.${extension}` : ""}`);
      if (!taken.has(path.toLocaleLowerCase())) return path;
    }
  }

  /**
   * Runs a rename and points the pins at the files' new places. Obsidian does it for links in notes, but only
   * with "Automatically update internal links" on.
   */
  private async keepingPins(files: readonly TFile[], rename: () => Promise<void>): Promise<void> {
    const moving = new Set(files.map((file) => file.path));
    const pins = this.index.getSnapshot().projects.flatMap((project) =>
      (project.supportLayout?.pinned ?? []).flatMap((pin) => {
        const file = this.supportPinFile(project, pin);
        return file && moving.has(file.path) ? [{ project, pin, file }] : [];
      }));
    await rename();
    for (const project of new Set(pins.map((pin) => pin.project))) {
      const renamed = new Map(pins.filter((pin) => pin.project === project).map(({ pin, file }) => [pin, this.supportFileLink(project, file)]));
      await this.updateSupportLayout(project.id, (layout) => ({ ...layout, pinned: layout.pinned.map((pin) => renamed.get(pin) ?? pin) }));
    }
  }

  async readProjectSupportNote(projectId: string, path: string): Promise<string> {
    const file = this.requireProjectSupportNote(projectId, path);
    return noteBody(await this.app.vault.cachedRead(file));
  }

  async updateProjectSupportNote(projectId: string, path: string, body: string): Promise<void> {
    const file = this.requireProjectSupportNote(projectId, path);
    await this.enqueue(file.path, () => this.app.vault.process(file, (content) => replaceNoteBody(content, body)));
  }

  /** The Project's support folder, created (and recorded in its note) if it has none yet. */
  async projectSupportFolder(projectId: string): Promise<string> {
    return this.ensureProjectSupportPath(this.requireProject(projectId));
  }

  /** A Project's support folder, created on demand inside its parent Project's own support folder. */
  private async ensureProjectSupportPath(project: Project, seen: ReadonlySet<string> = new Set()): Promise<string> {
    if (project.supportPath) return this.ensureFolder(project.supportPath);
    if (seen.has(project.id)) throw new Error("The Project hierarchy contains a cycle.");
    const supportRoot = await this.projectSupportRoot(project, new Set([...seen, project.id]));
    const supportPath = await this.ensureFolder(this.uniqueFolderPath(supportRoot, project.title, project.id));
    await this.app.fileManager.processFrontMatter(project.file, (frontmatter) => {
      frontmatter.support_path = supportPath;
    });
    return supportPath;
  }

  /** Where a Project's own support folder belongs: inside its parent's, or the shared root. */
  private async projectSupportRoot(project: { parentProjectId?: string }, seen: ReadonlySet<string> = new Set()): Promise<string> {
    const parent = project.parentProjectId ? this.index.getSnapshot().projectsById.get(project.parentProjectId) : undefined;
    return parent ? this.ensureProjectSupportPath(parent, seen) : this.ensureFolder(PROJECT_SUPPORT_ROOT);
  }

  /** Moves a generated support folder, keeping the support paths of nested sub-projects correct. */
  private async moveSupportFolder(from: string, to: string): Promise<string> {
    if (!from || to === from) return from;
    const folder = this.app.vault.getAbstractFileByPath(from);
    if (!(folder instanceof TFolder)) return from;
    const nested = this.index.getSnapshot().projects.filter((candidate) =>
      candidate.supportPath && candidate.supportPath !== from && pathIsWithin(candidate.supportPath, from)
    );
    await this.app.vault.rename(folder, to);
    for (const candidate of nested) {
      const moved = normalizePath(`${to}/${candidate.supportPath!.slice(from.length + 1)}`);
      await this.app.fileManager.processFrontMatter(candidate.file, (frontmatter) => {
        frontmatter.support_path = moved;
      });
    }
    return to;
  }

  /** True when the folder is one this plugin generated for the Project, rather than a hand-picked one. */
  private isGeneratedSupportFolder(supportPath: string, title: string, id: string): boolean {
    if (!generatedFolderNames(title, id).includes(baseName(supportPath))) return false;
    const root = parentPath(supportPath);
    if (root === PROJECT_SUPPORT_ROOT || root === "Projects") return true;
    return this.index.getSnapshot().projects.some((candidate) => candidate.id !== id && candidate.supportPath === root);
  }

  private async clearEntityFrontmatter(file: TFile): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, clearGtdFrontmatter);
  }

  private hasGtdFrontmatter(file: TFile): boolean {
    if (file.extension !== "md") return false;
    const type = this.app.metadataCache.getFileCache(file)?.frontmatter?.type;
    return type === "gtd-inbox-item" || type === "gtd-action" || type === "gtd-project";
  }

  private requireAction(id: string): Action {
    const action = this.index.getSnapshot().actionsById.get(id);
    if (!action) throw new Error(`Action '${id}' is missing or has a duplicate ID.`);
    return action;
  }

  private requireInboxItem(id: string): InboxItem {
    const item = this.index.getSnapshot().inboxItemsById.get(id);
    if (!item) throw new Error(`Inbox Item '${id}' is missing or has a duplicate ID.`);
    return item;
  }

  private resolveInboxItem(itemOrId: InboxItem | string): InboxItem {
    if (typeof itemOrId === "string") return this.requireInboxItem(itemOrId);
    const current = this.app.vault.getAbstractFileByPath(itemOrId.file.path);
    if (!(current instanceof TFile)) throw new Error(`Inbox Item '${itemOrId.id}' no longer exists.`);
    return { ...itemOrId, file: current };
  }

  private requireProject(id: string): Project {
    const project = this.index.getSnapshot().projectsById.get(id);
    if (!project) throw new Error(`Project '${id}' is missing or has a duplicate ID.`);
    return project;
  }

  private requireProjectSupportNote(projectId: string, path: string): TFile {
    const project = this.requireProject(projectId);
    const supportPath = normalizeVaultPath(project.supportPath ?? "");
    const normalizedPath = normalizeVaultPath(path);
    if (!supportPath || !pathIsWithin(normalizedPath, supportPath)) {
      throw new Error("This note is not inside the Project Support Material folder.");
    }
    const file = this.app.vault.getAbstractFileByPath(normalizedPath);
    if (!(file instanceof TFile) || file.extension !== "md") throw new Error("The support note no longer exists.");
    const type = this.app.metadataCache.getFileCache(file)?.frontmatter?.type;
    if (type === "gtd-action" || type === "gtd-project" || type === "gtd-inbox-item") {
      throw new Error("GTD entity files cannot be edited as support notes.");
    }
    return file;
  }

  private enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    this.queues.set(key, result);
    const cleanup = () => {
      if (this.queues.get(key) === result) this.queues.delete(key);
    };
    void result.then(cleanup, cleanup);
    return result;
  }

  private async ensureFolder(path: string): Promise<string> {
    if (!path) return "";
    const normalized = normalizePath(path);
    const indexed = this.app.vault.getAbstractFileByPath(normalized);
    if (indexed instanceof TFolder) return indexed.path;
    if (indexed) throw new Error(`A file already exists where a folder is required: ${normalized}`);
    const caseInsensitiveMatch = this.app.vault.getAllLoadedFiles().find((entry): entry is TFolder =>
      entry instanceof TFolder && entry.path.toLocaleLowerCase() === normalized.toLocaleLowerCase()
    );
    if (caseInsensitiveMatch) return caseInsensitiveMatch.path;
    const adapterEntry = await this.app.vault.adapter.stat(normalized);
    if (adapterEntry?.type === "folder") return normalized;
    if (adapterEntry) throw new Error(`A file already exists where a folder is required: ${normalized}`);
    const parent = parentPath(normalized);
    let target = normalized;
    if (parent) {
      const canonicalParent = await this.ensureFolder(parent);
      target = normalizePath(`${canonicalParent}/${normalized.slice(parent.length + 1)}`);
    }
    try {
      const created = await this.app.vault.createFolder(target);
      return created.path;
    } catch (error) {
      const created = this.app.vault.getAbstractFileByPath(target);
      const createdOnAdapter = created ? null : await this.app.vault.adapter.stat(target);
      if (created instanceof TFolder) return created.path;
      if (createdOnAdapter?.type === "folder") return target;
      throw error;
    }
  }

  private uniqueMarkdownPath(directory: string, title: string, id: string, currentPath?: string): string {
    const clean = safeName(plainTitle(title));
    const first = normalizePath(`${directory}/${clean}.md`);
    if (first === currentPath || !this.app.vault.getAbstractFileByPath(first)) return first;
    const suffixed = normalizePath(`${directory}/${clean} - ${id.slice(-4)}.md`);
    if (suffixed === currentPath || !this.app.vault.getAbstractFileByPath(suffixed)) return suffixed;
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(normalizePath(`${directory}/${clean} - ${id.slice(-4)}-${counter}.md`))) counter += 1;
    return normalizePath(`${directory}/${clean} - ${id.slice(-4)}-${counter}.md`);
  }

  private uniqueInboxDestination(directory: string, item: InboxItem): string {
    const fileName = item.raw ? item.file.name : `${safeName(item.title)}.md`;
    const extensionIndex = fileName.lastIndexOf(".");
    const hasExtension = extensionIndex > 0;
    const extension = hasExtension ? fileName.slice(extensionIndex) : "";
    const stem = safeName(hasExtension ? fileName.slice(0, extensionIndex) : fileName);
    const first = normalizePath(`${directory}/${stem}${extension}`);
    if (first === item.file.path || !this.app.vault.getAbstractFileByPath(first)) return first;
    const suffix = item.id.slice(-4);
    const second = normalizePath(`${directory}/${stem} - ${suffix}${extension}`);
    if (second === item.file.path || !this.app.vault.getAbstractFileByPath(second)) return second;
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(normalizePath(`${directory}/${stem} - ${suffix}-${counter}${extension}`))) counter += 1;
    return normalizePath(`${directory}/${stem} - ${suffix}-${counter}${extension}`);
  }

  private uniqueFolderPath(root: string, title: string, id: string, currentPath?: string): string {
    const [preferred, fallback] = generatedFolderNames(title, id);
    const first = normalizePath(`${root}/${preferred}`);
    if (first === currentPath || !this.app.vault.getAbstractFileByPath(first)) return first;
    return normalizePath(`${root}/${fallback}`);
  }

  private async renameMarkdownFile(file: TFile, title: string, id: string): Promise<void> {
    const directory = parentPath(file.path);
    const target = this.uniqueMarkdownPath(directory, title, id, file.path);
    if (target !== file.path) await this.app.fileManager.renameFile(file, target);
  }

  private async updateGeneratedHeading(file: TFile, oldTitle: string, newTitle: string): Promise<void> {
    await this.app.vault.process(file, (content) => retitledHeading(content, oldTitle, newTitle));
  }

  private async updateSupportPathInBody(file: TFile, oldPath: string, newPath: string): Promise<void> {
    await this.app.vault.process(file, (content) => content.replace(`\`${oldPath}/\``, `\`${newPath}/\``));
  }

}

/** Replaces the generated `# Old title` heading line, leaving any other content alone. */
function retitledHeading(content: string, oldTitle: string, newTitle: string): string {
  const oldHeading = `# ${oldTitle}`;
  const index = content.indexOf(oldHeading);
  if (index < 0) return content;
  const lineStart = content.lastIndexOf("\n", index - 1) + 1;
  const lineEnd = content.indexOf("\n", index);
  if (lineStart !== index || content.slice(index, lineEnd < 0 ? undefined : lineEnd) !== oldHeading) return content;
  return `${content.slice(0, index)}# ${newTitle}${content.slice(index + oldHeading.length)}`;
}

function withDoneWhenSection(content: string): string {
  return /^## Done when\s*$/m.test(content) ? content : `${content.trimEnd()}\n\n## Done when\n\n`;
}

function markdown(frontmatter: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(frontmatter).trimEnd()}\n---\n\n${body}`;
}

function projectNotesFromAction(content: string, title: string): string {
  return noteBody(content, title).replace(/^(#{1,6})(?=[ \t])/gm, (_match, hashes: string) =>
    "#".repeat(Math.min(6, Math.max(3, hashes.length + 1)))
  );
}

/** The frontmatter only an Action has, taken off when it goes back to the Inbox. */
const ACTION_ONLY_KEYS = [
  "status", "project_id", "project", "context", "mode", "focus", "energy", "estimate_minutes", "due", "waiting_since", "follow_up", "delegated_to",
  "scheduled_start", "duration_minutes", "completed", "priority", "captured",
] as const;

function wikiLink(project: Project): string {
  const path = project.file.path.replace(/\.md$/i, "");
  return `[[${path}|${project.title}]]`;
}

/** The target of a `[[path|alias]]` or `[[path#heading]]` wikilink, or the text itself. */
function linkpath(link: string): string {
  return link.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0]!.split("#")[0]!.trim();
}

function linearFrontmatter(linear: LinearIssueLink): Record<string, string> {
  return { linear_issue_id: linear.id, linear_issue: linear.link };
}

function linearLinkOf(item: InboxItem): LinearIssueLink | undefined {
  return item.linearIssueId ? { id: item.linearIssueId, link: item.linearIssue ?? "" } : undefined;
}

function clearGtdFrontmatter(frontmatter: Record<string, unknown>): void {
  for (const key of [
    "type",
    "id",
    "linear_issue_id",
    "linear_issue",
    "created_at",
    "status",
    "project_id",
    "project",
    "context",
    "mode",
    "focus",
    "energy",
    "estimate_minutes",
    "due",
    // No longer written, but still removed from files that carry it from earlier versions.
    "defer_until",
    "work",
    "follow_up",
    "scheduled_start",
    "duration_minutes",
    "completed",
    "area",
    "reviewed",
    "focus_since",
    "activate_at",
    "support_path",
    "parent_project_id",
    "parent_project",
  ]) delete frontmatter[key];
}

function localDateTime(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function requiredProcessingValue(value: string | undefined, message: string): string {
  const clean = value?.trim() ?? "";
  if (!clean) throw new Error(message);
  return clean;
}

function validateActionSchedule(status: Action["status"], scheduledStart?: string, durationMinutes?: number): void {
  if (scheduledStart) normalizeScheduledStart(scheduledStart);
  if (durationMinutes !== undefined && (!Number.isInteger(durationMinutes) || durationMinutes <= 0)) {
    throw new Error("Duration must be a positive whole number of minutes.");
  }
  if (status !== "scheduled") return;
  if (!scheduledStart) throw new Error("Calendar Actions require a date.");
  // An all-day Action has no time of day, so it has no length to ask for either.
  if (!isAllDaySchedule(scheduledStart) && durationMinutes === undefined) {
    throw new Error("Calendar Actions with a time of day require a duration.");
  }
}

function scheduledDuration(input: ActionInput): number | null {
  if (input.scheduledStart && isAllDaySchedule(input.scheduledStart)) return null;
  return input.durationMinutes ?? null;
}

function processingActionInput(title: string, context: string, input: InboxProcessingInput, project?: Project): ActionInput {
  return {
    title,
    status: input.status ?? "next",
    context,
    ...(input.waitingSince ? { waitingSince: input.waitingSince } : {}),
    ...(input.followUp ? { followUp: input.followUp } : {}),
    ...(input.mode?.trim() ? { mode: input.mode.trim() } : {}),
    ...(input.energy ? { energy: input.energy } : {}),
    ...(input.estimate ? { estimate: input.estimate } : {}),
    ...(input.scheduledStart ? { scheduledStart: input.scheduledStart } : {}),
    ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
    ...(project ? { projectId: project.id } : {}),
  };
}

function pathIsWithin(path: string, folderPath: string): boolean {
  return path === folderPath || path.startsWith(`${folderPath}/`);
}

function supportFolderRelativePath(value: string): string {
  const parts = value.replace(/\\/g, "/").split("/").map((part) => part.trim());
  if (!parts.length || parts.some((part) => !part || part === "." || part === ".." || safeName(part) !== part)) {
    throw new Error("Enter a valid folder name or relative folder path.");
  }
  return parts.join("/");
}

function projectDepth(project: Project, projectsById: ReadonlyMap<string, Project>): number {
  let depth = 0;
  let current = project;
  const seen = new Set([project.id]);
  while (current.parentProjectId) {
    const parent = projectsById.get(current.parentProjectId);
    if (!parent || seen.has(parent.id)) return Number.MAX_SAFE_INTEGER;
    seen.add(parent.id);
    current = parent;
    depth += 1;
  }
  return depth;
}

/** What `createProjectRecord` made, to discard if the rest of a plan fails: the note, then its support folder. */
function createdProject(project: Project): Array<{ path: string; undone?: GtdChange }> {
  return [
    { path: project.file.path, undone: { entity: "project", id: project.id, change: "deleted", from: project.status } },
    { path: project.supportPath! },
  ];
}
