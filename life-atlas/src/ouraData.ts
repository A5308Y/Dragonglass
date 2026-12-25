import { type App, normalizePath, TFile, TFolder } from "obsidian";

const MONTH_FILE_RE = /^(\d{4}-\d{2})\.json$/;

/** Raw text of the month files; parsing is the Elm core's job. */
export class OuraData {
  constructor(
    private readonly app: App,
    private readonly folder: () => string,
  ) {}

  /** Months that have a file, oldest first. */
  months(): string[] {
    const folder = this.app.vault.getAbstractFileByPath(normalizePath(this.folder()));
    if (!(folder instanceof TFolder)) return [];
    return folder.children
      .flatMap((f) => (f instanceof TFile ? [MONTH_FILE_RE.exec(f.name)?.[1]] : []))
      .filter((m): m is string => m !== undefined)
      .sort();
  }

  /** Texts of the given months that exist. */
  async texts(months: Iterable<string>): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    for (const month of new Set(months)) {
      const file = this.app.vault.getFileByPath(normalizePath(`${this.folder()}/${month}.json`));
      if (file) result[month] = await this.app.vault.cachedRead(file);
    }
    return result;
  }

  isDataFile(file: TFile): boolean {
    return file.path === normalizePath(`${this.folder()}/${file.name}`) && MONTH_FILE_RE.test(file.name);
  }
}
