import { Modal, type App } from "obsidian";
import type { SittingSession } from "../domain/sitting";
import { sittingReport, type SittingReport } from "../domain/sitting-report";
import type { GtdServices } from "./services";

/** Milliseconds between two lines, between steps the Project had already taken, and before a new one. */
const LINE_MS = 230;
const STEP_MS = 65;
const NEW_STEP_MS = 420;

/** The end of a Sitting, for a theme that makes a moment of it (`report` in the theme). */
export function showSittingReport(services: GtdServices, session: SittingSession): void {
  const { projects, actions } = services.repository.index.getSnapshot();
  new SittingReportModal(services.app, sittingReport(session, projects, actions), services).open();
}

class SittingReportModal extends Modal {
  private readonly timers: number[] = [];

  constructor(app: App, private readonly report: SittingReport, private readonly services: GtdServices) {
    super(app);
  }

  onOpen(): void {
    const { report } = this;
    this.modalEl.addClass("dg-report-modal", "dg-button-scope");
    const content = this.contentEl;
    content.createEl("p", { cls: "dg-report-kicker", text: "Sitting report" });
    content.createEl("h2", { cls: "dg-report-title", text: report.title });
    const lines = content.createEl("dl", { cls: "dg-report-lines" });
    const rows = reportLines(report).map(({ label, value }) => {
      const row = lines.createDiv({ cls: "dg-report-line" });
      row.createEl("dt", { text: label });
      row.createEl("dd", { text: value });
      return row;
    });
    const steps: HTMLElement[] = [];
    if (report.progress) {
      const meter = content.createDiv({ cls: "dg-report-meter", attr: { "aria-hidden": "true" } });
      for (let index = 0; index < report.progress.steps; index += 1) steps.push(meter.createDiv({ cls: "dg-report-step" }));
    }
    const close = content.createEl("button", { cls: "mod-cta dg-report-close", text: "Continue" });
    close.addEventListener("click", () => this.close());
    this.timers.push(window.setTimeout(() => close.focus(), 0));
    this.reveal(rows, steps);
  }

  onClose(): void {
    for (const timer of this.timers) window.clearTimeout(timer);
    this.contentEl.empty();
  }

  /** The lines come up one by one, then the meter fills, and what this Sitting added comes last. */
  private reveal(rows: HTMLElement[], steps: HTMLElement[]): void {
    const before = this.report.progress?.before ?? 0;
    const after = this.report.progress?.after ?? 0;
    const still = activeWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let at = 0;
    const then = (wait: number, act: () => void): void => {
      if (still) return act();
      at += wait;
      this.timers.push(window.setTimeout(act, at));
    };
    for (const row of rows) then(LINE_MS, () => row.addClass("is-shown"));
    steps.slice(0, after).forEach((step, index) => then(index < before ? STEP_MS : NEW_STEP_MS, () => {
      step.addClass(index < before ? "is-done" : "is-new");
      if (!still) this.services.themes.cue("segment", index);
    }));
  }
}

function reportLines(report: SittingReport): { label: string; value: string }[] {
  const { progress } = report;
  return [
    { label: "Intention", value: report.intention },
    { label: "For", value: report.subject },
    { label: "Focused", value: `${report.focusedMinutes} of ${report.plannedMinutes} minutes` },
    ...(report.finished.length ? [{ label: "Done", value: report.finished.join(", ") }] : []),
    ...(progress ? [{ label: "Project", value: `${progress.done} of ${progress.total} Actions done` }] : []),
  ].filter(({ value }) => value);
}
