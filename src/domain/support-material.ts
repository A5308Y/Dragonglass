/**
 * How a Project's Support Material is laid out: what is pinned on top, and the groups below it.
 *
 * A group is a folder in the Project's support folder, so files are organised where they lie. Web
 * links and linked files have no place in that folder: which group they show in is kept in the
 * Project note, as are the pins and the order of the groups.
 */

/** The layout as the Project note keeps it. */
export interface SupportLayout {
  /** `support_pinned`: wikilinks and web links, in order. */
  pinned: string[];
  /** `support_groups`: folders inside the support folder, in order. */
  groups: string[];
  /** `support_link_groups`: the links and linked files of each group, as `external_links` and `linked_files` have them. */
  linkGroups: Record<string, string[]>;
}

export interface SupportItem {
  id: string;
  /** The Project whose material it is: the one shown, or a sub-project. */
  owner: string;
  title: string;
  /** The folder it is in, relative to its owner's support folder; `""` for none. */
  folder: string;
  /** When it last changed, in milliseconds; 0 when that isn't known, as for a web link. */
  changed: number;
  note: boolean;
}

export interface SupportGroup<Item> {
  key: string;
  label: string;
  kind: "loose" | "folder" | "project";
  items: Item[];
}

export const PINNED_GROUP = "pinned";
export const LOOSE_GROUP = "loose";
const FOLDER_PREFIX = "folder:";
const PROJECT_PREFIX = "project:";

/** How many notes stand in for the pins while nothing is pinned. */
export const RECENT_NOTES = 3;

export function folderGroupKey(folder: string): string {
  return folder ? `${FOLDER_PREFIX}${folder}` : LOOSE_GROUP;
}

export function projectGroupKey(projectId: string): string {
  return `${PROJECT_PREFIX}${projectId}`;
}

/** Where a group's items belong; `undefined` for the pins, which aren't a place. */
export function groupPlace(key: string, projectId: string): { owner: string; folder: string } | undefined {
  if (key === LOOSE_GROUP) return { owner: projectId, folder: "" };
  if (key.startsWith(FOLDER_PREFIX)) return { owner: projectId, folder: key.slice(FOLDER_PREFIX.length) };
  if (key.startsWith(PROJECT_PREFIX)) return { owner: key.slice(PROJECT_PREFIX.length), folder: "" };
  return undefined;
}

/** What an item's ID stands for: a support file, a linked file or a web link of `owner`. */
export type SupportRef = { kind: "file" | "linked" | "link"; owner: string; value: string };

export function supportItemId(ref: SupportRef): string {
  return `${ref.kind}:${ref.owner}:${ref.value}`;
}

export function parseSupportItemId(id: string): SupportRef | undefined {
  const match = /^(file|linked|link):([^:]*):([\s\S]+)$/.exec(id);
  return match ? { kind: match[1] as SupportRef["kind"], owner: match[2]!, value: match[3]! } : undefined;
}

export interface SupportArrangement<Item> {
  pinned: Item[];
  /** The notes changed last, while nothing is pinned. They stay in their groups too, unless there is only one plain list. */
  recent: Item[];
  groups: SupportGroup<Item>[];
}

/**
 * Sorts material into pins and groups: first what is in no group, then the folders in their order (new ones
 * after them by name), then each sub-project's own. Newest first within a group; what has no date comes last.
 */
export function arrangeSupport<Item extends SupportItem>(input: {
  projectId: string;
  items: readonly Item[];
  /** IDs of the pinned items, in order; one that is gone is left out. */
  pinnedIds: readonly string[];
  /** The groups in the user's order that still exist, empty ones too. */
  folders: readonly string[];
  /** Titles of the sub-projects, in the order they are shown. */
  subprojects: readonly { id: string; title: string }[];
}): SupportArrangement<Item> {
  const byId = new Map(input.items.map((item) => [item.id, item]));
  const pinned = [...new Set(input.pinnedIds)].flatMap((id) => byId.get(id) ?? []);
  const isPinned = new Set(pinned.map((item) => item.id));
  const newestFirst = [...input.items].sort((left, right) =>
    right.changed - left.changed || (left.changed ? left.title.localeCompare(right.title) : 0));
  const rest = newestFirst.filter((item) => !isPinned.has(item.id));
  const own = rest.filter((item) => item.owner === input.projectId);

  const found = [...new Set(input.items.filter((item) => item.owner === input.projectId && item.folder).map((item) => item.folder))]
    .sort((left, right) => left.localeCompare(right));
  const folders = [...new Set([...input.folders, ...found])];
  const groups: SupportGroup<Item>[] = [
    { key: LOOSE_GROUP, label: "Not grouped", kind: "loose" as const, items: own.filter((item) => !item.folder) },
    ...folders.map((folder) => ({
      key: folderGroupKey(folder), label: folder.split("/").join(" / "), kind: "folder" as const, items: own.filter((item) => item.folder === folder),
    })),
    ...input.subprojects.map((project) => ({
      key: projectGroupKey(project.id), label: project.title, kind: "project" as const, items: rest.filter((item) => item.owner === project.id),
    })).filter((group) => group.items.length),
  ];

  const recent = pinned.length ? [] : newestFirst.filter((item) => item.note).slice(0, RECENT_NOTES);
  if (groups.length === 1 && recent.length) {
    // One plain list: a note shown on top would only be said twice.
    const shown = new Set(recent.map((item) => item.id));
    groups[0]!.items = groups[0]!.items.filter((item) => !shown.has(item.id));
  }
  return { pinned, recent, groups };
}

/** Puts `entry` before `before` (at the end without one), once. */
export function placeBefore(list: readonly string[], entry: string, before?: string): string[] {
  if (before === entry) return [...list];
  const rest = list.filter((other) => other !== entry);
  const index = before === undefined ? -1 : rest.indexOf(before);
  return index < 0 ? [...rest, entry] : [...rest.slice(0, index), entry, ...rest.slice(index)];
}

/** Shows a link or linked file in `folder`, or in no group for `""`. */
export function withLinkInGroup(linkGroups: Readonly<Record<string, string[]>>, entry: string, folder: string): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [group, entries] of Object.entries(linkGroups)) {
    const kept = entries.filter((other) => other !== entry);
    if (kept.length) next[group] = kept;
  }
  if (folder) next[folder] = [...(next[folder] ?? []), entry];
  return next;
}

/** The group a link or linked file shows in, `""` for none. */
export function linkGroup(linkGroups: Readonly<Record<string, string[]>>, entry: string): string {
  return Object.entries(linkGroups).find(([, entries]) => entries.includes(entry))?.[0] ?? "";
}

/** Carries a renamed group, and the groups inside it, over in the layout. */
export function withGroupRenamed(layout: SupportLayout, from: string, to: string): SupportLayout {
  const renamed = (folder: string) => folder === from || folder.startsWith(`${from}/`) ? `${to}${folder.slice(from.length)}` : folder;
  const linkGroups: Record<string, string[]> = {};
  for (const [group, entries] of Object.entries(layout.linkGroups)) {
    linkGroups[renamed(group)] = [...(linkGroups[renamed(group)] ?? []), ...entries];
  }
  return { ...layout, groups: [...new Set(layout.groups.map(renamed))], linkGroups };
}

/** How much of a note its card shows; the card fades out what doesn't fit. */
const PREVIEW_LINES = 12;
const PREVIEW_LENGTH = 900;

/** The start of a note, still Markdown, without the heading that repeats its title. */
export function supportPreview(body: string): string {
  const lines = body.replace(/^\s*# [^\n]*\n?/, "").trim().split("\n");
  let preview = lines.slice(0, PREVIEW_LINES).join("\n");
  if (preview.length > PREVIEW_LENGTH) preview = `${preview.slice(0, PREVIEW_LENGTH).trimEnd()}…`;
  // A code block cut in half would swallow the rest of the card.
  return (preview.match(/^\s*```/gm)?.length ?? 0) % 2 ? `${preview}\n\`\`\`` : preview;
}

const EXCERPT_LENGTH = 200;

/** A note's first words as plain text, for its row. */
export function supportExcerpt(body: string): string {
  const line = supportPreview(body).split("\n")
    .filter((candidate) => !/^\s*(#{1,6}\s|```|\||>\s*\[!|[-*_]{3,}\s*$|!\[)/.test(candidate))
    .map(plainLine)
    .find(Boolean) ?? "";
  return line.length > EXCERPT_LENGTH ? `${line.slice(0, EXCERPT_LENGTH).trimEnd()}…` : line;
}

function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[.\]\s+)?/, "")
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|==|`/g, "")
    .replace(/(^|[^\w*])\*([^*]+)\*(?!\w)/g, "$1$2")
    .trim();
}
