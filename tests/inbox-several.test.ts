import { describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type { GtdSnapshot } from "../src/domain/types";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { inboxItem, project } from "./fake-elm";

vi.mock("obsidian", async (original) => ({ ...await original<typeof import("obsidian")>(), stringifyYaml: () => "" }));

/** A vault with these Inbox notes, which records what is created, moved and put in the trash. */
function vault(notes: Record<string, string>) {
  const items = Object.keys(notes).map(inboxItem);
  const projects = [project("P1", { title: "Heating" })];
  const snapshot = {
    revision: 1, inboxItems: items, actions: [], projects, issues: [], actionsById: new Map(),
    inboxItemsById: new Map(items.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])),
  } as unknown as GtdSnapshot;
  const created: Record<string, string> = {};
  const trashed: string[] = [];
  const moved: string[] = [];
  const fields: Record<string, Record<string, unknown>> = {};
  const read = async (file: TFile) => notes[file.path] ?? created[file.path] ?? "";
  const app = {
    vault: {
      getAbstractFileByPath: () => null, createFolder: async (path: string) => ({ path }), getAllLoadedFiles: () => [], adapter: { stat: async () => null },
      create: async (path: string, content: string) => { created[path] = content; return { path } as TFile; },
      read, cachedRead: read, process: async (file: TFile, change: (content: string) => string) => change(await read(file)),
    },
    fileManager: {
      processFrontMatter: async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => change(fields[file.path] ??= {}),
      trashFile: async (file: TFile) => void trashed.push(file.path),
      renameFile: async (file: TFile) => void moved.push(file.path),
    },
    metadataCache: { getFileCache: () => null },
  } as unknown as App;
  return { gtd: new GtdRepository(app, { getSnapshot: () => snapshot } as unknown as GtdIndex, defaultSettings), created, trashed, moved, fields };
}

const two = { "Inbox/A.md": "# A\n\nThe valve sticks.", "Inbox/B.md": "# B\n\nMeyer is away." };

describe("several Inbox Items at once", () => {
  it("become one Action whose note holds both texts", async () => {
    const { gtd, created, trashed } = vault(two);
    await gtd.combineInboxItems(["Inbox/A.md", "Inbox/B.md"], { nextAction: "Call Meyer", context: "Phone" }, "next-action");
    const [note, ...others] = Object.values(created);
    expect(others).toEqual([]);
    expect(note).toContain("## A\n\nThe valve sticks.\n\n## B\n\nMeyer is away.");
    expect(trashed).toEqual(["Inbox/A.md", "Inbox/B.md"]);
  });

  it("stay as support material when parked as a Project without an Action", async () => {
    const { gtd, trashed, moved } = vault(two);
    await gtd.combineInboxItems(["Inbox/A.md", "Inbox/B.md"], { projectId: "P1" }, "someday");
    expect(trashed).toEqual([]);
    expect(moved).toEqual(["Inbox/A.md", "Inbox/B.md"]);
  });

  it("each become what was decided for it, an idea in the Project's plan", async () => {
    const { gtd, created, trashed, moved } = vault({ ...two, "Inbox/C.md": "# C\n\nKeep me." });
    await gtd.processInboxItems([
      { itemId: "Inbox/A.md", role: "action", action: "Free the valve", context: "Home" },
      { itemId: "Inbox/B.md", role: "idea" },
      { itemId: "Inbox/C.md", role: "note" },
    ], { projectId: "P1" });
    expect(Object.values(created).join("\n")).toContain("- [ ] B: Meyer is away.");
    expect(trashed).toEqual(["Inbox/B.md"]);
    expect(moved.sort()).toEqual(["Inbox/A.md", "Inbox/C.md"]);
  });

  it("write nothing when one of them can't be processed", async () => {
    const { gtd, created, trashed, moved } = vault(two);
    await expect(gtd.processInboxItems([
      { itemId: "Inbox/A.md", role: "note" }, { itemId: "Inbox/B.md", role: "action", action: "Call", context: " " },
    ], {})).rejects.toThrow("A context is required.");
    await expect(gtd.processInboxItems([{ itemId: "Inbox/A.md", role: "idea" }], {})).rejects.toThrow("An idea needs a Project.");
    expect([Object.keys(created), trashed, moved]).toEqual([[], [], []]);
  });

  it("marks an Item done on the spot as finished now", async () => {
    const { gtd, fields } = vault(two);
    await gtd.processInboxAsNextAction("Inbox/A.md", { nextAction: "A", status: "done" });
    expect(fields["Inbox/A.md"]).toMatchObject({ status: "done", completed: expect.stringMatching(/^20/) });
  });
});
