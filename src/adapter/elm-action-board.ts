import { delegateActionByEmail } from "../ui/delegate-action";
import { handOverAction, handOverLabel } from "../ui/handoff";
import { Notice, Platform, TFile } from "obsidian";
import { openWebLink } from "../ui/open-link";
import { showUndoNotice, trashWithUndo } from "../ui/undo";
import { confirmDialog } from "../ui/confirm";
import { limitReadingList } from "../ui/limit-reading-list";
import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import { actionSchedule } from "../domain/schedule";
import { actionKeepsFocus, actionRequiresContext } from "../domain/action-status";
import type { GtdServices } from "../ui/services";
import { ElmModal } from "./elm-modals";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { celebration, progress, type Progress } from "../domain/progress";
import { estimateLabel } from "../domain/estimate";
import type { ActionDetail } from "../domain/missing-details";
import type { Action, Energy } from "../domain/types";
import { projectInFocus } from "../domain/project-focus";
import type { SittingService } from "../sitting/sitting-service";
import { DoneChime } from "../ui/done-chime";
import { actionImageUrl, isVaultImage } from "../ui/image-input";
import { noticeUnlessSeen } from "../ui/notices";
import { themedMenu } from "../ui/menus";
import { isPathInDirectory } from "../utils/path";
import {
  elmSnapshot,
  type ElmActionBoardCommand,
  type ElmActionBoardEvent,
  type ElmActionBoardMenuEntry,
  parseActionBoardCommand,
  type ElmSnapshotDto,
} from "./protocol";

/** Whether this device's board shows only the Actions in focus; per device, like the open view. */
const FOCUS_ONLY_KEY = "dragonglass-focus-only";

/** Whether this device's board shows its Quick wins list instead of the columns. */
const QUICK_WINS_KEY = "dragonglass-quick-wins";

/** As `Gtd.Energy` names the levels. */
const ENERGY_NAMES: Record<Energy, string> = { low: "Low", medium: "Normal", high: "High" };

export class ElmActionBoardHost extends ElmSurface<ElmActionBoardEvent> {
  private readonly chime = new DoneChime();

  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly sitting: SittingService, pinnedActionId: string | null = null) {
    super("Action board");
    const focusOnly = services.app.loadLocalStorage(FOCUS_ONLY_KEY) === true;
    // A phone has no Quick wins switch (see the styles), so it never opens on the list.
    const quickWins = !Platform.isPhone && services.app.loadLocalStorage(QUICK_WINS_KEY) === true;
    const app = Elm.ActionBoard.init({ node, flags: { ...this.snapshot(), focusOnly, quickWins, pinnedActionId, progress: this.progress(), images: this.images() } });
    this.connect({
      fromHost: app.ports.fromHost,
      toHost: app.ports.toHost,
      commands: {
        parse: parseActionBoardCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The GTD operation failed.",
      },
    });
    this.listen(services.repository.index.subscribe(() => this.sendSnapshot(), "Action board"));
    this.listen(sitting.subscribe(() => this.sendProgress()));
    this.listen(() => this.chime.close());
  }

  refresh(): void {
    this.sendSnapshot();
  }

  /** Shows an Action above the columns, whatever the view filters or hides. */
  pin(actionId: string): void {
    this.send({ type: "pin-action", actionId });
  }

  /** For the keyboard: the first card has the focus, so the board's keys work at once. */
  focusList(): void {
    this.send({ type: "focus-list" });
  }

  /** Lists the Next Actions lacking a detail in place of the board, until closed there. */
  showMissing(detail: ActionDetail): void {
    this.send({ type: "show-missing", detail });
  }

  /** Shows only one context's Actions, until "Show all" there brings the view back. */
  showContext(context: string): void {
    this.send({ type: "show-context", context });
  }

  private snapshot(): ElmSnapshotDto {
    return elmSnapshot(this.services.repository.index.getSnapshot(), this.services.getSettings(), localDate());
  }

  /** The picture of each Project that has one, for the rows of its Actions. */
  private images(): Record<string, string> {
    const { projects, projectsById } = this.services.repository.index.getSnapshot();
    return Object.fromEntries(projects.flatMap(({ id }) => {
      const url = actionImageUrl(this.services.app, id, projectsById);
      return url ? [[id, url]] : [];
    }));
  }

  /** What got done day by day, from the Done Actions and the Sitting log. */
  private progress(): Progress {
    return progress(this.services.repository.index.getSnapshot().actions, this.sitting.getStore().sessions, localDate());
  }

  private sendSnapshot(): void {
    // Building a snapshot isn't free; a closed board doesn't need one.
    if (this.closed) return;
    this.send({ type: "snapshot", snapshot: this.snapshot() });
    this.send({ type: "images", images: this.images() });
    this.sendProgress();
  }

  private sendProgress(): void {
    if (!this.closed) this.send({ type: "progress", progress: this.progress() });
  }

  /** The inspiration folder's images, as addresses the view can show. */
  private inspirations(): string[] {
    const folder = this.services.getSettings().brainstorm.imagesDirectory;
    return this.services.app.vault.getFiles()
      .filter((file) => isVaultImage(file) && isPathInDirectory(file.path, folder))
      .map((file) => this.services.app.vault.getResourcePath(file));
  }

  /** A moment for an Action just ticked off: `before` is the Action as it was. */
  private celebrate(before: Action): void {
    const snapshot = this.services.repository.index.getSnapshot();
    const now = snapshot.actionsById.get(before.id);
    // The index may not have read the write yet: count the Action as done today.
    const done = { ...(now ?? before), status: "done" as const, completed: now?.completed ?? new Date().toISOString() };
    const result = celebration({
      action: before,
      actions: [...snapshot.actions.filter((action) => action.id !== before.id), done],
      projectTitle: (id) => snapshot.projectsById.get(id)?.title,
      today: localDate(),
      images: this.inspirations(),
      random: Math.random,
    });
    if (this.services.getSettings().doneSound) this.chime.play(result.big);
    this.send({ type: "celebrate", celebration: result });
  }

  /**
   * Takes every Action out of focus, after asking: it writes one file per Action. Finished
   * Actions leave focus when they are finished, but ones finished before that rule still carry
   * the mark unseen; they are cleared too, and named apart so the count matches the board.
   */
  private async clearFocus(): Promise<boolean> {
    const focused = this.services.repository.index.getSnapshot().actions.filter((action) => action.focus);
    if (!focused.length) return true;
    const open = focused.filter((action) => actionKeepsFocus(action.status)).length;
    const finished = focused.length - open;
    const actions = (count: number) => (count === 1 ? "1 Action" : `${count} Actions`);
    const projects = this.services.repository.index.getSnapshot().projects.some(projectInFocus);
    if (!await confirmDialog(this.services.app, {
      title: "Clear focus?",
      message: (open ? `${actions(open)} ${open === 1 ? "leaves" : "leave"} focus.` : "No open Action is in focus.")
        + (finished ? ` ${actions(finished)} already finished still ${finished === 1 ? "carries" : "carry"} the mark unseen and ${finished === 1 ? "loses" : "lose"} it too.` : "")
        + " The Actions themselves stay as they are."
        + (projects ? " Projects in focus stay in focus." : ""),
      confirmText: "Clear focus",
    })) return false;
    for (const action of focused) await this.services.repository.updateAction(action.id, { focus: false });
    noticeUnlessSeen(`Cleared focus from ${focused.length === 1 ? "1 Action" : `${focused.length} Actions`}.`);
    return true;
  }

  private async execute(command: ElmActionBoardCommand): Promise<unknown> {
    switch (command.type) {
      case "create-action":
        this.services.createAction(command.projectId);
        return;
      case "quick-capture":
        this.services.quickCapture();
        return;
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error(`File '${command.path}' no longer exists.`);
        await this.services.openFile(file);
        return;
      }
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-note-link":
        return this.services.app.workspace.openLinkText(command.link, command.sourcePath, false);
      case "open-inbox":
        this.services.openInbox();
        return;
      case "show-project":
        this.services.showProjectDetail(command.projectId);
        return;
      case "edit-action":
        this.services.editAction(command.actionId);
        return;
      case "set-action-status": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action is missing or has a duplicate ID.");
        // Next and Calendar Actions need a context, which a Waiting Action gave up: ask for it.
        if (actionRequiresContext(command.status) && !action.context?.trim()) {
          this.services.editAction(command.actionId, false, command.status);
          return;
        }
        if (command.status === "scheduled" && !actionSchedule(action.scheduledStart, action.durationMinutes)) {
          this.services.scheduleAction(command.actionId);
          return;
        }
        await this.services.repository.setActionStatus(command.actionId, command.status);
        // Done Actions may leave the board entirely, so finishing one can be taken back.
        if (command.status === "done" && action.status !== "done") {
          this.celebrate(action);
          // Done took it out of focus too; Undo puts that back with the status.
          showUndoNotice(`Done: “${action.title}”.`, () =>
            this.services.repository.updateAction(action.id, { status: action.status, ...(action.focus ? { focus: true } : {}) }));
        }
        // Cancelling (Skip, x, the menu) is one click too, so it can be taken back the same way.
        if (command.status === "cancelled" && action.status !== "cancelled") {
          showUndoNotice(`Cancelled: “${action.title}”.`, () =>
            this.services.repository.updateAction(action.id, { status: action.status, ...(action.focus ? { focus: true } : {}) }));
        }
        return;
      }
      case "set-action-priorities":
        await this.services.repository.setActionPriorities(command.actionIds);
        return;
      case "update-action":
        await this.services.repository.updateAction(command.actionId, {
          ...(command.projectId !== undefined ? { projectId: command.projectId } : {}),
          ...(command.context !== undefined ? { context: command.context } : {}),
          ...(command.mode !== undefined ? { mode: command.mode } : {}),
          ...(command.focus !== undefined ? { focus: command.focus } : {}),
        });
        return;
      case "fill-in-detail": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action is missing or has a duplicate ID.");
        const { energy, mode, estimate } = command;
        await this.services.repository.updateAction(action.id, {
          ...(energy !== undefined ? { energy } : {}),
          ...(mode !== undefined ? { mode } : {}),
          ...(estimate !== undefined ? { estimate } : {}),
        });
        // It leaves the list at once, so a mistap has to be taken back from here.
        const filled = energy !== undefined ? `${ENERGY_NAMES[energy]} energy` : estimate !== undefined ? estimateLabel(estimate) : mode;
        showUndoNotice(`${filled}: “${action.title}”.`, () => this.services.repository.updateAction(action.id, {
          ...(energy !== undefined ? { energy: action.energy ?? "" } : {}),
          ...(mode !== undefined ? { mode: action.mode ?? "" } : {}),
          ...(estimate !== undefined ? { estimate: action.estimate ?? null } : {}),
        }));
        return;
      }
      case "set-focus-only":
        this.services.app.saveLocalStorage(FOCUS_ONLY_KEY, command.on);
        return;
      case "set-quick-wins":
        this.services.app.saveLocalStorage(QUICK_WINS_KEY, command.on);
        return;
      case "clear-focus":
        return this.clearFocus();
      case "limit-reading-list":
        return limitReadingList(this.services);
      case "delegate-action":
        await delegateActionByEmail(this.services, command.actionId);
        return;
      case "delegate-action-to-agent":
        return handOverAction(this.services, command.actionId);
      case "move-action-to-inbox": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action is missing or has a duplicate ID.");
        const restore = await this.services.repository.moveActionToInbox(action.id);
        showUndoNotice(`Moved “${action.title}” back to the Inbox.`, restore);
        return;
      }
      case "trash-action": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(command.actionId);
        if (!action) throw new Error("This Action is missing or has a duplicate ID.");
        await trashWithUndo(this.services.app, action.file, `Deleted “${action.title}”.`,
          () => this.services.repository.trashAction(action.id));
        return;
      }
      // Views are shared through `GTD/views.json`; the open one is this device's own.
      case "set-active-saved-view":
        this.services.savedViews.setActive(command.savedViewId);
        return;
      case "upsert-saved-view":
        return this.services.savedViews.upsert(command.view, command.activate);
      case "delete-saved-view":
        return this.services.savedViews.delete(command.savedViewId);
      case "prompt":
        return new Promise<string>((resolve) => {
          new ElmModal(
            this.services,
            { kind: "prompt", title: command.title, placeholder: command.placeholder },
            { onPrompt: resolve },
          ).open();
        });
      case "show-menu":
        this.showMenu(command.x, command.y, command.entries);
        return;
    }
    return assertNever(command);
  }

  private showMenu(x: number, y: number, entries: ElmActionBoardMenuEntry[]): void {
    const menu = themedMenu(this.services.themes);
    for (const entry of entries) {
      if (entry.separator) {
        menu.addSeparator();
      } else if (entry.label && entry.command) {
        const label = entry.command.type === "delegate-action-to-agent" ? handOverLabel(this.services, entry.command.actionId) : entry.label;
        if (label) menu.addItem((item) => item.setTitle(label).onClick(() => {
          void this.execute(entry.command!).catch((error: unknown) => {
            new Notice(error instanceof Error ? error.message : "The GTD operation failed.");
          });
        }));
      }
    }
    menu.showAtPosition({ x, y });
  }
}
