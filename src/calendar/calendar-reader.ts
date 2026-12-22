import { requestUrl } from "obsidian";
import type { CalendarEvent } from "../domain/commitments";
import type { GoogleCalendarSettings } from "../domain/types";
import { callCalendarBridge, requireCalendarConfiguration, type CalendarBridgeRequest } from "./calendar-sync";

/** Events younger than this aren't fetched again when a view opens. */
const FRESH_MS = 5 * 60_000;

/**
 * Today's and tomorrow's Google Calendar events for "What to do next?", read through the same Apps
 * Script bridge as the sync (its read-only `list` operation). Kept in memory only: they are other
 * people's appointments too, so nothing is written to the vault. Without the bridge there are none.
 */
export class CalendarReader {
  private events: CalendarEvent[] = [];
  private failure = "";
  private fetchedAt = 0;
  /** What the events were read with, so changed settings read again. */
  private readWith = "";
  private active: Promise<void> | null = null;
  private listeners = new Set<() => void>();

  constructor(
    private readonly getSettings: () => GoogleCalendarSettings,
    private readonly getCalendarIds: () => readonly string[],
    private readonly request: CalendarBridgeRequest = requestUrl,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The events as last read; none when the calendar is switched off. */
  getEvents(): readonly CalendarEvent[] {
    return this.enabled() ? this.events : [];
  }

  /** Why the calendar couldn't be read, or empty. */
  problem(): string {
    return this.enabled() ? this.failure : "";
  }

  /** Reads the events unless they are fresh. Never rejects: a failure is kept in `problem`. */
  refresh(): Promise<void> {
    if (!this.enabled()) return Promise.resolve();
    const key = this.key();
    if (key === this.readWith && Date.now() - this.fetchedAt < FRESH_MS) return this.active ?? Promise.resolve();
    this.active ??= this.read(key).finally(() => {
      this.active = null;
    });
    return this.active;
  }

  private enabled(): boolean {
    return this.getSettings().enabled && this.getCalendarIds().length > 0;
  }

  private key(): string {
    return JSON.stringify([this.getSettings().endpointUrl, this.getCalendarIds()]);
  }

  private async read(key: string): Promise<void> {
    // Marked before asking, so a failing bridge isn't asked again on every change.
    this.fetchedAt = Date.now();
    if (key !== this.readWith) this.events = [];
    this.readWith = key;
    const now = new Date();
    try {
      const settings = requireCalendarConfiguration(this.getSettings(), true);
      const payload = await callCalendarBridge(this.request, settings, {
        operation: "list",
        secret: settings.sharedSecret,
        calendarIds: this.getCalendarIds(),
        timeMin: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(),
        timeMax: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2).toISOString(),
      });
      const { events, problems } = parseCalendarList(payload);
      this.events = events;
      this.failure = problems.join(" ");
    } catch (error) {
      // The events read before stay: they carry their own times.
      const message = error instanceof Error ? error.message : "The calendar could not be read.";
      // What a bridge from before the `list` operation answers.
      this.failure = /Invalid (Dragonglass source ID|bridge operation)/.test(message)
        ? "The calendar bridge is too old to read events: deploy a new version of its Code.gs."
        : message;
    }
    for (const listener of this.listeners) listener();
  }
}

/** The bridge's answer without trusting it: malformed events are dropped, and a calendar it couldn't read is named. */
export function parseCalendarList(payload: unknown): { events: CalendarEvent[]; problems: string[] } {
  const events: CalendarEvent[] = [];
  const problems: string[] = [];
  const calendars = isRecord(payload) && Array.isArray(payload.calendars) ? payload.calendars : [];
  for (const calendar of calendars) {
    if (!isRecord(calendar)) continue;
    if (typeof calendar.error === "string") problems.push(`${String(calendar.calendarId)}: ${calendar.error}`);
    for (const event of Array.isArray(calendar.events) ? calendar.events : []) {
      if (!isRecord(event) || typeof event.start !== "string" || typeof event.end !== "string") continue;
      events.push({
        summary: typeof event.summary === "string" ? event.summary : "",
        start: event.start,
        end: event.end,
        allDay: event.allDay === true,
      });
    }
  }
  return { events, problems };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
