import { type App, normalizePath, requestUrl } from "obsidian";
import type { Core, DayRange } from "./elm/core";
import type { LifeAtlasSettings } from "./domain/settings";
import { ensureFolder } from "./vault";

/**
 * Hourly radiation and cloud cover at home from Open-Meteo, stored as
 * Life Atlas/weather/YYYY-MM.json. Which requests to make and how to merge them is
 * the Elm core's job (Atlas.Weather). Sends only the rounded home coordinates.
 */
export class WeatherData {
  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly settings: () => LifeAtlasSettings,
  ) {}

  /** Fetches the window; returns the number of month files changed. Does nothing without home coordinates. */
  async sync(today: string, window: DayRange): Promise<number> {
    const { homeLatitude: latitude, homeLongitude: longitude, weatherFolder } = this.settings();
    if (latitude === null || longitude === null) return 0;

    const plan = await this.core.call("weatherPlan", { today, window, home: { latitude, longitude } });
    const responses: unknown[] = [];
    for (const request of plan.requests) {
      const response = await requestUrl({ url: request.url, throw: false });
      if (response.status >= 400) {
        const reason = (response.json as { reason?: string } | null)?.reason ?? response.text.slice(0, 200);
        throw new Error(`Open-Meteo ${response.status}: ${reason}`);
      }
      responses.push(response.json);
    }

    await ensureFolder(this.app, weatherFolder);
    let changed = 0;
    for (const month of plan.months) {
      const path = normalizePath(`${weatherFolder}/${month}.json`);
      const file = this.app.vault.getFileByPath(path);
      const existing = file ? await this.app.vault.read(file) : null;
      const result = await this.core.call("applyWeather", { month, existing, responses });
      if (!result.changed) continue;
      if (file) await this.app.vault.modify(file, result.text);
      else await this.app.vault.create(path, result.text);
      changed++;
    }
    return changed;
  }

  /** Texts of the weather files for the UTC months touching [from, to). */
  async texts(from: number, to: number): Promise<Record<string, string>> {
    const months = new Set<string>();
    for (let t = from; t < to + 86_400_000; t += 86_400_000) months.add(new Date(t).toISOString().slice(0, 7));
    const result: Record<string, string> = {};
    for (const month of months) {
      const file = this.app.vault.getFileByPath(normalizePath(`${this.settings().weatherFolder}/${month}.json`));
      if (file) result[month] = await this.app.vault.cachedRead(file);
    }
    return result;
  }

  isWeatherFile(file: { path: string }): boolean {
    return file.path.startsWith(`${normalizePath(this.settings().weatherFolder)}/`);
  }
}
