import { type App, normalizePath, type TFile } from "obsidian";
import type { CalorieLogJson, Core, FoodInput } from "./elm/core";
import type { CatalogFile } from "./elm/compiled.js";
import type { LifeAtlasSettings } from "./domain/settings";
import { ensureFolder, parentFolder } from "./vault";

/**
 * The foods and presets notes. Their text goes to the Elm side as it is; this
 * class only finds them and, for a vault that has neither yet, creates them
 * from the lists that used to be built in.
 */
export class CalorieCatalog {
  constructor(
    private readonly app: App,
    private readonly core: Core,
    private readonly settings: () => LifeAtlasSettings,
  ) {}

  isCatalogFile(file: TFile): boolean {
    const s = this.settings();
    return file.path === normalizePath(s.foodsFile) || file.path === normalizePath(s.presetsFile);
  }

  /**
   * Creates a missing note from the seed. Only when both are missing: if just
   * one was deleted or renamed on purpose, bringing it back would be a surprise.
   */
  async ensure(): Promise<void> {
    const s = this.settings();
    const paths = [normalizePath(s.foodsFile), normalizePath(s.presetsFile)];
    if (paths.some((path) => this.app.vault.getAbstractFileByPath(path))) return;
    const seed = await this.core.call("calorieCatalogSeed", null);
    const texts = [seed.foods, seed.presets];
    for (const [i, path] of paths.entries()) {
      await ensureFolder(this.app, parentFolder(path));
      await this.app.vault.create(path, texts[i]!);
    }
  }

  /** For the timeline, notes and report; null without anything logged. */
  async foodInput(log: CalorieLogJson): Promise<FoodInput | null> {
    if (log.entries.length === 0) return null;
    return { log, foods: await this.file(this.settings().foodsFile) };
  }

  async read(): Promise<{ foods: CatalogFile; presets: CatalogFile }> {
    const s = this.settings();
    return { foods: await this.file(s.foodsFile), presets: await this.file(s.presetsFile) };
  }

  private async file(path: string): Promise<CatalogFile> {
    const normalized = normalizePath(path);
    const file = this.app.vault.getFileByPath(normalized);
    return { path: normalized, text: file ? await this.app.vault.cachedRead(file) : null };
  }
}
