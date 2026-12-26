/**
 * Links that open a Dragonglass view, such as `obsidian://dragonglass?view=inbox`, or
 * capture to the Inbox: `obsidian://dragonglass?capture` opens Quick Capture, and
 * `obsidian://dragonglass?capture=Call%20the%20dentist` files the text at once, so an
 * iOS Shortcut (Action Button, widget, Siri) can capture without opening anything first.
 *
 * `obsidian://dragonglass?view=check-in` opens the check-in dialog, for a reminder on the phone.
 *
 * Obsidian hands `obsidian://dragonglass` links to the plugin, so they work in any note
 * and from outside Obsidian; the views' own Markdown recognises them too, so a checklist
 * item can say "[Process the Inbox](obsidian://dragonglass?view=inbox)".
 */

export const VIEW_LINK_ACTION = "dragonglass";

/** The `view` that is a dialog over whatever is open: the check-in. */
export const CHECK_IN_LINK = "check-in";

export const VIEW_LINK_NAMES = [
  "today",
  "inbox",
  "board",
  "projects",
  "review",
  "someday",
  "brainstorm",
  "sitting",
  "feeds",
  "checklists",
  "next",
  "statistics",
  "chat",
] as const;

export type ViewLinkName = (typeof VIEW_LINK_NAMES)[number];

/**
 * What each view is for, in the order Today lists them at its foot. A new view gets its line here,
 * and only what is opened many times a day also gets a ribbon icon. "What to do next?" isn't listed,
 * since Today has it further up.
 */
export const VIEW_GUIDE: readonly { question: string; views: readonly { view: Exclude<ViewLinkName, "today" | "next">; name: string; about: string }[] }[] = [
  { question: "What do I do now?", views: [
    { view: "sitting", name: "Sitting", about: "A timed stretch of focus" },
    { view: "checklists", name: "Checklists", about: "Steps you go through again and again" },
  ] },
  { question: "Where is everything?", views: [
    { view: "inbox", name: "Inbox", about: "What you captured and haven’t decided on" },
    { view: "board", name: "Actions", about: "Every Action, by status or context" },
    { view: "projects", name: "Projects", about: "Every Project and what moves it" },
  ] },
  { question: "Is it still right?", views: [
    { view: "review", name: "Project Review", about: "The Weekly Review, one Project at a time" },
    { view: "someday", name: "Someday/Maybe Review", about: "What you parked, to start or let go of" },
  ] },
  { question: "Think and read", views: [
    { view: "brainstorm", name: "Brainstorm", about: "Ideas for a Project, an Action or a topic" },
    { view: "chat", name: "Chat", about: "Think something through with ChatGPT" },
    { view: "feeds", name: "RSS Feeds", about: "New articles, to keep or discard" },
  ] },
  { question: "How has it been?", views: [
    { view: "statistics", name: "Statistics", about: "What got done, and which views you use" },
  ] },
];

export function isViewLinkName(value: unknown): value is ViewLinkName {
  return typeof value === "string" && (VIEW_LINK_NAMES as readonly string[]).includes(value);
}

/** The view a link's `view` parameter names, however it is capitalised, or `null`. */
export function viewLinkName(value: unknown): ViewLinkName | null {
  const name = typeof value === "string" ? value.trim().toLowerCase() : "";
  return isViewLinkName(name) ? name : null;
}

/**
 * Whether a URL is a Dragonglass link, and the `view` it asks for (`""` when it names
 * none). Other `obsidian://` links and web links give `null`.
 */
export function parseViewLink(url: string): { view: string; capture?: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  // `obsidian://dragonglass?…` parses with the action as the host; allow a trailing slash too.
  const action = (parsed.host || parsed.pathname.replace(/^\/+/, "")).replace(/\/+$/, "").toLowerCase();
  if (parsed.protocol !== "obsidian:" || action !== VIEW_LINK_ACTION) return null;
  const capture = parsed.searchParams.get("capture");
  return { view: parsed.searchParams.get("view") ?? "", ...(capture === null ? {} : { capture }) };
}

/** What a capture link asks for: the Quick Capture dialog, or an Item filed straight away. */
export type CaptureRequest = { kind: "dialog" } | { kind: "file"; title: string; details: string };

/** How long a captured title may be; longer text is kept whole in the Item's notes. */
export const CAPTURE_TITLE_LENGTH = 100;

/**
 * Reads a link's `capture` value: none (`undefined`) is no capture; an empty one opens
 * the dialog (Obsidian hands a bare `?capture` over as `""` or `"true"`); any other text
 * is filed. Its first line is the title, cut at a word when long, with the whole text
 * kept below whenever the title doesn't hold all of it.
 */
export function captureRequest(value: string | undefined): CaptureRequest | null {
  if (value === undefined) return null;
  const text = value.replace(/\r\n?/g, "\n").trim();
  if (!text || text === "true") return { kind: "dialog" };
  const [firstLine = ""] = text.split("\n");
  const line = firstLine.replace(/\s+/g, " ").trim();
  if (line.length <= CAPTURE_TITLE_LENGTH) {
    return { kind: "file", title: line, details: text.slice(firstLine.length).trim() };
  }
  const cut = line.slice(0, CAPTURE_TITLE_LENGTH - 1);
  const atWord = cut.lastIndexOf(" ") > CAPTURE_TITLE_LENGTH / 2 ? cut.slice(0, cut.lastIndexOf(" ")) : cut;
  return { kind: "file", title: `${atWord.trimEnd()}…`, details: text };
}

export function viewLink(name: ViewLinkName): string {
  return `obsidian://${VIEW_LINK_ACTION}?view=${name}`;
}

/**
 * What Dragonglass opens when Obsidian starts on this device (`app.saveLocalStorage`, so a phone
 * and a Mac can differ): nothing, or one of these views. A running Sitting is opened instead of
 * any of them, since going on with it is the next move.
 */
export const START_VIEWS = ["today", "next", "board", "inbox"] as const satisfies readonly ViewLinkName[];

export type StartView = (typeof START_VIEWS)[number];

export const START_VIEW_KEY = "dragonglass-start-view";

/**
 * What this device opens on start: its own choice, or Today on a phone nobody has chosen for
 * (`null`); "Nothing" is stored as `""` and stays nothing.
 */
export function startViewOn(stored: unknown, phone: boolean): StartView | null {
  return stored === null || stored === undefined ? (phone ? "today" : null) : startView(stored);
}

/** The stored start view, or `null` for none (also for anything unknown). */
export function startView(value: unknown): StartView | null {
  return typeof value === "string" && (START_VIEWS as readonly string[]).includes(value) ? value as StartView : null;
}
