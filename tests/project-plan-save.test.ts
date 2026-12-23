import { TFile, TFolder, type App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { parseBrainstormCommand } from "../src/adapter/protocol";
import { openPlanIdeas, openPlanSteps, partsInOrder, planNoteBody, planProblem, type PlanPart, type ProjectPlan } from "../src/domain/project-plan";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { action, project } from "./fake-elm";

vi.mock("obsidian", async (original) => ({ ...await original<typeof import("obsidian")>(), stringifyYaml: (value: unknown) => `${JSON.stringify(value)}\n` }));

const part = (key: string, fields: Partial<PlanPart> = {}): PlanPart => ({ key, projectId: "", title: `Part ${key}`, after: "", next: [], later: [], ...fields });
const plan = (fields: Partial<ProjectPlan> = {}): ProjectPlan => ({
  projectId: "", title: "Birthday", purpose: "", desiredOutcome: "", actionId: "", ideas: "", next: [], later: [], parts: [], notes: [], someday: [], undecided: [], taken: [],
  ...fields,
});

/** A vault in memory: what is created can be looked up and put in the trash again. */
function vault(projects: Project[] = [], actions: Action[] = [], failOn = "") {
  const entries = new Map<string, TFile | TFolder>();
  const content: Record<string, string> = {};
  const trashed: string[] = [];
  const add = <T extends TFile | TFolder>(entry: T, path: string): T => {
    Object.assign(entry, { path, name: path.split("/").pop(), extension: path.split(".").pop(), basename: path.split("/").pop()!.replace(/\.md$/, ""), stat: { ctime: 0 } });
    if (entry instanceof TFolder) entry.children = [];
    const parent = entries.get(path.split("/").slice(0, -1).join("/"));
    if (parent instanceof TFolder) parent.children.push(entry);
    entries.set(path, entry);
    return entry;
  };
  for (const item of [...projects, ...actions]) {
    item.file = add(new TFile(), item.file.path);
    content[item.file.path] = `---\n{}\n---\n\n# ${item.title}\n\n## Desired outcome\n\nOld outcome.\n`;
  }
  const fields: Record<string, Record<string, unknown>> = {};
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => entries.get(path) ?? null, getAllLoadedFiles: () => [...entries.values()], adapter: { stat: async () => null },
      createFolder: async (path: string) => add(new TFolder(), path),
      create: async (path: string, text: string) => {
        if (failOn && path.includes(failOn)) throw new Error("The disk is full.");
        content[path] = text;
        return add(new TFile(), path);
      },
      read: async (file: TFile) => content[file.path]!, cachedRead: async (file: TFile) => content[file.path]!,
      process: async (file: TFile, change: (text: string) => string) => content[file.path] = change(content[file.path]!),
    },
    fileManager: {
      processFrontMatter: async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => change(fields[file.path] ??= {}),
      trashFile: async (file: TFile | TFolder) => {
        trashed.push(file.path);
        entries.delete(file.path);
        delete content[file.path];
        const parent = entries.get(file.path.split("/").slice(0, -1).join("/"));
        if (parent instanceof TFolder) parent.children = parent.children.filter((child) => child !== file);
      },
    },
    metadataCache: { getFileCache: () => null },
  } as unknown as App;
  const snapshot = {
    revision: 1, inboxItems: [], actions, projects, issues: [], inboxItemsById: new Map(),
    actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])),
  } as unknown as GtdSnapshot;
  const gtd = new GtdRepository(app, { getSnapshot: () => snapshot } as unknown as GtdIndex, defaultSettings);
  /** The frontmatter of the one note named so. */
  const note = (name: string): Record<string, unknown> => {
    const found = Object.keys(content).filter((path) => path.endsWith(`/${name}.md`));
    expect(found, name).toHaveLength(1);
    return JSON.parse(content[found[0]!]!.split("\n")[1]!) as Record<string, unknown>;
  };
  const body = (start: string) => Object.entries(content).filter(([path]) => path.split("/").pop()!.startsWith(start)).map(([, text]) => text).join("\n");
  return { gtd, content, trashed, fields, note, body };
}

describe("A plan note with later steps", () => {
  it("keeps them apart from the ideas still to organise", () => {
    const body = planNoteBody("Plan - Venue", "2026-12-23", ["Name tags?"], ["Pay the deposit", "Send the plan"]);
    expect(openPlanSteps(body)).toEqual(["Pay the deposit", "Send the plan"]);
    expect(openPlanIdeas(body)).toEqual(["Name tags?"]);
  });
});

describe("What stops a plan", () => {
  it("is named before anything is written", () => {
    expect(planProblem(plan({ title: " " }))).toBe("Name the Project.");
    expect(planProblem(plan({ next: [{ text: "Call", context: "" }] }))).toBe("“Call” needs a context.");
    expect(planProblem(plan({ parts: [part("1", { after: "2" }), part("2", { after: "1" })] }))).toBe("Parts of the plan wait for each other.");
    expect(planProblem(plan({ parts: [part("1", { after: "9" })] }))).toContain("isn't in the plan");
    expect(planProblem(plan())).toBeUndefined();
  });

  it("puts each part after the one it waits for", () => {
    expect(partsInOrder([part("1", { after: "2" }), part("2")])!.map((item) => item.key)).toEqual(["2", "1"]);
  });

  it("is refused by the protocol when its shape is wrong", () => {
    const envelope = (value: unknown) => ({ protocolVersion: 2, requestId: "1", command: { type: "save-plan", plan: value } });
    expect(parseBrainstormCommand(envelope(plan({ parts: [part("1")] })))).toBeTruthy();
    expect(parseBrainstormCommand(envelope({ ...plan(), parts: [{ key: "1" }] }))).toBeNull();
  });
});

describe("Saving a plan as a new Project", () => {
  it("makes sub-projects, their Next Actions and the plan notes, and completes the brainstorm Action", async () => {
    const source = action("A1", { title: "Brainstorm the birthday", projectId: "" });
    const { gtd, note, body, fields, trashed } = vault([], [source]);
    await gtd.savePlan(plan({
      actionId: "A1", purpose: "She turns 70.", desiredOutcome: "A happy day.", ideas: "Rent the mill\nFireworks",
      next: [{ text: "Ask Tom", context: "Phone" }], undecided: ["Fireworks"], notes: ["Short speeches"], someday: ["Balloon ride"],
      parts: [
        part("1", { title: "Food", after: "2", later: ["Order the cake"] }),
        part("2", { title: "Venue", next: [{ text: "Call the mill", context: "Phone" }], later: ["Pay the deposit"] }),
      ],
    }));
    const root = note("Birthday");
    const venue = note("Venue");
    expect(root.status).toBe("active");
    expect(venue).toMatchObject({ status: "active", parent_project_id: root.id, blocked_by_project_ids: null });
    expect(note("Food")).toMatchObject({ status: "backlog", parent_project_id: root.id, blocked_by_project_ids: [venue.id] });
    expect(note("Balloon ride")).toMatchObject({ status: "someday", parent_project_id: root.id });
    expect(note("Ask Tom")).toMatchObject({ status: "next", context: "Phone", project_id: root.id });
    expect(note("Call the mill")).toMatchObject({ project_id: venue.id });
    expect(body("Birthday")).toContain("## Purpose\n\nShe turns 70.");
    expect(openPlanSteps(body("Plan - Venue"))).toEqual(["Pay the deposit"]);
    expect(openPlanSteps(body("Plan - Food"))).toEqual(["Order the cake"]);
    expect(openPlanIdeas(body("Plan - Birthday"))).toEqual(["Fireworks"]);
    expect(body("Brainstorm - Birthday")).toContain("Rent the mill\nFireworks");
    expect(body("Short speeches")).not.toBe("");
    expect(fields[source.file.path]).toMatchObject({ status: "done" });
    expect(trashed).toEqual([]);
  });

  it("leaves nothing behind when a write fails, so saving again makes nothing twice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const source = action("A1", { projectId: "" });
    const { gtd, content, fields } = vault([], [source], "Call the mill");
    await expect(gtd.savePlan(plan({
      actionId: "A1", ideas: "x", next: [{ text: "Ask Tom", context: "Phone" }], parts: [part("1", { title: "Venue", next: [{ text: "Call the mill", context: "Phone" }] })],
    }))).rejects.toThrow("The disk is full.");
    expect(Object.keys(content)).toEqual([source.file.path]);
    expect(fields).toEqual({});
  });
});

describe("Saving a plan into an existing Project", () => {
  const existing = () => [project("P1", { title: "Party" }), project("S1", { title: "Drinks", parentProjectId: "P1", order: 4000 }), project("P2", { title: "Tax" })];

  it("only adds: a step to a sub-project, a new sub-project after the others, and ticks the ideas taken", async () => {
    const { gtd, content, note, body, fields } = vault(existing());
    content["plan.md"] = "## Ideas\n\n- [ ] Lanterns\n- [ ] Name tags\n";
    const tick = vi.spyOn(gtd, "tickPlanIdea").mockResolvedValue(undefined);
    const id = await gtd.savePlan(plan({
      projectId: "P1", title: "Party", purpose: "Meet them.", desiredOutcome: "New outcome.",
      parts: [part("1", { projectId: "S1", title: "Drinks", later: ["Buy ice"] }), part("2", { title: "Lights", after: "1" })],
      taken: [{ path: "plan.md", text: "Lanterns" }],
    }));
    expect(id).toBe("P1");
    expect(openPlanSteps(body("Plan - Drinks"))).toEqual(["Buy ice"]);
    expect(note("Lights")).toMatchObject({ status: "backlog", parent_project_id: "P1", blocked_by_project_ids: ["S1"], order: 5000 });
    expect(content["P1.md"]).toContain("New outcome.");
    expect(content["P1.md"]).toContain("Meet them.");
    // The sub-project stays as it is, but for the folder its plan note went into.
    expect(fields["S1.md"] ?? {}).not.toHaveProperty("status");
    expect(tick.mock.calls).toEqual([["plan.md", "Lanterns"]]);
  });

  it("refuses a part that belongs elsewhere, and a finished Project, before writing", async () => {
    const { gtd, content } = vault([...existing(), project("P3", { status: "completed" })]);
    const before = Object.keys(content);
    await expect(gtd.savePlan(plan({ projectId: "P1", parts: [part("1", { projectId: "P2" })] }))).rejects.toThrow("no longer a sub-project");
    await expect(gtd.savePlan(plan({ projectId: "P3" }))).rejects.toThrow("Reopen it");
    expect(Object.keys(content)).toEqual(before);
  });
});
