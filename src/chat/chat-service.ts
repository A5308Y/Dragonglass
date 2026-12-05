import { TFile, normalizePath, type App, type EventRef } from "obsidian";
import { StoppedError, type ChatGptPlan } from "../ai/chatgpt-plan";
import {
  CHAT_NOTE_KIND,
  chatFileName,
  chatInstructions,
  chatTitle,
  chatTurnMarkdown,
  newChatNote,
  parseChatTurns,
  responsesInput,
  type ChatSettings,
  type ChatTurn,
} from "../domain/chat";
import { localDate, localDateTime } from "../utils/date";

export interface ConversationSummary {
  path: string;
  title: string;
  /** When the note last changed, in milliseconds. */
  updated: number;
}

export interface Conversation {
  path: string;
  title: string;
  model: string;
  turns: ChatTurn[];
}

/** The reply being written, shown as it arrives and saved to the note once it is complete. */
export interface Streaming {
  path: string;
  text: string;
}

/**
 * Conversations with the ChatGPT plan, each a note in the chat folder (format in
 * `src/domain/chat.ts`). The note is read again before every reply, so edits made by hand
 * count. One reply is written at a time.
 */
export class ChatService {
  private listeners = new Set<() => void>();
  private streamListeners = new Set<(streaming: Streaming) => void>();
  private streaming: Streaming | null = null;
  private abort: AbortController | null = null;

  constructor(private readonly app: App, private readonly plan: ChatGptPlan, private readonly getSettings: () => ChatSettings) {}

  /** Watches the chat folder; returns the unsubscriber. */
  start(): () => void {
    const refs: EventRef[] = [];
    const changed = (file: { path: string }, oldPath?: string) => {
      if (this.inFolder(file.path) || (oldPath && this.inFolder(oldPath))) this.notify();
    };
    refs.push(this.app.vault.on("create", (file) => changed(file)));
    refs.push(this.app.vault.on("delete", (file) => changed(file)));
    refs.push(this.app.vault.on("rename", (file, oldPath) => changed(file, oldPath)));
    refs.push(this.app.metadataCache.on("changed", (file) => changed(file)));
    return () => {
      for (const ref of refs) this.app.vault.offref(ref);
      this.abort?.abort();
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Each piece of a reply as it arrives, with all of it so far. */
  subscribeStream(listener: (streaming: Streaming) => void): () => void {
    this.streamListeners.add(listener);
    return () => this.streamListeners.delete(listener);
  }

  current(): Streaming | null {
    return this.streaming;
  }

  /** The conversation notes, most recently changed first. */
  conversations(): ConversationSummary[] {
    return this.app.vault.getMarkdownFiles()
      .filter((file) => this.isConversation(file))
      .map((file) => ({ path: file.path, title: file.basename, updated: file.stat.mtime }))
      .sort((left, right) => right.updated - left.updated);
  }

  async read(path: string): Promise<Conversation | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    const text = await this.app.vault.read(file);
    const model = this.app.metadataCache.getFileCache(file)?.frontmatter?.model;
    return { path, title: file.basename, model: typeof model === "string" ? model : "", turns: parseChatTurns(text) };
  }

  /**
   * Adds a question to a conversation (a new note for `path === null`) and writes the reply.
   * Resolves with the note's path once the reply is saved.
   */
  async send(path: string | null, text: string, model: string, onCreated: (path: string) => void = () => {}): Promise<string> {
    const question = text.trim();
    if (!question) throw new Error("Write a question first.");
    if (!model) throw new Error("Choose a model first.");
    this.ensureIdle();
    const turn: ChatTurn = { role: "user", text: question };
    let file: TFile;
    if (path === null) {
      file = await this.createNote(model, turn);
      onCreated(file.path);
    } else {
      file = this.conversationFile(path);
      await this.app.vault.process(file, (content) => `${content.replace(/\s*$/, "\n")}${chatTurnMarkdown(turn)}`);
    }
    await this.reply(file, model);
    return file.path;
  }

  /** Writes the reply again to a conversation whose last turn is a question without one. */
  async retry(path: string, model: string): Promise<void> {
    this.ensureIdle();
    await this.reply(this.conversationFile(path), model);
  }

  stop(): void {
    this.abort?.abort();
  }

  private async reply(file: TFile, model: string): Promise<void> {
    const turns = parseChatTurns(await this.app.vault.read(file));
    if (turns.at(-1)?.role !== "user") throw new Error("The conversation's last turn isn't a question.");
    if (this.app.metadataCache.getFileCache(file)?.frontmatter?.model !== model) {
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => { frontmatter.model = model; });
    }
    const abort = new AbortController();
    this.abort = abort;
    this.streaming = { path: file.path, text: "" };
    this.notify();
    let text = "";
    try {
      await this.plan.streamReply(
        { model, instructions: chatInstructions(localDate()), input: responsesInput(turns) },
        (piece) => {
          text += piece;
          this.streaming = { path: file.path, text };
          for (const listener of this.streamListeners) listener(this.streaming);
        },
        abort.signal,
      );
      await this.appendReply(file, text, model);
    } catch (error) {
      // A stopped reply keeps what had arrived; a failed one is dropped, so the question can be sent again.
      if (error instanceof StoppedError) {
        if (text.trim()) await this.appendReply(file, `${text.trim()}\n\n*(stopped)*`, model);
        return;
      }
      throw error;
    } finally {
      this.abort = null;
      this.streaming = null;
      this.notify();
    }
  }

  private async appendReply(file: TFile, text: string, model: string): Promise<void> {
    const turn: ChatTurn = { role: "assistant", text: text.trim() || "*(no answer)*", model };
    await this.app.vault.process(file, (content) => `${content.replace(/\s*$/, "\n")}${chatTurnMarkdown(turn)}`);
  }

  private async createNote(model: string, first: ChatTurn): Promise<TFile> {
    const directory = normalizePath(this.getSettings().directory);
    if (!this.app.vault.getAbstractFileByPath(directory)) await this.app.vault.createFolder(directory);
    const day = localDate();
    const base = chatFileName(day, chatTitle(first.text));
    let path = normalizePath(`${directory}/${base}.md`);
    for (let count = 2; this.app.vault.getAbstractFileByPath(path); count++) path = normalizePath(`${directory}/${base} ${count}.md`);
    return this.app.vault.create(path, newChatNote(model, localDateTime(new Date()).replace(" ", "T"), first));
  }

  private conversationFile(path: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error("This conversation's note no longer exists.");
    return file;
  }

  private ensureIdle(): void {
    if (this.streaming) throw new Error("A reply is still being written. Wait for it or stop it first.");
  }

  private isConversation(file: TFile): boolean {
    return this.inFolder(file.path) && this.app.metadataCache.getFileCache(file)?.frontmatter?.dragonglass === CHAT_NOTE_KIND;
  }

  private inFolder(path: string): boolean {
    const directory = normalizePath(this.getSettings().directory);
    return path.startsWith(`${directory}/`);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
