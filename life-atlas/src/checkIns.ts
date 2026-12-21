import { type App, normalizePath, type TFile } from "obsidian";
import type { LifeAtlasSettings } from "./settings";
import { zoneEras } from "./zone";

/** What elm/src/Atlas/CheckIns.elm needs: see CheckIns.inputDecoder. */
export interface CheckInInput {
  text: string;
  zone: { start: number; offset: number }[];
}

const DAY = 86_400_000;

/**
 * Dragonglass's check-ins ("What to do next?"). Dragonglass writes the file; Life Atlas
 * only reads it, so there is nothing to merge here. Parsing is the Elm core's job.
 */
export class CheckInLog {
  constructor(
    private readonly app: App,
    private readonly settings: () => LifeAtlasSettings,
  ) {}

  isLogFile(file: TFile): boolean {
    const path = this.settings().checkInsFile;
    return path !== "" && file.path === normalizePath(path);
  }

  /** Null when turned off or without a file. */
  async input(from: number, to: number): Promise<CheckInInput | null> {
    const path = this.settings().checkInsFile;
    if (!path) return null;
    const file = this.app.vault.getFileByPath(normalizePath(path));
    if (!file) return null;
    return { text: await this.app.vault.cachedRead(file), zone: zoneEras(from - DAY, to + DAY) };
  }
}
