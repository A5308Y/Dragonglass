import { type App, moment as obsidianMoment, normalizePath, TFile } from "obsidian";

interface Moment {
  format(pattern: string): string;
  isValid(): boolean;
}

/** Obsidian's `moment` is typed as the module namespace here; it is the function at runtime. */
export const moment = (...args: [] | [input: string, format: string, strict?: boolean]): Moment =>
  (obsidianMoment as unknown as (...args: unknown[]) => Moment)(...args);

export async function ensureFolder(app: App, folder: string): Promise<void> {
  const normalized = normalizePath(folder);
  if (normalized === "/" || normalized === "") return;
  let path = "";
  for (const part of normalized.split("/")) {
    path = path ? `${path}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) throw new Error(`${path} is a file, expected a folder`);
    if (!existing) await app.vault.createFolder(path);
  }
}

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : "";
}

/** Today in the machine's time zone, as "YYYY-MM-DD". */
export function localDay(date: Date = new Date()): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Writes a generated note over its last version and opens it, in the current tab or a new one. */
export async function openReport(app: App, reportFile: string, markdown: string, newTab: boolean): Promise<void> {
  const path = normalizePath(reportFile);
  let file = app.vault.getFileByPath(path);
  if (file) {
    await app.vault.modify(file, markdown);
  } else {
    await ensureFolder(app, parentFolder(path));
    file = await app.vault.create(path, markdown);
  }
  await app.workspace.getLeaf(newTab ? "tab" : false).openFile(file);
}
