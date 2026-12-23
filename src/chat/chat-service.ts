import { TFile, arrayBufferToBase64, getFrontMatterInfo, normalizePath, parseYaml, type App, type EventRef, type TAbstractFile } from "obsidian";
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
  imageDataUrl,
  instructionsWithAttached,
  isChatImage,
  MAX_CHAT_IMAGE_BYTES,
  newChatNote,
  parseChatTurns,
  responsesInput,
  type AttachedText,
  type ChatEffort,
  type ChatImage,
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
  /** A Project note is sent as the Project (`projectBriefText`), any other note as written, a picture as itself. */
  kind: "note" | "project" | "image";
  /** The text the next reply sends for it (empty for a picture or a missing note). */
  text: string;
  /** The pictures sent with it: the picture itself, or those embedded in the note. */
  images: TFile[];
  /** Pictures left out for being larger than `MAX_CHAT_IMAGE_BYTES`. */
  tooLarge: number;
}

/** How a question is sent besides its text and model; the rest only matters for a new conversation. */
export interface NewChat {
  /** How hard the model thinks; empty or absent leaves it to the model. */
  effort?: ChatEffort | "";
  /** Told the note's path as soon as it exists, before the reply. */
  onCreated?: (path: string) => void;
  /** Told once a note holds the question, new conversation or not: a failure after this keeps it. */
  onSaved?: () => void;
  /** Link texts for its `attached` property. */
  attached?: readonly string[];
  /** The folder for its note (created on demand, hence a function); the chat folder when absent. */
  folder?: () => Promise<string>;
}

/** The brief of the Project whose note this is, or `null` for any other note. */
export type ProjectBriefReader = (file: TFile) => Promise<string | null>;

/** The reply being written, shown as it arrives and saved to the note once it is complete. */
export interface Streaming {
  path: string;
  text: string;
}

/**
 * Conversations with the ChatGPT plan, each a note marked `dragonglass: chat` (format in
 * `src/domain/chat.ts`): in the chat folder, or a Project's support folder for a chat about it. The note is read again before every reply, so edits made by hand
 * count. One reply is written at a time.
 */
export class ChatService {
  private listeners = new Set<() => void>();
  private streamListeners = new Set<(streaming: Streaming) => void>();
  private streaming: Streaming | null = null;
  private abort: AbortController | null = null;

  /** Paths of the conversation notes as last seen, so a change elsewhere in the vault is ignored cheaply. */
  private known = new Set<string>();

  constructor(
    private readonly app: App,
    private readonly plan: ChatGptPlan,
    private readonly getSettings: () => ChatSettings,
    private readonly projectBrief: ProjectBriefReader = async () => null,
  ) {}

  /**
   * Watches for conversation notes, wherever they are: the chat folder holds most, a Project's
   * support folder those about it. Returns the unsubscriber.
   */
  start(): () => void {
    const refs: EventRef[] = [];
    const changed = (file: TAbstractFile, oldPath?: string) => {
      const isChat = file instanceof TFile && this.isConversation(file);
      if (isChat || this.known.has(file.path) || (oldPath !== undefined && this.known.has(oldPath))) this.notify();
    };
    refs.push(this.app.vault.on("delete", (file) => changed(file)));
    refs.push(this.app.vault.on("rename", (file, oldPath) => changed(file, oldPath)));
    // A new note is told once its properties are read, which says whether it is a conversation.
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

  /** The conversation notes anywhere in the vault, most recently changed first. */
  conversations(): ConversationSummary[] {
    const files = this.app.vault.getMarkdownFiles().filter((file) => this.isConversation(file));
    this.known = new Set(files.map((file) => file.path));
    return files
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
    return Promise.all(links.map(async (link): Promise<AttachedNote> => {
      const file = this.app.metadataCache.getFirstLinkpathDest(link, source);
      if (!file) return { link, file, kind: "note", text: "", images: [], tooLarge: 0 };
      if (isChatImage(file.extension)) return { link, file, kind: "image", text: "", ...this.sendable([file]) };
      // Other files (a PDF, say) aren't read: the picker doesn't offer them, and their bytes aren't text.
      if (file.extension !== "md") return { link, file, kind: "note", text: "", images: [], tooLarge: 0 };
      const brief = await this.projectBrief(file);
      if (brief !== null) return { link, file, kind: "project", text: brief, images: [], tooLarge: 0 };
      return { link, file, kind: "note", text: await this.app.vault.cachedRead(file), ...this.sendable(this.embeddedImages(file)) };
    }));
  }

  /** The pictures a note embeds (`![[…]]`, `![](…)`) that the model can read. */
  private embeddedImages(file: TFile): TFile[] {
    const found = new Map<string, TFile>();
    for (const embed of this.app.metadataCache.getFileCache(file)?.embeds ?? []) {
      const target = this.app.metadataCache.getFirstLinkpathDest(embed.link.split("#")[0]!.split("|")[0]!, file.path);
      if (target && isChatImage(target.extension)) found.set(target.path, target);
    }
    return [...found.values()];
  }

  private sendable(images: readonly TFile[]): { images: TFile[]; tooLarge: number } {
    const fitting = images.filter((image) => image.stat.size <= MAX_CHAT_IMAGE_BYTES);
    return { images: fitting, tooLarge: images.length - fitting.length };
  }

  /** How a note is linked from a conversation (`null`: one not saved yet). */
  linkTo(file: TFile, chatPath: string | null): string {
    return this.app.metadataCache.fileToLinktext(file, chatPath ?? this.newChatSource());
  }

  /**
   * Moves a conversation's note into `folder` (a Project's support folder), keeping its name or, if
   * that is taken there, adding a number. Obsidian keeps links to and from it current. Refused while
   * a reply is being written, since that reply goes to the note by its path. Resolves with the new path.
   */
  async moveTo(path: string, folder: string): Promise<string> {
    this.ensureIdle();
    const file = this.conversationFile(path);
    const directory = normalizePath(folder);
    if (file.parent?.path === directory) return file.path;
    if (!this.app.vault.getAbstractFileByPath(directory)) await this.app.vault.createFolder(directory);
    let target = normalizePath(`${directory}/${file.name}`);
    for (let count = 2; this.app.vault.getAbstractFileByPath(target); count++) {
      target = normalizePath(`${directory}/${file.basename} ${count}.${file.extension}`);
    }
    await this.app.fileManager.renameFile(file, target);
    return target;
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
   * Adds a question to a conversation and writes the reply. For `path === null` it starts a new
   * note, with the notes attached so far, in `folder` (a Project's support folder for a chat about
   * it) or the chat folder. Resolves with the note's path once the reply is saved.
   */
  async send(path: string | null, text: string, model: string, start: NewChat = {}): Promise<string> {
    const question = text.trim();
    if (!question) throw new Error("Write a question first.");
    if (!model) throw new Error("Choose a model first.");
    this.ensureIdle();
    const turn: ChatTurn = { role: "user", text: question };
    let file: TFile;
    if (path === null) {
      file = await this.createNote(model, turn, start.attached ?? [], start.folder ? await start.folder() : null);
      start.onCreated?.(file.path);
    } else {
      file = this.conversationFile(path);
      await this.app.vault.process(file, (content) => `${content.replace(/\s*$/, "\n")}${chatTurnMarkdown(turn)}`);
    }
    start.onSaved?.();
    await this.reply(file, model, start.effort ?? "");
    return file.path;
  }

  /** Writes the reply again to a conversation whose last turn is a question without one. */
  async retry(path: string, model: string, effort: ChatEffort | "" = ""): Promise<void> {
    this.ensureIdle();
    await this.reply(this.conversationFile(path), model, effort);
  }

  stop(): void {
    this.abort?.abort();
  }

  private async reply(file: TFile, model: string, effort: ChatEffort | ""): Promise<void> {
    const content = await this.app.vault.read(file);
    const turns = parseChatTurns(content);
    if (turns.at(-1)?.role !== "user") throw new Error("The conversation's last turn isn't a question.");
    // Read from the file, not the metadata cache: a note just created isn't in the cache yet.
    const resolved = await this.resolveAttached(attachedLinks(frontmatterOf(content)[ATTACHED_PROPERTY]), file.path);
    const attached: AttachedText[] = resolved
      .flatMap((note) => note.file && note.kind !== "image" ? [{ name: note.file.basename, text: note.text }] : []);
    const pictures = new Map(resolved.flatMap((note) => note.images).map((image) => [image.path, image]));
    const images: ChatImage[] = await Promise.all([...pictures.values()].map(async (image) => ({
      name: image.name,
      dataUrl: imageDataUrl(image.extension, arrayBufferToBase64(await this.app.vault.readBinary(image))),
    })));
    // The note records what the last reply used; no `effort` means the model's own default.
    const recorded = frontmatterOf(content);
    if (recorded.model !== model || (recorded.effort ?? "") !== effort) {
      await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
        frontmatter.model = model;
        if (effort) frontmatter.effort = effort;
        else delete frontmatter.effort;
      });
    }
    const abort = new AbortController();
    this.abort = abort;
    this.streaming = { path: file.path, text: "" };
    this.notify();
    let text = "";
    try {
      await this.plan.streamReply(
        {
          model,
          instructions: instructionsWithAttached(chatInstructions(localDate()), attached),
          input: responsesInput(turns, images),
          ...(effort ? { reasoning: { effort } } : {}),
        },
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

  private async createNote(model: string, first: ChatTurn, attached: readonly string[], folder: string | null): Promise<TFile> {
    const directory = normalizePath(folder ?? this.getSettings().directory);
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
    return file.extension === "md" && this.app.metadataCache.getFileCache(file)?.frontmatter?.dragonglass === CHAT_NOTE_KIND;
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
