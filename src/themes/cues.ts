import type { GtdChange } from "../domain/usage-log";
import type { Cue } from "./theme";

/** How loud the menu sounds, or the music, are on this device. */
export type SoundLevel = "off" | "quiet" | "normal" | "loud";

export const SOUND_LEVELS: Readonly<Record<SoundLevel, { name: string; gain: number }>> = {
  off: { name: "Off", gain: 0 },
  quiet: { name: "Quiet", gain: 0.3 },
  normal: { name: "Normal", gain: 0.8 },
  loud: { name: "Loud", gain: 1.1 },
};

export function soundLevel(stored: unknown, otherwise: SoundLevel = "normal"): SoundLevel {
  return typeof stored === "string" && Object.hasOwn(SOUND_LEVELS, stored) ? stored as SoundLevel : otherwise;
}

/** What a change to a GTD note sounds like, or `null` for one that makes no sound. */
export function changeCue(change: GtdChange): Cue | null {
  if (change.automatic) return null;
  switch (change.change) {
    case "processed":
      return change.to === "done" ? "done" : "stamp";
    case "status":
      if (change.entity === "project") return change.to === "completed" ? "clear" : "stamp";
      return change.to === "done" ? "done" : "stamp";
    case "focus":
      return "focus";
    default:
      return null;
  }
}

/** The same sound again within this time is one event told twice, e.g. several notes written for one decision. */
const REPEAT_MS = 250;
/** Running over a list ticks along, but not faster than this. */
const HOVER_MS = 40;
/**
 * A dialog closing this soon after another sound was closed by what made that sound, and a button that turns up under
 * a resting pointer then wasn't reached by anyone.
 */
const AFTERMATH_MS = 400;

/** Decides which of the cues that arrive close together are heard. */
export class CueFilter {
  private readonly last = new Map<Cue, number>();

  hears(cue: Cue, now: number): boolean {
    // A report's steps follow one another on purpose.
    if (cue === "segment") return true;
    if (now - (this.last.get(cue) ?? -Infinity) < (cue === "hover" ? HOVER_MS : REPEAT_MS)) return false;
    const aftermath = cue === "back" || cue === "hover";
    if (aftermath && [...this.last].some(([other, at]) => other !== "hover" && other !== cue && now - at < AFTERMATH_MS)) return false;
    this.last.set(cue, now);
    return true;
  }
}
