import { TFile, getFrontMatterInfo, normalizePath, parseYaml, type App, type EventRef } from "obsidian";
import { StoppedError, type ChatGptPlan } from "../ai/chatgpt-plan";
import {
  ATTACHED_PROPERTY,
  CHAT_NOTE_KIND,
  attachedLinks,
  attachedProperty,
  chatFileName,
  chatInstructions,
  chatTitle,
  chatTurnMarkdown,
  instructionsWithAttached,
  newChatNote,
  parseChatTurns,
  responsesInput,
  type AttachedText,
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
  /** The link texts in its `attached` property. */
  attached: string[];
}

/** An attached link as it resolves now. */
export interface AttachedNote {
  link: string;
  /** The note it points to, or `null` when no note has that name any more. */
  file: TFile | null;
  /** The note's text, as sent with the next reply (empty when missing). */
  text: string;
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
    const frontmatter = frontmatterOf(text);
    const model = frontmatter.model;
    return {
      path,
      title: file.basename,
      model: typeof model === "string" ? model : "",
      turns: parseChatTurns(text),
      attached: attachedLinks(frontmatter[ATTACHED_PROPERTY]),
    };
  }

  /**
   * What attached links point to now, read from the vault. `chatPath` is the conversation the
   * links are written in, or `null` for one not saved yet (links then resolve from the chat folder).
   */
  async resolveAttached(links: readonly string[], chatPath: string | null): Promise<AttachedNote[]> {
    const source = chatPath ?? this.newChatSource();
    return Promise.all(links.map(async (link) => {
      const file = this.app.metadataCache.getFirstLinkpathDest(link, source);
      return { link, file, text: file ? await this.app.vault.cachedRead(file) : "" };
    }));
  }

  /** How a note is linked from a conversation (`null`: one not saved yet). */
  linkTo(file: TFile, chatPath: string | null): string {
    return this.app.metadataCache.fileToLinktext(file, chatPath ?? this.newChatSource());
  }

  /** Adds a link to a saved conversation's `attached` property, or takes one out. */
  async setAttached(path: string, link: string, attached: boolean): Promise<void> {
    const file = this.conversationFile(path);
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      const links = attachedLinks(frontmatter[ATTACHED_PROPERTY]).filter((existing) => existing !== link);
      if (attached) links.push(link);
      if (links.length > 0) frontmatter[ATTACHED_PROPERTY] = attachedProperty(links);
      else delete frontmatter[ATTACHED_PROPERTY];
    });
  }

  /**
   * Adds a question to a conversation (a new note for `path === null`, with the notes attached
   * to it so far) and writes the reply. Resolves with the note's path once the reply is saved.
   */
  async send(
    path: string | null,
    text: string,
    model: string,
    onCreated: (path: string) => void = () => {},
    attached: readonly string[] = [],
  ): Promise<string> {
    const question = text.trim();
    if (!question) throw new Error("Write a question first.");
    if (!model) throw new Error("Choose a model first.");
    this.ensureIdle();
    const turn: ChatTurn = { role: "user", text: question };
    let file: TFile;
    if (path === null) {
      file = await this.createNote(model, turn, attached);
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
    const content = await this.app.vault.read(file);
    const turns = parseChatTurns(content);
    if (turns.at(-1)?.role !== "user") throw new Error("The conversation's last turn isn't a question.");
    // Read from the file, not the metadata cache: a note just created isn't in the cache yet.
    const attached: AttachedText[] = (await this.resolveAttached(attachedLinks(frontmatterOf(content)[ATTACHED_PROPERTY]), file.path))
      .flatMap((note) => note.file ? [{ name: note.file.basename, text: note.text }] : []);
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
        { model, instructions: instructionsWithAttached(chatInstructions(localDate()), attached), input: responsesInput(turns) },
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

  private newChatSource(): string {
    return normalizePath(`${this.getSettings().directory}/new chat.md`);
  }

  private async createNote(model: string, first: ChatTurn, attached: readonly string[]): Promise<TFile> {
    const directory = normalizePath(this.getSettings().directory);
    if (!this.app.vault.getAbstractFileByPath(directory)) await this.app.vault.createFolder(directory);
    const day = localDate();
    const base = chatFileName(day, chatTitle(first.text));
    let path = normalizePath(`${directory}/${base}.md`);
    for (let count = 2; this.app.vault.getAbstractFileByPath(path); count++) path = normalizePath(`${directory}/${base} ${count}.md`);
    return this.app.vault.create(path, newChatNote(model, localDateTime(new Date()).replace(" ", "T"), first, attached));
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

/** A note's properties, read from its text (an empty object when it has none or they don't parse). */
function frontmatterOf(text: string): Record<string, unknown> {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return {};
  try {
    const parsed: unknown = parseYaml(info.frontmatter);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
