/** The moments a theme can give a sound. A theme leaves out what it has no sound for. */
export type Cue =
  /** The pointer or the keyboard reaches something that can be pressed. */
  | "hover"
  | "select"
  | "back"
  /** A view or a dialog opens. */
  | "open"
  /** A dialog asks about something that can't be undone. */
  | "alert"
  /** Something was decided: an Inbox Item processed, a status changed. */
  | "stamp"
  | "focus"
  | "done"
  /** A Project is completed, or Today is "All clear". */
  | "clear";

type Bytes = Uint8Array<ArrayBuffer>;

/** One complete look: a stylesheet with its files, and the menu sounds. */
export interface Theme {
  id: string;
  name: string;
  /** Its rules start with `body.dg-theme-<id>`, and `asset("<name>")` stands for one of `files`. */
  css: string;
  files: Readonly<Record<string, { bytes: Bytes; type: string }>>;
  /** Several takes of one sound play in turn, so that a frequent one doesn't wear out. */
  sounds: Readonly<Partial<Record<Cue, readonly Bytes[]>>>;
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
