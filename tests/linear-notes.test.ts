import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile, type App } from "obsidian";
import { elmSnapshot } from "../src/adapter/protocol";
import type { GtdSnapshot, InboxItem, Project } from "../src/domain/types";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { drawFrame, inboxItem, loadElm, project, start } from "./fake-elm";

vi.mock("obsidian", async (original) => ({ ...await original<typeof import("obsidian")>(), stringifyYaml: (value: unknown) => `${JSON.stringify(value)}\n` }));

const LINK = "[ENG-7](https://linear.app/acme/issue/ENG-7/x)";
const issueItem = (id = "7", link = LINK): InboxItem => ({ ...inboxItem(`Inbox/Issue ${id}.md`), linearIssueId: id, linearIssue: link });

function vault(projects: Project[] = [], inboxItems: InboxItem[] = []): GtdSnapshot {
  return {
    revision: 1, inboxItems, actions: [], projects, inboxItemsById: new Map(inboxItems.map((item) => [item.id, item])), issues: [],
    actionsById: new Map(), projectsById: new Map(projects.map((item) => [item.id, item])),
  } as GtdSnapshot;
}

/** `inbox` is there to be processed. */
function repository(projects: Project[] = [], inbox: InboxItem[] = []) {
  const notes: string[] = [];
  const frontmatter: Record<string, unknown> = {};
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => inbox.some((item) => item.file.path === path)
        ? Object.assign(new TFile(), { path, basename: "Issue", extension: "md" })
        : null,
      createFolder: async (path: string) => ({ path }),
      getAllLoadedFiles: () => [],
      adapter: { stat: async () => null },
      cachedRead: async () => `---\ntype: gtd-inbox-item\n---\n# Issue 7\n\nLinear: ${LINK} · Todo\n\n> The text\n\nSee https://example.com/spec\n`,
      create: async (path: string, text: string) => {
        notes.push(text);
        return { path } as TFile;
      },
    },
    fileManager: {
      processFrontMatter: async (_file: TFile, change: (frontmatter: Record<string, unknown>) => void) => change(frontmatter),
      trashFile: async () => undefined,
    },
  } as unknown as App;
  return { gtd: new GtdRepository(app, { getSnapshot: () => vault(projects) } as unknown as GtdIndex, defaultSettings), notes, frontmatter };
}

describe("a Linear issue in the vault", () => {
  it("is named in the note of the Project or the Inbox Item it becomes", async () => {
    const { gtd, notes } = repository();
    const made = await gtd.createLinearProject({ title: "Fix login", status: "backlog", notes: "Linear: x", linear: { id: "7", link: LINK } }, { automatic: true });
    await gtd.createLinearInboxItem("Fix login", "Linear: x", { id: "7", link: LINK });
    expect(made).toMatchObject({ linearIssueId: "7", linearIssue: LINK, status: "backlog" });
    for (const note of notes) expect(note).toContain(`"linear_issue_id":"7","linear_issue":"${LINK}"`);
    expect(notes[0]).toContain("## Notes\n\nLinear: x");
  });

  it("becomes a Project with its text from the Inbox, but no second one", async () => {
    const { gtd, notes } = repository();
    expect(await gtd.createProjectFromLinearItem(issueItem(), "active")).toMatchObject({ created: true, project: { linearIssueId: "7", status: "active" } });
    expect(notes[0]).toContain("> The text");
    const again = repository([project("P1", { linearIssueId: "7" })]);
    expect(await again.gtd.createProjectFromLinearItem(issueItem(), "active")).toMatchObject({ created: false, project: { id: "P1" } });
    expect(again.notes).toEqual([]);
  });

  it("links the new Project it is processed into, unless another Project is that issue", async () => {
    const input = { title: "Fix login", projectTitle: "Fix login" };
    const one = repository([], [issueItem()]);
    expect(await one.gtd.processInboxAsSomedayProject(issueItem(), input as never)).toMatchObject({ linearIssueId: "7", externalLinks: ["https://example.com/spec"] });
    const taken = repository([project("P1", { linearIssueId: "7" })], [issueItem()]);
    expect((await taken.gtd.processInboxAsSomedayProject(issueItem(), input as never)).linearIssueId).toBeUndefined();
  });

  it("can be unlinked and linked again", async () => {
    const { gtd, frontmatter } = repository([project("P1")]);
    await gtd.setProjectLinearIssue("P1", { id: "7", link: LINK });
    expect(frontmatter).toEqual({ linear_issue_id: "7", linear_issue: LINK });
    await gtd.setProjectLinearIssue("P1", null);
    expect(frontmatter).toEqual({});
  });
});

/** A port hands commands over a moment later. */
const handedOver = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a Linear issue on screen", () => {
  let elm: Awaited<ReturnType<typeof loadElm>>;
  beforeAll(async () => {
    elm = await loadElm();
  });

  const linear = { identifier: "ENG-7", url: "https://linear.app/acme/issue/ENG-7/x", state: "In Review", icon: { kind: "started", color: "#0f783c", part: 75 }, facts: ["High priority"] };
  const meta = (fields: object) => [{ id: "P1", breadcrumb: "P1", activeSubprojects: 0, supportFiles: 0, imageUrl: "", actionIssue: null, blockers: [], ...fields }];
  const page = (fields: object, initialProjectId: string | null = "P1") => {
    const snapshot = elmSnapshot(vault([project("P1")]), defaultSettings(), "2026-12-24", () => "");
    const { page: drawn, ports } = start(elm.Projects!, { snapshot, projectMeta: meta(fields), isMac: true, initialProjectId });
    const sent: Array<Record<string, unknown>> = [];
    ports.projectsToHost!.subscribe((value) => sent.push(value as Record<string, unknown>));
    return { drawn, ports, sent };
  };

  it("shows its status on the Project's page and in its row, and a new status at once", async () => {
    const { drawn, ports, sent } = page({ linear, canLinkLinear: true });
    const shown = () => drawn.withClass("dg-project-linear")[0]!.content;
    expect(shown()).toBe("Linear issue: ENG-7\u00a0↗ in LinearIn ReviewHigh priorityChange… the Linear issue");
    drawn.click("ENG-7\u00a0↗ in Linear");
    await handedOver();
    expect(JSON.stringify(sent.at(-1))).toContain(linear.url);
    ports.projectsFromHost!.send({ type: "project-meta", projectMeta: meta({ linear: { ...linear, state: "Done", icon: { kind: "completed", color: "", part: 50 }, facts: [] } }) });
    drawFrame();
    expect(shown()).toContain("Done");
    const icon = drawn.withClass("dg-linear-icon")[0]!;
    expect([icon.className || icon.attributes.class, icon.attributes.style]).toEqual(["dg-linear-icon is-completed", "--dg-linear-part: 50%"]);
    expect(page({ linear }, null).drawn.content).toContain("ENG-7 In Review");
  });

  it("offers to link one only where Linear is set up", () => {
    expect(page({ linear: null, canLinkLinear: true }).drawn.buttons("Link Linear issue…")).toHaveLength(1);
    expect(page({ linear: null, canLinkLinear: false }).drawn.buttons("Link Linear issue…")).toHaveLength(0);
    expect(page({ linear, canLinkLinear: false }).drawn.buttons("Unlink ENG-7")).toHaveLength(1);
    expect(page({ linear, canLinkLinear: false }).drawn.buttons("Change… the Linear issue")).toHaveLength(0);
  });

  it("offers the Project while processing", async () => {
    const item = issueItem();
    const { page: drawn, ports } = start(elm.Inbox!, {
      snapshot: elmSnapshot(vault([], [item]), defaultSettings(), "2026-12-24", () => ""),
      initialProcessing: true, projectIssues: 0, mac: true, partner: false, transcribe: false, touch: false,
    });
    const sent: Array<Record<string, unknown>> = [];
    ports.inboxToHost!.subscribe((value) => sent.push(value as Record<string, unknown>));
    await handedOver();
    ports.inboxFromHost!.send({
      type: "command-result", requestId: sent[0]!.requestId, ok: true,
      value: { text: "Linear", preview: "Linear", pullRequest: null, newsletter: null, linearIssue: "ENG-7" },
    });
    drawFrame();
    drawn.click("+ Project ENG-7");
    await handedOver();
    expect(sent.map(({ command }) => command)).toContainEqual({ type: "create-linear-project", itemId: item.id });
  });
});
