import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { CalendarReader } from "../calendar/calendar-reader";
import type { ChecklistService } from "../checklists/checklist-service";
import type { Attention } from "../domain/attention";
import { clock, minutesUntil, type Commitment, upcomingToday } from "../domain/commitments";
import {
  anotherWeekChanges, askedToday, decisionMinutes, decisions, doTodayChanges, forToday, parsePutOff, putOffUntilTomorrow,
  type Decision, type DecisionChoice,
} from "../domain/decisions";
import { contextCounts } from "../domain/next-move";
import { projectReviewQueue } from "../domain/project-review";
import { isAllDaySchedule } from "../domain/schedule";
import { plainTitle } from "../domain/text";
import type { Action, GtdSnapshot, InboxItem } from "../domain/types";
import { VIEW_GUIDE, type ViewLinkName } from "../domain/view-links";
import { reviewWeekStart } from "../domain/weekly-review";
import type { FeedService } from "../feeds/feed-service";
import type { NextMoveSource } from "../next-move/next-move-source";
import type { SittingService } from "../sitting/sitting-service";
import { rememberNote } from "../ui/note-restore";
import type { GtdServices } from "../ui/services";
import { showUndoNotice } from "../ui/undo";
import { displayDate, localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import { parseTodayCommand, type ElmTodayCommand, type ElmTodayDto, type ElmTodayEvent } from "./protocol";

/** Which decisions this device put off, by key, until which day. */
export const PUT_OFF_KEY = "dragonglass-decisions-put-off";

/** How much of a captured note stands under its title. */
const NOTE_LENGTH = 280;

/** How long changes settle before the suggestion is gathered again. */
const SUGGEST_DELAY_MS = 400;
/** How often it is gathered again as time passes. */
const SUGGEST_EVERY_MS = 5 * 60_000;

/** What Today reads and opens beyond the shared services. */
export interface TodayHooks {
  suggestions: Pick<NextMoveSource, "first"> & { checkIns: Pick<NextMoveSource["checkIns"], "subscribe"> };
  sitting: Pick<SittingService, "subscribe">;
  calendar: Pick<CalendarReader, "subscribe" | "refresh" | "getEvents" | "problem">;
  checklists: Pick<ChecklistService, "subscribe">;
  feeds: Pick<FeedService, "subscribe">;
  /** The dots, for the list of views. */
  attention: () => Attention;
  openView: (view: ViewLinkName) => void;
  /** "What to do next?", on the suggestion shown here. */
  openSuggestion: () => void;
  openContext: (context: string) => void;
  processInboxItem: (itemId: string) => void;
}

interface Made {
  title: string;
  result: string;
  key: string;
  undo: () => Promise<void>;
}

/** Hosts Today, and Decide within it: where things stand, and what waits for a decision, one at a time. */
export class ElmTodayHost extends ElmSurface<ElmTodayEvent> {
  /** The decisions made here today, the latest last: what Undo takes back, and the list at the end. */
  private made: Made[] = [];
  private day = localDate();
  /** Decided a moment ago, while the index still shows them as they were. */
  private readonly settling = new Set<string>();
  /** The texts of the Items asked about, by path and time of change. */
  private readonly notes = new Map<string, string>();
  private suggestion: ElmTodayDto["suggestion"];
  private suggestTimer: number | null = null;

  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly hooks: TodayHooks) {
    super("Today");
    const app = Elm.Today.init({ node, flags: this.today() });
    this.connect({
      fromHost: app.ports.todayFromHost,
      toHost: app.ports.todayToHost,
      commands: { parse: parseTodayCommand, execute: (command) => this.execute(command), failureMessage: "That didn't work." },
    });
    this.listen(services.repository.index.subscribe(() => this.indexChanged(), "Today"));
    for (const source of [hooks.calendar, hooks.checklists, hooks.feeds, hooks.sitting, hooks.suggestions.checkIns]) {
      this.listen(source.subscribe(() => {
        this.refresh();
        this.suggestSoon();
      }));
    }
    // "In 25 min" moves on, and a new day asks again what was put off.
    const timer = window.setInterval(() => this.refresh(), 60_000);
    this.listen(() => window.clearInterval(timer));
    const suggestAgain = window.setInterval(() => void this.suggest(), SUGGEST_EVERY_MS);
    this.listen(() => window.clearInterval(suggestAgain));
    this.listen(() => {
      if (this.suggestTimer !== null) window.clearTimeout(this.suggestTimer);
    });
    void this.suggest();
    void hooks.calendar.refresh();
  }

  refresh(): void {
    if (!this.closed) this.send({ type: "today", today: this.today() });
  }

  private suggestSoon(): void {
    if (this.suggestTimer !== null) window.clearTimeout(this.suggestTimer);
    this.suggestTimer = window.setTimeout(() => {
      this.suggestTimer = null;
      void this.suggest();
    }, SUGGEST_DELAY_MS);
  }

  /** The one suggestion "What to do next?" would open on now. */
  private suggest(): Promise<void> {
    return this.latest(async () => {
      const first = await this.hooks.suggestions.first();
      if (!first) return null;
      const { candidate, minutes, started } = first;
      const project = candidate.project?.split(" > ")[0] ?? "";
      return {
        title: plainTitle(candidate.title),
        detail: [`${minutes} min`, project, candidate.context ?? "", candidate.facts[0] ?? ""].filter(Boolean).join(", "),
        started,
      };
    }, (suggestion) => {
      this.suggestion = suggestion;
      this.refresh();
    }).catch((error: unknown) => console.error(error));
  }

  private indexChanged(): void {
    // Once the index has read a decision, the same question may be asked again later on.
    const asked = new Set(decisions(this.snapshot(), localDate()).map((decision) => decision.key));
    for (const key of this.settling) if (!asked.has(key)) this.settling.delete(key);
    this.refresh();
    this.suggestSoon();
  }

  private snapshot(): GtdSnapshot {
    return this.services.repository.index.getSnapshot();
  }

  private putOff(): Record<string, string> {
    return parsePutOff(this.services.app.loadLocalStorage(PUT_OFF_KEY));
  }

  private today(): ElmTodayDto {
    const now = new Date();
    const today = localDate(now);
    if (today !== this.day) {
      this.day = today;
      this.made = [];
    }
    const snapshot = this.snapshot();
    const { open, putOff } = askedToday(
      decisions(snapshot, today).filter((decision) => !this.settling.has(decision.key)), this.putOff(), today);
    const settings = this.services.getSettings();
    const since = reviewWeekStart(today, settings.weeklyReviewDay);
    // Every tree is due before a day that never comes, so this counts them all.
    const total = projectReviewQueue(snapshot, "9999-12-31").length;
    const dots = this.hooks.attention();
    return {
      decisions: open,
      minutes: decisionMinutes(open.length),
      putOff,
      note: this.note(open[0]),
      log: this.made.map(({ title, result }) => ({ title, result })),
      canUndo: this.made.length > 0,
      forToday: forToday(snapshot.actions, today).map((action) => ({
        id: action.id, title: plainTitle(action.title), detail: this.detail(action, today, snapshot),
      })),
      fixed: upcomingToday(snapshot.actions, this.hooks.calendar.getEvents(), now).map((entry) => ({
        time: clock(entry.start), title: entry.title, when: whenText(entry, now),
      })),
      ...(this.suggestion === undefined ? {} : { suggestion: this.suggestion }),
      calendarProblem: this.hooks.calendar.problem(),
      contexts: contextCounts(snapshot.actions, snapshot.projectsById, settings.feeds.readingContext.trim() || "Read/Review"),
      review: { done: total - projectReviewQueue(snapshot, since).length, total },
      guide: VIEW_GUIDE.map(({ question, views }) => ({
        question,
        views: views.map((entry) => ({ ...entry, dot: (dots as Partial<Record<ViewLinkName, boolean>>)[entry.view] === true })),
      })),
    };
  }

  private detail(action: Action, today: string, snapshot: GtdSnapshot): string {
    const project = action.projectId ? snapshot.projectsById.get(action.projectId) : undefined;
    return [
      project ? plainTitle(project.title) : "",
      action.context ?? "",
      action.due ? (action.due === today ? "Due today" : `Due ${displayDate(action.due)}`) : "",
      action.status === "scheduled" && action.scheduledStart && isAllDaySchedule(action.scheduledStart) ? "All day" : "",
    ].filter(Boolean).join(", ");
  }

  /** The text of the captured note asked about now; read once, then sent with the next state. */
  private note(decision: Decision | undefined): string {
    if (!decision) return "";
    if (decision.kind !== "inbox") return this.belongsTo(decision);
    const item = this.snapshot().inboxItemsById.get(decision.id);
    if (!item) return "";
    const key = `${item.file.path}\n${item.file.stat?.mtime ?? 0}`;
    const known = this.notes.get(key);
    if (known !== undefined) return known;
    this.notes.set(key, "");
    void this.services.repository.readInboxBody(item).then((body) => {
      const text = plainTitle(body.replace(/\s+/g, " ").trim());
      this.notes.set(key, text.length > NOTE_LENGTH ? `${text.slice(0, NOTE_LENGTH).trimEnd()}…` : text);
      this.refresh();
    }).catch((error: unknown) => console.error(error));
    return "";
  }

  /** The Project a decision's Action is in, or the one above a stuck sub-project. */
  private belongsTo(decision: Decision): string {
    const { actionsById, projectsById } = this.snapshot();
    const id = decision.kind === "stuck" ? projectsById.get(decision.id)?.parentProjectId : actionsById.get(decision.id)?.projectId;
    return id ? plainTitle(projectsById.get(id)?.title ?? "") : "";
  }

  private async execute(command: ElmTodayCommand): Promise<unknown> {
    const { repository } = this.services;
    switch (command.type) {
      case "decide":
        return this.decide(command.key, command.choice, command.words.trim(), command.context.trim());
      case "put-off-decision": {
        const decision = this.decision(command.key);
        const before = this.putOff();
        this.services.app.saveLocalStorage(PUT_OFF_KEY, putOffUntilTomorrow(before, decision.key, localDate()));
        this.record(decision, "Not now, asks again tomorrow", async () => {
          const { [decision.key]: _until, ...rest } = this.putOff();
          this.services.app.saveLocalStorage(PUT_OFF_KEY, rest);
        });
        return;
      }
      case "undo-decision":
        return this.undo();
      case "open-view":
        return this.hooks.openView(command.view);
      case "open-first-suggestion":
        return this.hooks.openSuggestion();
      case "open-context":
        return this.hooks.openContext(command.context);
      case "capture-inbox-item":
        await repository.createInboxItem(command.title);
        return;
      case "set-action-status": {
        const action = this.action(command.actionId);
        const note = await rememberNote(this.services.app, action.file);
        await repository.setActionStatus(action.id, command.status);
        await note.changed();
        showUndoNotice(`Done: “${plainTitle(action.title)}”.`, () => note.restore());
        return;
      }
      case "edit-action":
        this.services.editAction(command.actionId);
        return;
      default:
        return assertNever(command);
    }
  }

  private async decide(key: string, choice: DecisionChoice, words: string, context: string): Promise<void> {
    const decision = this.decision(key);
    const chosen = decision.options.find((option) => option.choice === choice);
    if (!chosen) throw new Error("That is no choice here.");
    if (choice === "open") {
      if (decision.kind === "inbox") this.hooks.processInboxItem(decision.id);
      else this.services.showProjectDetail(decision.id);
      return;
    }
    if (chosen.needsWords && !words) throw new Error("Say what the next step is.");
    if (chosen.needsWords && !context) throw new Error("Choose where you can do it.");
    this.settling.add(key);
    try {
      const { result, undo } = await this.carryOut(decision, choice, words, context);
      this.record(decision, result || chosen.hint, undo);
    } catch (error) {
      this.settling.delete(key);
      this.refresh();
      throw error;
    }
  }

  private async carryOut(
    decision: Decision, choice: DecisionChoice, words: string, context: string,
  ): Promise<{ result?: string; undo: () => Promise<void> }> {
    if (decision.kind === "inbox") return this.clarify(this.item(decision.id), choice, words, context);
    if (decision.kind === "stuck") return this.moveProject(decision.id, choice, words, context);
    const { repository } = this.services;
    const action = this.action(decision.id);
    const today = localDate();
    const note = await rememberNote(this.services.app, action.file);
    let created = "";
    switch (choice) {
      case "did-it":
      case "arrived":
        await repository.setActionStatus(action.id, "done");
        break;
      case "let-go":
        await repository.setActionStatus(action.id, "cancelled");
        break;
      case "today":
        await repository.updateAction(action.id, doTodayChanges(action, today));
        break;
      case "another-week":
        await repository.updateAction(action.id, anotherWeekChanges(action, today));
        break;
      case "ask-again":
        // The wait goes on, and the Action to ask is a Next Action beside it.
        created = await repository.createAction({
          title: words, status: "next", context, ...(action.projectId ? { projectId: action.projectId } : {}),
        });
        await repository.updateAction(action.id, anotherWeekChanges(action, today));
        break;
      default:
        throw new Error("That is no choice for an Action.");
    }
    await note.changed();
    return {
      ...(created ? { result: `Next Action: ${words}, ${context}` } : {}),
      undo: async () => {
        await note.restore();
        if (created) await repository.trashAction(created);
      },
    };
  }

  private async moveProject(id: string, choice: DecisionChoice, words: string, context: string) {
    const { repository } = this.services;
    if (choice === "next-step") {
      const created = await repository.createAction({ title: words, status: "next", context, projectId: id });
      return { result: `Next Action: ${words}, ${context}`, undo: () => repository.trashAction(created) };
    }
    const project = this.snapshot().projectsById.get(id);
    if (!project || choice !== "someday") throw new Error("This Project no longer exists.");
    const note = await rememberNote(this.services.app, project.file);
    await repository.setProjectStatus(id, "someday");
    await note.changed();
    return { result: "Someday/Maybe", undo: () => note.restore() };
  }

  private async clarify(item: InboxItem, choice: DecisionChoice, words: string, context: string) {
    const { app, repository } = this.services;
    const note = await rememberNote(app, item.file);
    if (choice === "delete") {
      await repository.trashInboxItem(item);
      return { result: "Deleted", undo: () => note.restore() };
    }
    if (choice === "someday") {
      const project = await repository.processInboxAsParkedProject(item, {}, "someday");
      return {
        result: "Someday/Maybe",
        undo: async () => {
          await note.restore();
          await repository.trashProject(project.id);
        },
      };
    }
    const did = choice === "did-it";
    const file = await repository.processInboxAsNextAction(item, did ? { nextAction: item.title, status: "done" } : { nextAction: words, context });
    await note.changed();
    return {
      result: did ? "Done" : `Next Action: ${words}, ${context}`,
      undo: async () => {
        await note.restore();
        // An Item that isn't Markdown got an Action note of its own.
        if (file !== item.file && app.vault.getAbstractFileByPath(file.path)) await app.fileManager.trashFile(file);
      },
    };
  }

  private record(decision: Decision, result: string, undo: () => Promise<void>): void {
    this.made.push({ key: decision.key, title: decision.title, result, undo });
    this.refresh();
  }

  private async undo(): Promise<void> {
    const last = this.made.at(-1);
    if (!last) return;
    // Taken off first, so a second tap doesn't undo the same one twice.
    this.made.pop();
    this.settling.delete(last.key);
    try {
      await last.undo();
    } finally {
      this.refresh();
    }
  }

  private decision(key: string): Decision {
    const found = decisions(this.snapshot(), localDate()).find((decision) => decision.key === key);
    if (!found || this.settling.has(key)) throw new Error("This is already decided.");
    return found;
  }

  private action(id: string): Action {
    const action = this.snapshot().actionsById.get(id);
    if (!action) throw new Error("This Action no longer exists.");
    return action;
  }

  private item(id: string): InboxItem {
    const item = this.snapshot().inboxItemsById.get(id);
    if (!item) throw new Error("This Inbox Item no longer exists.");
    return item;
  }
}

function whenText(entry: Commitment, now: Date): string {
  if (entry.start <= now) return `Until ${clock(entry.end)}`;
  const minutes = Math.max(1, minutesUntil(entry, now));
  if (minutes < 60) return `In ${minutes} min`;
  return minutes % 60 ? `In ${Math.floor(minutes / 60)} h ${minutes % 60} min` : `In ${minutes / 60} h`;
}
