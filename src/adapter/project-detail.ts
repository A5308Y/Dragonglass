import { Menu, Notice, TFile, type MenuItem } from "obsidian";
import { CHAT_NOTE_KIND } from "../domain/chat";
import { parseExternalLink } from "../domain/external-links";
import { projectSupportFiles } from "../domain/project-board";
import {
  LOOSE_GROUP, PINNED_GROUP, arrangeSupport, folderGroupKey, groupPlace, linkGroup, parseSupportItemId, placeBefore, projectGroupKey, supportExcerpt,
  supportItemId, supportPreview, withLinkInGroup, type SupportGroup, type SupportItem, type SupportLayout, type SupportRef,
} from "../domain/support-material";
import type { Project } from "../domain/types";
import { isVaultImage } from "../ui/image-input";
import { LinkFileModal } from "../ui/link-file";
import type { GtdServices } from "../ui/services";
import { showUndoNotice, trashWithUndo } from "../ui/undo";
import { displayDate, localDate } from "../utils/date";
import { noteBody } from "../utils/markdown";
import { normalizeVaultPath, parentPath } from "../utils/path";
import type { ElmNonMenuCommand, ElmProjectDetailDto, ElmSupportDto, ElmSupportItemDto, ElmSupportSort } from "./protocol";

/**
 * A Project's Support Material and the commands that change it, shared by the views that show it: the
 * Project page's Support tab, the running Sitting and Brainstorm (`Gtd.Support` in Elm). How it is
 * grouped is decided in `src/domain/support-material.ts`.
 */

/** The commands `executeSupportCommand` handles. */
export const SUPPORT_COMMANDS = [
  "open-file", "show-chat", "create-support-note", "read-support-note", "update-support-note", "link-project-file", "add-project-link",
  "create-support-group", "show-support-menu", "show-support-group-menu", "move-support-item", "move-support-group", "set-support-sort",
] as const;

type SupportCommand = Extract<ElmNonMenuCommand, { type: (typeof SUPPORT_COMMANDS)[number] }>;

export function isSupportCommand(command: { type: string }): command is SupportCommand {
  return (SUPPORT_COMMANDS as readonly string[]).includes(command.type);
}

/** How the groups are sorted, per device: `name`, or anything else for the newest first. */
const SORT_KEY = "dragonglass-support-sort";

type Item = ElmSupportItemDto & SupportItem;

/**
 * Everything the Support tab shows for a Project. `files` are the Project's own support files, for a view
 * that lists its sub-projects' material apart; without it, each sub-project's material is a group here.
 */
export async function projectDetail(services: GtdServices, project: Project, files?: readonly TFile[]): Promise<ElmProjectDetailDto> {
  const [purpose, desiredOutcome, diary, ideas, steps, support] = await Promise.all([
    services.repository.readProjectPurpose(project),
    services.repository.readDesiredOutcome(project),
    services.repository.readProjectDiary(project),
    services.repository.planIdeas(project),
    services.repository.planSteps(project),
    supportMaterial(services, project, files),
  ]);
  return {
    projectId: project.id,
    purpose,
    desiredOutcome,
    ideas,
    steps,
    diary: diary.map((entry) => ({ timestamp: entry.timestamp ?? "", text: entry.text })),
    support,
  };
}

async function supportMaterial(services: GtdServices, project: Project, files?: readonly TFile[]): Promise<ElmSupportDto> {
  const { repository } = services;
  const below = files ? [] : descendants(project, repository.index.getSnapshot().projects);
  const filesOf = files ? new Map([[project.id, files]]) : ownedFiles(services, project, below);
  const today = localDate();
  const items = (await Promise.all([project, ...below].map(async (owner) => [
    ...await Promise.all((filesOf.get(owner.id) ?? []).map((file) => fileItem(services, owner, file, today))),
    ...linkedItems(services, owner, today),
    ...linkItems(owner),
  ]))).flat();
  const { pinned, recent, groups } = arrangeSupport<Item>({
    projectId: project.id,
    items,
    pinnedIds: pinnedIds(services, project, items),
    folders: repository.supportGroups(project),
    subprojects: below,
  });
  return {
    sort: services.app.loadLocalStorage(SORT_KEY) === "name" ? "name" : "recent",
    pinned: pinned.map(dto),
    recent: recent.map(dto),
    groups: groups.map((group) => ({ ...group, items: group.items.map(dto) })),
  };
}

/** The Projects below one, each right after its parent. */
function descendants(project: Project, projects: readonly Project[], seen = new Set([project.id])): Project[] {
  return projects.filter((candidate) => candidate.parentProjectId === project.id).flatMap((child) => {
    if (seen.has(child.id)) return [];
    seen.add(child.id);
    return [child, ...descendants(child, projects, seen)];
  });
}

/**
 * The files in the Project's folder, each under the Project whose folder holds it most deeply. One owned by
 * a Project that isn't below this one is still in its folder, so it is listed as its own.
 */
function ownedFiles(services: GtdServices, project: Project, below: readonly Project[]): Map<string, TFile[]> {
  const byPath = new Map(services.repository.supportFiles(project).map((file) => [file.path, file]));
  const folders = [project, ...below].flatMap(({ id, supportPath }) => supportPath ? [{ id, path: supportPath }] : []);
  return new Map([...projectSupportFiles(folders, byPath.keys())].map(([id, paths]) => [id, paths.map((path) => byPath.get(path)!)]));
}

function dto(item: Item): ElmSupportItemDto {
  const { owner: _owner, folder: _folder, note: _note, ...shown } = item;
  return shown;
}

async function fileItem(services: GtdServices, owner: Project, file: TFile, today: string): Promise<Item> {
  const frontmatter = services.app.metadataCache.getFileCache(file)?.frontmatter;
  const note = file.extension === "md" && services.repository.isPlainSupportFile(file);
  const kind = note ? frontmatter?.dragonglass === CHAT_NOTE_KIND ? "chat" as const : "note" as const
    : isVaultImage(file) ? "image" as const : "attachment" as const;
  const { excerpt, preview } = note ? await noteStart(services, file) : { excerpt: "", preview: "" };
  return {
    id: supportItemId({ kind: "file", owner: owner.id, value: file.path }),
    owner: owner.id,
    title: file.basename,
    folder: relativeFolder(owner, file),
    note,
    kind,
    path: file.path,
    url: "",
    extension: file.extension.toLocaleUpperCase(),
    fileKey: fileKey(file),
    excerpt,
    preview,
    resourceUrl: kind === "image" ? services.app.vault.getResourcePath(file) : "",
    ...changedAt(file, today),
  };
}

function linkedItems(services: GtdServices, owner: Project, today: string): Item[] {
  return services.repository.linkedFiles(owner).map(({ link, file }) => ({
    id: supportItemId({ kind: "linked", owner: owner.id, value: link }),
    owner: owner.id,
    title: file ? file.extension === "md" ? file.basename : file.name : link.replace(/^\[\[|\]\]$/g, ""),
    folder: linkGroup(owner.supportLayout?.linkGroups ?? {}, link),
    note: false,
    kind: "linked",
    path: file?.path ?? "",
    url: "",
    extension: file?.extension.toLocaleUpperCase() ?? "",
    fileKey: "",
    excerpt: file ? parentPath(file.path) : "",
    preview: "",
    resourceUrl: "",
    ...file ? changedAt(file, today) : { changed: 0, changedOn: "" },
  }));
}

function linkItems(owner: Project): Item[] {
  return (owner.externalLinks ?? []).flatMap((raw) => {
    const link = parseExternalLink(raw);
    return link ? [{
      id: supportItemId({ kind: "link", owner: owner.id, value: link.entry }),
      owner: owner.id,
      title: link.title,
      folder: linkGroup(owner.supportLayout?.linkGroups ?? {}, link.entry),
      note: false,
      kind: "link" as const,
      path: "",
      url: link.url,
      extension: "",
      fileKey: "",
      excerpt: link.title === link.url ? "" : new URL(link.url).host.replace(/^www\./, ""),
      preview: "",
      resourceUrl: "",
      changed: 0,
      changedOn: "",
    }] : [];
  });
}

/** Obsidian keeps a file's object through a move, so numbering the objects tells a moved file from another one. */
const fileKeys = new WeakMap<TFile, string>();
let fileCount = 0;

function fileKey(file: TFile): string {
  const key = fileKeys.get(file) ?? String(++fileCount);
  fileKeys.set(file, key);
  return key;
}

/** The day a file changed, without the year while it is this one. */
function changedAt(file: TFile, today: string): { changed: number; changedOn: string } {
  const day = localDate(new Date(file.stat.mtime));
  const shown = displayDate(day);
  return { changed: file.stat.mtime, changedOn: day.slice(0, 4) === today.slice(0, 4) ? shown.slice(0, 6) : shown };
}

function relativeFolder(owner: Project, file: TFile): string {
  const root = normalizeVaultPath(owner.supportPath ?? "");
  const folder = parentPath(file.path);
  return root && folder.startsWith(`${root}/`) ? folder.slice(root.length + 1) : "";
}

/** How notes start, kept until they change: a Project's detail is sent again with every change to the vault. */
const starts = new WeakMap<TFile, { mtime: number; excerpt: string; preview: string }>();

async function noteStart(services: GtdServices, file: TFile): Promise<{ excerpt: string; preview: string }> {
  const { mtime } = file.stat;
  const known = starts.get(file);
  if (known?.mtime === mtime) return known;
  // Deleted since it was listed: it is gone with the next change, so it is no reason to show nothing.
  const body = noteBody(await services.app.vault.cachedRead(file).catch(() => ""));
  const start = { mtime, excerpt: supportExcerpt(body), preview: supportPreview(body) };
  starts.set(file, start);
  return start;
}

/** The items the Project note pins, in its order. A pinned file is found by what its link leads to. */
function pinnedIds(services: GtdServices, project: Project, items: readonly Item[]): string[] {
  const byPath = new Map(items.filter((item) => item.path).map((item) => [item.path, item.id]));
  const byUrl = new Map(items.filter((item) => item.url).map((item) => [item.url, item.id]));
  return (project.supportLayout?.pinned ?? []).flatMap((pin) => {
    const file = services.repository.supportPinFile(project, pin);
    return (file ? byPath.get(file.path) : byUrl.get(parseExternalLink(pin)?.url ?? "")) ?? [];
  });
}

/** Opens, creates, reads, saves, links, arranges and removes Support Material; what can be taken back offers Undo. */
export async function executeSupportCommand(services: GtdServices, command: SupportCommand): Promise<unknown> {
  const { repository } = services;
  switch (command.type) {
    case "open-file": {
      const file = services.app.vault.getAbstractFileByPath(command.path);
      if (!(file instanceof TFile)) throw new Error(`File '${command.path}' no longer exists.`);
      await services.openFile(file);
      return;
    }
    case "show-chat":
      return services.showChat(command.path);
    case "create-support-note":
      return (await repository.createProjectSupportNote(command.projectId, command.title)).path;
    case "read-support-note":
      return repository.readProjectSupportNote(command.projectId, command.path);
    case "update-support-note":
      await repository.updateProjectSupportNote(command.projectId, command.path, command.body);
      return;
    case "link-project-file": {
      const target = requireProject(services, command.projectId);
      // Support material is already listed, and a Project need not link its own note.
      const linked = new Set(repository.linkedFiles(target).flatMap((entry) => entry.file ? [entry.file.path] : []));
      const own = new Set(repository.supportFiles(target).map((file) => file.path));
      const candidates = services.app.vault.getFiles()
        .filter((file) => file.path !== target.file.path && !linked.has(file.path) && !own.has(file.path))
        .sort((left, right) => left.path.localeCompare(right.path));
      new LinkFileModal(services.app, candidates, (file) => {
        void repository.linkProjectFile(target.id, file)
          .catch((error: unknown) => new Notice(error instanceof Error ? error.message : "Could not link the file."));
      }).open();
      return;
    }
    case "add-project-link":
      return repository.addProjectLink(command.projectId, command.url, command.title);
    case "create-support-group":
      await newGroup(services, command.projectId);
      return;
    case "show-support-menu":
      return showItemMenu(services, requireProject(services, command.projectId), requireRef(command.itemId), command);
    case "show-support-group-menu":
      return showGroupMenu(services, requireProject(services, command.projectId), command.group, command);
    case "move-support-item": {
      const project = requireProject(services, command.projectId);
      const ref = requireRef(command.itemId);
      if (command.group === PINNED_GROUP) return pin(services, project, ref, command.beforeId ? requireRef(command.beforeId) : undefined);
      // Dropped on a group, a pinned item leaves the pins, or nothing would seem to happen.
      return moveItem(services, project, ref, command.group, true);
    }
    case "move-support-group": {
      const folders = await shownFolders(services, requireProject(services, command.projectId));
      const moved = groupPlace(command.group, command.projectId)?.folder;
      const before = command.before === undefined ? undefined : groupPlace(command.before, command.projectId)?.folder;
      if (!moved) return;
      return repository.updateSupportLayout(command.projectId, (layout) => ({ ...layout, groups: placeBefore(folders, moved, before || undefined) }));
    }
    case "set-support-sort":
      services.app.saveLocalStorage(SORT_KEY, command.sort satisfies ElmSupportSort);
      return;
  }
}

function requireProject(services: GtdServices, id: string): Project {
  const found = services.repository.index.getSnapshot().projectsById.get(id);
  if (!found) throw new Error("This Project no longer exists.");
  return found;
}

function requireRef(itemId: string): SupportRef {
  const ref = parseSupportItemId(itemId);
  if (!ref) throw new Error("This piece of Support Material no longer exists.");
  return ref;
}

function requireFile(services: GtdServices, ref: SupportRef): TFile {
  const file = refFile(services, ref);
  if (!file) throw new Error("This file no longer exists.");
  return file;
}

function refFile(services: GtdServices, ref: SupportRef): TFile | null {
  if (ref.kind === "link") return null;
  if (ref.kind === "linked") {
    return services.repository.linkedFiles(requireProject(services, ref.owner)).find((entry) => entry.link === ref.value)?.file ?? null;
  }
  const file = services.app.vault.getAbstractFileByPath(ref.value);
  return file instanceof TFile ? file : null;
}

function refTitle(services: GtdServices, ref: SupportRef): string {
  if (ref.kind === "link") return parseExternalLink(ref.value)?.title ?? ref.value;
  return refFile(services, ref)?.basename ?? ref.value;
}

/** The Project's folder groups in the order they are shown, empty ones too. */
async function shownFolders(services: GtdServices, project: Project): Promise<string[]> {
  const { groups } = await supportMaterial(services, project);
  return groups.filter((group) => group.kind === "folder").map((group) => group.key.slice(folderGroupKey("x").length - 1));
}

async function newGroup(services: GtdServices, projectId: string): Promise<string> {
  const name = (await services.promptForText("New group", "Group name…")).trim();
  return name ? services.repository.createSupportGroup(projectId, name) : "";
}

/** How a pin is written: a link to its file, or the web link as the Project has it. */
function pinEntry(services: GtdServices, project: Project, ref: SupportRef): string {
  return ref.kind === "link" ? ref.value : services.repository.supportFileLink(project, requireFile(services, ref));
}

/** The pin in the Project note that stands for an item, however its link is written there. */
function pinOf(services: GtdServices, project: Project, layout: SupportLayout, ref: SupportRef): string | undefined {
  const file = refFile(services, ref);
  const url = ref.kind === "link" ? parseExternalLink(ref.value)?.url : undefined;
  return layout.pinned.find((entry) =>
    file ? services.repository.supportPinFile(project, entry)?.path === file.path : url !== undefined && parseExternalLink(entry)?.url === url);
}

async function pin(services: GtdServices, project: Project, ref: SupportRef, before?: SupportRef): Promise<void> {
  const entry = pinEntry(services, project, ref);
  await services.repository.updateSupportLayout(project.id, (layout) => {
    const current = pinOf(services, project, layout, ref);
    const target = before && pinOf(services, project, layout, before);
    return { ...layout, pinned: placeBefore(layout.pinned, current ?? entry, target) };
  });
}

async function unpin(services: GtdServices, project: Project, ref: SupportRef): Promise<void> {
  await services.repository.updateSupportLayout(project.id, (layout) => {
    const current = pinOf(services, project, layout, ref);
    return { ...layout, pinned: layout.pinned.filter((entry) => entry !== current) };
  });
}

/** Moves an item into a group. A file moves in the vault; a link or linked file only shows somewhere else. */
async function moveItem(services: GtdServices, project: Project, ref: SupportRef, group: string, leavePins = false): Promise<void> {
  const { repository } = services;
  const place = groupPlace(group, project.id);
  if (!place) return;
  const owner = requireProject(services, place.owner);
  const title = refTitle(services, ref);
  const label = group === LOOSE_GROUP ? "out of its group" : `to ${place.owner === project.id ? place.folder : owner.title}`;
  const pins = project.supportLayout?.pinned ?? [];
  const wasPinned = pinOf(services, project, { pinned: pins, groups: [], linkGroups: {} }, ref) !== undefined;
  if (leavePins && wasPinned) await unpin(services, project, ref);
  const pinAgain = async () => {
    if (leavePins && wasPinned) await repository.updateSupportLayout(project.id, (layout) => ({ ...layout, pinned: pins }));
  };

  if (ref.kind === "file") {
    const file = requireFile(services, ref);
    const from = relativeFolder(requireProject(services, ref.owner), file);
    if (!await repository.moveSupportFile(file, place.owner, place.folder)) return;
    showUndoNotice(`Moved “${title}” ${label}.`, async () => {
      await repository.moveSupportFile(file, ref.owner, from);
      await pinAgain();
    });
    return;
  }

  if (place.owner === ref.owner) {
    const from = linkGroup(requireProject(services, ref.owner).supportLayout?.linkGroups ?? {}, ref.value);
    if (from === place.folder) return;
    const show = (folder: string) => repository.updateSupportLayout(ref.owner, (layout) =>
      ({ ...layout, linkGroups: withLinkInGroup(layout.linkGroups, ref.value, folder) }));
    await show(place.folder);
    showUndoNotice(`Moved “${title}” ${label}.`, async () => {
      await show(from);
      await pinAgain();
    });
    return;
  }

  // To another Project: linked there first, so that a failure leaves it linked twice rather than nowhere.
  const linkTo = await addToProject(services, ref, place.owner);
  if (place.folder && linkTo) {
    await repository.updateSupportLayout(place.owner, (layout) => ({ ...layout, linkGroups: withLinkInGroup(layout.linkGroups, linkTo, place.folder) }));
  }
  await dropFromProject(services, ref);
  new Notice(`Moved “${title}” ${label}.`);
}

/** Adds a link or linked file to another Project; returns how it is written there. */
async function addToProject(services: GtdServices, ref: SupportRef, projectId: string): Promise<string | undefined> {
  if (ref.kind === "linked") {
    const file = requireFile(services, ref);
    await services.repository.linkProjectFile(projectId, file);
    return services.repository.supportFileLink(requireProject(services, projectId), file);
  }
  const link = parseExternalLink(ref.value);
  if (!link) return undefined;
  await services.repository.addProjectLink(projectId, link.url, link.title === link.url ? "" : link.title);
  return ref.value;
}

/** Takes a link or linked file off its Project, and out of its group there. */
async function dropFromProject(services: GtdServices, ref: SupportRef): Promise<void> {
  if (ref.kind === "linked") await services.repository.unlinkProjectFile(ref.owner, ref.value);
  else await services.repository.removeProjectLink(ref.owner, ref.value);
  await services.repository.updateSupportLayout(ref.owner, (layout) => ({ ...layout, linkGroups: withLinkInGroup(layout.linkGroups, ref.value, "") }));
}

/** Deletes a file, or removes a link; either can be undone, with its pin and its group. */
async function removeItem(services: GtdServices, project: Project, ref: SupportRef): Promise<void> {
  const { repository } = services;
  if (ref.kind === "file") {
    const file = requireFile(services, ref);
    return trashWithUndo(services.app, file, `Deleted “${file.basename}”.`, () => repository.trashSupportFile(file));
  }
  const title = refTitle(services, ref);
  const file = refFile(services, ref);
  const group = linkGroup(requireProject(services, ref.owner).supportLayout?.linkGroups ?? {}, ref.value);
  const pins = project.supportLayout?.pinned ?? [];
  await unpin(services, project, ref);
  await dropFromProject(services, ref);
  // A link to a file that is gone has nothing to restore.
  if (ref.kind === "linked" && !file) return;
  showUndoNotice(ref.kind === "linked" ? `Unlinked “${title}”.` : `Removed “${title}”.`, async () => {
    if (file) await repository.linkProjectFile(ref.owner, file);
    else {
      const link = parseExternalLink(ref.value)!;
      await repository.addProjectLink(ref.owner, link.url, link.title === link.url ? "" : link.title);
    }
    if (group) await repository.updateSupportLayout(ref.owner, (layout) => ({ ...layout, linkGroups: withLinkInGroup(layout.linkGroups, ref.value, group) }));
    if (pins.length) await repository.updateSupportLayout(project.id, (layout) => ({ ...layout, pinned: pins }));
  });
}

async function renameItem(services: GtdServices, ref: SupportRef): Promise<void> {
  const title = refTitle(services, ref);
  const name = (await services.promptForText(`Rename “${title}”`, "New name…")).trim();
  if (!name) return;
  if (ref.kind === "link") await services.repository.renameProjectLink(ref.owner, ref.value, name);
  else await services.repository.renameSupportFile(requireFile(services, ref), name);
}

/** Runs a menu's choice, saying what went wrong where the menu was. */
function choose(run: () => Promise<unknown>): () => void {
  return () => void run().catch((error: unknown) => new Notice(error instanceof Error ? error.message : "That didn't work."));
}

async function showItemMenu(services: GtdServices, project: Project, ref: SupportRef, at: { x: number; y: number }): Promise<void> {
  const { groups } = await supportMaterial(services, project);
  const file = refFile(services, ref);
  const itemId = supportItemId(ref);
  const pinnedNow = pinOf(services, project, project.supportLayout ?? { pinned: [], groups: [], linkGroups: {} }, ref) !== undefined;
  // An Action or Project kept in the folder is changed as what it is, not from here.
  const plain = ref.kind !== "file" || file !== null && services.repository.isPlainSupportFile(file);
  const menu = new Menu();
  if (file || ref.kind === "link") {
    menu.addItem((entry) => entry.setTitle(pinnedNow ? "Unpin" : "Pin on top")
      .onClick(choose(() => pinnedNow ? unpin(services, project, ref) : pin(services, project, ref))));
    if (plain) menu.addItem((entry) => {
      // Obsidian has submenus, but its published types don't mention them.
      const submenu = (entry.setTitle("Move to") as MenuItem & { setSubmenu(): Menu }).setSubmenu();
      for (const group of groups) {
        if (!holds(services, project, group, itemId)) {
          submenu.addItem((target) => target.setTitle(group.kind === "loose" ? "No group" : group.label)
            .onClick(choose(() => moveItem(services, project, ref, group.key))));
        }
      }
      submenu.addSeparator();
      submenu.addItem((target) => target.setTitle("New group…").onClick(choose(async () => {
        const folder = await newGroup(services, project.id);
        if (folder) await moveItem(services, project, ref, folderGroupKey(folder));
      })));
    });
  }
  if (plain && (ref.kind === "file" || ref.kind === "link")) {
    menu.addItem((entry) => entry.setTitle("Rename…").onClick(choose(() => renameItem(services, ref))));
  }
  menu.addSeparator();
  if (file) menu.addItem((entry) => entry.setTitle(file.extension === "md" ? "Open note" : "Open file").onClick(choose(async () => services.openFile(file))));
  if (plain) {
    menu.addItem((entry) => entry.setTitle(ref.kind === "file" ? "Delete" : ref.kind === "linked" ? "Unlink" : "Remove link")
      .onClick(choose(() => removeItem(services, project, ref))));
  }
  menu.showAtPosition({ x: at.x, y: at.y });
}

/** Whether an item is in a group already, pinned or not, so that it isn't offered as a place to move to. */
function holds(services: GtdServices, project: Project, group: Pick<SupportGroup<unknown>, "key">, itemId: string): boolean {
  const ref = requireRef(itemId);
  if (ref.owner !== project.id) return group.key === projectGroupKey(ref.owner);
  const file = ref.kind === "file" ? refFile(services, ref) : null;
  const folder = file ? relativeFolder(project, file) : linkGroup(project.supportLayout?.linkGroups ?? {}, ref.value);
  return group.key === folderGroupKey(folder);
}

async function showGroupMenu(services: GtdServices, project: Project, group: string, at: { x: number; y: number }): Promise<void> {
  const { repository } = services;
  const folder = groupPlace(group, project.id)?.folder;
  if (!folder || !group.startsWith(folderGroupKey(folder))) return;
  const folders = await shownFolders(services, project);
  const index = folders.indexOf(folder);
  const files = repository.supportFiles(project).some((file) => file.path.startsWith(`${normalizeVaultPath(project.supportPath ?? "")}/${folder}/`));
  const links = project.supportLayout?.linkGroups[folder]?.length ?? 0;
  const order = (groups: string[]) => choose(() => repository.updateSupportLayout(project.id, (layout) => ({ ...layout, groups })));
  const menu = new Menu();
  menu.addItem((entry) => entry.setTitle("Rename…").onClick(choose(async () => {
    const name = (await services.promptForText(`Rename “${folder}”`, "New name…")).trim();
    if (name) await repository.renameSupportGroup(project.id, folder, name);
  })));
  if (index > 0) menu.addItem((entry) => entry.setTitle("Move up").onClick(order(placeBefore(folders, folder, folders[index - 1]))));
  if (index >= 0 && index < folders.length - 1) {
    menu.addItem((entry) => entry.setTitle("Move down").onClick(order(placeBefore(folders, folder, folders[index + 2]))));
  }
  if (!files && !links) {
    menu.addSeparator();
    menu.addItem((entry) => entry.setTitle("Remove empty group").onClick(choose(() => repository.removeSupportGroup(project.id, folder))));
  }
  menu.showAtPosition({ x: at.x, y: at.y });
}
