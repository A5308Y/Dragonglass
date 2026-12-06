import { Elm } from "../../.generated/elm-runtime.js";
import { TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import type { ChatGptPlan } from "../ai/chatgpt-plan";
import { StoppedError } from "../ai/chatgpt-plan";
import type { CheckInService } from "../check-ins/check-in-service";
import type { ChecklistService } from "../checklists/checklist-service";
import type { FeedService } from "../feeds/feed-service";
import type { SittingService } from "../sitting/sitting-service";
import { cleanAnswers, recentCheckIn, type CheckInAnswers, type CheckInPick, type DayHealth } from "../domain/check-in";
import {
  candidates,
  minutesWithoutBreak,
  ruleRank,
  ruleSlice,
  type Candidate,
  type NextMoveInput,
  type SittingFacts,
} from "../domain/next-move";
import { applyRanking, recentForRanking, type Ranking } from "../domain/next-move-ranking";
import { unreadItems } from "../domain/feed";
import { focusedSeconds } from "../domain/sitting";
import { projectBreadcrumbs } from "../domain/project-hierarchy";
import { readDayHealth, readListNotes } from "../next-move/day-context";
import { rankWithPlan } from "../next-move/ranker";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import { assertNever } from "./elm-host";
import {
  parseNextMoveCommand,
  type ElmNextMoveCommand,
  type ElmNextMoveDto,
  type ElmNextMoveEvent,
  type ElmSuggestionDto,
} from "./protocol";

/** Set-asides younger than this make a suggestion sink in the next check-in. */
const DISMISSED_HOURS = 3;

/** What the host opens for a suggestion, beyond the shared services. */
export interface NextMoveHooks {
  processInbox: () => void;
  openFeeds: () => void;
}

/** One check-in's suggestions while the view shows them. */
interface Session {
  checkInId: string;
  answers: CheckInAnswers;
  health: DayHealth;
  /** Best first: the model's order once it answered, the rules' until then. */
  order: Candidate[];
  ruled: Candidate[];
  ranking: "asking" | "model" | "rules";
  rankingNote: string;
  reasons: Map<string, string>;
  slice: { minutes: number; line: string };
  wildcard: Ranking["wildcard"];
}

/**
 * Hosts "What to do next?": a check-in, then suggestions from fixed buckets (`next-move.ts`),
 * ordered by rules at once and by the ChatGPT plan when it answers (`next-move-ranking.ts`).
 * Check-ins are kept by `CheckInService`; the suggestions live only while the view is open.
 */
export class ElmNextMoveHost extends ElmSurface<ElmNextMoveEvent> {
  private session: Session | null = null;
  /** Bumped for every question to the model, so a late answer to an earlier one is ignored. */
  private generation = 0;
  private asking: AbortController | null = null;

  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly checkIns: CheckInService,
    private readonly plan: ChatGptPlan,
    private readonly sitting: SittingService,
    private readonly checklists: ChecklistService,
    private readonly feeds: FeedService,
    private readonly hooks: NextMoveHooks,
  ) {
    super("What to do next?");
    this.listen(checkIns.subscribe(() => this.refresh()));
    this.listen(plan.subscribe(() => this.refresh()));
    this.listen(() => this.asking?.abort());
    void this.mount();
  }

  refresh(): void {
    this.send({ type: "next-move", nextMove: this.state() });
  }

  private async mount(): Promise<void> {
    await this.checkIns.load();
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
    return {
      recent: recent ? { answers: cleanAnswers(recent), minutesAgo: Math.max(0, Math.round((Date.now() - Date.parse(recent.at)) / 60_000)) } : null,
      planReady: this.planReady(),
      session: session
        ? {
          checkInId: session.checkInId,
          answers: cleanAnswers(session.answers),
          health: healthLines(session.health),
          ranking: session.ranking,
          rankingNote: session.rankingNote,
          slice: session.slice,
          wildcard: session.wildcard,
          suggestions: session.order.map((candidate) => suggestionDto(candidate, session.reasons.get(candidate.id) ?? "")),
          chosen: checkIn?.chosen ? chosenId(checkIn.chosen, session) : "",
          dismissed: (checkIn?.dismissed ?? []).map((pick) => `${pick.bucket}:${pick.ref}`),
        }
        : null,
    };
  }

  private planReady(): boolean {
    const status = this.plan.status();
    return status.available && status.signedIn;
  }

  private async execute(command: ElmNextMoveCommand): Promise<unknown> {
    switch (command.type) {
      case "check-in":
        return this.checkIn(command.answers);
      case "rank-again":
        return this.gather();
      case "new-check-in":
        this.stopAsking();
        this.session = null;
        this.refresh();
        return;
      case "take-suggestion":
        return this.take(command.checkInId, command.id);
      case "dismiss-suggestion": {
        const pick = this.pick(command.id);
        if (!pick) return;
        return this.checkIns.dismiss(command.checkInId, pick);
      }
    }
    return assertNever(command);
  }

  private async checkIn(answers: CheckInAnswers): Promise<void> {
    const health = readDayHealth(this.services.app, this.services.getSettings().nextMove, localDate());
    const checkIn = await this.checkIns.record(answers, health);
    this.session = {
      checkInId: checkIn.id,
      answers: cleanAnswers(checkIn),
      health: checkIn.health,
      order: [],
      ruled: [],
      ranking: "rules",
      rankingNote: "",
      reasons: new Map(),
      slice: ruleSlice(undefined, checkIn),
      wildcard: null,
    };
    await this.gather();
  }

  /** Gathers the candidates, shows the rules' order at once, then asks the model. */
  private async gather(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.stopAsking();
    const ruled = ruleRank(candidates(await this.input(session.answers, session.health, session.checkInId)));
    if (this.session !== session) return;
    session.ruled = ruled;
    session.order = ruled;
    session.reasons = new Map();
    session.wildcard = null;
    session.slice = ruleSlice(ruled[0], session.answers);
    session.rankingNote = "";
    if (!this.planReady()) {
      session.ranking = "rules";
      session.rankingNote = this.plan.status().available
        ? "Ordered by rules: sign in with ChatGPT in the Chat settings to have them ranked."
        : "Ordered by rules: ranking with ChatGPT needs the desktop app.";
      this.refresh();
      return;
    }
    session.ranking = "asking";
    this.refresh();
    void this.rank(session);
  }

  private async rank(session: Session): Promise<void> {
    const generation = ++this.generation;
    const controller = new AbortController();
    this.asking = controller;
    const settings = this.services.getSettings();
    const now = new Date();
    try {
      const ranking = await rankWithPlan(this.plan, settings.nextMove.model || settings.chat.model, {
        now,
        answers: session.answers,
        health: settings.nextMove.sendHealth ? session.health : null,
        recent: recentForRanking(this.checkIns.getStore().entries, now, session.checkInId),
        candidates: session.ruled,
      }, controller.signal);
      if (generation !== this.generation || this.session !== session) return;
      if (!ranking) {
        session.ranking = "rules";
        session.rankingNote = "ChatGPT's answer had nothing usable, so the rules' order stays.";
      } else {
        session.ranking = "model";
        session.order = applyRanking(session.ruled, ranking);
        session.reasons = new Map(ranking.picks.map((pick) => [pick.id, pick.reason]));
        if (ranking.slice) session.slice = ranking.slice;
        session.wildcard = ranking.wildcard;
        await this.checkIns.rankedBy(session.checkInId, "model");
      }
    } catch (error) {
      if (error instanceof StoppedError || generation !== this.generation || this.session !== session) return;
      session.ranking = "rules";
      session.rankingNote = `Ordered by rules: ${error instanceof Error ? error.message : String(error)}`;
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

  private async input(answers: CheckInAnswers, health: DayHealth, checkInId: string): Promise<NextMoveInput> {
    const settings = this.services.getSettings();
    const snapshot = this.services.repository.index.getSnapshot();
    const now = new Date();
    const today = localDate(now);
    const oldest = snapshot.inboxItems
      .map((item) => Date.parse(item.createdAt ?? item.created))
      .filter((time) => !Number.isNaN(time))
      .reduce((least, time) => Math.min(least, time), Number.POSITIVE_INFINITY);
    const checklistNote = (path: string) => {
      if (!path || !(this.services.app.vault.getAbstractFileByPath(path) instanceof TFile)) return null;
      return { path, title: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "") };
    };
    const since = now.getTime() - DISMISSED_HOURS * 3_600_000;
    const recentlyDismissed = new Set(this.checkIns.getStore().entries
      .filter((entry) => !entry.deleted && entry.id !== checkInId && Date.parse(entry.at) >= since)
      .flatMap((entry) => entry.dismissed.map((pick) => `${pick.bucket}:${pick.ref}`)));
    return {
      now,
      today,
      answers,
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
    };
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
    if (id === "wildcard") return session.wildcard ? { bucket: "wildcard", ref: "", title: session.wildcard.title } : null;
    const candidate = session.order.find((other) => other.id === id);
    return candidate ? { bucket: candidate.bucket, ref: candidate.ref, title: candidate.title } : null;
  }

  private async take(checkInId: string, id: string): Promise<void> {
    const pick = this.pick(id);
    if (!pick) throw new Error("This suggestion is no longer there; check in again.");
    await this.checkIns.choose(checkInId, pick);
    const candidate = this.session?.order.find((other) => other.id === id);
    if (!candidate) return;
    const act = candidate.act;
    switch (act.kind) {
      case "open-action": {
        const action = this.services.repository.index.getSnapshot().actionsById.get(act.actionId);
        if (!action) throw new Error("This Action no longer exists.");
        return this.services.openFile(action.file);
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

function suggestionDto(candidate: Candidate, reason: string): ElmSuggestionDto {
  return {
    id: candidate.id,
    bucket: candidate.bucket,
    label: candidate.label,
    title: candidate.title,
    minutes: candidate.minutes ?? 0,
    energy: candidate.energy ?? "normal",
    facts: candidate.facts,
    project: candidate.project ?? "",
    context: candidate.context ?? "",
    focus: candidate.focus === true,
    reason,
  };
}

/** The id of what was chosen, among the session's suggestions. */
function chosenId(chosen: CheckInPick, session: Session): string {
  if (chosen.bucket === "wildcard") return "wildcard";
  return session.order.find((candidate) => candidate.bucket === chosen.bucket && candidate.ref === chosen.ref)?.id ?? "";
}

function healthLines(health: DayHealth): string[] {
  return [
    health.sleepScore !== undefined ? `Sleep score ${health.sleepScore}` : "",
    health.readiness !== undefined ? `Readiness ${health.readiness}` : "",
    health.hrv !== undefined ? `HRV ${health.hrv} ms` : "",
    health.sleepMinutes !== undefined ? `Slept ${Math.floor(health.sleepMinutes / 60)} h ${health.sleepMinutes % 60} min` : "",
    health.steps !== undefined ? `${health.steps.toLocaleString("de-DE")} steps` : "",
    health.outsideMinutes !== undefined ? `${health.outsideMinutes} min outside` : "",
    health.lastMeal ? `Last meal ${health.lastMeal}` : "",
    health.lastCaffeine ? `Last caffeine ${health.lastCaffeine}` : "",
  ].filter(Boolean);
}
