import { normalizePath, type App, type EventRef } from "obsidian";
import {
  DEFAULT_NEXT_MOVE,
  type NextMoveSettings,
} from "../domain/next-move";
import {
  addCheckIn,
  chooseInCheckIn,
  dismissInCheckIn,
  emptyCheckInStore,
  findCheckIn,
  finishInCheckIn,
  mergeCheckInStores,
  newCheckIn,
  parseCheckInStore,
  setRankedBy,
  unfinishInCheckIn,
  type CheckIn,
  type CheckInAnswers,
  type CheckInPick,
  type CheckInStore,
  type DayHealth,
} from "../domain/check-in";
import { SyncedJsonFile } from "../state/synced-json-file";
import { createUlid } from "../utils/ulid";

/**
 * Owns the check-ins of "What to do next?" (`GTD/check-ins.json`), merged with other devices'
 * changes on every write and on sync. Life Atlas reads the same file for its timeline.
 */
export class CheckInService {
  private store: CheckInStore = emptyCheckInStore();
  private loaded = false;
  private readonly file: SyncedJsonFile<CheckInStore>;
  private listeners = new Set<() => void>();

  constructor(private readonly app: App, private readonly getSettings: () => NextMoveSettings) {
    this.file = new SyncedJsonFile(app, {
      path: () => normalizePath(this.getSettings().checkInPath.trim() || DEFAULT_NEXT_MOVE.checkInPath),
      parse: parseCheckInStore,
      empty: emptyCheckInStore,
      merge: mergeCheckInStores,
      current: () => this.store,
      replace: (next) => {
        this.store = next;
        this.notify();
      },
    });
  }

  start(): () => void {
    const refs: EventRef[] = this.file.watch();
    void this.load();
    return () => {
      for (const ref of refs) this.app.vault.offref(ref);
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getStore(): CheckInStore {
    return this.store;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    this.store = await this.file.load();
    this.notify();
  }

  /** Files a new check-in from the survey. */
  async record(answers: CheckInAnswers, health: DayHealth, quick = false): Promise<CheckIn> {
    await this.load();
    const checkIn = newCheckIn(createUlid(), answers, health, new Date(), quick);
    await this.update(addCheckIn(this.store, checkIn));
    return checkIn;
  }

  find(id: string): CheckIn | undefined {
    return findCheckIn(this.store, id);
  }

  async choose(id: string, pick: CheckInPick): Promise<void> {
    await this.update(chooseInCheckIn(this.store, id, pick, new Date()));
  }

  async dismiss(id: string, pick: CheckInPick): Promise<void> {
    await this.update(dismissInCheckIn(this.store, id, pick, new Date()));
  }

  async finish(id: string, pick: CheckInPick): Promise<void> {
    await this.update(finishInCheckIn(this.store, id, pick, new Date()));
  }

  async unfinish(id: string, pick: CheckInPick): Promise<void> {
    await this.update(unfinishInCheckIn(this.store, id, pick, new Date()));
  }

  async rankedBy(id: string, rankedBy: CheckIn["rankedBy"]): Promise<void> {
    if (this.find(id)?.rankedBy === rankedBy) return;
    await this.update(setRankedBy(this.store, id, rankedBy, new Date()));
  }

  private async update(next: CheckInStore): Promise<void> {
    if (next === this.store) return;
    this.store = next;
    this.notify();
    await this.file.write(this.store);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
