import { Modal, type App } from "obsidian";
import { focusedTime, projectStory, type ProjectStory } from "../domain/project-story";
import { displayDate, localDate } from "../utils/date";
import { DoneChime } from "./done-chime";
import { throwConfetti } from "./confetti";
import { decodeDigits, showHologram } from "./hologram";
import { projectImageUrl } from "./image-input";
import type { GtdServices } from "./services";

/**
 * The moment after a Project is completed from a view: its cover and the story of what it took.
 * A single Action gets the board's moment; a finished outcome deserves a bigger one.
 */
export function showProjectFinished(services: GtdServices, projectId: string): void {
  const snapshot = services.repository.index.getSnapshot();
  const project = snapshot.projectsById.get(projectId);
  if (!project) return;
  const story = projectStory(projectId, snapshot.projects, snapshot.actions, services.finishedSittings(), localDate());
  const image = projectImageUrl(services.app, project, services.getSettings().defaultProjectImage);
  const themed = !!services.themes && services.themes.current !== "plain";
  const chime = new DoneChime();
  new ProjectFinishedModal(services.app, story, image || (themed && services.themes?.sunrise) || "", themed, () => chime.close()).open();
  if (!services.themes?.playFinish() && services.getSettings().doneSound) chime.playFinale();
}

class ProjectFinishedModal extends Modal {
  /** What ends the parts of the flourish that are still running. */
  private effects: (() => void)[] = [];

  constructor(
    app: App,
    private readonly story: ProjectStory,
    private readonly image: string,
    private readonly themed: boolean,
    private readonly closed: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { story } = this;
    this.modalEl.addClass("dg-finished-modal", "dg-button-scope");
    const content = this.contentEl;
    if (this.image) content.createDiv({ cls: "dg-finished-cover" }).createEl("img", { attr: { src: this.image, alt: "" } });
    const body = content.createDiv({ cls: "dg-finished-body" });
    const check = body.createDiv({ cls: "dg-finished-check", text: "✓", attr: { "aria-hidden": "true" } });
    body.createEl("p", { cls: "dg-finished-kicker", text: "Project completed" });
    body.createEl("h2", { cls: "dg-finished-title", text: story.title });
    const facts = body.createEl("ul", { cls: "dg-finished-facts" });
    for (const [index, fact] of storyFacts(story).entries()) {
      const item = facts.createEl("li");
      item.style.setProperty("--dg-finished-step", String(index));
      const value = item.createSpan({ cls: "dg-finished-fact-value", text: fact.value });
      if (this.themed) this.effects.push(decodeDigits(value, 500 + index * 140));
      item.createSpan({ cls: "dg-finished-fact-label", text: fact.label });
    }
    const path = storyPath(story);
    if (path) body.createEl("p", { cls: "dg-finished-path", text: path });
    const close = body.createEl("button", { cls: "mod-cta", text: "Close" });
    close.addEventListener("click", () => this.close());
    window.setTimeout(() => close.focus(), 0);
    this.effects.push(this.themed ? showHologram(this.containerEl, check) : throwConfetti(this.containerEl));
  }

  onClose(): void {
    for (const stop of this.effects) stop();
    this.closed();
    this.contentEl.empty();
  }
}

function storyFacts(story: ProjectStory): { value: string; label: string }[] {
  const facts: { value: string; label: string }[] = [];
  if (story.days !== null) facts.push({ value: String(story.days), label: story.days === 1 ? "day" : "days" });
  facts.push({ value: String(story.actionsDone), label: story.actionsDone === 1 ? "Action done" : "Actions done" });
  if (story.subprojectsDone > 0) {
    facts.push({ value: String(story.subprojectsDone), label: story.subprojectsDone === 1 ? "sub-project" : "sub-projects" });
  }
  if (story.sittings > 0) {
    facts.push({ value: focusedTime(story.sittingMinutes), label: `in ${story.sittings} ${story.sittings === 1 ? "Sitting" : "Sittings"}` });
  }
  return facts;
}

/** From the start to here, in one line: when it began and its first and last Action. */
function storyPath(story: ProjectStory): string {
  const parts: string[] = [];
  if (story.started) parts.push(`Started ${displayDate(story.started)}.`);
  if (story.firstAction && story.lastAction) parts.push(`First “${story.firstAction}”, last “${story.lastAction}”.`);
  else if (story.firstAction) parts.push(`Done along the way: “${story.firstAction}”.`);
  return parts.join(" ");
}
