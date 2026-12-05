import { Elm } from "../../.generated/elm-runtime.js";
import { TFile } from "obsidian";
import { ElmSurface } from "obsidian-elm-kit";
import type { ChatGptPlan } from "../ai/chatgpt-plan";
import type { ChatService } from "../chat/chat-service";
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
        return this.refresh();
      case "send-chat":
        await this.chat.send(command.path || null, command.text, command.model, (path) => {
          this.currentPath = path;
          void this.refresh();
        });
        return;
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
}
