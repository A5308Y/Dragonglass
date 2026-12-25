import { Notice, Platform, TFile, normalizePath } from "obsidian";
import { showUndoNotice, trashWithUndo } from "../ui/undo";
import { openInMail } from "../ui/open-mail";
import { findPullRequest, linksPullRequest, pullRequestLabel, reviewActionTitle } from "../domain/pull-request";
import { findNewsletter, linksNewsletter, readActionTitle } from "../domain/newsletter";
import { cutAtWord, plainTitle } from "../domain/text";
import { parseExternalLink } from "../domain/external-links";
import { projectsWithIssues } from "../domain/attention";
import { askProcessingPartner, processingPartnerAvailable, type PartnerKeys } from "../inbox/processing-partner";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { Action, InboxItem } from "../domain/types";
import type { GtdServices } from "../ui/services";
import { localDate, parseDateOnly } from "../utils/date";
import { assertNever } from "./elm-host";
import { elmSnapshot, parseInboxCommand, type ElmInboxCommand, type ElmInboxEvent, type ElmScheduleInput, type ElmSnapshotDto, type InboxOperation } from "./protocol";
import { noticeUnlessSeen } from "../ui/notices";
import { readPhotoText, readsPhotos } from "../ui/photo-text";

/** How much of a folded Item's text stands under its title when several are processed. */
const PREVIEW_LENGTH = 300;

export class ElmInboxHost extends ElmSurface<ElmInboxEvent> {
  constructor(node: HTMLElement, private readonly services: GtdServices, initialProcessing: boolean) {
    super("Inbox");
    const app = Elm.Inbox.init({
      node,
      flags: {
        snapshot: this.snapshot(),
        initialProcessing,
        projectIssues: this.projectIssues(),
        mac: Platform.isMacOS || Platform.isIosApp,
        partner: this.partnerAvailable(),
        transcribe: services.transcriber.available(Platform.isDesktopApp),
        readText: readsPhotos(),
        touch: Platform.isMobile,
      },
    });
    this.connect({
      fromHost: app.ports.inboxFromHost,
      toHost: app.ports.inboxToHost,
      commands: {
        parse: parseInboxCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The Inbox operation failed.",
        // The partner, transcribing and reading a photo report their own trouble in the processor.
        notifyErrors: (command) => command.type !== "suggest-processing" && command.type !== "transcribe-inbox-item" && command.type !== "read-photo-text",
      },
    });
    this.listen(services.repository.index.subscribe(() => {
      this.send({ type: "snapshot", snapshot: this.snapshot() });
      this.send({ type: "project-issues", count: this.projectIssues() });
    }, "Inbox"));
  }

  focusList(): void {
    this.send({ type: "focus-list" });
  }

  refresh(startProcessing = false, itemId?: string): void {
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    this.send({ type: "project-issues", count: this.projectIssues() });
    // The settings may have changed the partner's provider, model or key.
    this.send({ type: "partner-available", available: this.partnerAvailable() });
    this.send({ type: "transcribe-available", available: this.services.transcriber.available(Platform.isDesktopApp) });
    if (startProcessing) this.send({ type: "start-processing", ...(itemId ? { itemId } : {}) });
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(
      this.services.repository.index.getSnapshot(),
      this.services.getSettings(),
      localDate(),
      (file) => this.services.app.vault.getResourcePath(file),
    );
  }

  private partnerKeys(): PartnerKeys {
    const name = this.services.getSettings().processingPartner.openaiKeySecret;
    return {
      local: () => this.services.agent.localModelKey(),
      openai: () => (name ? this.services.app.secretStorage.getSecret(name) ?? "" : ""),
    };
  }

  private partnerAvailable(): boolean {
    const settings = this.services.getSettings();
    return processingPartnerAvailable(settings.processingPartner, settings.agent, Platform.isDesktopApp, this.partnerKeys());
  }

  private async execute(command: ElmInboxCommand): Promise<unknown> {
    switch (command.type) {
      case "quick-capture":
        this.services.quickCapture();
        return;
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error(`File '${command.path}' no longer exists.`);
        await this.services.openFile(file);
        return;
      }
      case "read-inbox-body": {
        // The pull request or newsletter issue it links, if any, names the processor's + Review or + Read button.
        const item = this.item(command.itemId);
        const text = await this.services.repository.readInboxBody(item);
        const { from, text: words } = await this.services.repository.readInboxPreview(item);
        const pr = findPullRequest(text);
        return { text, preview: cutAtWord([from, words].filter(Boolean).join(" · "), PREVIEW_LENGTH), pullRequest: pr ? pullRequestLabel(pr) : null, newsletter: findNewsletter(text)?.source ?? null,
          linearIssue: item.linearIssueId ? parseExternalLink(item.linearIssue ?? "")?.title ?? "from Linear" : null,
          photoText: this.services.repository.photoTexts.get(item.file) };
      }
      case "show-project-issues":
        this.services.showProjectIssues();
        return;
      case "review-pull-request":
        return this.reviewPullRequest(this.item(command.itemId));
      case "read-newsletter":
        return this.readNewsletter(this.item(command.itemId));
      case "create-linear-project":
        return this.createLinearProject(this.item(command.itemId));
      case "read-desired-outcome": {
        const project = this.services.repository.index.getSnapshot().projectsById.get(command.projectId);
        if (!project) throw new Error("This Project no longer exists.");
        return this.services.repository.readDesiredOutcome(project);
      }
      case "transcribe-inbox-item":
        // Only shown in the processor, never written: closing the view forgets it.
        return this.services.transcriber.transcribe(this.item(command.itemId).file);
      case "read-photo-text":
        return readPhotoText(this.services, this.item(command.itemId));
      case "keep-photo-text":
        this.services.repository.photoTexts.set(this.item(command.itemId).file, command.text);
        return;
      case "suggest-processing": {
        const settings = this.services.getSettings();
        return askProcessingPartner(settings.processingPartner, settings.agent, this.partnerKeys(), command.request,
          (prompt, schema) => this.services.agent.askCodex(prompt, schema));
      }
      case "trash-inbox-item": {
        const item = this.item(command.itemId);
        await trashWithUndo(this.services.app, item.file, `Deleted “${item.title}”.`,
          () => this.services.repository.trashInboxItem(item));
        return;
      }
      case "trash-inbox-items":
        return this.trashInboxItems(command.itemIds);
      case "open-mail": {
        openInMail(this.item(command.itemId));
        return;
      }
      case "process-inbox": {
        const item = this.item(command.itemId);
        const input = { ...command.input, ...scheduleChanges(command.input.schedule) };
        if (command.operation === "someday" || command.operation === "backlog") {
          await this.services.repository.processInboxAsParkedProject(item, input, command.operation);
        } else if (command.operation === "file") await this.services.repository.processInboxAsReference(item, input);
        else await this.services.repository.processInboxAsNextAction(item, input);
        noticeUnlessSeen(command.operation === "someday"
          ? "Filed as a Someday/Maybe Project."
          : command.operation === "backlog"
            ? "Filed as a Backlog Project."
            : command.operation === "file"
            ? command.input.projectId || command.input.projectTitle ? "Filed with Project." : "Filed as General Reference."
            : command.input.status === "done" ? "Filed as done." : `${actionLabel(command.input.status)} created.`);
        return;
      }
      case "combine-inbox-items": {
        const input = { ...command.input, ...scheduleChanges(command.input.schedule) };
        await this.services.repository.combineInboxItems(command.itemIds, input, command.operation);
        noticeUnlessSeen(`${command.itemIds.length} Items became ${combinedInto(command.operation, input.status)}.`);
        return;
      }
      case "process-inbox-items": {
        const kept = command.decisions.filter((decision) => decision.role !== "delete");
        if (kept.length) {
          await this.services.repository.processInboxItems(kept, command.project);
          noticeUnlessSeen(`Processed ${kept.length} Inbox ${kept.length === 1 ? "Item" : "Items"}.`);
        }
        // Last, so nothing is deleted when the rest couldn't be written; with Undo, as everywhere.
        const deleted = command.decisions.filter((decision) => decision.role === "delete").map((decision) => decision.itemId);
        if (deleted.length) await this.trashInboxItems(deleted);
        return;
      }
    }
    return assertNever(command);
  }

  /**
   * Turns an Item that links a GitHub pull request into a Next Action to review it, then
   * deletes the Item with Undo, as Delete & Next does. GitHub sends an email for every
   * request, comment and push, so when an open Action already links the pull request no
   * second one is made: the email only goes.
   */
  private async reviewPullRequest(item: InboxItem): Promise<void> {
    const pr = findPullRequest(await this.services.repository.readInboxBody(item));
    if (!pr) throw new Error("This Inbox Item doesn't link a GitHub pull request.");
    const context = this.services.getSettings().mail.reviewContext.trim() || "Laptop";
    await this.actionFromLink(item, reviewActionTitle(pr, item.title), context, (title) => linksPullRequest(title, pr));
  }

  /**
   * The same for a newsletter: a Next Action to read the issue online, then the email goes.
   * It is reading, like a feed Item kept to read, so it takes the feeds' reading context.
   */
  private async readNewsletter(item: InboxItem): Promise<void> {
    const link = findNewsletter(await this.services.repository.readInboxBody(item));
    if (!link) throw new Error("This Inbox Item doesn't link a newsletter issue.");
    const context = this.services.getSettings().feeds.readingContext.trim() || "Read/Review";
    await this.actionFromLink(item, readActionTitle(link, item.title), context, (title) => linksNewsletter(title, link));
  }

  /** The same for a Linear issue, which is a Project: its text becomes the Project's notes, and the Item goes. */
  private async createLinearProject(item: InboxItem): Promise<void> {
    const repository = this.services.repository;
    const { project, created } = await repository.createProjectFromLinearItem(item, "active");
    await trashWithUndo(this.services.app, item.file, created
      ? `Made the Project “${project.title}” and deleted the Item. Its first step is still to be chosen.`
      : `“${project.title}” is this issue already; deleted the Item.`, () => repository.trashInboxItem(item));
  }

  /**
   * Makes a Next Action titled `title` in `context`, without a Project, unless an open Action already
   * `links` the same thing, and deletes the Item with Undo.
   */
  private async actionFromLink(item: InboxItem, title: string, context: string, links: (title: string) => boolean): Promise<void> {
    const repository = this.services.repository;
    const existing = repository.index.getSnapshot().actions
      .find((action) => action.status !== "done" && action.status !== "cancelled" && links(action.title));
    let message: string;
    if (existing) {
      message = `“${plainTitle(existing.title)}” is already on your list; deleted “${item.title}”.`;
    } else {
      await repository.createAction({ title, status: "next", context });
      message = `Added the Next Action “${plainTitle(title)}” (📍 ${context}) and deleted “${item.title}”.`;
    }
    // Undo brings the Item back; an Action just made stays.
    await trashWithUndo(this.services.app, item.file, message, () => repository.trashInboxItem(item));
  }

  /** Projects with an issue: Inbox zero waits for them, since a stuck Project is a loose end too. */
  private projectIssues(): number {
    return projectsWithIssues(this.services.repository.index.getSnapshot());
  }

  /**
   * Deletes several Items at once, with one notice and one Undo that puts all of them
   * back byte for byte, as `trashWithUndo` does for one. Items already gone are skipped;
   * if one fails, the ones trashed before it can still be undone.
   */
  private async trashInboxItems(itemIds: readonly string[]): Promise<void> {
    const { app } = this.services;
    const byId = new Map(this.services.repository.index.getSnapshot().inboxItems.map((item) => [item.id, item]));
    const items = [...new Set(itemIds)].flatMap((id) => byId.get(id) ?? []);
    if (!items.length) throw new Error("These Inbox Items no longer exist.");
    const trashed: Array<{ path: string; title: string; data: ArrayBuffer }> = [];
    let failure: unknown;
    for (const item of items) {
      try {
        const data = await app.vault.readBinary(item.file);
        const path = item.file.path;
        await this.services.repository.trashInboxItem(item);
        trashed.push({ path, title: item.title, data });
      } catch (error: unknown) {
        failure = error;
        break;
      }
    }
    if (trashed.length) {
      const [first] = trashed;
      const message = trashed.length === 1 && first ? `Deleted “${first.title}”.` : `Deleted ${trashed.length} Inbox Items.`;
      showUndoNotice(message, async () => {
        const clashes: string[] = [];
        for (const { path, data } of trashed) {
          if (app.vault.getAbstractFileByPath(path)) {
            clashes.push(path);
            continue;
          }
          const folder = path.includes("/") ? normalizePath(path.slice(0, path.lastIndexOf("/"))) : "";
          if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
          await app.vault.createBinary(path, data);
        }
        if (clashes.length) throw new Error(`“${clashes[0]}” exists again${clashes.length > 1 ? `, and ${clashes.length - 1} more` : ""}.`);
      });
    }
    if (failure) throw failure;
  }

  private item(id: string): InboxItem {
    const item = this.services.repository.index.getSnapshot().inboxItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error("This Inbox Item no longer exists.");
    return item;
  }
}

function combinedInto(operation: InboxOperation, status: Action["status"] | undefined): string {
  if (operation === "someday") return "one Someday/Maybe Project";
  if (operation === "backlog") return "one Backlog Project";
  if (operation === "file") return "reference";
  return `one ${actionLabel(status)}`;
}

function actionLabel(status: Action["status"] | undefined): string {
  if (status === "waiting") return "Waiting Action";
  if (status === "scheduled") return "Calendar Action";
  if (status === "done") return "finished Action";
  return "Next Action";
}

/** Turns an Elm editor's local schedule into the vault's absolute timestamp. */
function scheduleChanges(schedule?: ElmScheduleInput): Pick<Action, "scheduledStart" | "durationMinutes"> | {} {
  if (!schedule) return {};
  if (schedule.kind === "all-day") {
    if (!parseDateOnly(schedule.date)) throw new Error("Choose a valid date.");
    return { scheduledStart: schedule.date };
  }
  const start = new Date(schedule.localStart);
  if (Number.isNaN(start.getTime()) || dateTimeLocalValue(start) !== schedule.localStart.slice(0, 16)) {
    throw new Error("Choose a valid date and time.");
  }
  return { scheduledStart: start.toISOString(), durationMinutes: schedule.durationMinutes };
}

function dateTimeLocalValue(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
