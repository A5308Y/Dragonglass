import { ItemView, Notice } from "obsidian";
import { Elm, type CaloriesOut, type CaloriesPorts, type ElmApp } from "../elm/compiled.js";
import type { CalorieEdit } from "../elm/core";
import type { LifeAtlas } from "../life-atlas";
import { localDay } from "../vault";

export const CALORIES_VIEW = "atlas-calories";

/** Oura months sent for active calories: the analysis reaches back about half a year. */
const OURA_MONTHS_BACK = 7;

/** Hosts the Elm calorie log (elm/src/CaloriesView.elm) and saves its edits. */
export class CaloriesView extends ItemView {
  private elm: ElmApp<CaloriesPorts> | null = null;
  private monthsToken = 0;
  private catalogToken = 0;

  constructor(
    leaf: ConstructorParameters<typeof ItemView>[0],
    private readonly plugin: LifeAtlas,
  ) {
    super(leaf);
  }

  override getViewType(): string {
    return CALORIES_VIEW;
  }

  override getDisplayText(): string {
    return "Calorie log";
  }

  override getIcon(): string {
    return "utensils";
  }

  override async onOpen(): Promise<void> {
    this.contentEl.addClass("atlas-calories-host");
    const node = this.contentEl.createDiv();
    const elm = Elm.CaloriesView.init({ node });
    this.elm = elm;
    this.plugin.dragonglass.themed(this);

    const fromElm = (msg: CaloriesOut) => void this.save(msg as CalorieEdit);
    elm.ports.caloriesOut.subscribe(fromElm);
    this.register(() => elm.ports.caloriesOut.unsubscribe(fromElm));

    this.registerEvent(this.plugin.calories.on("changed", () => this.sendLog()));
    this.sendLog();
    try {
      await this.plugin.calorieCatalog.ensure();
    } catch (e) {
      console.error("Oura: could not create the foods and presets notes", e);
      new Notice(`Could not create the foods and presets notes: ${(e as Error).message}`, 10_000);
    }
    await this.refreshCatalog();
    await this.refreshOura();
  }

  /** The foods and presets notes; the latest call wins. */
  async refreshCatalog(): Promise<void> {
    const elm = this.elm;
    if (!elm) return;
    const token = ++this.catalogToken;
    const catalog = await this.plugin.calorieCatalog.read();
    if (token === this.catalogToken) elm.ports.caloriesIn.send({ catalog });
  }

  sendLog(): void {
    this.elm?.ports.caloriesIn.send({ log: this.plugin.calories.current() });
  }

  /** Oura's month files for the recent months; the latest call wins. */
  async refreshOura(): Promise<void> {
    const elm = this.elm;
    if (!elm) return;
    const token = ++this.monthsToken;
    const now = new Date();
    const months = Array.from({ length: OURA_MONTHS_BACK + 1 }, (_, i) =>
      localDay(new Date(now.getFullYear(), now.getMonth() - i, 1)).slice(0, 7),
    );
    const texts = await this.plugin.data.texts(months);
    if (token === this.monthsToken) elm.ports.caloriesIn.send({ months: texts });
  }

  private async save(edit: CalorieEdit): Promise<void> {
    try {
      await this.plugin.calories.edit(edit);
      // Also when nothing changed, so the view stops waiting for the save.
      this.sendLog();
    } catch (e) {
      console.error("Oura: could not save the calorie log", e);
      const message = `Could not save: ${(e as Error).message}`;
      new Notice(message, 10_000);
      this.elm?.ports.caloriesIn.send({ error: message });
    }
  }
}
