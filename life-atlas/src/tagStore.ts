import { type App, Events, normalizePath, TFile } from "obsidian";
import type { Core, TagEdit, TagJson } from "./elm/core";
import { ensureFolder, parentFolder } from "./vault";

/**
 * The tags in memory, kept in step with the tags file. All decisions (merging,
 * timestamps, tombstones) are made by the Elm core; this class only moves text
 * between it and the vault. Emits "changed" with the affected days and whether
 * the change was made here rather than arriving from disk.
 */
export class TagStore extends Events {
  private tags: TagJson[] = [];

  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly path: () => string,
  ) {
    super();
  }

  /** Live tags. */
  all(): TagJson[] {
    return this.tags.filter((t) => !t.deleted);
  }

  override on(name: "changed", callback: (days: string[], local: boolean) => unknown): ReturnType<Events["on"]> {
    return super.on(name, callback as (...data: unknown[]) => unknown);
  }

  isTagFile(file: TFile): boolean {
    return file.path === normalizePath(this.path());
  }

  async load(): Promise<void> {
    const file = this.file();
    if (!file) return;
    const result = await this.core.call("loadTags", { disk: await this.app.vault.read(file), local: this.tags });
    this.replace(result.tags, result.changedDays, false);
  }

  /**
   * Apply an edit merged with the file as it is on disk. If the file changes
   * while the core works (file sync), the merge is redone with the new text.
   */
  async edit(edit: TagEdit): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const file = this.file();
      const disk = file ? await this.app.vault.read(file) : null;
      const result = await this.core.call("editTags", {
        disk,
        local: this.tags,
        edit,
        now: Date.now(),
        newId: newTagId(),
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
      this.replace(result.tags, result.changedDays, true);
      return;
    }
    throw new Error("The tags file keeps changing; try again in a moment.");
  }

  private replace(tags: TagJson[], changedDays: string[], local: boolean): void {
    this.tags = tags;
    if (changedDays.length > 0) this.trigger("changed", changedDays, local);
  }

  private file(): TFile | null {
    return this.app.vault.getFileByPath(normalizePath(this.path()));
  }
}

function newTagId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
