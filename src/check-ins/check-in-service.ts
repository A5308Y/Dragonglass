import { normalizePath, type App, type EventRef } from "obsidian";
import {
  DEFAULT_NEXT_MOVE,
  type NextMoveSettings,
} from "../domain/next-move";
import {
  addCheckIn,
  chooseInCheckIn,
  completeAnswers,
  defaultAnswers,
  dismissInCheckIn,
  emptyCheckInStore,
  findCheckIn,
  finishInCheckIn,
  mergeCheckInStores,
  newCheckIn,
  parseCheckInStore,
  recentCheckIn,
  removeCheckIn,
  saidExtras,
  setRankedBy,
  unfinishInCheckIn,
  type CheckIn,
  type CheckInAnswers,
  type CheckInExtras,
  type CheckInPick,
  type CheckInStore,
  type DayHealth,
  type SaidAnswers,
} from "../domain/check-in";
import { SyncedJsonFile } from "../state/synced-json-file";
import { createUlid } from "../utils/ulid";

/**
 * Owns the check-ins (`GTD/check-ins.json`), merged with other devices'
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

  /** Files how the person is right now, outside "What to do next?". */
  async recordMoment(said: SaidAnswers, health: DayHealth): Promise<CheckIn> {
    await this.load();
    const base = recentCheckIn(this.store, new Date()) ?? defaultAnswers();
    return this.record(completeAnswers(said, base), health, { ...saidExtras(said), moment: true });
  }

  /** Files a new check-in. */
  async record(answers: CheckInAnswers, health: DayHealth, extras: CheckInExtras = {}): Promise<CheckIn> {
    await this.load();
    const checkIn = newCheckIn(createUlid(), answers, health, new Date(), extras);
    await this.update(addCheckIn(this.store, checkIn));
    return checkIn;
  }

  async remove(id: string): Promise<void> {
    await this.update(removeCheckIn(this.store, id, new Date()));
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
