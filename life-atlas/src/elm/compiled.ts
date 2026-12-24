// The compiled Elm programs (`.generated/elm-runtime.js`, written by `obsidian-elm build-elm`),
// with the messages each port carries. The generated declarations type every port as
// `unknown`; these say what this plugin's programs actually send and expect.
import type { ElmApp, InPort, OutPort } from "obsidian-elm-kit";
import { Elm as compiled } from "../../.generated/elm-runtime.js";

export type { ElmApp, InPort, OutPort };

export interface CorePorts {
  requests: InPort<{ id: number; op: string; payload: unknown }>;
  responses: OutPort<{ id: number; ok?: unknown; error?: string }>;
}

export interface TagDialogPorts {
  /** `cues` asks for what the data up to that day says about the days. */
  tagDialogOut: OutPort<{ save?: unknown; remove?: string; cues?: string }>;
  tagDialogIn: InPort<{ tags: unknown[] } | { cues: unknown[] } | { saved: true } | { error: string }>;
}

export type MoodDialogOut = { save: { mood: number; feelings: string[]; note: string } } | { remove: string };

export interface MoodDialogPorts {
  moodDialogOut: OutPort<MoodDialogOut>;
  moodDialogIn: InPort<{ moods: unknown[] } | { error: string }>;
}

export type TimelineOut =
  | { navigate: string }
  | { pan: string }
  | { today: null }
  | { hidden: string[] }
  | { add: string }
  | { edit: string }
  | { tag: { day: string; time: string } };

export interface TimelinePorts {
  timelineOut: OutPort<TimelineOut>;
  timelineIn: InPort<
    | { width: number }
    | { hidden: string[] }
    /** How fresh the imported data is (src/domain/freshness.ts); null when nothing was imported here. */
    | { fresh: { text: string; problem: boolean } | null }
    | {
        data: {
          day: string;
          today: string;
          zone: { start: number; offset: number }[];
          months: Record<string, string>;
          tags: unknown[];
          location: unknown;
          locationPath: string;
          screen: unknown;
          food: unknown;
          /** Dragonglass's check-ins file, the mood check-ins and the zone; null without either. */
          checkIns: unknown;
          /** Calendar month files; null when the calendar is off. */
          calendar: Record<string, string> | null;
        };
      }
  >;
}

export interface CatalogFile {
  path: string;
  text: string | null;
}

export type CaloriesOut = { add: unknown[] } | { remove: string } | { set: unknown };

export interface CaloriesPorts {
  caloriesOut: OutPort<CaloriesOut>;
  caloriesIn: InPort<
    | { log: unknown }
    | { months: Record<string, string> }
    | { catalog: { foods: CatalogFile; presets: CatalogFile } }
    | { error: string }
  >;
}

export const Elm = compiled as unknown as {
  Core: { init(options?: { flags?: unknown }): ElmApp<CorePorts> };
  TagDialog: { init(options: { node: HTMLElement; flags: unknown }): ElmApp<TagDialogPorts> };
  MoodDialog: { init(options: { node: HTMLElement; flags: unknown }): ElmApp<MoodDialogPorts> };
  TimelineView: { init(options: { node: HTMLElement; flags: { width: number; touch: boolean } }): ElmApp<TimelinePorts> };
  CaloriesView: { init(options: { node: HTMLElement }): ElmApp<CaloriesPorts> };
};
