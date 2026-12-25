import { type App, normalizePath, TFile } from "obsidian";
import type { LifeAtlasSettings } from "./domain/settings";
import type { WeatherData } from "./weather";
import { zoneEras } from "./zone";

/** What elm/src/Atlas/Location.elm needs: see Location.inputDecoder. */
export interface LocationInput {
  log: string;
  home: { latitude: number; longitude: number } | null;
  zone: { start: number; offset: number }[];
  now: number;
  /** Weather month files by "YYYY-MM", for the light estimate. */
  weather: Record<string, string>;
}

/** The iPhone's arrive/leave log; turning it into home/outside is the Elm core's job. */
export class LocationLog {
  constructor(
    private readonly app: App,
    private readonly settings: () => LifeAtlasSettings,
    private readonly weather: WeatherData,
  ) {}

  isLogFile(file: TFile): boolean {
    return file.path === normalizePath(this.settings().locationLog);
  }

  /** Null when there is no log yet, so nothing location-based is shown or written. */
  async input(from: number, to: number): Promise<LocationInput | null> {
    const file = this.app.vault.getFileByPath(normalizePath(this.settings().locationLog));
    if (!file) return null;
    const { homeLatitude: latitude, homeLongitude: longitude } = this.settings();
    return {
      log: await this.app.vault.cachedRead(file),
      home: latitude !== null && longitude !== null ? { latitude, longitude } : null,
      // A day's margin either side for days that start or end around a DST change.
      zone: zoneEras(from - 86_400_000, to + 86_400_000),
      now: Date.now(),
      weather: await this.weather.texts(from - 86_400_000, to + 86_400_000),
    };
  }
}

/** Local midnight of a "YYYY-MM-DD" day, in epoch ms. */
export function startOfDay(day: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getTime();
}
