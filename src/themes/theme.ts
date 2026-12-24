export const CUES = [
  "hover", "select", "back", "view", "open", "alert", "stamp", "focus", "done", "clear", "launch", "segment",
] as const satisfies readonly Cue[];

/** The moments a theme can give a sound. A theme leaves out what it has no sound for. */
export type Cue =
  /** The pointer or the keyboard reaches something that can be pressed. */
  | "hover"
  | "select"
  | "back"
  /** Another Dragonglass view comes to the front. */
  | "view"
  /** A dialog opens. */
  | "open"
  /** A dialog asks about something that can't be undone. */
  | "alert"
  /** Something was decided: an Inbox Item processed, a status changed. */
  | "stamp"
  | "focus"
  | "done"
  /** A Project is completed, or Today is "All clear". */
  | "clear"
  /** A Sitting starts, while the gate closes and opens. */
  | "launch"
  /** One more step of a Project's progress lights up in a Sitting's report; the takes climb with the steps. */
  | "segment";

type Bytes = Uint8Array<ArrayBuffer>;

/** What someone is doing, as far as the music cares. */
export type Mood = "today" | "work" | "sitting";

/** Music in layers that start together and loop together, so that each mood can mix them its own way. */
export interface ThemeMusic {
  /** How loud each layer is in each mood, from 0 to 1. */
  mix: Readonly<Record<Mood, Readonly<Record<string, number>>>>;
  /** Played in shuffled order. `loop` is the length in seconds that repeats; every layer of a track shares it. */
  tracks: readonly { name: string; loop: number; layers: Readonly<Record<string, Bytes>> }[];
}

/** One complete look: a stylesheet with its files, the menu sounds and the music. */
export interface Theme {
  id: string;
  name: string;
  /** Its rules start with `body.dg-theme-<id>`, and `asset("<name>")` stands for one of `files`. */
  css: string;
  files: Readonly<Record<string, { bytes: Bytes; type: string }>>;
  /** Several takes of one sound play in turn, so that a frequent one doesn't wear out. */
  sounds: Readonly<Partial<Record<Cue, readonly Bytes[]>>>;
  music?: ThemeMusic;
  /** Milliseconds the gate in front of a starting Sitting takes, styled as `.dg-theme-gate`. Without it, none is shown. */
  gate?: number;
  /** Whether a finished Sitting shows its report. */
  report?: boolean;
}

/** Dragonglass's own look, which is no theme: nothing is added to the page. */
export const PLAIN_THEME = { id: "", name: "Dragonglass" };

/** The class a document's body carries while it wears a theme. */
export function themeClass(id: string): string {
  return `dg-theme-${id}`;
}

/** Fills in the addresses of a stylesheet's files. An unknown name is a mistake in the theme, so it throws. */
export function resolveAssets(css: string, url: (name: string) => string | undefined): string {
  return css.replace(/asset\("([^"]+)"\)/g, (_, name: string) => {
    const address = url(name);
    if (address === undefined) throw new Error(`The theme's stylesheet asks for “${name}”, which it doesn't have.`);
    return `url("${address}")`;
  });
}
