import { Elm } from "../../.generated/elm-runtime.js";
import { TFile, type TAbstractFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import type { CalendarReader } from "../calendar/calendar-reader";
import type { ChatGptPlan } from "../ai/chatgpt-plan";
import { StoppedError } from "../ai/chatgpt-plan";
import type { CheckInService } from "../check-ins/check-in-service";
import type { ChecklistService } from "../checklists/checklist-service";
import type { FeedService } from "../feeds/feed-service";
import type { SittingService } from "../sitting/sitting-service";
import {
  ACTION_BUCKETS,
  cleanAnswers,
  defaultAnswers,
  QUICK_ENERGY,
  RECENT_CHECK_IN_MINUTES,
  recentCheckIn,
  startedCheckIn,
  type CheckIn,
  type CheckInAnswers,
  type CheckInPick,
  type DayHealth,
} from "../domain/check-in";
import { availableFor, clock, commitments, freeTime, type Commitments, type TimeChoice, type TimeSource } from "../domain/commitments";
import { alreadyToday, type TodayLine } from "../domain/already-today";
import { isBrainstormTopic } from "../domain/brainstorm-topics";
import {
  calmRank,
  candidates,
  keepOrder,
  capacityLevel,
  minutesWithoutBreak,
  contextsInUse,
  modesInUse,
  ruleRank,
  sameKey,
  sliceMinutes,
  type Candidate,
  type NextMoveInput,
  type SittingFacts,
} from "../domain/next-move";
import { actionLacks, fillInFor, type ActionDetail, type FillIn, type MissingDetail } from "../domain/missing-details";
import { recentForRanking, type Ranking } from "../domain/next-move-ranking";
import { unreadItems } from "../domain/feed";
import { focusedSeconds } from "../domain/sitting";
import { projectBreadcrumbs } from "../domain/project-hierarchy";
import { isListNote, readDayHealth, readListNotes } from "../next-move/day-context";
import { rankWithPlan } from "../next-move/ranker";
import { openWebLink } from "../ui/open-link";
import { showUndoNotice } from "../ui/undo";
import { projectImageUrl } from "../ui/image-input";
import type { Action } from "../domain/types";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import {
  parseNextMoveCommand,
  type ElmCheckInAnswers,
  type ElmNextMoveCommand,
  type ElmNextMoveDto,
  type ElmNextMoveEvent,
  type ElmSuggestionDto,
} from "./protocol";

/** Set-asides younger than this make a suggestion sink in the next check-in. */
const DISMISSED_HOURS = 3;
/** How long changes elsewhere settle before the suggestions are gathered again, so typing in a note doesn't regather on every key. */
const REGATHER_DELAY_MS = 400;

/** How often an open view looks at the clock and the calendar again. */
const CALENDAR_CHECK_MS = 5 * 60_000;
/** "Done" appears where "Start" was: a tap this soon after starting is the second half of a double tap. */
const DOUBLE_TAP_MS = 700;

/** The day "Fill in details" was last opened or set aside on this device; it is offered at most once a day. */
const FILL_IN_KEY = "dragonglass-fill-in";

/** What the host opens for a suggestion, beyond the shared services. */
export interface NextMoveHooks {
  processInbox: () => void;
  openFeeds: () => void;
  /** Opens the Action board with this Action above the columns, whatever its view leaves out. */
  openActionBoard: (actionId: string) => void;
  /** Opens the board that lists what lacks this detail. */
  openMissing: (detail: MissingDetail) => void;
}

/** One check-in's suggestions while the view shows them. */
interface Session {
  /** Empty while a quick look isn't recorded: nothing was taken or set aside yet. */
  checkInId: string;
  /** A quick look: energy and time only, the view's opening screen. */
  quick: boolean;
  /** When the suggestions were gathered, so a quick look left open for hours is gathered again. */
  gatheredAt: number;
  answers: CheckInAnswers;
  /** Whether the time in `answers` is carried over (the calendar may shorten it) or picked by the person. */
  time: TimeSource;
  health: DayHealth;
  /**
   * Every candidate in the rules' order. Something finished elsewhere leaves it and something new
   * goes in (`keepOrder`), but the rest keeps its place for the session.
   */
  ruled: Candidate[];
  /** "Too much": the few shown instead of the rules' column (`calmRank`), or `null`. */
  calm: Candidate[] | null;
  /** The model's column, shown beside the rules' one. */
  ranking: "asking" | "model" | "none";
  rankingNote: string;
  model: Ranking | null;
}

/**
 * Hosts "What to do next?": suggestions from fixed buckets (`next-move.ts`) in two columns: the
 * rules' order at once, and the ChatGPT plan's picks beside it when it answers
 * (`next-move-ranking.ts`). The rules' column never moves, so the answer arriving changes nothing under the reader.
 *
 * It opens on a quick look, so something worth doing is on screen before anything is asked: the
 * last check-in's answers (or the middle), with energy and time as the only choices. A quick look is
 * recorded as a check-in (`quick`) only once something is taken or set aside, and the model is asked
 * about it only on request, since the view may open by itself every time Obsidian starts. The full
 * check-in is one click away and asks the model by itself, as before.
 * The time there is ends at the next commitment (`commitments.ts`), from the Calendar Actions and the
 * Google Calendar events `CalendarReader` has; they arrive after the first draw when they weren't read yet.
 * An Action is done here: "Start" keeps it as the large card, and "Done" writes it, with Undo.
 * Check-ins are kept by `CheckInService`; the suggestions live only while the view is open.
 */
export class ElmNextMoveHost extends ElmSurface<ElmNextMoveEvent> {
  private session: Session | null = null;
  /** What was on screen before the full check-in, for its Back button. */
  private previous: Session | null = null;
  /** Bumped for every question to the model, so a late answer to an earlier one is ignored. */
  private generation = 0;
  private asking: AbortController | null = null;
  /** A quick look being recorded, so two quick clicks don't file it twice. */
  private recording: Promise<string> | null = null;
  /** A regather waiting for changes elsewhere to settle. */
  private regatherTimer: number | null = null;

  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly checkIns: CheckInService,
    private readonly plan: ChatGptPlan,
    private readonly sitting: SittingService,
    private readonly checklists: ChecklistService,
    private readonly feeds: FeedService,
    private readonly calendar: CalendarReader,
    private readonly hooks: NextMoveHooks,
  ) {
    super("What to do next?");
    this.listen(checkIns.subscribe(() => this.refresh()));
    this.listen(plan.subscribe(() => this.refresh()));
    // "Already today" and the suggestions follow what happens elsewhere: an Action done on the board,
    // a Sitting filed, a checklist run, a line ticked in a list note.
    this.listen(services.repository.index.subscribe(() => this.changedElsewhere(), "What to do next?"));
    this.listen(sitting.subscribe(() => this.changedElsewhere()));
    this.listen(checklists.subscribe(() => this.changedElsewhere()));
    this.listen(calendar.subscribe(() => this.changedElsewhere()));
    // Time passes too: a commitment starts, an Action no longer fits before the next one.
    const clockTimer = window.setInterval(() => {
      void this.calendar.refresh();
      void this.regather();
    }, CALENDAR_CHECK_MS);
    this.listen(() => window.clearInterval(clockTimer));
    const vault = services.app.vault;
    const listChanged = (file: TAbstractFile, oldPath?: string) => {
      const settings = services.getSettings().nextMove;
      if (isListNote(file.path, settings) || (oldPath !== undefined && isListNote(oldPath, settings))) this.changedElsewhere();
    };
    for (const ref of [vault.on("modify", listChanged), vault.on("create", listChanged), vault.on("delete", listChanged), vault.on("rename", listChanged)]) {
      this.listen(() => vault.offref(ref));
    }
    this.listen(() => this.asking?.abort());
    this.listen(() => {
      if (this.regatherTimer !== null) window.clearTimeout(this.regatherTimer);
    });
    void this.mount();
  }

  refresh(): void {
    this.send({ type: "next-move", nextMove: this.state() });
  }

  /** Something the suggestions come from changed: "Already today" at once, the suggestions once it settles. */
  private changedElsewhere(): void {
    this.refresh();
    if (this.regatherTimer !== null) window.clearTimeout(this.regatherTimer);
    this.regatherTimer = window.setTimeout(() => {
      this.regatherTimer = null;
      void this.regather();
    }, REGATHER_DELAY_MS);
  }

  /**
   * The session's suggestions gathered again with its answers: what was finished leaves, what is
   * new goes in, the rest stays where it was. The model's column keeps its picks; one that is gone
   * is simply not shown.
   */
  private async regather(): Promise<void> {
    const session = this.session;
    if (!session || this.closed) return;
    const fresh = ruleRank(candidates(await this.input(session)));
    if (this.session !== session || this.closed) return;
    session.ruled = keepOrder(session.ruled, fresh);
    if (session.calm) {
      const focusReset = this.checklistNote(this.services.getSettings().checklists.focusReset);
      const focusResetId = focusReset ? `checklists:${focusReset.path}` : "";
      const byKey = new Map(session.ruled.map((candidate) => [sameKey(candidate), candidate]));
      // "Too much" keeps its few, less what was finished; its Focus Reset isn't among the rules' own.
      session.calm = session.calm.flatMap((candidate) => {
        const now = byKey.get(sameKey(candidate));
        return now ? [now] : candidate.id === focusResetId ? [candidate] : [];
      });
    }
    this.refresh();
  }

  /**
   * Opened again: a quick look nobody acted on, or whose Action is finished, is asked anew once it is
   * older than a recent check-in. Any other keeps its order, less what no longer fits the time left.
   */
  freshen(): void {
    const session = this.session;
    if (!session) return;
    void this.calendar.refresh();
    const old = Date.now() - session.gatheredAt >= RECENT_CHECK_IN_MINUTES * 60_000;
    if (old && session.quick && (!session.checkInId || this.finishedItsAction(session))) {
      void this.startQuick().then(() => this.refresh());
    } else {
      void this.regather();
    }
  }

  /** Whether the last thing started from this session was an Action that is no longer open. */
  private finishedItsAction(session: Session): boolean {
    const chosen = this.checkIns.find(session.checkInId)?.chosen;
    return !!chosen && ACTION_BUCKETS.has(chosen.bucket) && !this.isOpen(chosen.ref);
  }

  private isOpen(actionId: string): boolean {
    const status = this.services.repository.index.getSnapshot().actionsById.get(actionId)?.status;
    return status === "next" || status === "scheduled";
  }

  private commitments(now: Date): Commitments {
    return commitments(this.services.repository.index.getSnapshot().actions, this.calendar.getEvents(), now);
  }

  /** The minutes there are in a session, and when the next commitment ends them, if one does. */
  private time(session: Pick<Session, "time" | "answers">, now = new Date()): { minutes: number; until: string } {
    const { next } = this.commitments(now);
    const { minutes, untilNext } = freeTime(session.time, session.answers.available, next, now);
    return { minutes, until: untilNext && next ? clock(next.start) : "" };
  }

  /** Answers as the view shows them, the time as "until the next commitment" where that is what it is. */
  private shownAnswers(answers: CheckInAnswers, time: TimeSource): ElmCheckInAnswers {
    return { ...cleanAnswers(answers), available: this.time({ answers, time }).until ? "next" : answers.available };
  }

  private async mount(): Promise<void> {
    await this.checkIns.load();
    if (this.closed) return;
    // Not waited for: the bridge takes a second or two, and the suggestions adjust when it answers.
    void this.calendar.refresh();
    // Drawn with its suggestions: gathering them reads only the index and a few notes.
    await this.startQuick();
    if (this.closed) return;
    const app = Elm.NextMove.init({ node: this.node, flags: this.state() });
    this.connect({
      fromHost: app.ports.nextMoveFromHost,
      toHost: app.ports.nextMoveToHost,
      commands: {
        parse: parseNextMoveCommand,
        execute: (command) => this.execute(command),
        failureMessage: "That didn't work.",
      },
    });
  }

  private state(): ElmNextMoveDto {
    const recent = recentCheckIn(this.checkIns.getStore(), new Date());
    const session = this.session;
    const checkIn = session ? this.checkIns.find(session.checkInId) : undefined;
    const now = new Date();
    const { current, next } = this.commitments(now);
    const snapshot = this.services.repository.index.getSnapshot();
    const minutes = session ? this.time(session, now).minutes : 0;
    return {
      today: this.alreadyToday(),
      recent: recent ? { answers: this.shownAnswers(recent, "auto"), minutesAgo: Math.max(0, Math.round((Date.now() - Date.parse(recent.at)) / 60_000)) } : null,
      planReady: this.planReady(),
      session: session
        ? {
          checkInId: session.checkInId,
          quick: session.quick,
          calm: session.calm !== null,
          level: capacityLevel(session.answers),
          answers: this.shownAnswers(session.answers, session.time),
          health: healthLines(session.health),
          ranking: session.ranking,
          rankingNote: session.rankingNote,
          picks: session.model?.picks ?? [],
          modelSlice: session.model?.slice ?? null,
          wildcard: session.model?.wildcard ?? null,
          suggestions: (session.calm ?? session.ruled).map((candidate) => ({
            ...suggestionDto(candidate, sliceMinutes(candidate, session.answers, minutes)),
            ...this.actionPlace(candidate),
            cover: this.coverOf(candidate),
          })),
          chosen: this.chosen(session),
          dismissed: (checkIn?.dismissed ?? []).map((pick) => `${pick.bucket}:${pick.ref}`),
        }
        : null,
      calendar: {
        now: current ? { title: current.title, until: clock(current.end) } : null,
        next: next ? { title: next.title, at: clock(next.start) } : null,
        problem: this.calendar.problem(),
      },
      modes: modesInUse(snapshot.actions, snapshot.projectsById),
      contexts: contextsInUse(snapshot.actions, snapshot.projectsById, this.services.getSettings().feeds.readingContext),
      fillIn: this.fillIn(),
    };
  }

  /** The id of what was chosen last in this session, while it is among the suggestions; or empty. */
  private chosen(session: Session): string {
    const chosen = this.checkIns.find(session.checkInId)?.chosen;
    return chosen ? chosenId(chosen, session) : "";
  }

  /** Where a suggested Action opens, and its note. */
  private actionPlace(candidate: Candidate): Pick<ElmSuggestionDto, "place" | "path"> {
    const { actionsById, projectsById } = this.services.repository.index.getSnapshot();
    const action = candidate.act.kind === "open-action" ? actionsById.get(candidate.act.actionId) : undefined;
    if (!action) return { place: "", path: "" };
    const place = isBrainstormTopic(action, projectsById) ? "brainstorm"
      : action.projectId && projectsById.has(action.projectId) ? "project" : "board";
    return { place, path: action.file.path };
  }

  private fillIn(): FillIn | null {
    const today = localDate();
    if (this.services.app.loadLocalStorage(FILL_IN_KEY) === today) return null;
    const { actions, projects, projectsById } = this.services.repository.index.getSnapshot();
    const { readingContext } = this.services.getSettings().feeds;
    const lacking = (detail: ActionDetail) => actions.filter((action) => actionLacks(action, detail, projectsById, readingContext)).length;
    const outcome = projects.filter((project) => this.services.repository.lacksDesiredOutcome(project)).length;
    return fillInFor({ energy: lacking("energy"), mode: lacking("mode"), estimate: lacking("estimate"), outcome }, today);
  }

  /** The card is done for today, opened or not. */
  private closeFillIn(): void {
    this.services.app.saveLocalStorage(FILL_IN_KEY, localDate());
    this.refresh();
  }

  /** An Action's Project cover (or the default image), drawn faintly behind it when it is the first suggestion. */
  private coverOf(candidate: Candidate): string {
    if (candidate.bucket !== "actions") return "";
    const snapshot = this.services.repository.index.getSnapshot();
    const projectId = snapshot.actionsById.get(candidate.ref)?.projectId;
    const project = projectId ? snapshot.projectsById.get(projectId) : undefined;
    return project ? projectImageUrl(this.services.app, project, this.services.getSettings().defaultProjectImage) : "";
  }

  private alreadyToday(): TodayLine[] {
    const snapshot = this.services.repository.index.getSnapshot();
    return alreadyToday({
      today: localDate(),
      actions: snapshot.actions,
      sittings: this.sitting.getStore().sessions,
      checklistRuns: this.checklists.getStore().runs,
      lastWeeklyReview: this.services.getSettings().lastWeeklyReview,
      inboxCount: snapshot.inboxItems.length,
      checkIns: this.checkIns.getStore().entries,
    });
  }

  private planReady(): boolean {
    const status = this.plan.status();
    return status.available && status.signedIn;
  }

  private async execute(command: ElmNextMoveCommand): Promise<unknown> {
    switch (command.type) {
      case "check-in":
        return this.checkIn(command.answers);
      case "quick-look":
        await this.quickLook(command.energy, command.available, command.mode, command.contexts);
        return this.refresh();
      case "calm": {
        const session = this.session;
        if (!session) return;
        const settings = this.services.getSettings();
        session.calm = command.on ? calmRank(session.ruled, this.checklistNote(settings.checklists.focusReset)) : null;
        return this.refresh();
      }
      case "rank-again":
        return this.askModel();
      case "new-check-in":
        this.stopAsking();
        // A question to the model that was cut off doesn't come back with the suggestions.
        if (this.session?.ranking === "asking") this.session.ranking = "none";
        this.previous = this.session;
        this.session = null;
        this.refresh();
        return;
      case "back-to-suggestions":
        if (this.previous) this.session = this.previous;
        else await this.startQuick();
        this.previous = null;
        return this.refresh();
      case "open-fill-in": {
        const fillIn = this.fillIn();
        this.closeFillIn();
        if (fillIn) this.hooks.openMissing(fillIn.detail);
        return;
      }
      case "dismiss-fill-in":
        return this.closeFillIn();
      case "take-suggestion":
        return this.take(await this.recorded(command.checkInId), command.id);
      case "finish-suggestion":
        return this.finish(command.checkInId, command.id);
      case "open-suggestion":
        return this.openAction(this.actionOf(command.id));
      case "open-link":
        openWebLink(command.url);
        return;
      case "open-note-link":
        return this.services.app.workspace.openLinkText(command.link, command.sourcePath, false);
      case "dismiss-suggestion": {
        const pick = this.pick(command.id);
        if (!pick) return;
        return this.checkIns.dismiss(await this.recorded(command.checkInId), pick);
      }
    }
    return assertNever(command);
  }

  private async checkIn(shown: ElmCheckInAnswers): Promise<void> {
    const health = readDayHealth(this.services.app, this.services.getSettings().nextMove, localDate());
    const { answers, time } = this.answered(shown, this.previous?.answers.available);
    const checkIn = await this.checkIns.record(this.forRecord(answers, time), health);
    const session = await this.gather({ ...cleanAnswers(checkIn), available: answers.available }, time, checkIn.health, checkIn.id, false);
    if (this.session !== session) return;
    await this.askModel();
  }

  /** What the view sent as answers: "until the next commitment" is a way to have the time, kept beside the last one named. */
  private answered(shown: ElmCheckInAnswers, before: CheckInAnswers["available"] = "1h"): { answers: CheckInAnswers; time: TimeSource } {
    return shown.available === "next"
      ? { answers: { ...shown, available: before }, time: "next" }
      : { answers: { ...shown, available: shown.available }, time: "chosen" };
  }

  /** The answers as the check-in keeps them: the time there really was, by the calendar too. */
  private forRecord(answers: CheckInAnswers, time: TimeSource): CheckInAnswers {
    return { ...answers, available: availableFor(this.time({ answers, time }).minutes) };
  }

  /** The opening quick look: the last recent check-in's answers without its note, or the middle. */
  private async startQuick(): Promise<void> {
    const now = new Date();
    // An Action started here and still open is what the view goes on with, in the check-in it was started from.
    const started = startedCheckIn(this.checkIns.getStore(), now, (id) => this.isOpen(id));
    const recent = started ?? recentCheckIn(this.checkIns.getStore(), now);
    const answers = recent ? { ...cleanAnswers(recent), note: "", away: [] } : defaultAnswers();
    await this.gatherQuick(answers, "auto", started);
  }

  /** The quick look again with another energy level, time, mode or contexts; the rest stays as it was. */
  private async quickLook(level: keyof typeof QUICK_ENERGY, available: TimeChoice, mode: string, contexts: string[]): Promise<void> {
    const base = this.session?.answers ?? defaultAnswers();
    const time = this.session?.time ?? "auto";
    const shown = { ...base, ...(capacityLevel(base) === level ? {} : QUICK_ENERGY[level]), mode, contexts, note: "", away: [], available };
    // Changing anything else sends the time as it was shown, which isn't picking it.
    if (available === this.shownAnswers(base, time).available) return this.gatherQuick({ ...shown, available: base.available }, time);
    const picked = this.answered(shown, base.available);
    await this.gatherQuick(picked.answers, picked.time);
  }

  private async gatherQuick(answers: CheckInAnswers, time: TimeSource, started?: CheckIn): Promise<void> {
    const health = readDayHealth(this.services.app, this.services.getSettings().nextMove, localDate());
    const session = await this.gather(answers, time, health, started?.id ?? "", true);
    if (this.session !== session) return;
    // Not asked by itself: the view may open on every start. "Ask ChatGPT" asks; elsewhere the column stays away.
    session.rankingNote = "";
  }

  /** A new session with the rules' column gathered; the model's column is empty until asked. */
  private async gather(answers: CheckInAnswers, time: TimeSource, health: DayHealth, checkInId: string, quick: boolean): Promise<Session> {
    this.stopAsking();
    const session: Session = {
      checkInId,
      quick,
      gatheredAt: Date.now(),
      answers,
      time,
      health,
      ruled: [],
      calm: null,
      ranking: "none",
      rankingNote: "",
      model: null,
    };
    this.session = session;
    const ruled = ruleRank(candidates(await this.input(session)));
    if (this.session === session) session.ruled = ruled;
    return session;
  }

  /**
   * The check-in a choice belongs to: the one named, or the quick look on screen, recorded now
   * that something was taken or set aside.
   */
  private async recorded(checkInId: string): Promise<string> {
    if (checkInId) return checkInId;
    const session = this.session;
    if (!session?.quick) throw new Error("This check-in no longer exists.");
    if (session.checkInId) return session.checkInId;
    this.recording ??= (async () => {
      const checkIn = await this.checkIns.record(this.forRecord(session.answers, session.time), session.health, true);
      session.checkInId = checkIn.id;
      if (session.model) await this.checkIns.rankedBy(checkIn.id, "model");
      return checkIn.id;
    })().finally(() => {
      this.recording = null;
    });
    return this.recording;
  }

  /**
   * Asks the model for its column. The rules' column stays as gathered at the check-in, so
   * asking again changes only this one.
   */
  private async askModel(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.stopAsking();
    session.model = null;
    if (!this.planReady()) {
      session.ranking = "none";
      // On the phone the column stays away rather than saying every time what can't be had there.
      session.rankingNote = this.plan.status().available
        ? "Sign in with ChatGPT in the Chat settings to get its picks here."
        : "";
      this.refresh();
      return;
    }
    session.ranking = "asking";
    session.rankingNote = "";
    this.refresh();
    void this.rank(session);
  }

  private async rank(session: Session): Promise<void> {
    const generation = ++this.generation;
    const controller = new AbortController();
    this.asking = controller;
    const settings = this.services.getSettings();
    const now = new Date();
    const { minutes, until } = this.time(session, now);
    try {
      const ranking = await rankWithPlan(this.plan, settings.nextMove.model || settings.chat.model, {
        now,
        answers: session.answers,
        minutes,
        until,
        health: settings.nextMove.sendHealth ? session.health : null,
        recent: recentForRanking(this.checkIns.getStore().entries, now, session.checkInId),
        candidates: session.ruled,
      }, controller.signal);
      if (generation !== this.generation || this.session !== session) return;
      if (!ranking) {
        session.ranking = "none";
        session.rankingNote = "ChatGPT's answer had nothing usable.";
      } else {
        session.ranking = "model";
        session.model = ranking;
        // A quick look not recorded yet notes this when it is recorded.
        if (session.checkInId) await this.checkIns.rankedBy(session.checkInId, "model");
      }
    } catch (error) {
      if (error instanceof StoppedError || generation !== this.generation || this.session !== session) return;
      session.ranking = "none";
      session.rankingNote = error instanceof Error ? error.message : String(error);
    } finally {
      if (this.asking === controller) this.asking = null;
    }
    this.refresh();
  }

  private stopAsking(): void {
    this.generation += 1;
    this.asking?.abort();
    this.asking = null;
  }

  private async input(session: Session): Promise<NextMoveInput> {
    const { answers, health, checkInId } = session;
    const settings = this.services.getSettings();
    const snapshot = this.services.repository.index.getSnapshot();
    const now = new Date();
    const today = localDate(now);
    const oldest = snapshot.inboxItems
      .map((item) => Date.parse(item.createdAt ?? item.created))
      .filter((time) => !Number.isNaN(time))
      .reduce((least, time) => Math.min(least, time), Number.POSITIVE_INFINITY);
    const checklistNote = (path: string) => this.checklistNote(path);
    const since = now.getTime() - DISMISSED_HOURS * 3_600_000;
    const recentlyDismissed = new Set(this.checkIns.getStore().entries
      .filter((entry) => !entry.deleted && entry.id !== checkInId && Date.parse(entry.at) >= since)
      .flatMap((entry) => entry.dismissed.map((pick) => `${pick.bucket}:${pick.ref}`)));
    return {
      now,
      today,
      answers,
      minutes: this.time(session, now).minutes,
      health,
      actions: snapshot.actions,
      projectsById: snapshot.projectsById,
      breadcrumbs: projectBreadcrumbs(snapshot.projects),
      inbox: {
        count: snapshot.inboxItems.length,
        oldestDays: Number.isFinite(oldest) ? Math.floor((now.getTime() - oldest) / 86_400_000) : 0,
      },
      feedsUnread: settings.feeds.enabled ? unreadItems(this.feeds.getStore()).length : 0,
      readingContext: settings.feeds.readingContext,
      sitting: this.sittingFacts(now),
      dailyChecklist: this.checklists.dailyDue(today) ? checklistNote(settings.checklists.daily) : null,
      focusReset: checklistNote(settings.checklists.focusReset),
      lists: await readListNotes(this.services.app, settings.nextMove),
      recentlyDismissed,
      startedActionId: this.checkIns.find(checkInId)?.chosen?.ref ?? "",
    };
  }

  /** A checklist named in the settings, if its note is there. */
  private checklistNote(path: string): { path: string; title: string } | null {
    if (!path || !(this.services.app.vault.getAbstractFileByPath(path) instanceof TFile)) return null;
    return { path, title: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "") };
  }

  private sittingFacts(now: Date): SittingFacts {
    const store = this.sitting.getStore();
    const active = store.active;
    const last = store.sessions[0];
    const lastAgo = last ? (now.getTime() - Date.parse(last.endedAt)) / 60_000 : Number.POSITIVE_INFINITY;
    return {
      running: active ? { projectId: active.projectId, title: active.projectTitle } : null,
      minutesWithoutBreak: minutesWithoutBreak(
        store.sessions.filter((session) => !session.manual),
        active ? { startedAt: active.startedAt, focusedSeconds: focusedSeconds(active, now) } : null,
        now,
      ),
      recent: last && lastAgo <= 120
        ? { title: last.projectTitle, stoppedEarly: last.status === "stopped", minutesAgo: Math.round(lastAgo) }
        : null,
    };
  }

  /** The suggestion as the check-in remembers it. */
  private pick(id: string): CheckInPick | null {
    const session = this.session;
    if (!session) return null;
    if (id === "wildcard") {
      const wildcard = session.model?.wildcard;
      return wildcard ? { bucket: "wildcard", ref: "", title: wildcard.title } : null;
    }
    const candidate = this.candidate(id);
    return candidate ? { bucket: candidate.bucket, ref: candidate.ref, title: candidate.title } : null;
  }

  /** A suggestion on screen: in the rules' order, or added by "Too much" (Focus Reset). */
  private candidate(id: string): Candidate | undefined {
    const session = this.session;
    return session?.ruled.find((other) => other.id === id) ?? session?.calm?.find((other) => other.id === id);
  }

  private actionOf(id: string): Action {
    const act = this.candidate(id)?.act;
    const action = act?.kind === "open-action" ? this.services.repository.index.getSnapshot().actionsById.get(act.actionId) : undefined;
    if (!action) throw new Error("This Action no longer exists.");
    return action;
  }

  /**
   * Opens an Action in Dragonglass's own views, not its note: Brainstorm for one to brainstorm (`openFile`
   * routes it), else its Project page, or the board with it pinned when it has no Project.
   */
  private async openAction(action: Action): Promise<void> {
    const { projectsById } = this.services.repository.index.getSnapshot();
    if (isBrainstormTopic(action, projectsById)) return this.services.openFile(action.file);
    if (action.projectId && projectsById.has(action.projectId)) return this.services.showProjectDetail(action.projectId);
    return this.hooks.openActionBoard(action.id);
  }

  /** Marks a suggested Action done and records it with the check-in, started here or not; the next suggestion follows. */
  private async finish(shownCheckInId: string, id: string): Promise<void> {
    const session = this.session;
    const pick = this.pick(id);
    if (!session || !pick) return;
    const action = this.actionOf(id);
    const checkInId = await this.recorded(shownCheckInId);
    const chosen = this.checkIns.find(checkInId)?.chosen;
    if (!chosen || chosen.bucket !== pick.bucket || chosen.ref !== pick.ref) await this.checkIns.choose(checkInId, pick);
    else if (Date.now() - Date.parse(chosen.at) < DOUBLE_TAP_MS) return;
    await this.services.repository.setActionStatus(action.id, "done");
    await this.checkIns.finish(checkInId, pick);
    // Off the screen at once; the index hears of it a moment later.
    session.ruled = session.ruled.filter((candidate) => candidate.id !== id);
    session.calm = session.calm?.filter((candidate) => candidate.id !== id) ?? null;
    this.refresh();
    showUndoNotice(`Done: “${action.title}”.`, async () => {
      // Done took it out of focus too.
      await this.services.repository.updateAction(action.id, { status: action.status, ...(action.focus ? { focus: true } : {}) });
      await this.checkIns.unfinish(checkInId, pick);
    });
  }

  private async take(checkInId: string, id: string): Promise<void> {
    const pick = this.pick(id);
    if (!pick) throw new Error("This suggestion is no longer there; check in again.");
    await this.checkIns.choose(checkInId, pick);
    const candidate = this.candidate(id);
    if (!candidate) return;
    const act = candidate.act;
    switch (act.kind) {
      case "open-action": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(act.actionId);
        if (!action) throw new Error("This Action no longer exists.");
        // An Action is done here, on the large card. Only one to brainstorm has a view of its own for the doing.
        if (isBrainstormTopic(action, this.services.repository.index.getSnapshot().projectsById)) return this.openAction(action);
        return;
      }
      case "sitting":
        return this.services.openSitting(act.projectId || undefined);
      case "process-inbox":
        return this.hooks.processInbox();
      case "open-feeds":
        return this.hooks.openFeeds();
      case "checklist": {
        const run = await this.checklists.begin(act.path);
        return this.services.openChecklists(run.id);
      }
      case "open-note": {
        const file = this.services.app.vault.getAbstractFileByPath(act.path);
        if (!(file instanceof TFile)) throw new Error("This list note no longer exists.");
        return this.services.openFile(file);
      }
      case "none":
        return;
    }
    return assertNever(act);
  }
}

function suggestionDto(candidate: Candidate, slice: number): Omit<ElmSuggestionDto, "cover" | "place" | "path"> {
  return {
    id: candidate.id,
    bucket: candidate.bucket,
    label: candidate.label,
    title: candidate.title,
    minutes: candidate.minutes ?? 0,
    slice,
    energy: candidate.energy ?? "normal",
    facts: candidate.facts,
    project: candidate.project ?? "",
    context: candidate.context ?? "",
    mode: candidate.mode ?? "",
    focus: candidate.focus === true,
  };
}

/** The id of what was chosen, among the session's suggestions. */
function chosenId(chosen: CheckInPick, session: Session): string {
  if (chosen.bucket === "wildcard") return "wildcard";
  return [...(session.calm ?? []), ...session.ruled]
    .find((candidate) => candidate.bucket === chosen.bucket && candidate.ref === chosen.ref
      // A list item's ref is its place in the note, which another item takes once it is ticked.
      && (candidate.bucket !== "list" || candidate.title === chosen.title))?.id ?? "";
}

function healthLines(health: DayHealth): string[] {
  return [
    // Short chips with an emoji each: the check-in's summary is one line on a phone.
    health.sleepScore !== undefined ? `🛌 Sleep ${health.sleepScore}` : "",
    health.readiness !== undefined ? `🔋 Readiness ${health.readiness}` : "",
    health.hrv !== undefined ? `💓 HRV ${health.hrv}` : "",
    health.sleepMinutes !== undefined ? `🌙 ${Math.floor(health.sleepMinutes / 60)} h ${health.sleepMinutes % 60} min slept` : "",
    health.steps !== undefined ? `👟 ${health.steps.toLocaleString("de-DE")} steps` : "",
    health.outsideMinutes !== undefined ? `🌳 ${health.outsideMinutes} min outside` : "",
    health.lastMeal ? `🍽️ ${health.lastMeal}` : "",
    health.lastCaffeine ? `☕ ${health.lastCaffeine}` : "",
  ].filter(Boolean);
}
