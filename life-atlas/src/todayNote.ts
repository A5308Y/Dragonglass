import { type App, normalizePath, stringifyYaml } from "obsidian";
import { ensureFolder, parentFolder } from "./vault";

/** Dragonglass reads this path too (its src/next-move/day-context.ts): change both together. */
export const TODAY_NOTE = "Life Atlas/Today.md";

const BODY =
  "Today's values from Life Atlas, here even on days without a daily note. " +
  "Dragonglass reads them. Life Atlas overwrites this note, so don't edit it.";

/**
 * Today's values as the properties of one note that is written over and over, so whoever needs
 * them (Dragonglass, for the sleep score) doesn't depend on a daily note. A note rather than
 * JSON: Obsidian keeps its properties at hand, and every kind of vault sync carries it.
 */
export async function writeTodayNote(app: App, day: string, values: Record<string, unknown>): Promise<void> {
  const text = `---\n${stringifyYaml({ day, ...values })}---\n${BODY}\n`;
  const path = normalizePath(TODAY_NOTE);
  const file = app.vault.getFileByPath(path);
  if (!file) {
    await ensureFolder(app, parentFolder(path));
    await app.vault.create(path, text);
  } else if ((await app.vault.read(file)) !== text) {
    await app.vault.modify(file, text);
  }
}
