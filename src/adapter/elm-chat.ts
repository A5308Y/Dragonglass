import { Elm } from "../../.generated/elm-runtime.js";
import { Notice, TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import type { ChatGptPlan } from "../ai/chatgpt-plan";
import type { ChatService } from "../chat/chat-service";
import { estimateTokens } from "../domain/chat";
import { AttachNoteModal } from "../ui/attach-note";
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
  /** The notes the view shows as attached, so a change to one updates its size. */
  private attachedPaths = new Set<string>();

  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly chat: ChatService,
    private readonly plan: ChatGptPlan,
  ) {
    super("Chat");
    this.currentPath = chat.conversations()[0]?.path ?? null;
    this.listen(chat.subscribe(() => void this.refresh()));
    this.listen(plan.subscribe(() => void this.refresh()));
    const vault = services.app.vault;
    const modified = vault.on("modify", (file) => {
      if (this.attachedPaths.has(file.path)) void this.refresh();
    });
    this.listen(() => vault.offref(modified));
    this.listen(chat.subscribeStream((streaming) => this.send({ type: "chat-stream", path: streaming.path, text: streaming.text })));
    void this.mount();
  }

  refresh(): Promise<void> {
    return this.latest(() => this.state(), (state) => this.send({ type: "chat", chat: state }));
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
    return {
      available: status.available,
      signedIn: status.signedIn,
      account: status.account,
      models,
      model: preferred && (models.length === 0 || models.includes(preferred)) ? preferred : models[0] ?? preferred,
      modelsError,
      conversations: conversations.map((entry) => ({ path: entry.path, title: entry.title, updated: localDateTime(new Date(entry.updated)) })),
      current: current
        ? { path: current.path, title: current.title, turns: current.turns.map((turn) => ({ role: turn.role, text: turn.text, model: turn.model ?? "" })) }
        : null,
      attached: attached.map((note) => ({
        link: note.link,
        title: note.file?.basename ?? note.link,
        path: note.file?.path ?? "",
        tokens: estimateTokens(note.text),
      })),
      sending: this.chat.current()?.path ?? "",
    };
  }

  private async execute(command: ElmChatCommand): Promise<unknown> {
    switch (command.type) {
      case "chat-sign-in":
        return this.plan.signIn();
      case "open-chat":
        this.currentPath = command.path;
        return this.refresh();
      case "new-chat":
        this.currentPath = null;
        this.pendingAttached = [];
        return this.refresh();
      case "send-chat":
        await this.chat.send(
          command.path || null,
          command.text,
          command.model,
          (path) => {
            this.currentPath = path;
            this.pendingAttached = [];
            void this.refresh();
          },
          this.pendingAttached,
        );
        return;
      case "attach-chat-note":
        return this.attachNote(command.path || null);
      case "detach-chat-note":
        if (command.path) await this.chat.setAttached(command.path, command.link, false);
        else this.pendingAttached = this.pendingAttached.filter((link) => link !== command.link);
        return this.refresh();
      case "retry-chat":
        return this.chat.retry(command.path, command.model);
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
      case "open-file": {
        const file = this.services.app.vault.getAbstractFileByPath(command.path);
        if (!(file instanceof TFile)) throw new Error("This conversation's note no longer exists.");
        return this.services.openFile(file);
      }
    }
    return assertNever(command);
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
