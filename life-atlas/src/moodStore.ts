import { type App, normalizePath, type TFile } from "obsidian";
import type { Core, MoodJson } from "./elm/core";

/**
 * The mood check-ins from before there was one check-in dialog, read from their file and never
 * written: new ones go to Dragonglass's file. The file can still change through file sync.
 */
export class MoodStore {
  private moods: MoodJson[] = [];
  /** Loads one after the other, so none merges into a list another is replacing. */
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

  private inTurn(work: () => Promise<void>): Promise<void> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => undefined);
    return done;
  }

  private file(): TFile | null {
    return this.app.vault.getFileByPath(normalizePath(this.path()));
  }
}
