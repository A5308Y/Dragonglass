import { type App, normalizePath, requestUrl } from "obsidian";
import type { Core, DayRange } from "./elm/core";
import type { LifeAtlasSettings, SharedSettings } from "./domain/settings";
import { ensureFolder } from "./vault";
import { zoneEras } from "./zone";

const DAY = 86_400_000;

/** The bridge's payload version (../integrations/google-calendar/Code.gs). */
const BRIDGE_VERSION = 2;

/** How long to wait before asking the bridge a second time. */
const ASK_AGAIN_MS = 4_000;

export interface CalendarImport {
  changed: number;
  events: number;
  calendars: number;
  problems: string[];
}

/**
 * Google Calendar events through the Apps Script bridge Dragonglass uses
 * (its read-only `list` operation), stored as Life Atlas/calendar/YYYY-MM.json.
 * Which span to fetch and how to merge it is the Elm core's job (Atlas.Calendar).
 */
export class CalendarData {
  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly settings: () => LifeAtlasSettings,
    private readonly shared: () => SharedSettings,
  ) {}

  /** Turned on in the settings: the timeline shows the Calendar track. */
  enabled(): boolean {
    return this.settings().calendarEnabled;
  }

  /** The timeline's own calendars, else the ones "What to do next?" reads. */
  private calendarIds(): readonly string[] {
    const own = this.settings().calendarIds;
    return own.length ? own : this.shared().calendarIds;
  }

  /** Fetches the import window and two weeks ahead; null when turned off. */
  async sync(today: string, window: DayRange): Promise<CalendarImport | null> {
    if (!this.enabled()) return null;
    if (this.calendarIds().length === 0) throw new Error("List at least one calendar ID in the settings.");
    const zone = this.zoneAround(today);
    const plan = await this.core.call("calendarPlan", { zone, today, window });
    const response = await this.list(plan.timeMin, plan.timeMax);

    const folder = this.settings().calendarFolder;
    const existing: Record<string, string | null> = {};
    for (const month of plan.months) {
      const file = this.app.vault.getFileByPath(this.path(month));
      existing[month] = file ? await this.app.vault.read(file) : null;
    }
    const result = await this.core.call("applyCalendar", { zone, range: plan.range, existing, response });

    await ensureFolder(this.app, folder);
    let changed = 0;
    for (const { month, text, changed: isChanged } of result.files) {
      if (!isChanged) continue;
      const path = this.path(month);
      const file = this.app.vault.getFileByPath(path);
      if (file) await this.app.vault.modify(file, text);
      else await this.app.vault.create(path, text);
      changed++;
    }
    return { changed, events: result.events, calendars: result.calendars, problems: result.problems };
  }

  /** Reads today's events without storing them, for the settings' Test button. */
  async test(today: string): Promise<CalendarImport> {
    const zone = this.zoneAround(today);
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const start = new Date(y, m - 1, d);
    const end = new Date(y, m - 1, d + 1);
    const response = await this.list(start.toISOString(), end.toISOString());
    const result = await this.core.call("applyCalendar", {
      zone,
      range: { start: today, end: today },
      existing: {},
      response,
    });
    return { changed: 0, events: result.events, calendars: result.calendars, problems: result.problems };
  }

  /** Texts of the calendar files for the UTC months touching [from, to), and the month before. */
  async texts(from: number, to: number): Promise<Record<string, string>> {
    const months = new Set<string>([new Date(from - 31 * DAY).toISOString().slice(0, 7)]);
    for (let t = from; t < to + DAY; t += DAY) months.add(new Date(t).toISOString().slice(0, 7));
    const result: Record<string, string> = {};
    for (const month of months) {
      const file = this.app.vault.getFileByPath(this.path(month));
      if (file) result[month] = await this.app.vault.cachedRead(file);
    }
    return result;
  }

  isCalendarFile(file: { path: string }): boolean {
    return file.path.startsWith(`${normalizePath(this.settings().calendarFolder)}/`);
  }

  private path(month: string): string {
    return normalizePath(`${this.settings().calendarFolder}/${month}.json`);
  }

  /** Offsets from well before the earliest day an import fetches to past the latest. */
  private zoneAround(today: string): { start: number; offset: number }[] {
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    return zoneEras(new Date(y, m - 1, d - 100).getTime(), new Date(y, m - 1, d + 20).getTime());
  }

  /**
   * Google now and then answers a good request with an error page or a calendar it couldn't read just
   * then, most of all when Dragonglass's own calendar calls run beside this one at the start. So
   * anything but a whole answer is asked for once more, and only the second one counts.
   */
  private async list(timeMin: string, timeMax: string): Promise<unknown> {
    const { calendarEndpointUrl, calendarSecret } = this.shared();
    checkedEndpoint(calendarEndpointUrl);
    if (!calendarSecret) throw new Error("Enter the shared secret under Google Calendar in the Dragonglass settings.");
    try {
      const answer = await this.ask(timeMin, timeMax);
      if (isWhole(answer)) return answer;
      console.warn("Life Atlas: the calendar bridge gave no whole answer, asking again", bridgeErrors(answer));
    } catch (error) {
      console.warn("Life Atlas: the calendar bridge failed, asking again", error);
    }
    await new Promise((resolve) => window.setTimeout(resolve, ASK_AGAIN_MS));
    return this.ask(timeMin, timeMax);
  }

  private async ask(timeMin: string, timeMax: string): Promise<unknown> {
    const { calendarEndpointUrl, calendarSecret: secret } = this.shared();
    const url = checkedEndpoint(calendarEndpointUrl);
    const response = await requestUrl({
      url,
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({
        version: BRIDGE_VERSION,
        operation: "list",
        secret,
        calendarIds: this.calendarIds(),
        timeMin,
        timeMax,
      }),
      throw: false,
    });
    let json: unknown;
    try {
      json = response.json;
    } catch {
      json = null;
    }
    if (response.status === 404) {
      throw new Error("Apps Script deployment not found. Check the /exec URL and that the web app is deployed for Anyone.");
    }
    if (json === null || typeof json !== "object") {
      throw new Error(`The calendar bridge returned an unreadable response (${response.status}).`);
    }
    return json;
  }
}

interface BridgeAnswer {
  ok?: unknown;
  error?: unknown;
  calendars?: { error?: unknown }[];
}

/** Whether the bridge read every calendar it was asked for. */
function isWhole(answer: unknown): boolean {
  const { ok, calendars } = answer as BridgeAnswer;
  return ok === true && Array.isArray(calendars) && calendars.every((calendar) => !calendar?.error);
}

/** What the bridge said went wrong, without the events beside it. */
function bridgeErrors(answer: unknown): unknown[] {
  const { error, calendars } = answer as BridgeAnswer;
  return [error, ...(Array.isArray(calendars) ? calendars.map((calendar) => calendar?.error) : [])].filter(Boolean);
}

/** The deployed web-app URL, as Dragonglass checks it: https, script.google.com, ending in /exec. */
export function checkedEndpoint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Set the Apps Script URL under Google Calendar in the Dragonglass settings.");
  let endpoint: URL;
  try {
    endpoint = new URL(trimmed);
  } catch {
    throw new Error("The calendar bridge URL is invalid.");
  }
  if (endpoint.protocol !== "https:") throw new Error("The calendar bridge URL must use HTTPS.");
  if (endpoint.hostname !== "script.google.com" || !endpoint.pathname.includes("/macros/") || !/\/exec\/?$/.test(endpoint.pathname)) {
    throw new Error("Use the deployed Apps Script web-app URL ending in /exec, not the editor or /dev URL.");
  }
  return trimmed;
}
