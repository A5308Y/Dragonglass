import { localDayOf } from "./progress";

/**
 * The tray on the desk. Dragonglass can't see it, so Today asks once a day, as the last thing before
 * "All clear", whether it is empty.
 */

export interface PhysicalInboxStore {
  version: 1;
  /** The last answer and when it was given (ISO); `empty` is false for "Not today". */
  answer: { at: string; empty: boolean } | null;
}

/** `ask` until today's answer, which is `empty` or `later`. */
export type PhysicalInboxState = "ask" | "empty" | "later";

export function emptyPhysicalInboxStore(): PhysicalInboxStore {
  return { version: 1, answer: null };
}

export function parsePhysicalInboxStore(raw: unknown): PhysicalInboxStore {
  const answer = (raw as { answer?: { at?: unknown; empty?: unknown } | null } | null)?.answer;
  if (typeof answer?.at !== "string" || Number.isNaN(Date.parse(answer.at)) || typeof answer.empty !== "boolean") {
    return emptyPhysicalInboxStore();
  }
  return { version: 1, answer: { at: answer.at, empty: answer.empty } };
}

/** There is one tray, so whichever device was answered last is right. */
export function mergePhysicalInboxStores(
  _base: PhysicalInboxStore, mine: PhysicalInboxStore, theirs: PhysicalInboxStore,
): PhysicalInboxStore {
  if (!mine.answer) return theirs;
  if (!theirs.answer) return mine;
  return Date.parse(theirs.answer.at) > Date.parse(mine.answer.at) ? theirs : mine;
}

export function physicalInboxState({ answer }: PhysicalInboxStore, today: string): PhysicalInboxState {
  if (!answer || localDayOf(answer.at) !== today) return "ask";
  return answer.empty ? "empty" : "later";
}
