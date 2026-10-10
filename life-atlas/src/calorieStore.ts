import { type App, Events, normalizePath, TFile } from "obsidian";
import type { CalorieEdit, CalorieLogJson, Core } from "./elm/core";
import { ensureFolder, parentFolder } from "./vault";

/**
 * The calorie log in memory, kept in step with the log file. Like TagStore,
 * the Elm core makes every decision (merging, timestamps, tombstones); this
 * class only moves text between it and the vault. Emits "changed" with the
 * affected days and whether the change was made here rather than arriving
 * from disk.
 */
export class CalorieStore extends Events {
  private log: CalorieLogJson = { entries: [], days: [] };

  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly path: () => string,
  ) {
    super();
  }

  /** The whole log, tombstones included. */
  current(): CalorieLogJson {
    return this.log;
  }

  override on(name: "changed", callback: (days: string[], local: boolean) => unknown): ReturnType<Events["on"]> {
    return super.on(name, callback as (...data: unknown[]) => unknown);
  }

  isLogFile(file: TFile): boolean {
    return file.path === normalizePath(this.path());
  }

  async load(): Promise<void> {
    const file = this.file();
    if (!file) return;
    const result = await this.core.call("loadCalories", { disk: await this.app.vault.read(file), local: this.log });
    this.replace(result.log, result.changedDays, false);
  }

  /**
   * Apply an edit merged with the file as it is on disk. If the file changes
   * while the core works (file sync), the merge is redone with the new text.
   */
  async edit(edit: CalorieEdit): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const file = this.file();
      const disk = file ? await this.app.vault.read(file) : null;
      const result = await this.core.call("editCalories", {
        disk,
        local: this.log,
        edit,
        now: Date.now(),
        newId: newEntryId(),
      });
      const current = this.file();
      if ((current ? await this.app.vault.read(current) : null) !== disk) continue;

      if (current) {
        await this.app.vault.modify(current, result.text);
      } else {
        const path = normalizePath(this.path());
        await ensureFolder(this.app, parentFolder(path));
        await this.app.vault.create(path, result.text);
      }
      this.replace(result.log, result.changedDays, true);
      return;
    }
    throw new Error("The calorie log keeps changing; try again in a moment.");
  }

  private replace(log: CalorieLogJson, changedDays: string[], local: boolean): void {
    this.log = log;
    if (changedDays.length > 0) this.trigger("changed", changedDays, local);
  }

  private file(): TFile | null {
    return this.app.vault.getFileByPath(normalizePath(this.path()));
  }
}

function newEntryId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
