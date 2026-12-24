import { Notice, normalizePath, type App } from "obsidian";
import {
  discardSitting,
  emptySittingStore,
  mergeSittingStores,
  endsAt,
  finishSitting,
  logPastSitting,
  parseSittingStore,
  pauseSitting,
  recordCompletedAction,
  remainingSeconds,
  restoreSitting,
  resumeSitting,
  setSittingNotes,
  startSitting,
  type PastSitting,
  type SittingSession,
  type SittingStart,
  type SittingStore,
  type SittingWrapUp,
} from "../domain/sitting";
import type { SittingSettings } from "../domain/types";
import { withExternalLink } from "../domain/mite";
import { SyncedJsonFile } from "../state/synced-json-file";
import { showUndoNotice } from "../ui/undo";
import { TickSound } from "./tick-sound";
import { FolderSound } from "./folder-sound";
import { isPathInDirectory } from "../utils/path";

/**
 * Owns the running Sitting and the session log.
 *
 * The session lives here rather than in a view, so it keeps running when the
 * Sitting view is closed and survives a restart: the store file records when the
 * current stretch began, and time is always derived from that, never counted.
 */
const SOUND_EXTENSIONS = new Set(["mp3", "m4a", "aac", "wav", "ogg", "oga", "flac"]);

export class SittingService {
  private store: SittingStore = emptySittingStore();
  private loaded = false;
  /** The store file, merged with other devices' changes on every write and on sync. */
  private readonly file: SyncedJsonFile<SittingStore>;
  private listeners = new Set<() => void>();
  private alarm: number | null = null;
  private ticker: number | null = null;
  private statusBar: HTMLElement | null = null;
  private readonly tick = new TickSound();
  private readonly folder = new FolderSound(() => this.soundFiles());

  constructor(
    private readonly app: App,
    private readonly getSettings: () => SittingSettings,
    private readonly onFinished: (session: SittingSession) => Promise<void>,
    private readonly onOpen: () => void,
    /** A Sitting starts here, on this device, because the person asked for it. */
    private readonly onBegin: (intention: string) => void = () => undefined,
  ) {
    this.file = new SyncedJsonFile(app, {
      path: () => this.storePath(),
      parse: parseSittingStore,
      empty: emptySittingStore,
      merge: mergeSittingStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.arm();
        this.notify();
      },
    });
  }

  start(statusBar: HTMLElement): () => void {
    this.statusBar = statusBar;
    statusBar.addClass("dg-sitting-status", "mod-clickable");
    statusBar.addEventListener("click", () => this.onOpen());
    // A session started, paused or finished on another device shows up here too.
    const watching = this.file.watch();
    void this.load();
    return () => {
      this.clearTimers();
      this.tick.close();
      this.folder.close();
      this.statusBar = null;
      for (const ref of watching) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStore(): SittingStore {
    return this.store;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    // No log yet, or one that is no longer readable, gives a fresh one.
    this.store = await this.file.load();
    this.arm();
    this.notify();
  }

  async begin(start: SittingStart): Promise<void> {
    // Sound may only start from something the person did: starting a session is that.
    this.prepareSound();
    await this.load();
    const next = startSitting(this.store, start, new Date());
    this.onBegin(start.intention);
    await this.update(next);
  }

  async pause(): Promise<void> {
    await this.update(pauseSitting(this.store, new Date()));
  }

  async resume(): Promise<void> {
    this.prepareSound();
    await this.update(resumeSitting(this.store, new Date()));
  }

  /** Keeps what was written during the session with it, so closing the view loses nothing. */
  async setNotes(notes: string): Promise<void> {
    const next = setSittingNotes(this.store, notes);
    if (next !== this.store) await this.update(next);
  }

  async recordAction(actionId: string): Promise<void> {
    await this.update(recordCompletedAction(this.store, actionId));
  }

  async finish(wrapUp: SittingWrapUp): Promise<void> {
    const next = finishSitting(this.store, wrapUp, new Date());
    await this.update(next);
    await this.onFinished(next.sessions[0]!);
  }

  /**
   * Files a session that wasn't timed. It isn't a finished run: no Diary entry and nothing
   * sent to mite (`unsentSessions` leaves logged sessions out).
   */
  async logPast(past: PastSitting): Promise<void> {
    await this.load();
    await this.update(logPastSitting(this.store, past, new Date()));
  }

  /** Throws the running session away, with Undo, since it was never filed. */
  async discard(): Promise<void> {
    const active = this.store.active;
    if (!active) return;
    await this.update(discardSitting(this.store));
    showUndoNotice(`Discarded the Sitting for “${active.projectTitle}”.`, () => this.update(restoreSitting(this.store, active)));
  }

  /** Records what a finished session became in a time tracker, so it isn't sent twice. */
  async recordExternal(sessionId: string, integration: string, id: string): Promise<void> {
    await this.update(withExternalLink(this.store, sessionId, integration, id, new Date().toISOString()));
  }

  private async update(next: SittingStore): Promise<void> {
    this.store = next;
    this.arm();
    this.notify();
    await this.persist();
  }

  /** Re-arms the time-up alarm and the status bar ticker for whatever is running now. */
  private arm(): void {
    this.clearTimers();
    const active = this.store.active;
    const end = active ? endsAt(active, new Date()) : null;
    if (active && end) {
      const delay = end.getTime() - Date.now();
      if (delay > 0) {
        this.alarm = window.setTimeout(() => {
          this.alarm = null;
          new Notice(`Sitting finished: “${active.intention}”. Time to wrap up.`, 10_000);
          this.syncSound();
          this.renderStatus();
          this.notify();
        }, delay);
      }
      this.ticker = window.setInterval(() => {
        this.renderStatus();
        this.playTick();
      }, 1_000);
    }
    this.syncSound();
    this.renderStatus();
  }

  /**
   * The sound setting changed: the new one starts, or the old one stops, at once. Called
   * from what the person did (the timer's selector, the settings), so sound may start.
   */
  soundChanged(): void {
    this.prepareSound();
    this.syncSound();
  }

  private prepareSound(): void {
    if (this.getSettings().sound === "ticking") this.tick.prepare();
  }

  /** Whether the session is running right now, not paused and not past its time. */
  isRunning(): boolean {
    const active = this.store.active;
    return Boolean(active?.resumedAt) && remainingSeconds(active!, new Date()) > 0;
  }

  private playTick(): void {
    const settings = this.getSettings();
    if (settings.sound === "ticking" && this.isRunning()) this.tick.play(settings.soundVolume / 100);
  }

  /** The folder's sound plays while the session runs, pauses with it, and stops at its end. */
  private syncSound(): void {
    const settings = this.getSettings();
    const paused = Boolean(this.store.active) && !this.store.active!.resumedAt;
    if (settings.sound === "folder" && this.isRunning()) this.folder.play(settings.soundVolume / 100);
    // Paused keeps the place in the file; anything else (finished, time up, another sound) ends it.
    else if (settings.sound === "folder" && paused) this.folder.pause();
    else this.folder.stop();
    if (!(settings.sound === "ticking" && this.isRunning())) this.tick.suspend();
  }

  /** The sound folder's audio files, as addresses the player can load. */
  private soundFiles(): string[] {
    const folder = this.getSettings().soundFolder;
    return this.app.vault.getFiles()
      .filter((file) => SOUND_EXTENSIONS.has(file.extension.toLowerCase()) && isPathInDirectory(file.path, folder))
      .map((file) => this.app.vault.getResourcePath(file));
  }

  private renderStatus(): void {
    const bar = this.statusBar;
    if (!bar) return;
    const active = this.store.active;
    if (!active) {
      bar.setText("");
      bar.hide();
      return;
    }
    const remaining = remainingSeconds(active, new Date());
    const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
    const state = remaining <= 0 ? "wrap up" : active.resumedAt ? clock : `${clock} paused`;
    bar.setText(`🎯 ${state} · ${active.projectTitle}`);
    bar.show();
    if (remaining <= 0 && this.ticker !== null) {
      window.clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private clearTimers(): void {
    if (this.alarm !== null) window.clearTimeout(this.alarm);
    if (this.ticker !== null) window.clearInterval(this.ticker);
    this.alarm = null;
    this.ticker = null;
  }

  private storePath(): string {
    return normalizePath(this.getSettings().storePath.trim() || "GTD/sittings.json");
  }

  /** Merged with the file first, so sessions filed on another device are kept. */
  private persist(): Promise<void> {
    return this.file.write(this.store);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
