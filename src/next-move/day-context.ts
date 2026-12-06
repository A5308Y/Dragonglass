import { TFile, moment, normalizePath, type App } from "obsidian";
import { healthFromProperties, type DayHealth } from "../domain/check-in";
import { parseListNote, type ListNote, type NextMoveSettings } from "../domain/next-move";
import { isPathInDirectory } from "../utils/path";

/**
 * Today's health values, read from the properties Life Atlas writes into the daily note (Oura,
 * meals, time outside). Dragonglass doesn't talk to Oura itself; without the note, or without
 * Life Atlas, there are simply no values.
 */
export function readDayHealth(app: App, settings: NextMoveSettings, today: string): DayHealth {
  const path = dailyNotePath(app, settings, today);
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return {};
  return healthFromProperties(app.metadataCache.getFileCache(file)?.frontmatter);
}

/** The notes in the lists folder, each read for its open list lines. */
export async function readListNotes(app: App, settings: NextMoveSettings): Promise<ListNote[]> {
  const directory = settings.listsDirectory;
  const files = app.vault.getMarkdownFiles()
    .filter((file) => isPathInDirectory(file.path, directory))
    .sort((left, right) => left.path.localeCompare(right.path));
  const notes: ListNote[] = [];
  for (const file of files) {
    const note = parseListNote(file.path, await app.vault.cachedRead(file), app.metadataCache.getFileCache(file)?.frontmatter);
    if (note.items.length) notes.push(note);
  }
  return notes;
}

export function isListNote(path: string, settings: NextMoveSettings): boolean {
  return path.endsWith(".md") && isPathInDirectory(path, settings.listsDirectory);
}

/** Where today's daily note is: the settings here, else the core Daily notes plugin's, as Life Atlas does it. */
function dailyNotePath(app: App, settings: NextMoveSettings, day: string): string {
  const core = coreDailyNoteOptions(app);
  const folder = (settings.dailyNoteFolder || core?.folder || "").replace(/^\/+|\/+$/g, "");
  const format = settings.dailyNoteFormat || core?.format || "YYYY-MM-DD";
  // Obsidian's `moment` is typed as the module namespace here; it is the function at runtime.
  const parse = moment as unknown as (input: string, format: string) => { format(pattern: string): string };
  const name = parse(day, "YYYY-MM-DD").format(format);
  return normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
}

/** Not public API, so read defensively. */
function coreDailyNoteOptions(app: App): { folder?: string; format?: string } | null {
  const internal = (app as unknown as { internalPlugins?: { getPluginById?(id: string): unknown } }).internalPlugins;
  const plugin = internal?.getPluginById?.("daily-notes") as
    | { enabled?: boolean; instance?: { options?: { folder?: string; format?: string } } }
    | undefined;
  return plugin?.enabled ? (plugin.instance?.options ?? null) : null;
}
