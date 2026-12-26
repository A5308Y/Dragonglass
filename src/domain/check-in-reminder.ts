import type { CheckInStore } from "./check-in";
import { clockTimesOn } from "./clock-times";

/**
 * How long after its time a reminder is still worth showing, when Obsidian was closed or a Sitting was running then.
 * Later the moment it asked about has passed, and the next time asks anew: nothing says that one was missed.
 */
export const REMINDER_MINUTES = 120;

/** A check-in this shortly before a reminder's time answers it already. */
const ANSWERED_BEFORE_MINUTES = 60;

/**
 * Whether to ask for a check-in now: one of the `times` has come, this device hasn't asked for it yet (`lastAsked`, ISO,
 * empty for never), and nobody has checked in around it, here or on another device. Quick looks repeat old answers, so
 * they don't count.
 */
export function checkInDue(times: readonly string[], lastAsked: string, store: CheckInStore, now: Date): boolean {
  const slot = [...clockTimesOn(times, now, -1), ...clockTimesOn(times, now, 0)].filter((time) => time <= now).at(-1)?.getTime();
  if (slot === undefined || now.getTime() - slot >= REMINDER_MINUTES * 60_000) return false;
  if (Date.parse(lastAsked) >= slot) return false;
  const answeredFrom = slot - ANSWERED_BEFORE_MINUTES * 60_000;
  return !store.entries.some((entry) => !entry.deleted && !entry.quick && Date.parse(entry.at) >= answeredFrom);
}
