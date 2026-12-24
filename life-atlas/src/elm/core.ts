import { ElmCore } from "obsidian-elm-kit";
import type { CheckInInput } from "../checkIns";
import type { LocationInput } from "../location";
import type { ScreenInput } from "../screen";
import { Elm } from "./compiled.js";

// JSON shapes exchanged with elm/src/Core.elm. Days are "YYYY-MM-DD", months "YYYY-MM".

export type OuraRecord = Record<string, unknown>;
export type CollectionName = "daily_sleep" | "sleep" | "daily_readiness" | "daily_activity" | "workout" | "session" | "heartrate";

export interface DayRange {
  start: string;
  end: string;
}

/** UTC offsets over a period, from src/zone.ts. */
export type ZoneEras = { start: number; offset: number }[];

/** A tag as stored in tags.json; times are "HH:MM" local wall-clock. */
export interface TagJson {
  id: string;
  type: string;
  day: string;
  start: string | null;
  end: string | null;
  note: string;
  updatedAt: number;
  deleted: boolean;
}

/** A tag as entered in the dialog; a null id means a new tag. */
export interface TagDraft {
  id: string | null;
  type: string;
  day: string;
  start: string | null;
  end: string | null;
  note: string;
}

/** A mood check-in as stored in moods.json; times are epoch ms. */
export interface MoodJson {
  id: string;
  at: number;
  /** 1 (low) … 5 (good). */
  mood: number;
  /** Feelings picked on the star, or words from before it, lower-case. */
  feelings: string[];
  /** How strong those from the star are, 1–10, by name. */
  strengths?: Record<string, number>;
  note: string;
  updatedAt: number;
  deleted: boolean;
}

export type MoodEdit = { save: Pick<MoodJson, "mood" | "feelings" | "strengths" | "note"> } | { remove: string };

interface MoodsResult {
  moods: MoodJson[];
  text: string;
}

/** A tag worth recording for a day, from Atlas.TagSuggestions; `time` is for reading, e.g. "19:00–22:00". */
export interface TagSuggestion {
  type: string;
  time: string;
  reason: string;
}

/** What the data of one day says about it; only the Elm side (Atlas.TagCues) looks inside. */
export interface DayCues {
  day: string;
  cues: unknown[];
}

export type TagEdit ={ save: TagDraft } | { remove: string };

/** The calorie log as Calories.Log encodes it; only the Elm side looks inside. */
export interface CalorieLogJson {
  entries: unknown[];
  days: unknown[];
}

/** An entry as logged in the calorie view; `loggedAt` is minutes after midnight. */
export interface CalorieDraft {
  day: string;
  food: string;
  grams: number;
  loggedOn: string;
  loggedAt: number | null;
}

export type CalorieEdit =
  | { add: CalorieDraft[] }
  | { remove: string }
  | { set: { day: string; field: "weight" | "active"; value: number | null } | { day: string; field: "comment"; value: string } }
  | { import: string };

/** What the analyses need from the calorie log: the log and the foods note. */
export interface FoodInput {
  log: CalorieLogJson;
  foods: { path: string; text: string | null };
}

interface CaloriesResult {
  log: CalorieLogJson;
  text: string;
  changedDays: string[];
}

interface TagsResult {
  tags: TagJson[];
  text: string;
  changedDays: string[];
}

export interface CoreApi {
  importPlan: {
    payload: {
      today: string;
      lastSyncDay: string | null;
      initialDays: number;
      overlapDays: number;
      /** The first day of the first month file, if there is one. */
      firstStoredDay: string | null;
      /** Collections added after the first version that were fetched back to that day. */
      backfilled: CollectionName[];
    };
    result: {
      window: DayRange;
      /** Each collection's own window; longer than `window` while it is fetched back to the first stored day. */
      windows: Record<CollectionName, DayRange>;
      /** The longest of them. */
      days: DayRange;
      months: string[];
      requests: { collection: CollectionName; params: Record<string, string> }[];
    };
  };
  applyMonth: {
    payload: {
      month: string;
      existing: string | null;
      windows: Record<CollectionName, DayRange>;
      fetched: Partial<Record<CollectionName, OuraRecord[]>>;
    };
    result: { text: string; changed: boolean };
  };
  dailyNoteChanges: {
    payload: {
      months: Record<string, string>;
      days: { day: string; frontmatter: unknown }[];
      tags: TagJson[];
      location: LocationInput | null;
      screen: ScreenInput | null;
      food: FoodInput | null;
      checkIns: CheckInInput | null;
    };
    result: { day: string; changes: Record<string, unknown> }[];
  };
  tagReport: {
    payload: {
      months: Record<string, string>;
      tags: TagJson[];
      range: DayRange;
      excluded: string[];
      checkInTag: string;
      baselineTaggedOnly: boolean;
      minNights: number;
      generated: string;
      location: LocationInput | null;
      screen: ScreenInput | null;
      food: FoodInput | null;
    };
    result: string;
  };
  dayReport: {
    payload: {
      months: Record<string, string>;
      today: string;
      generated: string;
      minDays: number;
      zone: ZoneEras;
      /** Properties as they are in the notes; an Action that doesn't read is skipped. */
      actions: {
        id: unknown;
        path: string;
        status: unknown;
        created: unknown;
        completed: unknown;
        context: unknown;
        mode: unknown;
        energy: unknown;
        estimate: unknown;
      }[];
      sittings: string;
      checkIns: string;
      moods: MoodJson[];
      usage: string[];
    };
    /** The note, and its numbers without titles, contexts or single days. */
    result: { note: string; summary: string };
  };
  mergeScreenLog: {
    payload: { existing: string | null; pmset: string; zone: { start: number; offset: number }[]; now: number };
    result: { text: string; changed: boolean };
  };
  weatherPlan: {
    payload: { today: string; window: DayRange; home: { latitude: number; longitude: number } };
    result: { requests: { url: string }[]; months: string[] };
  };
  applyWeather: {
    payload: { month: string; existing: string | null; responses: unknown[] };
    result: { text: string; changed: boolean };
  };
  calendarPlan: {
    payload: { zone: ZoneEras; today: string; window: DayRange };
    result: { range: DayRange; timeMin: string; timeMax: string; months: string[] };
  };
  applyCalendar: {
    payload: { zone: ZoneEras; range: DayRange; existing: Record<string, string | null>; response: unknown };
    result: {
      files: { month: string; text: string; changed: boolean }[];
      events: number;
      calendars: number;
      problems: string[];
    };
  };
  loadTags: {
    payload: { disk: string; local: TagJson[] };
    result: TagsResult;
  };
  editTags: {
    payload: { disk: string | null; local: TagJson[]; edit: TagEdit; now: number; newId: string };
    result: TagsResult;
  };
  loadMoods: {
    payload: { disk: string; local: MoodJson[] };
    result: MoodsResult;
  };
  editMoods: {
    payload: { disk: string | null; local: MoodJson[]; edit: MoodEdit; now: number; newId: string };
    result: MoodsResult;
  };
  suggestTags: {
    payload: { day: string; tags: TagJson[]; checkInTag: string; cues: DayCues[] };
    result: TagSuggestion[];
  };
  tagCues: {
    payload: {
      range: DayRange;
      months: Record<string, string>;
      /** Calendar month files; null when the calendar is off. */
      calendar: Record<string, string> | null;
      checkIns: CheckInInput | null;
      zone: ZoneEras;
      now: number;
    };
    result: DayCues[];
  };
  loadCalories: {
    payload: { disk: string; local: CalorieLogJson };
    result: CaloriesResult;
  };
  calorieCatalogSeed: {
    payload: null;
    result: { foods: string; presets: string };
  };
  editCalories: {
    payload: { disk: string | null; local: CalorieLogJson; edit: CalorieEdit; now: number; newId: string };
    result: CaloriesResult;
  };
}

/** The Elm core as an async function call per operation. */
export class Core extends ElmCore<CoreApi> {
  constructor() {
    super(Elm.Core.init().ports);
  }
}
