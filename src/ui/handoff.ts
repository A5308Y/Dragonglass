import { FuzzySuggestModal, Modal, Notice, Setting, type App, type ButtonComponent, type FuzzyMatch, type TFile } from "obsidian";
import { formatBytes, type AgentService } from "../agent/agent-service";
import { agentLabel, handoffBrief, type HandoffAgent } from "../domain/handoff";
import type { Action, Project } from "../domain/types";
import type { HandoffService, HandoffView } from "../handoff/handoff-service";
import type { GtdRepository } from "../repository/gtd-repository";
import { noteBody } from "../utils/markdown";
import type { GtdServices } from "./services";

export interface HandoffContext {
  app: App;
  repository: GtdRepository;
  agent: AgentService;
  handoff: HandoffService;
}

/** What is handed over: an Action, with the Project it belongs to, or a Project's task. */
interface HandoffSubject {
  action?: Action;
  project?: Project;
  actionBody: string;
  breadcrumb: string;
  desiredOutcome: string;
  openActions: string[];
  /** The notes to choose from, before the person adds others. */
  notes: TFile[];
}

/** Opens what fits the Action: the dialog that hands it over, or how far the agent is with it. */
export async function handOverAction(context: HandoffContext, actionId: string): Promise<void> {
  const action = context.repository.index.getSnapshot().actionsById.get(actionId);
  if (!action) throw new Error("This Action no longer exists.");
  const running = context.handoff.forAction(actionId);
  if (running) new HandoffProgressModal(context.app, context.handoff, running.id).open();
  else new HandoffModal(context, await handoffSubject(context, { action })).open();
}

/** For a device that can't run agents itself, a phone above all; elsewhere the Delegate dialog offers it. */
export async function handOverProject(context: HandoffContext, projectId: string): Promise<void> {
  new HandoffModal(context, await handoffSubject(context, { projectId })).open();
}

/** The menu's words for handing an Action to an agent, or `null` where that isn't set up. */
export function handOverLabel({ handoff }: Pick<GtdServices, "handoff">, actionId: string): string | null {
  if (handoff.forAction(actionId)) return "See the agent's progress…";
  return handoff.ready() ? "Delegate to agent…" : null;
}

export async function handoffSubject({ app, repository, agent, handoff }: HandoffContext, of: { action?: Action; projectId?: string }): Promise<HandoffSubject> {
  const { action } = of;
  const snapshot = repository.index.getSnapshot();
  const projectId = of.projectId ?? action?.projectId;
  const project = projectId ? snapshot.projectsById.get(projectId) : undefined;
  const plan = project ? await agent.plan(project.id) : null;
  // What a Project or an Action says about itself is in the message already.
  const own = new Set([...snapshot.projects, ...snapshot.actions].map(({ file }) => file.path));
  const notes = new Map<string, TFile>();
  if (action) {
    const links = app.metadataCache.getFileCache(action.file);
    for (const { link } of [...links?.links ?? [], ...links?.embeds ?? []]) {
      const file = app.metadataCache.getFirstLinkpathDest(link.split("#")[0] ?? "", action.file.path);
      if (file) notes.set(file.path, file);
    }
  }
  for (const file of plan?.files ?? []) notes.set(file.path, file);
  return {
    ...(action ? { action } : {}),
    ...(project ? { project } : {}),
    actionBody: action ? noteBody(await app.vault.cachedRead(action.file), action.title) : "",
    breadcrumb: plan?.breadcrumb ?? "",
    desiredOutcome: plan?.desiredOutcome ?? "",
    openActions: action || !project ? [] : snapshot.actions
      .filter(({ id, projectId: owner, status }) => owner === project.id && status !== "done" && !handoff.forAction(id)).map(({ title }) => title),
    notes: [...notes.values()].filter(({ path }) => !own.has(path)),
  };
}

/**
 * The part of a dialog that says what leaves the vault: the notes, each to be ticked, and the message.
 * Notes shared for the Project before are ticked already, since the agent keeps them.
 */
export class HandoffForm {
  private readonly chosen = new Map<string, TFile>();
  private readonly offered = new Map<string, TFile>();
  private readonly notesEl: HTMLElement;
  private readonly totalEl: HTMLElement;
  private readonly messageEl: HTMLElement;
  private loaded = false;
  private problem = "";

  constructor(
    private readonly containerEl: HTMLElement,
    private readonly context: HandoffContext,
    private readonly subject: HandoffSubject,
    private readonly instructions: () => string,
    /** The agents may differ from the ones this device knew. */
    private readonly onAgents: (agents: HandoffAgent[]) => void = () => undefined,
  ) {
    for (const file of subject.notes) this.offered.set(file.path, file);
    containerEl.createDiv({ cls: "dg-delegate-label", text: "Notes it may read" });
    this.notesEl = containerEl.createDiv({ cls: "dg-handoff-notes" });
    const row = containerEl.createDiv({ cls: "dg-handoff-add" });
    row.createEl("button", { cls: "dg-flat-button", text: "Add another note…", attr: { type: "button" } }).addEventListener("click", () => this.add());
    this.totalEl = row.createSpan({ cls: "dg-delegate-note" });

    const message = containerEl.createEl("details", { cls: "dg-delegate-files" });
    message.createEl("summary", { text: "Show the message" });
    this.messageEl = message.createEl("pre", { cls: "dg-handoff-message" });
    message.addEventListener("toggle", () => this.showMessage());

    containerEl.createEl("p", {
      cls: "dg-delegate-warning",
      text: "⚠ The message and the ticked notes go to your private repository on GitHub, and from there to the agent and the company behind it. "
        + (subject.project ? "A note stays shared for this Project until you send a task without it. " : "") + "The agent can reach the internet, so it could pass on what it was given.",
    });
    this.renderNotes();
    void this.load();
  }

  /** The message as it would be sent now. */
  brief(): string {
    const { action, actionBody, project, breadcrumb, desiredOutcome, openActions } = this.subject;
    return handoffBrief({
      instructions: this.instructions(),
      ...(action ? { action: { title: action.title, body: actionBody } } : {}),
      ...(project ? { project: { breadcrumb, desiredOutcome } } : {}),
      openActions,
      notes: [...this.chosen.keys()],
    });
  }

  async send(agent: HandoffAgent): Promise<void> {
    // Sent too early, it would take the notes shared before out of the repository again.
    if (this.problem) throw new Error(this.problem);
    if (!this.loaded) throw new Error("Still asking GitHub which notes are shared already. Try again in a moment.");
    const { action, project } = this.subject;
    await this.context.handoff.send({
      agent, instructions: this.instructions(), brief: this.brief(), notes: [...this.chosen.values()],
      ...(action ? { action } : {}), ...(project ? { project } : {}),
    });
  }

  private async load(): Promise<void> {
    try {
      const { agents, shared } = await this.context.handoff.overview(this.subject.project?.id);
      for (const path of shared) {
        const file = this.context.app.vault.getFileByPath(path);
        if (!file) continue;
        this.offered.set(path, file);
        this.chosen.set(path, file);
      }
      this.loaded = true;
      this.onAgents(agents);
    } catch (error) {
      this.problem = error instanceof Error ? error.message : "GitHub could not be asked.";
    }
    this.renderNotes();
  }

  private add(): void {
    new ShareNoteModal(this.context.app, new Set(this.offered.keys()), (file) => {
      this.offered.set(file.path, file);
      this.chosen.set(file.path, file);
      this.renderNotes();
    }).open();
  }

  private renderNotes(): void {
    this.notesEl.empty();
    if (!this.loaded) {
      this.notesEl.createEl("p", { cls: this.problem ? "dg-delegate-error" : "dg-delegate-note", text: this.problem || "Asking GitHub what is shared already…" });
    } else if (!this.offered.size) {
      this.notesEl.createEl("p", { cls: "dg-delegate-note", text: "None. It gets only the message." });
    } else {
      for (const file of [...this.offered.values()].sort((left, right) => left.path.localeCompare(right.path))) {
        const label = this.notesEl.createEl("label", { cls: "dg-handoff-note" });
        const box = label.createEl("input", { attr: { type: "checkbox" } });
        box.checked = this.chosen.has(file.path);
        const words = label.createSpan();
        words.createSpan({ text: file.extension === "md" ? file.basename : file.name });
        words.createSpan({ cls: "dg-handoff-note-meta", text: [file.parent?.path === "/" ? "" : file.parent?.path, formatBytes(file.stat.size)].filter(Boolean).join(" · ") });
        box.addEventListener("change", () => {
          if (box.checked) this.chosen.set(file.path, file);
          else this.chosen.delete(file.path);
          this.showTotal();
        });
      }
    }
    this.showTotal();
  }

  private showTotal(): void {
    const files = [...this.chosen.values()];
    this.totalEl.setText(files.length ? `${files.length} ticked, ${formatBytes(files.reduce((sum, { stat }) => sum + stat.size, 0))}` : "");
    this.showMessage();
  }

  /** Written anew when the person looks and whenever it changes under their eyes. */
  showMessage(): void {
    this.messageEl.setText(this.brief());
  }
}

/** Hands an Action or a Project's task to an agent on another machine. */
class HandoffModal extends Modal {
  private agents: HandoffAgent[];
  private chosen = 0;
  private sending = false;

  constructor(private readonly context: HandoffContext, private readonly subject: HandoffSubject) {
    super(context.app);
    this.agents = context.handoff.agents();
  }

  onOpen(): void {
    const { contentEl, subject } = this;
    contentEl.addClass("dg-button-scope", "dg-delegate");
    this.titleEl.setText(`Delegate: “${subject.action?.title ?? subject.breadcrumb}”`);

    const agentEl = contentEl.createDiv();
    contentEl.createEl("label", { text: "What should the agent do?", attr: { for: "dg-handoff-instructions" }, cls: "dg-delegate-label" });
    const instructions = contentEl.createEl("textarea", {
      cls: "dg-delegate-instructions",
      attr: { id: "dg-handoff-instructions", rows: "5", placeholder: "For example: compare three tile suppliers near Berlin." },
    });
    instructions.value = subject.action?.title ?? "";

    let sendButton: ButtonComponent | undefined;
    const renderAgents = () => {
      agentEl.empty();
      const [only] = this.agents;
      if (this.agents.length > 1) {
        new Setting(agentEl).setName("Agent").addDropdown((dropdown) => dropdown
          .addOptions(Object.fromEntries(this.agents.map((agent, at) => [String(at), agentLabel(agent)])))
          .setValue(String(this.chosen))
          .onChange((value) => {
            this.chosen = Number(value);
          }));
      } else agentEl.createEl("p", { cls: "dg-delegate-note", text: only ? [agentLabel(only), only.detail].filter(Boolean).join(": ") : "No machine takes tasks from the repository yet." });
      sendButton?.setDisabled(!only);
    };
    const form = new HandoffForm(contentEl.createDiv(), this.context, subject, () => instructions.value, (agents) => {
      const before = this.agents[this.chosen];
      this.agents = agents;
      this.chosen = Math.max(0, agents.findIndex((agent) => agent.device === before?.device && agent.provider === before.provider));
      renderAgents();
    });
    instructions.addEventListener("input", () => form.showMessage());

    const error = contentEl.createEl("p", { cls: "dg-delegate-error" });
    const send = async () => {
      const agent = this.agents[this.chosen];
      if (this.sending || !agent) return;
      this.sending = true;
      error.setText("");
      sendButton?.setDisabled(true).setButtonText("Sending…");
      try {
        await form.send(agent);
        new Notice(`Sent to ${agentLabel(agent)}. The answer comes to your Inbox.`);
        this.close();
      } catch (reason) {
        error.setText(reason instanceof Error ? reason.message : String(reason));
        sendButton?.setDisabled(false).setButtonText("Send");
        this.sending = false;
      }
    };
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => {
        sendButton = button;
        button.setButtonText("Send").setCta().onClick(() => void send());
      });
    renderAgents();
    this.scope.register(["Mod"], "Enter", () => {
      void send();
      return false;
    });
    instructions.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** How far the agent is with an Action, its questions with room for an answer, and the way to stop it. */
class HandoffProgressModal extends Modal {
  private unsubscribe: (() => void) | undefined;
  private shown = "";

  constructor(app: App, private readonly handoff: HandoffService, private readonly id: string) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.addClass("dg-button-scope", "dg-delegate");
    this.unsubscribe = this.handoff.subscribe(() => this.render());
    this.render();
    // Asked now, rather than within the next minute.
    void this.handoff.look().catch(() => undefined);
  }

  onClose(): void {
    this.unsubscribe?.();
    this.contentEl.empty();
  }

  private render(): void {
    const view = this.handoff.views().find(({ id }) => id === this.id);
    if (!view) return void this.close();
    // An answer being written stays as it is while nothing changes.
    const state = JSON.stringify(view);
    if (state === this.shown) return;
    this.shown = state;
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText(`${view.agent}: “${view.title}”`);
    contentEl.createEl("p", { text: `${view.statusText}.`.replace(/\.\.$/, ".") });
    const error = createEl("p", { cls: "dg-delegate-error" });
    const attempt = async (button: ButtonComponent, act: () => Promise<void>) => {
      button.setDisabled(true);
      error.setText("");
      try {
        await act();
      } catch (reason) {
        error.setText(reason instanceof Error ? reason.message : String(reason));
        button.setDisabled(false);
      }
    };
    for (const question of view.questions) this.renderQuestion(view, question, attempt);
    contentEl.append(error);
    const buttons = new Setting(contentEl);
    if (["queued", "starting", "running", "waiting"].includes(view.status)) {
      buttons.addButton((button) => button.setButtonText("Stop").onClick(() => void attempt(button, () => this.handoff.stop(this.id))));
    }
    buttons.addButton((button) => button.setButtonText("Close").onClick(() => this.close()));
  }

  private renderQuestion(view: HandoffView, { id, question }: HandoffView["questions"][number], attempt: (button: ButtonComponent, act: () => Promise<void>) => Promise<void>): void {
    const field = `dg-handoff-answer-${id}`;
    this.contentEl.createEl("label", { cls: "dg-delegate-label dg-handoff-question", text: question, attr: { for: field } });
    const answer = this.contentEl.createEl("textarea", { cls: "dg-delegate-instructions", attr: { id: field, rows: "3", placeholder: "Your answer…" } });
    new Setting(this.contentEl).addButton((button) => {
      const send = () => void attempt(button, () => this.handoff.answer(view.id, id, answer.value));
      button.setButtonText("Answer").setCta().onClick(send);
      answer.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        event.stopPropagation();
        send();
      });
    });
  }
}

/** Picks one more note to share, newest first. */
class ShareNoteModal extends FuzzySuggestModal<TFile> {
  private readonly files: TFile[];

  constructor(app: App, exclude: ReadonlySet<string>, private readonly choose: (file: TFile) => void) {
    super(app);
    this.files = app.vault.getFiles().filter(({ path }) => !exclude.has(path)).sort((left, right) => right.stat.mtime - left.stat.mtime);
    this.modalEl.addClass("dg-prompt");
    this.limit = 50;
    this.setPlaceholder("Share a note with the agent…");
  }

  getItems(): TFile[] {
    return this.files;
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  renderSuggestion({ item }: FuzzyMatch<TFile>, el: HTMLElement): void {
    el.addClass("dg-project-suggestion");
    el.createDiv({ cls: "dg-project-suggestion-title", text: item.extension === "md" ? item.basename : item.name });
    el.createDiv({ cls: "dg-project-suggestion-meta", text: item.parent?.path === "/" ? "" : item.parent?.path ?? "" });
  }

  onChooseItem(file: TFile): void {
    this.choose(file);
  }
}
