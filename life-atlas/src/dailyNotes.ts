import { type App, normalizePath, TFile } from "obsidian";
import type { CheckInLog } from "./checkIns";
import type { Core, FoodInput } from "./elm/core";
import { type LocationLog, startOfDay } from "./location";
import type { OuraData } from "./ouraData";
import type { ScreenLog } from "./screen";
import type { LifeAtlasSettings, SharedSettings } from "./domain/settings";
import type { TagStore } from "./tagStore";
import { ensureFolder, moment, parentFolder } from "./vault";

export type DailyNoteMode = "off" | "existing" | "create";

interface DailyNoteLocation {
  folder: string;
  format: string;
}

/**
 * Writes each day's headline numbers and tags into the daily note's
 * properties. Which values go where is decided by the Elm core; this finds
 * the notes and applies the changes.
 */
export class DailyNotes {
  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly settings: () => LifeAtlasSettings,
    private readonly shared: () => SharedSettings,
    private readonly data: OuraData,
    private readonly tags: TagStore,
    private readonly locationLog: LocationLog,
    private readonly screenLog: ScreenLog,
    private readonly food: () => Promise<FoodInput | null>,
    private readonly checkInLog: CheckInLog,
  ) {}

  enabled(): boolean {
    return this.settings().dailyNotes !== "off";
  }

  /** Returns how many notes were changed. */
  async update(days: readonly string[]): Promise<number> {
    if (!this.enabled() || days.length === 0) return 0;
    const location = this.location();
    const create = this.settings().dailyNotes === "create";

    const notes = new Map<string, { path: string; file: TFile | null }>();
    for (const day of days) {
      const path = notePath(day, location);
      const file = this.app.vault.getFileByPath(path);
      if (file || create) notes.set(day, { path, file });
    }
    if (notes.size === 0) return 0;
    const changes = await this.changes(
      [...notes].map(([day, { file }]) => ({
        day,
        frontmatter: file ? (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) : null,
      })),
    );

    for (const { day, changes: properties } of changes) {
      const note = notes.get(day)!;
      let file = note.file;
      if (!file) {
        await ensureFolder(this.app, parentFolder(note.path));
        file = await this.app.vault.create(note.path, "");
      }
      await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(properties)) {
          if (value === null) delete fm[key];
          else fm[key] = value;
        }
      });
    }
    return changes.length;
  }

  /** All of a day's values by property name, whether or not it has a note; null without any. */
  async values(day: string): Promise<Record<string, unknown> | null> {
    const changes = (await this.changes([{ day, frontmatter: null }]))[0]?.changes;
    return changes ? Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== null)) : null;
  }

  /** What the core would change in these days' properties; `frontmatter` is null without a note. */
  private async changes(days: { day: string; frontmatter: unknown }[]) {
    const sorted = days.map(({ day }) => day).sort();
    const from = startOfDay(sorted[0]!);
    const last = startOfDay(sorted[sorted.length - 1]!);
    return this.core.call("dailyNoteChanges", {
      months: await this.data.texts(sorted.map((d) => d.slice(0, 7))),
      days,
      tags: this.tags.all(),
      location: await this.locationLog.input(from, last + 86_400_000),
      screen: await this.screenLog.input(from, last + 2 * 86_400_000),
      food: await this.food(),
      // The check-ins of a day reach 4:00 the morning after.
      checkIns: await this.checkInLog.input(from, last + 2 * 86_400_000),
    });
  }

  /** The day a note stands for, if it is a daily note. */
  dayOfNote(file: TFile): string | null {
    const { folder, format } = this.location();
    const prefix = folder ? `${folder}/` : "";
    if (!file.path.startsWith(prefix) || file.extension !== "md") return null;
    const date = moment(file.path.slice(prefix.length, -".md".length), format, true);
    return date.isValid() ? date.format("YYYY-MM-DD") : null;
  }

  /** Dragonglass's settings, falling back to the core Daily notes plugin's. */
  private location(): DailyNoteLocation {
    const s = this.shared();
    const core = coreDailyNoteOptions(this.app);
    return {
      folder: (s.dailyNoteFolder || core?.folder || "").replace(/^\/+|\/+$/g, ""),
      format: s.dailyNoteFormat || core?.format || "YYYY-MM-DD",
    };
  }
}

function notePath(day: string, location: DailyNoteLocation): string {
  const name = moment(day, "YYYY-MM-DD").format(location.format);
  return normalizePath(location.folder ? `${location.folder}/${name}.md` : `${name}.md`);
}

/** Not public API, so read defensively. */
function coreDailyNoteOptions(app: App): { folder?: string; format?: string } | null {
  const internal = (app as unknown as { internalPlugins?: { getPluginById?(id: string): unknown } }).internalPlugins;
  const plugin = internal?.getPluginById?.("daily-notes") as
    | { enabled?: boolean; instance?: { options?: { folder?: string; format?: string } } }
    | undefined;
  return plugin?.enabled ? (plugin.instance?.options ?? null) : null;
}

/** Every day from `start` to `end`, both included. */
export function daysBetween(start: string, end: string): string[] {
  const days: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  for (let day = start; day <= end; ) {
    days.push(day);
    d.setUTCDate(d.getUTCDate() + 1);
    day = d.toISOString().slice(0, 10);
  }
  return days;
}
