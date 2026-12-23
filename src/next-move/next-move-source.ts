import { TFile } from "obsidian";
import type { CalendarReader } from "../calendar/calendar-reader";
import type { CheckInService } from "../check-ins/check-in-service";
import type { ChecklistService } from "../checklists/checklist-service";
import {
  cleanAnswers, defaultAnswers, recentCheckIn, startedCheckIn, type CheckIn, type CheckInAnswers, type DayHealth,
} from "../domain/check-in";
import { clock, commitments, freeTime, type Commitments, type TimeSource } from "../domain/commitments";
import { unreadItems } from "../domain/feed";
import {
  candidates, minutesWithoutBreak, ruleRank, sliceMinutes, type Candidate, type NextMoveInput, type SittingFacts,
} from "../domain/next-move";
import { projectBreadcrumbs } from "../domain/project-hierarchy";
import { focusedSeconds } from "../domain/sitting";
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
}

/**
 * Where "What to do next?" gets its suggestions from: the vault, the check-ins, the Sittings, the
 * checklists, the feeds and the calendar. The view and Today share it, so the suggestion Today
 * shows is the one the view opens on.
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

  /** What the view opens on: an Action started and still open, else the last recent check-in's answers without its note, or the middle. */
  opening(now = new Date()): { answers: CheckInAnswers; started: CheckIn | undefined } {
    const started = startedCheckIn(this.checkIns.getStore(), now, (id) => this.isOpen(id));
    const recent = started ?? recentCheckIn(this.checkIns.getStore(), now);
    return { answers: recent ? { ...cleanAnswers(recent), note: "", away: [] } : defaultAnswers(), started };
  }

  health(): DayHealth {
    return readDayHealth(this.services.app, this.services.getSettings().nextMove, localDate());
  }

  /** The rules' order for these answers. */
  async ranked(asked: Asked): Promise<Candidate[]> {
    return ruleRank(candidates(await this.input(asked)));
  }

  /** The large card the view would open on now: the Action being done, else the first suggestion not set aside. */
  async first(): Promise<{ candidate: Candidate; minutes: number; started: boolean } | null> {
    await this.checkIns.load();
    const { answers, started } = this.opening();
    const asked: Asked = { checkInId: started?.id ?? "", answers, time: "auto", health: this.health() };
    const ranked = await this.ranked(asked);
    const chosen = started?.chosen;
    const doing = chosen && ranked.find((candidate) => candidate.bucket === chosen.bucket && candidate.ref === chosen.ref);
    const aside = new Set(started?.dismissed.map((pick) => `${pick.bucket}:${pick.ref}`));
    const candidate = doing ?? ranked.find((entry) => !aside.has(entry.id));
    return candidate ? { candidate, minutes: sliceMinutes(candidate, answers, this.time(asked).minutes), started: Boolean(doing) } : null;
  }

  isOpen(actionId: string): boolean {
    const status = this.services.repository.index.getSnapshot().actionsById.get(actionId)?.status;
    return status === "next" || status === "scheduled";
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
      dailyChecklist: this.checklists.dailyDue(today) ? this.checklistNote(settings.checklists.daily) : null,
      focusReset: this.checklistNote(settings.checklists.focusReset),
      lists: await readListNotes(this.services.app, settings.nextMove),
      recentlyDismissed,
      startedActionId: this.checkIns.find(checkInId)?.chosen?.ref ?? "",
    };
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
