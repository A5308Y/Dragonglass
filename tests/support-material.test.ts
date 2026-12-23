import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile, TFolder, type App } from "obsidian";
import { elmSnapshot, parseProjectsCommand } from "../src/adapter/protocol";
import {
  arrangeSupport, groupPlace, linkGroup, parseSupportItemId, placeBefore, supportExcerpt, supportItemId, supportPreview,
  withGroupRenamed, withLinkInGroup, type SupportItem,
} from "../src/domain/support-material";
import type { GtdSnapshot, Project } from "../src/domain/types";
import { supportLayout } from "../src/domain/validation";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { drawFrame, loadElm, project, start } from "./fake-elm";

const item = (id: string, fields: Partial<SupportItem> = {}): SupportItem =>
  ({ id, owner: "P", title: id, folder: "", changed: 1, note: true, ...fields });
const arrange = (items: SupportItem[], fields: Partial<Parameters<typeof arrangeSupport<SupportItem>>[0]> = {}) => {
  const { pinned, recent, groups } = arrangeSupport({ projectId: "P", items, pinnedIds: [], folders: [], subprojects: [], ...fields });
  const ids = (list: SupportItem[]) => list.map(({ id }) => id);
  return { pinned: ids(pinned), recent: ids(recent), groups: groups.map((group) => [group.label, ids(group.items)]) };
};

describe("the arrangement of Support Material", () => {
  it("puts loose material first, then folders in the user's order and new ones by name, then sub-projects", () => {
    const items = [
      item("old", { changed: 1 }), item("new", { changed: 9 }), item("page", { changed: 0, note: false }),
      item("offer", { folder: "Offers" }), item("plan", { folder: "House" }), item("bill", { folder: "Bills/2026" }),
      item("form", { owner: "S", folder: "Forms" }),
    ];
    expect(arrange(items, { pinnedIds: ["old"], folders: ["Offers", "Empty"], subprojects: [{ id: "T", title: "Nothing here" }, { id: "S", title: "Subsidy" }] })).toEqual({
      pinned: ["old"], recent: [],
      groups: [["Not grouped", ["new", "page"]], ["Offers", ["offer"]], ["Empty", []], ["Bills / 2026", ["bill"]], ["House", ["plan"]], ["Subsidy", ["form"]]],
    });
  });

  it("keeps the order of the pins, and leaves out one that is gone", () => {
    expect(arrange([item("a"), item("b")], { pinnedIds: ["b", "gone", "a", "b"] }).pinned).toEqual(["b", "a"]);
  });

  it("shows the three notes changed last while nothing is pinned, and never twice in one plain list", () => {
    const items = [item("a", { changed: 1 }), item("b", { changed: 2 }), item("c", { changed: 3 }), item("d", { changed: 4 }), item("photo", { changed: 9, note: false })];
    expect(arrange(items)).toEqual({ pinned: [], recent: ["d", "c", "b"], groups: [["Not grouped", ["photo", "a"]]] });
    expect(arrange([...items, item("e", { folder: "House" })])).toMatchObject({
      recent: ["d", "c", "b"], groups: [["Not grouped", ["photo", "d", "c", "b", "a"]], ["House", ["e"]]],
    });
  });

  it("names items and groups so that they can be found again", () => {
    const ref = { kind: "link" as const, owner: "P", value: "[A: b](https://example.com/)" };
    expect(parseSupportItemId(supportItemId(ref))).toEqual(ref);
    expect(parseSupportItemId("else:P:x")).toBeUndefined();
    expect(["loose", "folder:A/B", "project:S", "pinned"].map((key) => groupPlace(key, "P")))
      .toEqual([{ owner: "P", folder: "" }, { owner: "P", folder: "A/B" }, { owner: "S", folder: "" }, undefined]);
  });

  it("moves an entry before another, or to the end", () => {
    expect(placeBefore(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(placeBefore(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
    expect(placeBefore(["a", "b"], "a", "a")).toEqual(["a", "b"]);
  });

  it("keeps a link in one group, through a rename of the group too", () => {
    const groups = withLinkInGroup({ Offers: ["x", "y"], House: ["z"] }, "z", "Offers");
    expect(groups).toEqual({ Offers: ["x", "y", "z"] });
    expect([linkGroup(groups, "z"), linkGroup(withLinkInGroup(groups, "z", ""), "z")]).toEqual(["Offers", ""]);
    expect(withGroupRenamed({ pinned: ["p"], groups: ["Offers", "Offers/Old", "Offers 2"], linkGroups: { "Offers/Old": ["x"] } }, "Offers", "Quotes"))
      .toEqual({ pinned: ["p"], groups: ["Quotes", "Quotes/Old", "Offers 2"], linkGroups: { "Quotes/Old": ["x"] } });
  });
});

describe("what a note shows of itself", () => {
  it("leaves out the heading that repeats the title, and closes a code block it cuts", () => {
    expect(supportPreview("# Title\n\nFirst\n\n## Part\n")).toBe("First\n\n## Part");
    expect(supportPreview(`\`\`\`js\n${"a\n".repeat(30)}\`\`\``).match(/```/g)).toHaveLength(2);
    expect(supportPreview("x".repeat(2000)).length).toBeLessThan(1000);
  });

  it("takes the first line of text for the row", () => {
    expect(supportExcerpt("# T\n\n## Part\n| a | b |\n- [ ] Ask **Schulte** about [[Notes/Tank|the tank]] and [this](https://x.de)")).toBe("Ask Schulte about the tank and this");
    expect(supportExcerpt("![[photo.png]]")).toBe("");
  });
});

describe("the layout in a Project note", () => {
  it("skips what makes no sense instead of failing", () => {
    expect(supportLayout({})).toEqual({ pinned: [], groups: [], linkGroups: {} });
    expect(supportLayout({ support_pinned: ["[[A]]", 3, "[[A]]"], support_groups: "House", support_link_groups: { House: ["[[B]]"], Empty: [], Bad: 4 } }))
      .toEqual({ pinned: ["[[A]]"], groups: ["House"], linkGroups: { House: ["[[B]]"] } });
    expect(supportLayout({ support_link_groups: ["x"] }).linkGroups).toEqual({});
  });
});

/** A repository on a vault that lives in memory, for one Project with the support folder `Support`. */
function vault(paths: string[], note: Record<string, unknown> = {}) {
  const entries = new Map<string, TFile | TFolder>();
  const name = (entry: TFile | TFolder, path: string) => {
    const last = path.split("/").pop()!;
    Object.assign(entry, { path, name: last, ...(entry instanceof TFile ? { basename: last.replace(/\.[^.]*$/, ""), extension: last.split(".").pop(), stat: { mtime: 1 } } : {}) });
    entries.set(path, entry);
  };
  const folder = (path: string) => { if (!entries.has(path)) name(new (TFolder as unknown as new () => TFolder)(), path); };
  folder("Support");
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, index) => folder(parts.slice(0, index + 1).join("/")));
    name(new (TFile as unknown as new () => TFile)(), path);
  }
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => entries.get(path) ?? null,
      getFileByPath: (path: string) => entries.get(path) ?? null,
      getFiles: () => [...entries.values()].filter((entry) => entry instanceof TFile),
      getAllLoadedFiles: () => [...entries.values()],
      createFolder: async (path: string) => folder(path),
      adapter: { stat: async () => null },
    },
    metadataCache: {
      getFileCache: () => null,
      getFirstLinkpathDest: (link: string) => entries.get(link) ?? entries.get(`${link}.md`) ?? null,
      fileToLinktext: (file: TFile) => file.path.replace(/\.md$/, ""),
    },
    fileManager: {
      processFrontMatter: async (_file: TFile, change: (frontmatter: Record<string, unknown>) => void) => change(note),
      renameFile: async (entry: TFile | TFolder, to: string) => {
        const from = entry.path;
        for (const [path, moved] of [...entries]) {
          if (path !== from && !path.startsWith(`${from}/`)) continue;
          entries.delete(path);
          name(moved, to + path.slice(from.length));
        }
      },
      trashFile: async (entry: TFile | TFolder) => { entries.delete(entry.path); },
    },
  } as unknown as App;
  const owner = () => project("P", { supportPath: "Support", supportLayout: supportLayout(note) } as Partial<Project>);
  const index = {
    getSnapshot: () => ({ revision: 1, inboxItems: [], actions: [], projects: [owner()], issues: [], inboxItemsById: new Map(), actionsById: new Map(), projectsById: new Map([["P", owner()]]) }) as unknown as GtdSnapshot,
  } as unknown as GtdIndex;
  const file = (path: string) => entries.get(path) as TFile;
  return { gtd: new GtdRepository(app, index, defaultSettings), note, owner, file, paths: () => [...entries.keys()].sort() };
}

describe("groups in the vault", () => {
  it("makes a folder for a group, and refuses a name that is taken", async () => {
    const { gtd, note, paths } = vault(["Support/House/plan.md"]);
    await gtd.createSupportGroup("P", "Offers");
    expect(paths()).toContain("Support/Offers");
    expect(note.support_groups).toEqual(["Offers"]);
    await expect(gtd.createSupportGroup("P", "House")).rejects.toThrow();
  });

  it("moves a file into a group beside one of the same name, and its pin with it", async () => {
    const { gtd, note, file, paths } = vault(["Support/plan.md", "Support/House/plan.md"], { support_pinned: ["[[Support/plan]]"] });
    expect(await gtd.moveSupportFile(file("Support/plan.md"), "P", "House")).toBe(true);
    const moved = paths().filter((path) => path.endsWith(".md"));
    expect(moved).toHaveLength(2);
    expect(moved).not.toContain("Support/plan.md");
    const landed = moved.find((path) => path !== "Support/House/plan.md")!;
    expect(note.support_pinned).toEqual([`[[${landed.replace(/\.md$/, "")}]]`]);
    expect(await gtd.moveSupportFile(file(landed), "P", "House")).toBe(false);
  });

  it("renames a group with its files, links, pins and place in the order", async () => {
    const { gtd, note, paths } = vault(["Support/House/plan.md"], {
      support_groups: ["House", "Offers"], support_link_groups: { House: ["https://example.com/"] }, support_pinned: ["[[Support/House/plan]]"],
    });
    await gtd.renameSupportGroup("P", "House", "Home");
    expect(paths()).toContain("Support/Home/plan.md");
    expect(note).toEqual({ support_groups: ["Home", "Offers"], support_link_groups: { Home: ["https://example.com/"] }, support_pinned: ["[[Support/Home/plan]]"] });
  });

  it("removes a group only when it is empty, and forgets one whose folder is gone", async () => {
    const { gtd, note, owner } = vault(["Support/House/plan.md", "Support/Offers/old.md"], { support_groups: ["Offers", "Gone", "House"] });
    expect(gtd.supportGroups(owner())).toEqual(["Offers", "House"]);
    await expect(gtd.removeSupportGroup("P", "House")).rejects.toThrow("still has files");
    await gtd.removeSupportGroup("P", "Gone");
    expect(note.support_groups).toEqual(["Offers", "House"]);
  });

  it("gives a web link another title where it is pinned and grouped too", async () => {
    const { gtd, note } = vault([], { external_links: ["https://example.com/"], support_pinned: ["https://example.com/"], support_link_groups: { House: ["https://example.com/"] } });
    await gtd.renameProjectLink("P", "https://example.com/", "Prices");
    const renamed = "[Prices](https://example.com/)";
    expect(note).toEqual({ external_links: [renamed], support_pinned: [renamed], support_link_groups: { House: [renamed] } });
  });
});

describe("the Support material tab", () => {
  let elm: Awaited<ReturnType<typeof loadElm>>;
  beforeAll(async () => { elm = await loadElm(); });

  const dto = (title: string) => ({
    id: `file:P1:${title}`, title, kind: "note", path: `${title}.md`, url: "", extension: "", fileKey: title,
    excerpt: `About ${title}`, preview: `Start of ${title}`, resourceUrl: "", changed: 1, changedOn: "17.12.",
  });
  const group = (key: string, label: string, kind: string, titles: string[]) => ({ key, label, kind, items: titles.map(dto) });
  function tab(support: object) {
    const tree = [project("P1")];
    const vaultSnapshot = {
      revision: 1, inboxItems: [], actions: [], projects: tree, issues: [],
      inboxItemsById: new Map(), actionsById: new Map(), projectsById: new Map(tree.map((entry) => [entry.id, entry])),
    } as GtdSnapshot;
    const { page, ports } = start(elm.Projects!, {
      snapshot: elmSnapshot(vaultSnapshot, defaultSettings(), "2026-12-23", () => ""), initialProjectId: "P1", isMac: true, isPhone: false,
      projectMeta: [{ id: "P1", breadcrumb: "P1", activeSubprojects: 0, supportFiles: 0, imageUrl: "", actionIssue: null, blockers: [], created: "2026-12-01", missingOutcome: false }],
    });
    const sent: unknown[] = [];
    ports.projectsToHost!.subscribe((value) => sent.push(value));
    ports.projectsFromHost!.send({
      type: "project-detail",
      detail: { projectId: "P1", purpose: "", ideas: [], desiredOutcome: "", diary: [], support: { sort: "recent", pinned: [], recent: [], groups: [], ...support } },
    });
    drawFrame();
    page.all().find((node) => node.attributes.role === "tab" && node.content.startsWith("Support material"))!.press();
    drawFrame();
    const titles = () => page.withClass("dg-support-row").map((row) => row.withClass("dg-support-title")[0]!.content);
    return { page, sent, titles };
  }

  it("shows five of a long group until asked, and a sub-project's material folded", () => {
    const { page, titles } = tab({
      pinned: [dto("Plan")],
      groups: [group("loose", "Not grouped", "loose", ["1", "2", "3", "4", "5", "6", "7"]), group("project:S", "Subsidy", "project", ["Form"])],
    });
    expect(page.withClass("dg-support-card").map((card) => card.withClass("dg-support-title")[0]!.content)).toEqual(["Plan"]);
    expect(titles()).toEqual(["1", "2", "3", "4", "5"]);
    page.click("Show 2 more");
    drawFrame();
    expect(titles()).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  });

  it("gives a small Project one plain list, without a group heading", () => {
    const { page, titles } = tab({ recent: [dto("Plan")], groups: [group("loose", "Not grouped", "loose", ["Old"])] });
    expect(page.content).not.toContain("Not grouped");
    expect(titles()).toEqual(["Old"]);
  });

  it("asks for a note's text when its title is clicked", async () => {
    const { page, sent } = tab({ groups: [group("loose", "Not grouped", "loose", ["Old"])] });
    page.withClass("dg-support-title")[0]!.press();
    await vi.waitFor(() => expect(sent.map((value) => parseProjectsCommand(value)?.command)).toContainEqual({ type: "read-support-note", projectId: "P1", path: "Old.md" }));
  });
});
