import type { App } from "obsidian";
import { parsePutOff, putOffUntilTomorrow } from "../domain/decisions";
import { localDate } from "../utils/date";

/**
 * What "Not now" put off, by key, until which day. Kept per device, not in the vault: it only says
 * when to ask again.
 */

/** Decisions in Decide, by `Decision.key`. */
export const DECISIONS_PUT_OFF_KEY = "dragonglass-decisions-put-off";
/** Projects in the Project Review, by id. */
export const REVIEW_PUT_OFF_KEY = "dragonglass-review-put-off";

type PutOffKey = typeof DECISIONS_PUT_OFF_KEY | typeof REVIEW_PUT_OFF_KEY;

export function readPutOff(app: App, storage: PutOffKey): Record<string, string> {
  return parsePutOff(app.loadLocalStorage(storage));
}

/** "Not now": asks again tomorrow. */
export function askTomorrow(app: App, storage: PutOffKey, key: string): void {
  app.saveLocalStorage(storage, putOffUntilTomorrow(readPutOff(app, storage), key, localDate()));
}

/** Takes a "Not now" back. */
export function askAgain(app: App, storage: PutOffKey, key: string): void {
  const { [key]: _until, ...rest } = readPutOff(app, storage);
  app.saveLocalStorage(storage, rest);
}
