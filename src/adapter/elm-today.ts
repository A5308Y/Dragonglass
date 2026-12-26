import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { CalendarReader } from "../calendar/calendar-reader";
import type { ChecklistService } from "../checklists/checklist-service";
import { isDoable } from "../domain/action-status";
import { CLEANUP_MINUTES, type CleanupAnswer } from "../domain/cleanup";
import type { Attention } from "../domain/attention";
import { checkedInAt } from "../domain/check-in";
import { clock, horizonSchedule, minutesUntil, type Commitment, upcomingToday } from "../domain/commitments";
import {
  anotherWeekChanges, askedToday, decisionMinutes, decisions, doTodayChanges, forToday, scheduledDay,
  type Decision, type DecisionChoice,
} from "../domain/decisions";
import { contextCounts, type Candidate } from "../domain/next-move";
import {
  broughtAlong, focusAbove, focusedProjects, lastWorkedText, stalledProjects, type StalledProject,
} from "../domain/project-focus";
import type { MissingDetail } from "../domain/missing-details";
import { reviewRoots } from "../domain/project-review";
import { overviewDue } from "../domain/overview";
import { projectBreadcrumb } from "../domain/project-hierarchy";
import { isAllDaySchedule } from "../domain/schedule";
import { endsAt, FOCUS_SESSION_TITLE, type ActiveSitting } from "../domain/sitting";
import { cutAtWord, plainTitle } from "../domain/text";
import type { NotePreview } from "../domain/mail-note";
import { actionImageUrl } from "../ui/image-input";
import { isVaultImage, photoFileName } from "../domain/pictures";
import { canReadText } from "../domain/photo-text";
import { choosePhotos, readPhoto } from "../ui/photos";
import { readPhotoText, readsPhotos } from "../ui/photo-text";
import { openInMail } from "../ui/open-mail";
import type { Action, GtdSnapshot, InboxItem } from "../domain/types";
import { VIEW_GUIDE, type ViewLinkName } from "../domain/view-links";
import { EASY_STEP, upkeepStep, type Upkeep } from "../domain/upkeep";
import { dueReviews } from "../domain/weekly-review";
import type { FeedService } from "../feeds/feed-service";
import type { NextMoveSource } from "../next-move/next-move-source";
import type { SittingService } from "../sitting/sitting-service";
import type { CleanupService } from "../state/cleanup-service";
import type { PhysicalInboxService } from "../state/physical-inbox-service";
import { askAgain, askTomorrow, DECISIONS_PUT_OFF_KEY, readPutOff, REVIEW_PUT_OFF_KEY } from "../state/put-off";
import { rememberNote } from "../ui/note-restore";
import type { GtdServices } from "../ui/services";
import { showUndoNotice } from "../ui/undo";
import { daysBetween, displayDate, localDate } from "../utils/date";
import { createUlid } from "../utils/ulid";
import { assertNever } from "./elm-host";
import { parseTodayCommand, type ElmTodayCommand, type ElmTodayDto, type ElmTodayEvent } from "./protocol";

/** How much of a captured note stands under its title. */
const NOTE_LENGTH = 280;
const NO_NOTE: NotePreview = { from: "", text: "" };

/** How long changes settle before the suggestion is gathered again. */
const SUGGEST_DELAY_MS = 400;
/** How often it is gathered again as time passes. */
const SUGGEST_EVERY_MS = 5 * 60_000;

/** What Today reads and opens beyond the shared services. */
export interface TodayHooks {
  suggestions: Pick<NextMoveSource, "forToday"> & { checkIns: Pick<NextMoveSource["checkIns"], "subscribe" | "getStore"> };
  sitting: Pick<SittingService, "subscribe" | "getStore" | "begin" | "pause" | "resume" | "recordAction" | "finish">;
  calendar: Pick<CalendarReader, "subscribe" | "refresh" | "getEvents" | "problem">;
  checklists: Pick<ChecklistService, "subscribe">;
  feeds: Pick<FeedService, "subscribe">;
  physicalInbox: Pick<PhysicalInboxService, "subscribe" | "state" | "answer">;
  cleanup: Pick<CleanupService, "subscribe" | "offer" | "clean" | "fine" | "notToday">;
  /** The dots, for the list of views. */
  attention: () => Attention;
  openView: (view: ViewLinkName) => void;
  /** All active Projects on one page, in the Project Review. */
  openOverview: () => void;
  /** "What to do next?", on a suggestion shown here. */
  openSuggestion: (id: string) => void;
  openContext: (context: string) => void;
  /** The check-in dialog. */
  checkIn: () => void;
  processInboxItem: (itemId: string) => void;
  /** The board's list of what lacks a detail. */
  openMissing: (detail: MissingDetail) => void;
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
  private readonly notes = new Map<string, NotePreview>();
  private suggestions: Omit<NonNullable<ElmTodayDto["suggestions"]>, "upkeep" | "cleanup"> | undefined;
  /** The Sitting being filed: its Action is done a moment before the Sitting is over. */
  private finishing = false;
  private savingPhotos = 0;
  private suggestTimer: number | null = null;

  constructor(node: HTMLElement, private readonly services: GtdServices, private readonly hooks: TodayHooks) {
    super("Today");
    const app = Elm.Today.init({ node, flags: this.today() });
    this.connect({
      fromHost: app.ports.todayFromHost,
      toHost: app.ports.todayToHost,
      commands: { parse: parseTodayCommand, execute: (command) => this.execute(command), failureMessage: "That didn't work.",
        // Reading a photo reports its own trouble beside it.
        notifyErrors: (command) => command.type !== "read-photo-text" },
    });
    this.listen(services.repository.index.subscribe(() => this.indexChanged(), "Today"));
    for (const source of [hooks.calendar, hooks.checklists, hooks.feeds, hooks.sitting, hooks.suggestions.checkIns]) {
      this.listen(source.subscribe(() => {
        this.refresh();
        this.suggestSoon();
      }));
    }
    this.listen(hooks.physicalInbox.subscribe(() => this.refresh()));
    this.listen(hooks.cleanup.subscribe(() => this.refresh()));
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

  /** What to sit down to now, and what else there is. */
  private suggest(): Promise<void> {
    return this.latest(async () => {
      const { sitting, other, easyFits, startedId, poorNight } = await this.hooks.suggestions.forToday();
      const shown = (candidate: Candidate, minutes: string) => ({
        id: candidate.id,
        actionId: candidate.act.kind === "open-action" ? candidate.act.actionId : "",
        title: plainTitle(candidate.title),
        focus: candidate.focus === true,
        imageUrl: candidate.act.kind === "open-action" ? this.imageUrl(this.snapshot().actionsById.get(candidate.act.actionId)) : "",
        detail: [
          candidate.id === startedId ? "Started" : "", minutes,
          candidate.focusProject ? `★ ${candidate.focusProject}` : candidate.project?.split(" > ")[0] ?? "",
          candidate.context ?? "",
          // The star says the focus already.
          candidate.facts.find((fact) => !fact.includes("ocus")) ?? "",
          minutes ? "" : lastWorkedText(candidate.along?.lastWorked, new Date()),
        ].filter(Boolean).join(", "),
      });
      return {
        // Its minutes stand on the button.
        sitting: sitting && { ...shown(sitting.candidate, ""), minutes: sitting.minutes },
        other: other && { ...shown(
          other.candidate,
          // A light Action without an estimate doesn't say how long it takes.
          other.kind === "easy" && other.candidate.minutes === undefined ? "" : `${other.minutes} min`,
        ), kind: other.kind },
        easyFits,
        poorNight,
      };
    }, (suggestions) => {
      this.suggestions = suggestions;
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

  private today(): ElmTodayDto {
    const now = new Date();
    const today = localDate(now);
    if (today !== this.day) {
      this.day = today;
      this.made = [];
    }
    const snapshot = this.snapshot();
    const { open, putOff } = this.asked(snapshot, today);
    const settings = this.services.getSettings();
    // The Project Review's own rule and its own "Not now", so both say the same.
    const reviews = dueReviews(snapshot, readPutOff(this.services.app, REVIEW_PUT_OFF_KEY), today);
    const total = reviewRoots(snapshot).length;
    const dots = this.hooks.attention();
    const suggestions = this.stillOpen(snapshot);
    const physicalInbox = this.hooks.physicalInbox.state(today);
    const suggested = new Set([suggestions?.sitting?.actionId, suggestions?.other?.actionId]);
    const focused = focusedProjects(snapshot, this.hooks.sitting.getStore().sessions);
    // A Project brings one step at a time: none here when one of its steps is suggested above.
    const along = broughtAlong(focused.filter(({ steps }) => !steps.some((action) => suggested.has(action.id))));
    const fixed = upcomingToday(snapshot.actions, this.hooks.calendar.getEvents(), now);
    const calendarProblem = this.hooks.calendar.problem();
    const checkedIn = checkedInAt(this.hooks.suggestions.checkIns.getStore(), today);
    return {
      horizon: this.services.themes && this.services.themes.current !== "plain" ? horizonSchedule(fixed, now, calendarProblem) : null,
      read: snapshot.revision > 0 && physicalInbox !== null,
      physicalInbox: physicalInbox ?? "ask",
      decisions: open,
      minutes: decisionMinutes(open.length),
      putOff: putOff + reviews.later.length,
      note: this.note(open[0]),
      mailItemId: this.mailItemId(open[0]),
      picture: this.picture(open[0]),
      savingPhotos: this.savingPhotos,
      log: this.made.map(({ title, result }) => ({ title, result })),
      canUndo: this.made.length > 0,
      // What is suggested stands above already.
      forToday: forToday(snapshot.actions, today, along).filter((action) => !suggested.has(action.id)).map((action) => ({
        id: action.id, title: plainTitle(action.title), focus: action.focus === true, detail: this.detail(action, today, snapshot),
        imageUrl: this.imageUrl(action),
      })),
      stalled: stalledProjects(focused).flatMap((entry) => stalledRow(entry, today)),
      fixed: fixed.map((entry) => ({
        time: clock(entry.start), title: entry.title, when: whenText(entry, now),
      })),
      ...(suggestions ? { suggestions } : {}),
      checkedIn: checkedIn ? clock(checkedIn) : "",
      sitting: this.running(snapshot, now),
      calendarProblem,
      contexts: contextCounts(snapshot.actions, snapshot.projectsById, settings.feeds.readingContext.trim() || "Read/Review"),
      review: { due: reviews.due.length, done: total - reviews.due.length - reviews.later.length, total },
      overview: { due: overviewDue(settings.lastOverview, today), daysAgo: settings.lastOverview ? daysBetween(settings.lastOverview, today) : -1 },
      guide: VIEW_GUIDE.map(({ question, views }) => ({
        question,
        views: views.map((entry) => ({ ...entry, dot: (dots as Partial<Record<ViewLinkName, boolean>>)[entry.view] === true })),
      })),
    };
  }

  /** The upkeep to offer when there is no easy Action. */
  private upkeep(): Upkeep | null {
    const snapshot = this.snapshot();
    const today = localDate();
    return upkeepStep({
      snapshot, today,
      decisions: this.asked(snapshot, today).open,
      dueReviews: dueReviews(snapshot, readPutOff(this.services.app, REVIEW_PUT_OFF_KEY), today).due,
      focusedProjects: focusedProjects(snapshot, this.hooks.sitting.getStore().sessions),
      readingContext: this.services.getSettings().feeds.readingContext,
    });
  }

  private asked(snapshot: GtdSnapshot, today: string): ReturnType<typeof askedToday> {
    return askedToday(
      decisions(snapshot, today).filter((decision) => !this.settling.has(decision.key)), readPutOff(this.services.app, DECISIONS_PUT_OFF_KEY), today);
  }

  /** The spot to clean, when it is time for one. */
  private cleanup(): NonNullable<ElmTodayDto["suggestions"]>["cleanup"] {
    const offer = this.hooks.cleanup.offer();
    return offer && {
      spot: offer.spot,
      detail: `${CLEANUP_MINUTES} min${offer.lastCleaned ? `, last done ${displayDate(offer.lastCleaned)}` : ""}`,
    };
  }

  /** The suggestions less an Action finished since they were gathered, with something to clean or upkeep in place of the easy one. */
  private stillOpen(snapshot: GtdSnapshot): ElmTodayDto["suggestions"] {
    if (!this.suggestions) return undefined;
    const open = <T extends { actionId: string }>(entry: T | null): T | null =>
      entry && (!entry.actionId || isDoable(snapshot.actionsById.get(entry.actionId)?.status)) ? entry : null;
    const { sitting, other, easyFits, poorNight } = this.suggestions;
    const nothingEasy = !other || other.kind === "other";
    // What has its time, was started, or a break comes before it.
    const cleanup = nothingEasy || other.kind === "easy" ? this.cleanup() : null;
    const upkeep = nothingEasy && !cleanup ? this.upkeep() : null;
    return { sitting: open(sitting), other: cleanup || upkeep ? null : open(other), upkeep, cleanup, easyFits, poorNight };
  }

  private running(snapshot: GtdSnapshot, now: Date): ElmTodayDto["sitting"] {
    const active = this.hooks.sitting.getStore().active;
    if (!active) return null;
    const action = sittingAction(active, snapshot);
    const end = endsAt(active, now);
    return {
      title: plainTitle(active.intention),
      project: active.projectId ? plainTitle(active.projectTitle) : "",
      onAction: action !== undefined && (this.finishing || isDoable(action.status)),
      plannedMinutes: active.plannedMinutes,
      focusedBefore: active.focusedBefore,
      resumedAtMs: active.resumedAt ? Date.parse(active.resumedAt) : null,
      nowMs: now.getTime(),
      until: end ? clock(end) : "",
    };
  }

  private async startSitting(action: Action, minutes: number): Promise<void> {
    if (!isDoable(action.status)) throw new Error("This Action is no longer open.");
    const { projectsById } = this.snapshot();
    const project = action.projectId ? projectsById.get(action.projectId) : undefined;
    await this.hooks.sitting.begin({
      id: createUlid(),
      // Without a Project it counts as one on the Actions in focus, as in the Sitting view.
      ...(project
        ? { projectId: project.id, projectTitle: project.title, projectPath: projectBreadcrumb(project, projectsById) }
        : { projectId: "", projectTitle: FOCUS_SESSION_TITLE, projectPath: "", inFocus: true as const }),
      intention: plainTitle(action.title),
      focusActionIds: [action.id],
      plannedMinutes: minutes,
    });
  }

  private async finishSitting(done: boolean): Promise<void> {
    if (this.finishing) return;
    const { sitting } = this.hooks;
    const active = sitting.getStore().active;
    if (!active) throw new Error("This Sitting is already over.");
    const action = sittingAction(active, this.snapshot());
    this.finishing = true;
    try {
      if (done) {
        if (!action) throw new Error("This Action no longer exists.");
        await this.finishAction(action);
        await sitting.recordAction(action.id);
      }
      // The notes written meanwhile are its reflection, as in the Sitting view.
      await sitting.finish({ outcome: done ? "achieved" : "partly", reflection: active.notes });
    } finally {
      this.finishing = false;
      this.refresh();
    }
  }

  private async finishAction(action: Action): Promise<void> {
    const note = await rememberNote(this.services.app, action.file);
    await this.services.repository.setActionStatus(action.id, "done");
    await note.changed();
    showUndoNotice(`Done: “${plainTitle(action.title)}”.`, () => note.restore());
  }

  private imageUrl(action: Action | undefined): string {
    return actionImageUrl(this.services.app, action?.projectId, this.snapshot().projectsById);
  }

  private detail(action: Action, today: string, snapshot: GtdSnapshot): string {
    const project = action.projectId ? snapshot.projectsById.get(action.projectId) : undefined;
    const inFocus = focusAbove(action.projectId, snapshot.projectsById);
    return [
      inFocus ? `★ ${plainTitle(inFocus.title)}` : project ? plainTitle(project.title) : "",
      action.context ?? "",
      action.due ? (action.due === today ? "Due today" : `Due ${displayDate(action.due)}`) : "",
      action.status === "scheduled" && action.scheduledStart && isAllDaySchedule(action.scheduledStart) ? "All day" : "",
    ].filter(Boolean).join(", ");
  }

  /** The text of the captured note asked about now; read once, then sent with the next state. */
  private note(decision: Decision | undefined): NotePreview {
    if (!decision) return NO_NOTE;
    if (decision.kind !== "inbox") return { from: "", text: this.belongsTo(decision) };
    const item = this.snapshot().inboxItemsById.get(decision.id);
    if (!item || isVaultImage(item.file)) return NO_NOTE;
    const key = `${item.file.path}\n${item.file.stat?.mtime ?? 0}`;
    const known = this.notes.get(key);
    if (known !== undefined) return known;
    this.notes.set(key, NO_NOTE);
    void this.services.repository.readInboxPreview(item).then(({ from, text }) => {
      this.notes.set(key, { from, text: cutAtWord(text, NOTE_LENGTH) });
      this.refresh();
    }).catch((error: unknown) => console.error(error));
    return NO_NOTE;
  }

  private picture(decision: Decision | undefined): ElmTodayDto["picture"] {
    const item = decision?.kind === "inbox" ? this.snapshot().inboxItemsById.get(decision.id) : undefined;
    return item && isVaultImage(item.file)
      ? {
        url: this.services.app.vault.getResourcePath(item.file), path: item.file.path, itemId: item.id,
        readable: readsPhotos() && canReadText(item.file.extension), text: this.services.repository.photoTexts.get(item.file),
      } : { url: "", path: "", itemId: "", readable: false, text: "" };
  }

  /** Saves what the user chooses, one after another so that a phone holds one photo at a time; answers how many. */
  private async addPhotos(): Promise<number> {
    const chosen = await choosePhotos();
    const now = new Date();
    this.savingPhotos += chosen.length;
    this.refresh();
    let failed = 0;
    for (const file of chosen) {
      try {
        const { extension, data } = await readPhoto(file);
        await this.services.repository.createInboxFile(photoFileName(localDate(now), clock(now), extension), data, { automatic: false });
      } catch (error) {
        console.error(error);
        failed += 1;
      }
      this.savingPhotos -= 1;
      this.refresh();
    }
    if (failed) {
      throw new Error(`${failed} of ${chosen.length} photos couldn't be added${failed < chosen.length ? "; the others are in your Inbox" : ""}.`);
    }
    return chosen.length;
  }

  private mailItemId(decision: Decision | undefined): string {
    const item = decision?.kind === "inbox" ? this.snapshot().inboxItemsById.get(decision.id) : undefined;
    return item?.messageId ? item.id : "";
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
      case "create-action":
        this.services.createAction(command.projectId);
        return;
      case "decide":
        return this.decide(command.key, command.choice, command.words.trim(), command.context.trim());
      case "put-off-decision": {
        const decision = this.decision(command.key);
        askTomorrow(this.services.app, DECISIONS_PUT_OFF_KEY, decision.key);
        this.record(decision, "Not now, asks again tomorrow", async () => askAgain(this.services.app, DECISIONS_PUT_OFF_KEY, decision.key));
        return;
      }
      case "undo-decision":
        return this.undo();
      case "answer-physical-inbox":
        // First, so that nothing is called empty while its last item is lost.
        if (command.words.trim()) await repository.createInboxItem(command.words.trim());
        return this.hooks.physicalInbox.answer(command.empty);
      case "add-photos":
        return this.addPhotos();
      case "read-photo-text":
        return readPhotoText(this.services, this.item(command.itemId));
      case "keep-photo-text":
        repository.photoTexts.set(this.item(command.itemId).file, command.text);
        return;
      case "open-file": {
        const file = this.services.app.vault.getFileByPath(command.path);
        if (!file) throw new Error("This file no longer exists.");
        return this.services.openFile(file);
      }
      case "open-view":
        return this.hooks.openView(command.view);
      case "open-overview":
        return this.hooks.openOverview();
      case "open-today-suggestion":
        return this.hooks.openSuggestion(command.id);
      case "new-check-in":
        return this.hooks.checkIn();
      case "open-upkeep":
        return this.openUpkeep();
      case "answer-cleanup":
        return this.answerCleanup(command.spot, command.answer);
      case "start-action-sitting":
        return this.startSitting(this.action(command.actionId), command.minutes);
      case "finish-action-sitting":
        return this.finishSitting(command.done);
      case "pause-sitting":
        return this.hooks.sitting.pause();
      case "resume-sitting":
        return this.hooks.sitting.resume();
      case "open-context":
        return this.hooks.openContext(command.context);
      case "capture-inbox-item":
        await repository.createInboxItem(command.title);
        return;
      case "set-action-status":
        if (command.status !== "done") throw new Error("Today only marks Actions done.");
        return this.finishAction(this.action(command.actionId));
      case "edit-action":
        this.services.editAction(command.actionId);
        return;
      case "open-mail":
        openInMail(this.snapshot().inboxItemsById.get(command.itemId));
        return;
      default:
        return assertNever(command);
    }
  }

  private async answerCleanup(spot: string, answer: CleanupAnswer): Promise<void> {
    const { cleanup } = this.hooks;
    // Answered on another device a moment ago.
    if (cleanup.offer()?.spot !== spot) return this.refresh();
    if (answer === "fine") return cleanup.fine(spot);
    if (answer === "not-today") return cleanup.notToday();
    const undo = await cleanup.clean(spot);
    showUndoNotice(`Done: “${spot}”.`, undo);
  }

  private openUpkeep(): void {
    const upkeep = this.upkeep();
    switch (upkeep?.step) {
      case "review":
        return this.hooks.openView("review");
      case "details":
        return this.hooks.openMissing(upkeep.missing);
      case "write":
        return this.services.createAction(upkeep.projectId, EASY_STEP);
      default:
        // Settled elsewhere a moment ago, or a decision, which stands on the page.
        this.refresh();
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
    const file = !did && isVaultImage(item.file)
      ? await repository.processInboxPictureAsNextAction(item, { nextAction: words, context })
      : await repository.processInboxAsNextAction(item, did ? { nextAction: item.title, status: "done" } : { nextAction: words, context });
    await note.changed();
    return {
      result: did ? "Done" : `Next Action: ${words}, ${context}`,
      undo: async () => {
        // An Item that isn't Markdown got an Action note of its own. It goes first: while it still shows a picture,
        // Obsidian would ask about its link before moving that back.
        if (file !== item.file && app.vault.getAbstractFileByPath(file.path)) await app.fileManager.trashFile(file);
        await note.restore();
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

/** Why a Project in focus has nothing under "For today"; none when that is on the calendar today, where it shows already. */
function stalledRow({ project, action }: StalledProject, today: string): ElmTodayDto["stalled"] {
  const name = `★ ${plainTitle(project.title)}`;
  const row = (title: string, detail: string) => [{ projectId: project.id, actionId: action?.id ?? "", title, detail }];
  if (!action) return row("What’s the next step?", name);
  if (action.status === "waiting") {
    return row(`Waiting: ${plainTitle(action.title)}`, action.waitingSince ? `${name}, since ${displayDate(action.waitingSince)}` : name);
  }
  const day = action.scheduledStart ? scheduledDay(action.scheduledStart) : "";
  return day <= today ? [] : row(plainTitle(action.title), `${name}, on ${displayDate(day)}`);
}

/** The one Action a Sitting is on, if it is on one. */
function sittingAction(active: ActiveSitting, snapshot: GtdSnapshot): Action | undefined {
  return active.focusActionIds.length === 1 && !active.checklist ? snapshot.actionsById.get(active.focusActionIds[0]!) : undefined;
}

function whenText(entry: Commitment, now: Date): string {
  if (entry.start <= now) return `Until ${clock(entry.end)}`;
  const minutes = Math.max(1, minutesUntil(entry, now));
  if (minutes < 60) return `In ${minutes} min`;
  return minutes % 60 ? `In ${Math.floor(minutes / 60)} h ${minutes % 60} min` : `In ${minutes / 60} h`;
}
