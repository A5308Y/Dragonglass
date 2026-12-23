import { Modal, Notice } from "obsidian";
import { projectInFocus, PROJECTS_IN_FOCUS } from "../domain/project-focus";
import { plainTitle } from "../domain/text";
import type { Project } from "../domain/types";
import { daysBetween, localDate } from "../utils/date";
import { projectImageUrl } from "./image-input";
import type { GtdServices } from "./services";

/**
 * Puts a Project in focus or takes it out, the same from every view. The star is set at once; with
 * more than two, a question asks which one can wait. It is a question and no limit: closing it keeps all.
 */
export async function setProjectFocus(services: GtdServices, projectId: string, focus: boolean): Promise<void> {
  const { index } = services.repository;
  const project = index.getSnapshot().projectsById.get(projectId);
  if (!project) throw new Error("This Project no longer exists.");
  if (focus === projectInFocus(project)) return;
  if (focus && project.status !== "active") throw new Error("Only an Active Project can be in focus.");
  const others = index.getSnapshot().projects.filter((other) => other.id !== projectId && projectInFocus(other))
    .sort((left, right) => left.focusSince!.localeCompare(right.focusSince!) || left.title.localeCompare(right.title));
  await services.repository.updateProject(projectId, { focusSince: focus ? localDate() : "" });
  if (!focus || others.length < PROJECTS_IN_FOCUS) return;
  await shownInFocus(services, projectId);
  new WhichCanWaitModal(services, others, project).open();
}

/**
 * Until the views have the star, or a second has passed. The board moves the keyboard along with the
 * Project, and closing the question gives it back to the row that had it when the question opened.
 */
async function shownInFocus({ repository: { index } }: GtdServices, projectId: string): Promise<void> {
  const inFocus = () => index.getSnapshot().projectsById.get(projectId)?.focusSince !== undefined;
  if (!inFocus()) {
    await new Promise<void>((resolve) => {
      const done = () => { window.clearTimeout(timer); unsubscribe(); resolve(); };
      const timer = window.setTimeout(done, 1000);
      const unsubscribe = index.subscribe(() => { if (inFocus()) done(); });
    });
  }
  await new Promise((resolve) => window.setTimeout(resolve, 50));
}

/** How long a Project has been in focus, for weighing which one can wait. */
export function focusedFor(focusSince: string, today: string): string {
  const days = daysBetween(focusSince, today);
  return days === 0 ? "In focus since today" : `In focus for ${days === 1 ? "1 day" : `${days} days`}`;
}

const ORDINALS = ["third", "fourth", "fifth", "sixth"];

class WhichCanWaitModal extends Modal {
  constructor(private readonly services: GtdServices, private readonly others: readonly Project[], private readonly added: Project) {
    super(services.app);
  }

  override onOpen(): void {
    const count = this.others.length + 1;
    const ordinal = ORDINALS[count - PROJECTS_IN_FOCUS - 1];
    this.contentEl.addClass("dg-button-scope");
    // The question stands on a line of its own: a phone cuts a long title off.
    this.titleEl.setText(ordinal ? `That’s your ${ordinal} one.` : `That’s ${count} Projects in focus.`);
    this.contentEl.createEl("p", { cls: "dg-can-wait-ask", text: "Which one can wait?" });
    const list = this.contentEl.createEl("ul", { cls: "dg-can-wait" });
    for (const project of [...this.others, this.added]) this.row(list, project);
    const keep = this.contentEl.createEl("button", { cls: "dg-flat-button dg-can-wait-keep", text: count === 3 ? "Keep all three" : `Keep all ${count}` });
    keep.addEventListener("click", () => this.close());
  }

  private row(list: HTMLElement, project: Project): void {
    const image = projectImageUrl(this.services.app, project, this.services.getSettings().defaultProjectImage);
    const title = plainTitle(project.title);
    const row = list.createEl("li");
    if (image) row.createEl("img", { attr: { src: image, alt: "" } });
    const words = row.createDiv({ cls: "dg-can-wait-words" });
    words.createDiv({ cls: "dg-can-wait-title", text: title });
    words.createDiv({ cls: "dg-can-wait-since", text: project === this.added ? "New" : focusedFor(project.focusSince!, localDate()) });
    const button = row.createEl("button", { text: "Can wait" });
    button.createSpan({ cls: "dg-sr-only", text: `: ${title}` });
    button.addEventListener("click", () => {
      this.close();
      void this.services.repository.updateProject(project.id, { focusSince: "" }).catch((error: unknown) => {
        new Notice(error instanceof Error ? error.message : "The focus could not be changed.");
      });
    });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
