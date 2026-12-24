import type { App } from "obsidian";
import {
  emptyPhysicalInboxStore,
  mergePhysicalInboxStores,
  parsePhysicalInboxStore,
  physicalInboxState,
  type PhysicalInboxState,
  type PhysicalInboxStore,
} from "../domain/physical-inbox";
import { localDate } from "../utils/date";
import { SyncedJsonFile } from "./synced-json-file";

const STORE_PATH = "GTD/physical-inbox.json";

/** Owns today's answer about the physical inbox, shared by every device so that only one of them asks. */
export class PhysicalInboxService {
  private store: PhysicalInboxStore = emptyPhysicalInboxStore();
  private loaded = false;
  private readonly file: SyncedJsonFile<PhysicalInboxStore>;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly app: App, private readonly onEmptied: () => void = () => undefined) {
    this.file = new SyncedJsonFile(app, {
      path: () => STORE_PATH,
      parse: parsePhysicalInboxStore,
      empty: emptyPhysicalInboxStore,
      merge: mergePhysicalInboxStores,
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

  /** Where today's question stands, or `null` before the file is read. */
  state(today = localDate()): PhysicalInboxState | null {
    return this.loaded ? physicalInboxState(this.store, today) : null;
  }

  async answer(empty: boolean): Promise<void> {
    this.store = { version: 1, answer: { at: new Date().toISOString(), empty } };
    this.notify();
    // The last question before "All clear".
    if (empty) this.onEmptied();
    await this.file.write(this.store);
  }

  private async load(): Promise<void> {
    const file = await this.file.load();
    // An answer given meanwhile stands.
    this.store = mergePhysicalInboxStores(emptyPhysicalInboxStore(), this.store, file);
    this.loaded = true;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
