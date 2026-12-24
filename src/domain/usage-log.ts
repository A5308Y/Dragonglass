import { localDateTime } from "../utils/date";

/**
 * The usage log: which view was open and for how long, and which changes were made from it, so
 * Life Atlas can tell which views lead to something. One JSON line per entry, holding ids and
 * never titles, contexts or text.
 *
 * Every device appends to a file of its own, one a month, so a synced file has a single writer
 * and never needs merging.
 */
export interface UsageLogSettings {
  enabled: boolean;
  /** The vault folder of the monthly files. */
  directory: string;
}

export const DEFAULT_USAGE_LOG: UsageLogSettings = { enabled: true, directory: "GTD/Usage" };

export function parseUsageLogSettings(value: unknown): UsageLogSettings {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const directory = typeof saved.directory === "string" ? saved.directory.trim().replace(/^\/+|\/+$/g, "") : "";
  return { enabled: saved.enabled !== false, directory: directory || DEFAULT_USAGE_LOG.directory };
}

/** A change to a GTD note, as the repository reports it. */
export interface GtdChange {
  entity: "action" | "project" | "inbox-item";
  id: string;
  change:
    | "created"
    /** An Inbox Item was clarified; `to` says into what. */
    | "processed"
    | "status"
    | "reviewed"
    | "focus"
    | "ordered"
    | "edited"
    | "deleted";
  from?: string;
  to?: string;
  /** Nobody asked for it just now: a mail import, an agent's report, a scheduled activation. */
  automatic?: boolean;
}

export interface UsageVisit {
  /** Local time the view was opened, or come back to. */
  at: string;
  kind: "visit";
  view: string;
  seconds: number;
}

export interface UsageChange extends Omit<GtdChange, "automatic"> {
  at: string;
  kind: "change";
  /** The Dragonglass view it was made from; `null` when none was open, or nobody made it. */
  view: string | null;
}

export type UsageEntry = UsageVisit | UsageChange;

const VIEW_PREFIX = "dragonglass-";

/** `dragonglass-action-board` → `action-board`; `null` for every other plugin's views and notes. */
export function usageView(viewType: string | undefined): string | null {
  return viewType?.startsWith(VIEW_PREFIX) ? viewType.slice(VIEW_PREFIX.length) : null;
}

export function usageLine(entry: UsageEntry): string {
  return `${JSON.stringify(entry)}\n`;
}

/** `GTD/Usage/2026-12 desktop-7kq2.jsonl`: the month first, so the files sort by it. */
export function usageFile(directory: string, device: string, at: string): string {
  return `${directory}/${at.slice(0, 7)} ${device}.jsonl`;
}

/** The month of one of the log's files, whichever device wrote it; `null` for any other file. */
export function usageFileMonth(name: string): string | null {
  return /^(\d{4}-\d{2}) .+\.jsonl$/.exec(name)?.[1] ?? null;
}

/** Reads a file of the log. A line that isn't an entry, such as one cut off by a sync, is left out. */
export function parseUsageLines(text: string): UsageEntry[] {
  return text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const entry = JSON.parse(line) as Record<keyof UsageVisit, unknown> | null;
      if (!entry || typeof entry.at !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(entry.at)) return [];
      const known = entry.kind === "visit"
        ? typeof entry.view === "string" && Number.isFinite(entry.seconds)
        : entry.kind === "change" && (typeof entry.view === "string" || entry.view === null);
      return known ? [entry as unknown as UsageEntry] : [];
    } catch {
      return [];
    }
  });
}

/** Without a click, a key or a scroll for this long, the view was only left standing there. */
export const IDLE_MS = 5 * 60_000;
/** A view passed through on the way to another one is no visit. */
const SHORTEST_VISIT_MS = 1_000;

/**
 * Follows which view is being used. A visit ends when another view opens, the window is hidden, or
 * nothing was touched for `IDLE_MS`; then it lasted until the last touch. Time is passed in, so
 * the rules can be tested.
 */
export class VisitClock {
  private current: { view: string; since: number; touched: number } | null = null;

  /** `view` is `null` for anything that isn't Dragonglass, a hidden window included. */
  show(view: string | null, now: number): UsageVisit | null {
    if (view === this.current?.view) return this.touch(now);
    const visit = this.end(now);
    this.current = view === null ? null : { view, since: now, touched: now };
    return visit;
  }

  /** Something was clicked, typed or scrolled. Returns the earlier visit when a long pause ended it. */
  touch(now: number): UsageVisit | null {
    if (!this.current) return null;
    const idle = now - this.current.touched > IDLE_MS;
    const visit = idle ? this.end(now) : null;
    if (idle) this.current!.since = now;
    this.current.touched = now;
    return visit;
  }

  /** The view a change made now comes from. */
  view(now: number): string | null {
    return this.current && now - this.current.touched <= IDLE_MS ? this.current.view : null;
  }

  private end(now: number): UsageVisit | null {
    if (!this.current) return null;
    const { view, since, touched } = this.current;
    const until = now - touched > IDLE_MS ? touched : now;
    if (until - since < SHORTEST_VISIT_MS) return null;
    return { at: localDateTime(new Date(since)), kind: "visit", view, seconds: Math.round((until - since) / 1000) };
  }
}
