import { describe, expect, it, vi } from "vitest";
import { TFile, type App } from "obsidian";
import type { GtdChange } from "../src/domain/usage-log";
import type { Action, GtdSnapshot, InboxItem, Project } from "../src/domain/types";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { action, inboxItem, project } from "./fake-elm";

// The one function the stub doesn't have that writing a note needs.
vi.mock("obsidian", async (original) => ({ ...await original<typeof import("obsidian")>(), stringifyYaml: () => "" }));

/** The Items a test looks up by id. */
const items = new Map<string, InboxItem>();

/** A repository on a vault that takes every write, and the changes it reports. */
function repository(actions: Action[], projects: Project[] = [project("P1")]) {
  const snapshot = {
    revision: 1, inboxItems: [], actions, projects, inboxItemsById: items, issues: [],
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])),
  } as GtdSnapshot;
  const frontmatter: Record<string, unknown> = {};
  const written: string[] = [];
  const paths: string[] = [];
  const trashed: string[] = [];
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => [...items.values()].find((item) => item.file.path === path)?.file ?? null,
      createFolder: async (path: string) => ({ path }),
      getAllLoadedFiles: () => [],
      adapter: { stat: async () => null },
      create: async (path: string, content: string) => { written.push(content); paths.push(path); return { path } as TFile; },
    },
    fileManager: {
      processFrontMatter: async (_file: TFile, change: (frontmatter: Record<string, unknown>) => void) => change(frontmatter),
      trashFile: async (file: TFile) => { trashed.push(file.path); },
      renameFile: async (file: TFile, path: string) => { file.path = path; },
    },
  } as unknown as App;
  const changes: GtdChange[] = [];
  const result = new GtdRepository(app, { getSnapshot: () => snapshot } as unknown as GtdIndex, defaultSettings);
  result.onChange = (change) => changes.push(change);
  return { repository: result, changes, frontmatter, written, paths, trashed };
}

describe("the changes a repository reports", () => {
  it("names a new Action's status", async () => {
    const { repository: gtd, changes } = repository([]);
    const id = await gtd.createAction({ title: "Call", status: "next", context: "Phone" });
    expect(changes).toEqual([{ entity: "action", id, change: "created", to: "next" }]);
  });

  it("keeps the picture a Next Action was made from, and shows it in the Action's note", async () => {
    const { repository: gtd, changes, written } = repository([]);
    const item = inboxItem("GTD/Inbox/Photo 2026-12-24 06.51.jpg");
    await gtd.processInboxPictureAsNextAction(item, { nextAction: "Pay the gas bill", context: "Laptop" });
    expect(item.file.path).toBe("General Reference/Pay the gas bill.jpg");
    expect(written[0]).toContain("![[General Reference/Pay the gas bill.jpg]]");
    expect(changes.at(-1)).toEqual({ entity: "inbox-item", id: item.id, change: "processed", to: "action" });
    const other = inboxItem("GTD/Inbox/Photo 2.jpg");
    await expect(gtd.processInboxPictureAsNextAction(other, { nextAction: "Pay", context: " " })).rejects.toThrow("context");
    expect(other.file.path).toBe("GTD/Inbox/Photo 2.jpg");
  });

  it("puts the text read from a photo where the photo goes", async () => {
    const block = (fold: string) => `> [!quote]${fold} Text in the photo\n> Pay 80 €`;
    const photo = (gtd: GtdRepository, name = "Bill") => {
      const item = { ...inboxItem(`GTD/Inbox/${name}.jpg`), raw: true };
      Object.setPrototypeOf(item.file, TFile.prototype);
      items.set(item.id, item);
      gtd.photoTexts.set(item.file, "Pay 80 €");
      return item;
    };
    // The photo goes to the trash or to reference: the Action's note has the words.
    let { repository: gtd, written, paths, trashed } = repository([]);
    await gtd.processInboxAsNextAction(photo(gtd), { nextAction: "Pay", context: "Laptop" });
    await gtd.processInboxPictureAsNextAction(photo(gtd), { nextAction: "Pay", context: "Laptop" });
    expect(written[0]).toContain(`# Pay\n\n${block("-")}\n\n## Done when`);
    expect(written[1]).toContain(`![[General Reference/Pay.jpg]]\n\n${block("-")}\n\n## Done when`);
    expect(trashed).toEqual(["GTD/Inbox/Bill.jpg"]);
    // Two pages made into one Action.
    ({ repository: gtd, written, paths, trashed } = repository([]));
    const pages = [photo(gtd, "Page 1"), photo(gtd, "Page 2")];
    await gtd.combineInboxItems(pages.map((page) => page.id), { nextAction: "Pay", context: "Laptop" }, "next-action");
    expect(written[0]).toContain(`## Page 1.jpg\n\n${block("-")}\n\n## Page 2.jpg\n\n${block("-")}`);
    // Filed, or parked without an Action to hold the words: a note beside the photo has them.
    ({ repository: gtd, written, paths, trashed } = repository([]));
    await gtd.processInboxAsReference(photo(gtd), {});
    await gtd.processInboxAsParkedProject(photo(gtd), { projectId: "P1" }, "someday");
    expect(paths[0]).toBe("General Reference/Bill.md");
    expect(written[0]).toBe(`![[General Reference/Bill.jpg]]\n\n${block("+")}\n`);
    expect(paths[1]).toMatch(/^Project Support Material\/.+\/Bill\.md$/);
    expect(trashed).toEqual([]);
  });

  it("tells a finished Action from one put in focus and one edited", async () => {
    const { repository: gtd, changes } = repository([action("A1")]);
    await gtd.updateAction("A1", { due: "2026-12-24" });
    await gtd.updateAction("A1", { focus: true });
    await gtd.setActionStatus("A1", "done");
    expect(changes).toEqual([
      { entity: "action", id: "A1", change: "edited" },
      { entity: "action", id: "A1", change: "focus", to: "on" },
      { entity: "action", id: "A1", change: "status", from: "next", to: "done" },
    ]);
  });

  it("keeps the day a Project was put in focus, until it is no longer Active", async () => {
    const { repository: gtd, changes, frontmatter } = repository([], [project("P1")]);
    await gtd.updateProject("P1", { focusSince: "2026-12-23" });
    expect(frontmatter.focus_since).toBe("2026-12-23");
    expect(changes).toEqual([{ entity: "project", id: "P1", change: "focus", to: "on" }]);
    await gtd.updateProject("P1", { status: "someday" });
    expect(frontmatter.focus_since).toBeNull();
  });

  it("reports a review, and the parents activated by a sub-project as automatic", async () => {
    const { repository: gtd, changes } = repository([], [
      project("P1", { status: "backlog" }), project("P2", { status: "backlog", parentProjectId: "P1" }),
    ]);
    await gtd.markProjectReviewed("P1");
    await gtd.setProjectStatus("P2", "active");
    expect(changes).toEqual([
      { entity: "project", id: "P1", change: "reviewed" },
      { entity: "project", id: "P2", change: "status", from: "backlog", to: "active" },
      { entity: "project", id: "P1", change: "status", from: "backlog", to: "active", automatic: true },
    ]);
  });

  it("reports a deleted Action, and nothing when the write failed", async () => {
    const { repository: gtd, changes } = repository([action("A1")]);
    await gtd.trashAction("A1");
    await expect(gtd.updateAction("missing", { status: "done" })).rejects.toThrow();
    expect(changes).toEqual([{ entity: "action", id: "A1", change: "deleted", from: "next" }]);
  });
});
