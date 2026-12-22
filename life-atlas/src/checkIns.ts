import { type App, normalizePath, type TFile } from "obsidian";
import type { MoodJson } from "./elm/core";
import type { MoodStore } from "./moodStore";
import type { LifeAtlasSettings } from "./settings";
import { zoneEras } from "./zone";

/** What elm/src/Atlas/CheckIns.elm needs: see CheckIns.inputDecoder. */
export interface CheckInInput {
  /** Dragonglass's file; empty without one. */
  text: string;
  moods: MoodJson[];
  zone: { start: number; offset: number }[];
}

const DAY = 86_400_000;

/**
 * Dragonglass's check-ins ("What to do next?") with Life Atlas's own mood check-ins beside them.
 * Dragonglass writes its file; Life Atlas only reads it, so there is nothing to merge here.
 * Parsing is the Elm core's job.
 */
export class CheckInLog {
  constructor(
    private readonly app: App,
    private readonly settings: () => LifeAtlasSettings,
    private readonly moods: MoodStore,
  ) {}

  isLogFile(file: TFile): boolean {
    const path = this.settings().checkInsFile;
    return path !== "" && file.path === normalizePath(path);
  }

  /** Null when there are neither check-ins (turned off, or no file) nor moods. */
  async input(from: number, to: number): Promise<CheckInInput | null> {
    const path = this.settings().checkInsFile;
    const file = path ? this.app.vault.getFileByPath(normalizePath(path)) : null;
    const moods = this.moods.all();
    if (!file && moods.length === 0) return null;
    return { text: file ? await this.app.vault.cachedRead(file) : "", moods, zone: zoneEras(from - DAY, to + DAY) };
  }
}
