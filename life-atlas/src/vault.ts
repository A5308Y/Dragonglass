import { type App, normalizePath, TFile } from "obsidian";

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
