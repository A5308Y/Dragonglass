import type { App } from "obsidian";
import {
  cleanupOffer,
  emptyCleanupStore,
  mergeCleanupStores,
  parseCleanupStore,
  withCleaned,
  withNotToday,
  withFine,
  type CleanupOffer,
  type CleanupStore,
} from "../domain/cleanup";
import { localDate } from "../utils/date";
import { SyncedJsonFile } from "./synced-json-file";

const STORE_PATH = "GTD/cleanup.json";

export interface CleanupHooks {
  spots: () => readonly string[];
  everyDays: () => number;
}

/** Owns what was cleaned when, shared by every device so that a spot cleaned isn't offered on another. */
export class CleanupService {
  private store: CleanupStore = emptyCleanupStore();
  private loaded = false;
  private readonly file: SyncedJsonFile<CleanupStore>;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly app: App, private readonly hooks: CleanupHooks) {
    this.file = new SyncedJsonFile(app, {
      path: () => STORE_PATH,
      parse: parseCleanupStore,
      empty: emptyCleanupStore,
      merge: mergeCleanupStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.notify();
      },
    });
  }

  start(): () => void {
    const refs = this.file.watch();
    void this.load();
    return () => {
      for (const ref of refs) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The spot to offer today, or `null` when it isn't time or before the file is read. */
  offer(today = localDate()): CleanupOffer | null {
    return this.loaded ? cleanupOffer(this.store, this.hooks.spots(), this.hooks.everyDays(), today) : null;
  }

  /** Marks the spot cleaned; the result takes that back. */
  async clean(spot: string): Promise<() => Promise<void>> {
    const before = this.store;
    await this.save(withCleaned(before, spot, new Date()));
    return () => this.save(before);
  }

  /** The spot doesn't need it: the next one is offered. */
  async fine(spot: string): Promise<void> {
    await this.save(withFine(this.store, spot, new Date()));
  }

  async notToday(): Promise<void> {
    await this.save(withNotToday(this.store, new Date()));
  }

  private async save(next: CleanupStore): Promise<void> {
    this.store = next;
    this.notify();
    await this.file.write(next);
  }

  private async load(): Promise<void> {
    const file = await this.file.load();
    // An answer given meanwhile stands.
    this.store = mergeCleanupStores(emptyCleanupStore(), this.store, file);
    this.loaded = true;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
