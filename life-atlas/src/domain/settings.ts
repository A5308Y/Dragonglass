import type { DailyNoteMode } from "../dailyNotes";
import type { CollectionName } from "../elm/core";
import { DEFAULT_SCOPES } from "./oauth";

/** Kept in `life-atlas.json` beside Dragonglass's own settings file, so an import never rewrites the GTD settings. */
export interface LifeAtlasSettings {
  /** Whether this part of Dragonglass runs at all. */
  enabled: boolean;
  /** Names of entries in Obsidian's secret storage, not the values. */
  clientIdSecret: string;
  clientSecretSecret: string;
  redirectUri: string;
  scopes: string;
  dataFolder: string;
  tagsFile: string;
  caloriesFile: string;
  foodsFile: string;
  presetsFile: string;
  /** Life Atlas's own mood check-ins. */
  moodsFile: string;
  /** Marks a day as reviewed when nothing happened; no row of its own in the report. */
  checkInTag: string;
  tagReminder: boolean;
  /** Morning time for the reminder about yesterday, "HH:MM". */
  yesterdayReminderTime: string;
  lastReminderDay: string | null;
  locationLog: string;
  trackScreen: boolean;
  screenLog: string;
  weatherFolder: string;
  /** Home coordinates, for sunrise and sunset; null when not set. */
  homeLatitude: number | null;
  homeLongitude: number | null;
  /** Google Calendar events in the timeline, read through the bridge set up in Dragonglass's settings. */
  calendarEnabled: boolean;
  /** The timeline's calendars where they differ from the ones "What to do next?" reads; empty uses those. */
  calendarIds: string[];
  calendarFolder: string;
  /**
   * The secret-storage entry the separate plugin read the bridge's secret from. A device whose
   * Dragonglass has no secret yet takes it from there (`CalendarSecret`).
   */
  calendarSecretName: string;
  dailyNotes: DailyNoteMode;
  reportFile: string;
  dayReportFile: string;
  excludedTags: string[];
  baselineTaggedOnly: boolean;
  minNights: number;
  autoSync: boolean;
  initialDays: number;
  overlapDays: number;
  lastSyncDay: string | null; // "YYYY-MM-DD"
  /** Collections added after the first version whose earlier days have been fetched. */
  backfilled: CollectionName[];
  tokenExpiresAt: number | null;
}

/** What Life Atlas takes from Dragonglass's settings instead of asking for it a second time. */
export interface SharedSettings {
  checkInsFile: string;
  sittingsFile: string;
  usageFolder: string;
  calendarEndpointUrl: string;
  calendarSecret: string;
  calendarIds: readonly string[];
  /** Empty: use the core Daily notes plugin's folder and format. */
  dailyNoteFolder: string;
  dailyNoteFormat: string;
}

export const DEFAULT_SETTINGS: LifeAtlasSettings = {
  enabled: false,
  clientIdSecret: "",
  clientSecretSecret: "",
  redirectUri: "http://localhost:8723/callback",
  scopes: DEFAULT_SCOPES,
  dataFolder: "Life Atlas/data",
  tagsFile: "Life Atlas/tags.json",
  caloriesFile: "Life Atlas/calories.json",
  foodsFile: "Life Atlas/Foods.md",
  presetsFile: "Life Atlas/Presets.md",
  moodsFile: "Life Atlas/moods.json",
  checkInTag: "nothing notable",
  tagReminder: true,
  yesterdayReminderTime: "09:00",
  lastReminderDay: null,
  locationLog: "Life Atlas/location.log",
  trackScreen: true,
  screenLog: "Life Atlas/screen-mac.log",
  weatherFolder: "Life Atlas/weather",
  homeLatitude: null,
  homeLongitude: null,
  calendarEnabled: false,
  calendarIds: [],
  calendarFolder: "Life Atlas/calendar",
  calendarSecretName: "",
  dailyNotes: "existing",
  reportFile: "Life Atlas/Sleep report.md",
  dayReportFile: "Life Atlas/Day report.md",
  excludedTags: [],
  baselineTaggedOnly: false,
  minNights: 8,
  autoSync: true,
  initialDays: 30,
  overlapDays: 7,
  lastSyncDay: null,
  backfilled: [],
  tokenExpiresAt: null,
};

/** Known settings only, so renamed or removed ones drop out of the file on the next save. */
export function parseSettings(saved: unknown): LifeAtlasSettings {
  const known = Object.fromEntries(Object.entries(record(saved)).filter(([key]) => key in DEFAULT_SETTINGS));
  const settings = { ...DEFAULT_SETTINGS, ...(known as Partial<LifeAtlasSettings>) };
  // The tag report became the sleep report; only the old default path moves.
  if (settings.reportFile === "Life Atlas/Tag report.md") settings.reportFile = DEFAULT_SETTINGS.reportFile;
  return settings;
}

/** The settings both had, as Dragonglass has them before Life Atlas moves in. */
export interface DragonglassSide {
  calendarEndpointUrl: string;
  calendarIds: readonly string[];
  dailyNoteFolder: string;
  dailyNoteFormat: string;
}

/**
 * Takes over the settings file of the separate Life Atlas plugin. What both plugins asked for ends up
 * once, in Dragonglass's settings: `shared` is what to write there.
 */
export function importSeparatePlugin(
  saved: unknown,
  dragonglass: DragonglassSide,
): { settings: LifeAtlasSettings; shared: DragonglassSide } {
  const old = record(saved);
  const text = (key: string) => (typeof old[key] === "string" ? old[key].trim() : "");
  const oldIds = Array.isArray(old.calendarIds) ? old.calendarIds.filter((id): id is string => typeof id === "string") : ["primary"];
  return {
    settings: {
      ...parseSettings(old),
      enabled: true,
      calendarIds: sameCalendars(oldIds, dragonglass.calendarIds) ? [] : oldIds,
      calendarSecretName: text("calendarSecretName"),
    },
    shared: {
      calendarEndpointUrl: dragonglass.calendarEndpointUrl || text("calendarEndpointUrl"),
      calendarIds: dragonglass.calendarIds,
      // Life Atlas writes the notes and Dragonglass only reads them, so its place is the right one.
      dailyNoteFolder: text("dailyNoteFolder") || dragonglass.dailyNoteFolder,
      dailyNoteFormat: text("dailyNoteFormat") || dragonglass.dailyNoteFormat,
    },
  };
}

function sameCalendars(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
