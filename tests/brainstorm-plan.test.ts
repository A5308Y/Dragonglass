import { beforeAll, describe, expect, it, vi } from "vitest";
import { elmSnapshot, parseBrainstormCommand, parseProjectsCommand } from "../src/adapter/protocol";
import type { Action, GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, loadElm, project, start, type FakeNode } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

const snapshot = (projects: Project[], actions: Action[]) => elmSnapshot({
  revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
  actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
} as GtdSnapshot, defaultSettings(), "2026-12-23", () => "");

const detail = (projectId: string, fields: object = {}) => ({
  projectId, purpose: "", desiredOutcome: "", diary: [], ideas: [], steps: [], support: { sort: "recent", pinned: [], recent: [], groups: [] }, ...fields,
});

const byId = (page: FakeNode, id: string): FakeNode => {
  const node = page.all().find((candidate) => (candidate as unknown as { id?: string }).id === id);
  if (!node) throw new Error(`No '${id}'.`);
  return node;
};

function open(projects: Project[], actions: Action[]) {
  const { page, ports } = start(elm.Brainstorm!, { snapshot: snapshot(projects, actions), words: [], randomIndex: 0, partner: false, inspirations: [], mac: true });
  const sent: unknown[] = [];
  ports.brainstormToHost!.subscribe((value) => sent.push(value));
  const send = (event: object) => { ports.brainstormFromHost!.send(event); drawFrame(); };
  const type = (id: string, value: string) => { byId(page, id).fire("input", { target: { value }, stopPropagation() {} }); drawFrame(); };
  /** A single key on the current idea, unless it comes from `target` in it. */
  const press = (key: string, more: object = {}) => {
    const row = page.withClass("dg-plan-idea-row").find((node) => node.className.includes("is-current"))!;
    row.fire("keydown", { key, target: { id: (row as unknown as { id: string }).id }, preventDefault() {}, stopPropagation() {}, ...more });
    drawFrame();
  };
  const click = (label: string) => { page.click(label); drawFrame(); };
  const saved = async () => {
    await vi.waitFor(() => expect(sent.some((value) => (value as { command: { type: string } }).command.type === "save-plan")).toBe(true));
    const message = sent.find((value) => (value as { command: { type: string } }).command.type === "save-plan");
    expect(parseBrainstormCommand(message)).toBeTruthy();
    return (message as { command: { plan: Record<string, unknown> } }).command.plan;
  };
  return { page, send, type, press, click, saved };
}

const places = (page: FakeNode) => page.withClass("dg-plan-idea-place").map((node) => node.content);

describe("A brainstorm session", () => {
  it("has the ideas in the middle, prompts on both sides, and Purpose and Desired outcome first", () => {
    const { page } = open([project("P1", { title: "Party" })], [action("A1", { title: "Brainstorm the party", projectId: "P1" })]);
    page.withClass("dg-brainstorm-topic")[0]!.press();
    drawFrame();
    const order = page.all().map((node) => (node as unknown as { id?: string }).id || node.className);
    const at = (name: string) => {
      const found = order.findIndex((entry) => typeof entry === "string" && entry.split(" ").includes(name));
      expect(found, name).toBeGreaterThan(-1);
      return found;
    };
    expect(at("dg-brainstorm-beside")).toBeLessThan(at("dg-brainstorm-centre"));
    expect(at("dg-brainstorm-purpose")).toBeLessThan(at("dg-brainstorm-outcome"));
    expect(at("dg-brainstorm-outcome")).toBeLessThan(at("dg-brainstorm-ideas"));
    expect(page.content).toContain("PurposeWhy does it matter?");
    expect(page.content).toContain("Desired outcomeWhat is true once it is done?");
    expect(page.withClass("dg-brainstorm-beside")).toHaveLength(2);
    expect(page.withClass("dg-brainstorm-centre")[0]!.all()).toContain(byId(page, "dg-brainstorm-ideas"));
    expect(page.withClass("dg-brainstorm-centre")[0]!.all()).toContain(byId(page, "dg-brainstorm-purpose"));
  });
});

describe("Planning a Project from a brainstorm", () => {
  it("gives each idea its place with one key, and saves the plan once nothing is missing", async () => {
    const { page, type, press, click, saved } = open([], [action("A1", { title: "Brainstorm the party", projectId: "" })]);
    page.withClass("dg-brainstorm-topic")[0]!.press();
    drawFrame();
    type("dg-brainstorm-ideas", "Rent the mill\n- Pay the deposit\nFireworks\nAsk Tom");
    click("Plan a Project from these⌘⇧↵");
    press("p");
    type("dg-plan-part-name", "Venue");
    click("Add part");
    press("1");
    // A key in a button or with a modifier isn't the list's.
    press("d", { metaKey: true });
    press("d", { target: { id: "" } });
    press("d", { repeat: true });
    press("m");
    press("a");
    expect(page.content).toContain("All ideas decided");
    click("Choose Next Actions⌘↵");
    expect(page.content).toContain("Makes 1 Project with 1 sub-project, 2 Next Actions, 1 later step and 1 Someday/Maybe.");
    expect(page.content).toContain("Needs a context: Ask Tom, and 1 more");
    click("Laptop");
    click("Laptop");
    click("Create the Project⌘↵");
    expect(await saved()).toMatchObject({
      projectId: "", title: "the party", actionId: "A1", someday: ["Fireworks"], undecided: [],
      next: [{ text: "Ask Tom", context: "Laptop" }],
      parts: [{ projectId: "", title: "Venue", after: "", next: [{ text: "Rent the mill", context: "Laptop" }], later: ["Pay the deposit"] }],
    });
  });

  it("undoes the last decision, and keeps decisions when the ideas are written on", () => {
    const { page, type, press, click } = open([], []);
    type("dg-brainstorm-topic", "Party");
    click("Start brainstorming");
    type("dg-brainstorm-ideas", "One\nTwo\nThree");
    click("Plan a Project from these⌘⇧↵");
    press("a");
    press("d");
    click("Undo");
    expect(places(page)).toEqual(["Action", ""]);
    press("s");
    click("Back to ideas");
    type("dg-brainstorm-ideas", "Two\nFour\nOne");
    click("Organise");
    expect(page.withClass("dg-plan-idea-row").map((row) => row.content.slice(0, 4))).toEqual(["TwoS", "Four", "OneA"]);
  });

  it("only adds to an existing Project, whose sub-projects are parts and whose waiting ideas come along", async () => {
    const projects = [
      project("P1", { title: "Party" }), project("S1", { title: "Drinks", parentProjectId: "P1" }), project("S2", { title: "Lights", parentProjectId: "P1", status: "backlog" }),
    ];
    const { page, send, type, press, click, saved } = open(projects, [action("A2", { title: "Order the wine", projectId: "S1" })]);
    send({ type: "plan-project", projectId: "P1" });
    send({
      type: "brainstorm-project-detail",
      detail: detail("P1", { purpose: "Meet them.", ideas: [{ path: "plan.md", text: "Lanterns" }, { path: "plan.md", text: "Name tags" }], steps: [{ projectId: "S1", path: "d.md", text: "Buy glasses" }] }),
    });
    expect(page.content).toContain("2 ideas from earlier plans come along.");
    type("dg-brainstorm-ideas", "Buy ice");
    click("Organise the ideas⌘↵");
    expect(page.withClass("is-already").map((node) => node.content)).toEqual(["Order the wineNext", "Buy glasseslater"]);
    press("1");
    press("2");
    click("Choose Next Actions⌘↵");
    // Drinks has an Action already and Lights is in the Backlog, so neither asks for one.
    expect(page.content).toContain("Adds 2 later steps. 1 idea waits under “Ideas to organise”.");
    click("Add to the Project⌘↵");
    expect(await saved()).toMatchObject({
      projectId: "P1", purpose: "Meet them.", next: [], undecided: [], taken: [{ path: "plan.md", text: "Lanterns" }],
      parts: [{ projectId: "S1", next: [], later: ["Buy ice"] }, { projectId: "S2", next: [], later: ["Lanterns"] }],
    });
  });

  it("can go into a Project that exists already, with what that says", () => {
    const { page, send, type, click } = open([project("P1", { title: "Garden party" })], []);
    type("dg-brainstorm-topic", "Garden");
    click("Start brainstorming");
    type("dg-brainstorm-ideas", "Lanterns");
    click("Plan a Project from these⌘⇧↵");
    click("Garden party");
    // Saving now would empty its Purpose, so it waits until the Project is read.
    click("Next Actions");
    expect(page.content).toContain("Still reading the Project");
    click("Organise");
    send({ type: "brainstorm-project-detail", detail: detail("P1", { purpose: "Meet them." }) });
    expect((byId(page, "dg-plan-purpose") as unknown as { value: string }).value).toBe("Meet them.");
  });
});

describe("The Project page", () => {
  it("offers the plan's next step once no Next Action is left, and keeps it for later until then", async () => {
    const page = (actions: Action[]) => {
      const view = start(elm.Projects!, { snapshot: snapshot([project("P1")], actions), projectMeta: [], isMac: true, initialProjectId: "P1" });
      const sent: unknown[] = [];
      view.ports.projectsToHost!.subscribe((value) => sent.push(value));
      view.ports.projectsFromHost!.send({ type: "project-detail", detail: detail("P1", { steps: [{ projectId: "P1", path: "p.md", text: "Pay the deposit" }] }) });
      drawFrame();
      return { ...view, sent };
    };
    const button = (node: FakeNode) => node.withClass("dg-plan-steps")[0]!.buttons("Make it a Next Action: Pay the deposit")[0]!;
    expect(button(page([action("A1")]).page).className).not.toContain("mod-cta");
    const done = page([]);
    expect(button(done.page).className).toContain("mod-cta");
    button(done.page).press();
    await vi.waitFor(() => expect(done.sent.map((value) => (value as { command: object }).command)).toContainEqual({ type: "organise-idea", projectId: "P1", path: "p.md", text: "Pay the deposit", as: "action" }));
    expect(parseProjectsCommand(done.sent.at(-1))).toBeTruthy();
  });
});
