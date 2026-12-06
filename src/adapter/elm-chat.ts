import { Elm } from "../../.generated/elm-runtime.js";
import { Notice, TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import type { ChatGptPlan } from "../ai/chatgpt-plan";
import type { AttachedNote, ChatService } from "../chat/chat-service";
import { projectImageUrl } from "../ui/image-input";
import { IMAGE_TOKEN_ESTIMATE, estimateTokens } from "../domain/chat";
import { AttachNoteModal } from "../ui/attach-note";
import { OpenProjectModal } from "../ui/open-project";
import { showUndoNotice } from "../ui/undo";
import type { GtdServices } from "../ui/services";
import { localDateTime } from "../utils/date";
import { assertNever } from "./elm-host";
import { parseChatCommand, type ElmChatCommand, type ElmChatDto, type ElmChatEvent } from "./protocol";

/**
 * Hosts the Chat view: conversations live in notes (`ChatService`), the sign-in and the
 * model calls in `ChatGptPlan`. The view is told the whole state on every change, and each
 * piece of a reply apart, so a reply streams without the note being read again.
 */
export class ElmChatHost extends ElmSurface<ElmChatEvent> {
  /** The conversation shown, or `null` for a new one. */
  private currentPath: string | null = null;
  /** The notes attached to the new conversation, written to its note when the first question is sent. */
  private pendingAttached: string[] = [];
  /** The Project a new conversation is about: its note goes in the support folder. */
  private pendingProjectId: string | null = null;
  /** The notes the view shows as attached, so a change to one updates its size. */
  private attachedPaths = new Set<string>();
  /** Whether a Project is attached, so a change to its Actions updates its size. */
  private projectAttached = false;

  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly chat: ChatService,
    private readonly plan: ChatGptPlan,
    startAbout: string | null = null,
  ) {
    super("Chat");
    this.currentPath = chat.conversations()[0]?.path ?? null;
    if (startAbout) this.prepareAbout(startAbout);
    this.listen(chat.subscribe(() => void this.refresh()));
    this.listen(plan.subscribe(() => void this.refresh()));
    const vault = services.app.vault;
    const modified = vault.on("modify", (file) => {
      if (this.attachedPaths.has(file.path)) void this.refresh();
    });
    this.listen(() => vault.offref(modified));
    this.listen(services.repository.index.subscribe(() => {
      if (this.projectAttached) void this.refresh();
    }, "Chat"));
    this.listen(chat.subscribeStream((streaming) => this.send({ type: "chat-stream", path: streaming.path, text: streaming.text })));
    void this.mount();
  }

  refresh(): Promise<void> {
    return this.latest(() => this.state(), (state) => this.send({ type: "chat", chat: state }));
  }

  /** Starts a new conversation about a Project: its note attached, saved in its support folder. */
  startAbout(projectId: string): void {
    this.prepareAbout(projectId);
    void this.refresh();
  }

  private prepareAbout(projectId: string): void {
    const project = this.services.repository.index.getSnapshot().projectsById.get(projectId);
    if (!project) return void new Notice("This Project no longer exists.");
    this.currentPath = null;
    this.pendingProjectId = projectId;
    this.pendingAttached = [this.chat.linkTo(project.file, null)];
  }

  private async mount(): Promise<void> {
    const flags = await this.state();
    if (this.closed) return;
    const app = Elm.Chat.init({ node: this.node, flags });
    this.connect({
      fromHost: app.ports.chatFromHost,
      toHost: app.ports.chatToHost,
      commands: {
        parse: parseChatCommand,
        execute: (command) => this.execute(command),
        failureMessage: "The chat didn't work.",
        // The view shows these itself, next to the question.
        notifyErrors: false,
      },
    });
  }

  private async state(): Promise<ElmChatDto> {
    const status = this.plan.status();
    let models: string[] = [];
    let modelsError = "";
    if (status.available && status.signedIn) {
      try {
        models = await this.plan.listModels();
      } catch (error) {
        modelsError = error instanceof Error ? error.message : "The models couldn't be listed.";
      }
    }
    const preferred = this.services.getSettings().chat.model;
    const conversations = this.chat.conversations();
    // Only a note that is gone ends the conversation shown. A note just created isn't listed
    // until Obsidian has read its properties, and the view must stay on it meanwhile.
    if (this.currentPath && !(this.services.app.vault.getAbstractFileByPath(this.currentPath) instanceof TFile)) this.currentPath = null;
    const current = this.currentPath ? await this.chat.read(this.currentPath) : null;
    const attached = await this.chat.resolveAttached(current ? current.attached : this.pendingAttached, current?.path ?? null);
    this.attachedPaths = new Set(attached.flatMap((note) => note.file ? [note.file.path] : []));
    this.projectAttached = attached.some((note) => note.kind === "project");
    const about = this.pendingProjectId ? this.services.repository.index.getSnapshot().projectsById.get(this.pendingProjectId) : undefined;
    return {
      available: status.available,
      signedIn: status.signedIn,
      account: status.account,
      models,
      model: preferred && (models.length === 0 || models.includes(preferred)) ? preferred : models[0] ?? preferred,
      modelsError,
      effort: this.services.getSettings().chat.effort,
      conversations: conversations.map((entry) => ({ path: entry.path, title: entry.title, updated: localDateTime(new Date(entry.updated)) })),
      current: current
        ? { path: current.path, title: current.title, turns: current.turns.map((turn) => ({ role: turn.role, text: turn.text, model: turn.model ?? "" })) }
        : null,
      attached: attached.map((note) => ({
        link: note.link,
        title: (note.kind === "image" ? note.file?.name : note.file?.basename) ?? note.link,
        path: note.file?.path ?? "",
        kind: note.kind,
        // Pictures embedded in a note; a picture attached itself is its own chip.
        images: note.kind === "image" ? 0 : note.images.length,
        tooLarge: note.tooLarge,
        tokens: estimateTokens(note.text) + note.images.length * IMAGE_TOKEN_ESTIMATE,
        thumbnail: this.thumbnail(note),
      })),
      newChatFolder: about ? `the support folder of “${about.title}”` : `“${this.services.getSettings().chat.directory}”`,
      sending: this.chat.current()?.path ?? "",
    };
  }

  private async execute(command: ElmChatCommand): Promise<unknown> {
    switch (command.type) {
      case "chat-sign-in":
        return this.plan.signIn();
      case "open-chat":
        this.currentPath = command.path;
        this.pendingAttached = [];
        this.pendingProjectId = null;
        return this.refresh();
      case "new-chat":
        this.currentPath = null;
        this.pendingAttached = [];
        this.pendingProjectId = null;
        return this.refresh();
      case "send-chat": {
        const projectId = command.path ? null : this.pendingProjectId;
        await this.chat.send(command.path || null, command.text, command.model, {
          effort: this.services.getSettings().chat.effort,
          attached: this.pendingAttached,
          ...(projectId ? { folder: () => this.services.repository.projectSupportFolder(projectId) } : {}),
          onCreated: (path) => {
            this.currentPath = path;
            this.pendingAttached = [];
            this.pendingProjectId = null;
            void this.refresh();
          },
        });
        return;
      }
      case "attach-chat-note":
        return this.attachNote(command.path || null);
      case "detach-chat-note":
        if (command.path) await this.chat.setAttached(command.path, command.link, false);
        else this.pendingAttached = this.pendingAttached.filter((link) => link !== command.link);
        return this.refresh();
      case "retry-chat":
        return this.chat.retry(command.path, command.model, this.services.getSettings().chat.effort);
      case "stop-chat":
        this.chat.stop();
        return;
      case "set-chat-model": {
        const settings = this.services.getSettings();
        if (settings.chat.model === command.model) return;
        settings.chat.model = command.model;
        await this.services.saveSettings(settings, false);
        return this.refresh();
      }
      case "set-chat-effort": {
        const settings = this.services.getSettings();
        if (settings.chat.effort === command.effort) return;
        settings.chat.effort = command.effort;
        await this.services.saveSettings(settings, false);
        return this.refresh();
      }
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error("This conversation's note no longer exists.");
        return this.services.openFile(file);
      }
      case "move-chat-to-project":
        this.pickProjectFor(command.path);
        return;
    }
    return assertNever(command);
  }

  /** Opens the Project picker; the chat moves once one is picked (the command itself is done at once). */
  private pickProjectFor(chatPath: string): void {
    if (this.chat.current()) throw new Error("A reply is still being written. Wait for it or stop it first.");
    const projects = this.services.repository.index.getSnapshot().projects.filter((project) => project.status !== "cancelled");
    new OpenProjectModal(this.services.app, projects, (project) => {
      void this.moveToProject(chatPath, project.id).catch((error: unknown) => {
        new Notice(error instanceof Error ? error.message : "The chat couldn't be moved.");
      });
    }).open();
  }

  /**
   * Moves a chat into a Project's support folder and attaches the Project, as if it had been started
   * from the Project page. One Undo puts it back where it was, without the Project if it wasn't attached.
   */
  private async moveToProject(chatPath: string, projectId: string): Promise<void> {
    const project = this.services.repository.index.getSnapshot().projectsById.get(projectId);
    if (!project) throw new Error("This Project no longer exists.");
    const before = await this.chat.read(chatPath);
    if (!before) throw new Error("This conversation's note no longer exists.");
    const folder = await this.services.repository.projectSupportFolder(projectId);
    const moved = await this.chat.moveTo(chatPath, folder);
    const projectLink = this.chat.linkTo(project.file, moved);
    const resolved = await this.chat.resolveAttached(before.attached, chatPath);
    const alreadyAttached = resolved.some((note) => note.file?.path === project.file.path);
    if (moved === chatPath && alreadyAttached) return void new Notice(`This chat is already in “${project.title}”.`);
    if (!alreadyAttached) await this.chat.setAttached(moved, projectLink, true);
    if (this.currentPath === chatPath) this.currentPath = moved;
    await this.refresh();
    const where = moved === chatPath ? "Already in" : "Moved to";
    showUndoNotice(`${where} “${project.title}”${alreadyAttached ? "" : ", with the Project attached"}.`, async () => {
      if (!alreadyAttached) await this.chat.setAttached(moved, projectLink, false);
      const parent = chatPath.includes("/") ? chatPath.slice(0, chatPath.lastIndexOf("/")) : "/";
      const back = moved === chatPath ? moved : await this.chat.moveTo(moved, parent);
      if (this.currentPath === moved) this.currentPath = back;
      await this.refresh();
    });
  }

  /** A small picture for a chip: an attached picture itself, or a Project's cover; empty otherwise. */
  private thumbnail(note: AttachedNote): string {
    if (!note.file) return "";
    if (note.kind === "image") return this.services.app.vault.getResourcePath(note.file);
    if (note.kind !== "project") return "";
    const project = this.services.repository.index.getSnapshot().projects.find((candidate) => candidate.file.path === note.file?.path);
    return project ? projectImageUrl(this.services.app, project, this.services.getSettings().defaultProjectImage) : "";
  }

  /** Opens the picker; the chosen note is attached once picked (the command itself is done at once). */
  private async attachNote(chatPath: string | null): Promise<void> {
    const links = chatPath ? (await this.chat.read(chatPath))?.attached ?? [] : this.pendingAttached;
    const attached = await this.chat.resolveAttached(links, chatPath);
    const exclude = new Set(attached.flatMap((note) => note.file ? [note.file.path] : []));
    if (chatPath) exclude.add(chatPath);
    new AttachNoteModal(this.services.app, exclude, (file) => {
      void this.attach(chatPath, this.chat.linkTo(file, chatPath)).catch((error: unknown) => {
        new Notice(error instanceof Error ? error.message : "The note couldn't be attached.");
      });
    }).open();
  }

  private async attach(chatPath: string | null, link: string): Promise<void> {
    if (chatPath) await this.chat.setAttached(chatPath, link, true);
    else if (!this.pendingAttached.includes(link)) this.pendingAttached = [...this.pendingAttached, link];
    await this.refresh();
  }
}
