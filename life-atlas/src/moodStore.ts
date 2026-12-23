import { type App, normalizePath, type TFile } from "obsidian";
import type { Core, MoodEdit, MoodJson } from "./elm/core";
import { ensureFolder, parentFolder } from "./vault";

/**
 * The mood check-ins in memory, kept in step with their file. Like `TagStore`, this only moves
 * text between the vault and the Elm core, which merges it. The timeline and daily notes follow
 * the file itself (`onFileChange` in main.ts), whichever device wrote it.
 */
export class MoodStore {
  private moods: MoodJson[] = [];
  /** Loads and edits one after the other, so none works from a list another is replacing. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly path: () => string,
  ) {}

  /** Live check-ins, oldest first. */
  all(): MoodJson[] {
    return this.moods.filter((m) => !m.deleted);
  }

  isMoodFile(file: TFile): boolean {
    return file.path === normalizePath(this.path());
  }

  load(): Promise<void> {
    return this.inTurn(async () => {
      const file = this.file();
      if (!file) return;
      const result = await this.core.call("loadMoods", { disk: await this.app.vault.read(file), local: this.moods });
      this.moods = result.moods;
    });
  }

  /**
   * Apply an edit merged with the file as it is on disk. If the file changes while the core
   * works (file sync), the merge is redone with the new text.
   */
  edit(edit: MoodEdit): Promise<void> {
    const now = Date.now();
    const newId = crypto.randomUUID();
    return this.inTurn(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const file = this.file();
        const disk = file ? await this.app.vault.read(file) : null;
        const result = await this.core.call("editMoods", { disk, local: this.moods, edit, now, newId });
        const current = this.file();
        if ((current ? await this.app.vault.read(current) : null) !== disk) continue;

        if (current) {
          await this.app.vault.modify(current, result.text);
        } else {
          const path = normalizePath(this.path());
          await ensureFolder(this.app, parentFolder(path));
          await this.app.vault.create(path, result.text);
        }
        this.moods = result.moods;
        return;
      }
      throw new Error("The moods file keeps changing; try again in a moment.");
    });
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => undefined);
    return done;
  }

  private file(): TFile | null {
    return this.app.vault.getFileByPath(normalizePath(this.path()));
  }
}
