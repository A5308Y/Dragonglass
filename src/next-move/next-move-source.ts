import { TFile } from "obsidian";
import type { CalendarReader } from "../calendar/calendar-reader";
import type { CheckInService } from "../check-ins/check-in-service";
import type { ChecklistService } from "../checklists/checklist-service";
import { isDoable } from "../domain/action-status";
import {
  QUICK_ENERGY, capacityLevel, cleanAnswers, defaultAnswers, poorNight, recentCheckIn, saysEnergy, startedCheckIn, type CheckIn, type CheckInAnswers, type DayHealth, type Scale,
} from "../domain/check-in";
import { clock, commitments, freeTime, type Commitments, type TimeSource } from "../domain/commitments";
import { unreadItems } from "../domain/feed";
import {
  candidates, leadWith, minutesWithoutBreak, ruleRank, sliceMinutes, todaySuggestions, variedPick, type Candidate, type NextMoveInput, type SittingFacts,
  type TodaySuggestions,
} from "../domain/next-move";
import { focusedProjects } from "../domain/project-focus";
import { projectBreadcrumbs } from "../domain/project-hierarchy";
import { focusedSeconds } from "../domain/sitting";
import { fittingGames, moodCheckIn, wishes, type FittingGame } from "../domain/steam";
import type { FeedService } from "../feeds/feed-service";
import type { SittingService } from "../sitting/sitting-service";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { readDayHealth, readListNotes } from "./day-context";

/** Set-asides younger than this make a suggestion sink in the next check-in. */
const DISMISSED_HOURS = 3;
/** What the suggestions are gathered for: a check-in's or quick look's answers. */
export interface Asked {
  /** Empty while a quick look isn't recorded. */
  checkInId: string;
  answers: CheckInAnswers;
  time: TimeSource;
  health: DayHealth;
  /** The sleep score the answers' low energy is guessed from, or `null` when the person gave the energy. */
  poorNight: number | null;
  /** The suggestion tapped on Today, which comes first. */
  lead?: string;
}

/** What Today shows, with the minutes to give each. */
export interface ForToday {
  sitting: { candidate: Candidate; minutes: number } | null;
  other: { candidate: Candidate; minutes: number; kind: TodaySuggestions["otherKind"] } | null;
  easyFits: boolean;
  /** The Action being done from "What to do next?", or empty. */
  startedId: string;
  /** The sleep score they are light for, or `null`. */
  poorNight: number | null;
}

/** The easy Action Today suggests, kept until it is done or set aside. */
const EASY_PICK_KEY = "dragonglass-easy-pick";

/**
 * Where "What to do next?" gets its suggestions from: the vault, the check-ins, the Sittings, the
 * checklists, the feeds and the calendar. The view and Today share it, so what Today suggests is
 * among the view's own, and a tap opens the view on it.
 */
export class NextMoveSource {
  constructor(
    private readonly services: GtdServices,
    readonly checkIns: CheckInService,
    private readonly sitting: SittingService,
    private readonly checklists: ChecklistService,
    private readonly feeds: FeedService,
    private readonly calendar: CalendarReader,
  ) {}

  /** What the view opens on: an Action started and still open, else the last recent check-in's answers without its note, or the middle: low after a poor night. */
  opening(now = new Date()): { answers: CheckInAnswers; unsaid: readonly Scale[]; started: CheckIn | undefined; health: DayHealth; poorNight: number | null } {
    const health = this.health();
    const started = startedCheckIn(this.checkIns.getStore(), now, (id) => this.isOpen(id));
    const recent = started ?? recentCheckIn(this.checkIns.getStore(), now);
    const poor = poorNight(health, this.services.getSettings().nextMove.poorNightBelow, this.checkIns.getStore(), now);
    if (recent) {
      const answers = { ...cleanAnswers(recent), note: "", away: [] };
      const unsaid = recent.unsaid ?? [];
      // A check-in that didn't say how much energy there is leaves the guess as it was.
      if (!saysEnergy(recent) && poor !== null) return { answers: { ...answers, ...QUICK_ENERGY.low }, unsaid, started, health, poorNight: poor };
      // A quick look recorded with the guessed energy is still a guess; a full check-in isn't.
      const guessed = recent.quick === true && capacityLevel(recent) === "low";
      return { answers, unsaid, started, health, poorNight: guessed ? poor : null };
    }
    return { answers: { ...defaultAnswers(), ...(poor === null ? {} : QUICK_ENERGY.low) }, unsaid: [], started, health, poorNight: poor };
  }

  health(): DayHealth {
    return readDayHealth(this.services.app, this.services.getSettings().nextMove, localDate());
  }

  /** The rules' order for these answers. */
  async ranked(asked: Asked): Promise<Candidate[]> {
    const input = await this.input(asked);
    const ruled = ruleRank(candidates(input));
    return asked.lead ? leadWith(ruled, input, asked.lead) : ruled;
  }

  /** A Sitting and something else for now, by the answers the view would open with. */
  async forToday(): Promise<ForToday> {
    await this.checkIns.load();
    const { answers, started, health, poorNight } = this.opening();
    const asked: Asked = { checkInId: started?.id ?? "", answers, time: "auto", health, poorNight };
    const input = await this.input(asked);
    const startedId = started?.chosen ? `${started.chosen.bucket}:${started.chosen.ref}` : "";
    const aside = new Set(started?.dismissed.map((pick) => `${pick.bucket}:${pick.ref}`));
    const { sitting, other, otherKind, easyFits } = todaySuggestions(input, ruleRank(candidates(input)), startedId, aside, (easy) => this.pickEasy(easy));
    // As long as a new Sitting is in the settings, unless something comes sooner.
    const length = Math.min(this.services.getSettings().sitting.focusMinutes, input.minutes);
    return {
      sitting: sitting && { candidate: sitting, minutes: Math.max(1, Math.floor(length)) },
      other: other && { candidate: other, minutes: sliceMinutes(other, answers, input.minutes), kind: otherKind },
      easyFits,
      startedId,
      poorNight,
    };
  }

  /** Remembered on this device, so that opening Today again shows the same one. */
  private pickEasy(easy: readonly Candidate[]): Candidate | undefined {
    const { app } = this.services;
    const kept: unknown = app.loadLocalStorage(EASY_PICK_KEY);
    const picked = variedPick(easy, typeof kept === "string" ? kept : "");
    if (picked && picked.id !== kept) app.saveLocalStorage(EASY_PICK_KEY, picked.id);
    return picked;
  }

  isOpen(actionId: string): boolean {
    return isDoable(this.services.repository.index.getSnapshot().actionsById.get(actionId)?.status);
  }

  commitments(now: Date): Commitments {
    return commitments(this.services.repository.index.getSnapshot().actions, this.calendar.getEvents(), now);
  }

  /** The minutes there are in a session, and when the next commitment ends them, if one does. */
  time(session: Pick<Asked, "time" | "answers">, now = new Date()): { minutes: number; until: string } {
    const { next } = this.commitments(now);
    const { minutes, untilNext } = freeTime(session.time, session.answers.available, next, now);
    return { minutes, until: untilNext && next ? clock(next.start) : "" };
  }

  private async input(session: Asked): Promise<NextMoveInput> {
    const { answers, health, checkInId } = session;
    const settings = this.services.getSettings();
    const snapshot = this.services.repository.index.getSnapshot();
    const now = new Date();
    const today = localDate(now);
    const oldest = snapshot.inboxItems
      .map((item) => Date.parse(item.createdAt ?? item.created))
      .filter((time) => !Number.isNaN(time))
      .reduce((least, time) => Math.min(least, time), Number.POSITIVE_INFINITY);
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
      guessedLow: session.poorNight !== null,
      actions: snapshot.actions,
      projectsById: snapshot.projectsById,
      focusedProjects: focusedProjects(snapshot, this.sitting.getStore().sessions),
      breadcrumbs: projectBreadcrumbs(snapshot.projects),
      inbox: {
        count: snapshot.inboxItems.length,
        oldestDays: Number.isFinite(oldest) ? Math.floor((now.getTime() - oldest) / 86_400_000) : 0,
      },
      feedsUnread: settings.feeds.enabled ? unreadItems(this.feeds.getStore()).length : 0,
      readingContext: settings.feeds.readingContext,
      sitting: this.sittingFacts(now),
      dailyChecklist: this.checklists.dailyDue(today) ? this.checklistNote(settings.checklists.daily) : null,
      focusReset: this.checklistNote(settings.checklists.focusReset),
      lists: await readListNotes(this.services.app, settings.nextMove),
      games: this.fittingGames(answers, now),
      recentlyDismissed,
      startedActionId: this.checkIns.find(checkInId)?.chosen?.ref ?? "",
    };
  }

  /** The Steam games for how the person last said they are; the energy is what the view's sentence says now. */
  private fittingGames(answers: CheckInAnswers, now: Date): FittingGame[] {
    const { steam } = this.services.getSettings();
    const mood = steam.enabled ? moodCheckIn(this.checkIns.getStore(), now) : null;
    return mood ? fittingGames(this.services.steam.library(), wishes(mood, answers), steam.leftOut, now) : [];
  }

  /** A checklist named in the settings, if its note is there. */
  checklistNote(path: string): { path: string; title: string } | null {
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
}
