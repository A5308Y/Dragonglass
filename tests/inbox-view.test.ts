import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, drawFrame, inboxItem, loadElm, project, start, type FakeNode } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

function process(path: string, transcribe = false, readText = false) {
  const item = inboxItem(path);
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [item], actions: [], projects: [], inboxItemsById: new Map([[item.id, item]]),
    actionsById: new Map(), projectsById: new Map(), issues: [],
  };
  const snapshot = elmSnapshot(vault, defaultSettings(), "2026-12-21", () => "");
  return start(elm.Inbox!, { snapshot, initialProcessing: true, projectIssues: 0, mac: true, partner: false, transcribe, readText }).page;
}

describe("processing an Inbox Item", () => {
  it("doesn't take the Item's title as a new Project by itself", () => {
    const note = process("Inbox/Birthday present.md");
    expect(note.withClass("dg-inbox-view")[0]?.attributes["data-dg-decisions"]).toBe("1");
    expect(note.withClass("dg-processor-outcome")[0]!.content).toBe("Next ActionStill needs an Action and a context");
    expect(note.withClass("dg-processing-use-title")).toHaveLength(2);
  });

  it("says a recording goes to the trash, and offers no Project named after its file", () => {
    const memo = process("Inbox/Voice memo.wav");
    const outcome = memo.withClass("dg-processor-outcome")[0]!.content;
    expect(outcome).toContain("Next Action");
    expect(outcome).toContain("The recording then goes to the trash.");
    expect(memo.withClass("dg-processing-use-title")).toHaveLength(1);
  });

  it("asks for the Action first, and folds what is rarely used", () => {
    const form = process("Inbox/Note.md").withClass("dg-processing-form")[0]!;
    const at = (label: string) => form.content.indexOf(label);
    expect(form.content).toMatch(/^Next⌥1Waiting⌥2Calendar⌥3Did it⌥4Someday\/Maybe⌥5Backlog⌥6Reference⌥7Action/);
    expect(at("Context")).toBeGreaterThan(at("ActionUse title"));
    expect(at("ProjectUse title")).toBeGreaterThan(at("Context"));
    expect(form.content).not.toContain("Desired outcome");
    expect(form.content).not.toContain("Estimate");
    form.click("+ Mode, energy, estimate");
    drawFrame();
    expect(form.content).toContain("Estimate");
  });

  it("says how to set up transcribing where there is no Transcribe button", () => {
    expect(process("Inbox/Voice memo.wav").withClass("dg-inbox-transcript-status")[0]!.content).toContain("isn't set up on this device");
    expect(process("Inbox/Voice memo.wav", true).withClass("dg-inbox-transcript-status")[0]!.content).toBe("Transcribe");
    expect(process("Inbox/Note.md").withClass("dg-inbox-transcript-status")).toEqual([]);
  });

  it("offers to read a photo's text only where that works", () => {
    expect(process("Inbox/Letter.jpg", false, true).buttons("Read text")).toHaveLength(1);
    expect(process("Inbox/Letter.jpg").buttons("Read text")).toHaveLength(0);
    expect(process("Inbox/Drawing.svg", false, true).buttons("Read text")).toHaveLength(0);
    expect(process("Inbox/Note.md", false, true).buttons("Read text")).toHaveLength(0);
  });
});

/** The Inbox with the list and the decision beside each other, and what it sent to the host. */
function inbox(paths: string[], vault: Partial<GtdSnapshot> = {}) {
  const items = paths.map(inboxItem);
  const actions = vault.actions ?? [];
  const projects = vault.projects ?? [];
  const byId = <Item extends { id: string }>(list: readonly Item[]) => new Map(list.map((item) => [item.id, item]));
  const flags = {
    snapshot: elmSnapshot({
      revision: 1, inboxItems: items, actions, projects, inboxItemsById: byId(items), actionsById: byId(actions), projectsById: byId(projects), issues: [],
    }, defaultSettings(), "2026-12-21", () => ""),
    initialProcessing: false, projectIssues: 0, mac: true, partner: false, transcribe: false,
  };
  const { page, ports } = start(elm.Inbox!, flags);
  const sent: Array<Record<string, unknown> & { type: string }> = [];
  ports.inboxToHost!.subscribe((envelope) => sent.push((envelope as { command: typeof sent[number] }).command));
  const one = (name: string) => page.withClass(name)[0]!;
  const named = (name: string) => page.all().find((node) => (node as unknown as { id?: string }).id === name)!;
  const act = (node: FakeNode, event: string, value: unknown = {}) => { node.fire(event, value); drawFrame(); };
  return {
    page, sent, one,
    outcome: () => one("dg-processor-outcome").content,
    row: (index: number, keys = {}) => act(page.withClass("dg-inbox-row")[index]!, "click", { metaKey: false, ctrlKey: false, shiftKey: false, ...keys }),
    type: (id: string, value: string) => act(named(id), "input", { target: { value }, stopPropagation: () => undefined }),
    press: (node: FakeNode, key: string, keys = {}) => act(node, "keydown", {
      key, code: "", altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, target: { id: "", tagName: "" },
      preventDefault: () => undefined, stopPropagation: () => undefined, ...keys,
    }),
    click: (label: string) => { page.click(label); drawFrame(); },
    named,
    // A port hands commands over a moment later.
    processed: async () => (await new Promise((resolve) => setTimeout(resolve, 5)), sent).filter((command) => command.type.includes("process") || command.type.startsWith("combine")),
    process: () => act(one("dg-processor"), "dg-mod-enter"),
  };
}

const heating = { projects: [project("P1", { title: "Replace the radiators" }), project("P2", { title: "Plan the holiday" })], actions: [action("A1", { context: "Phone" })] };

describe("deciding beside the list", () => {
  it("offers the Projects that sound like the Item, and chooses none by itself", () => {
    const view = inbox(["Inbox/Radiator stays cold.md"], heating);
    expect(view.page.buttons("Replace the radiators")).toHaveLength(1);
    expect(view.page.buttons("Plan the holiday")).toHaveLength(0);
    expect(view.outcome()).toBe("Next ActionStill needs an Action and a context");
  });

  it("takes the context and Project out of the Action's line", async () => {
    const view = inbox(["Inbox/Radiator stays cold.md", "Inbox/Zoo tickets.md"], heating);
    view.type("dg-inbox-next-action", "Call Meyer @ph");
    view.press(view.named("dg-inbox-next-action"), "Enter");
    view.type("dg-inbox-next-action", "Call Meyer +");
    view.press(view.named("dg-inbox-next-action"), "Enter");
    expect(view.outcome()).toBe("Next Action “Call Meyer” · Phone · in “Replace the radiators”");
    view.process();
    expect(await view.processed()).toMatchObject([{ type: "process-inbox", operation: "next-action", input: { nextAction: "Call Meyer", context: "Phone", projectId: "P1" } }]);
    // The next Item is there at once, with an empty form.
    expect(view.one("dg-processor-text").content).toContain("Zoo tickets");
    expect(view.outcome()).toBe("Next ActionStill needs an Action and a context");
  });

  it("leaves other uses of @ and + in the text", () => {
    const view = inbox(["Inbox/Note.md"], heating);
    view.type("dg-inbox-next-action", "Mail tom@example.com about 2 + 2");
    expect(view.page.withClass("dg-fuzzy-results")).toHaveLength(0);
  });

  it("asks only for what the outcome needs", () => {
    const view = inbox(["Inbox/Dentist.md"], heating);
    const main = view.one("dg-inbox-main");
    view.press(main, "£", { altKey: true, code: "Digit3" });
    expect(view.outcome()).toBe("Calendar ActionStill needs an Action, a context and a date");
    view.press(main, "¢", { altKey: true, code: "Digit4" });
    expect(view.outcome()).toBe("Done: “Dentist”");
    view.press(main, "∞", { altKey: true, code: "Digit5" });
    expect(view.outcome()).toBe("Someday/Maybe Project “Dentist”");
    view.press(main, "¶", { altKey: true, code: "Digit7" });
    expect(view.outcome()).toBe("File in General Reference");
    expect(view.one("dg-processing-form").content).not.toContain("Context");
  });

  it("keeps what was typed for an Item while another is looked at", () => {
    const view = inbox(["Inbox/A.md", "Inbox/B.md"], heating);
    view.type("dg-inbox-next-action", "Call Meyer");
    view.row(1);
    expect(view.outcome()).toContain("Next ActionStill needs an Action");
    view.row(0);
    expect(view.outcome()).toContain("Next Action “Call Meyer”");
  });
});

describe("deciding several Items at once", () => {
  const picked = () => {
    const view = inbox(["Inbox/A.md", "Inbox/B.md", "Inbox/C.md"], heating);
    view.row(0);
    view.row(1, { metaKey: true });
    return view;
  };

  it("makes them one Action with the text of all", async () => {
    const view = picked();
    view.type("dg-inbox-next-action", "Sort out the heating @phone ");
    expect(view.outcome()).toBe("Next Action “Sort out the heating” · Phone · with the text of all 2 Items");
    view.process();
    expect(await view.processed()).toMatchObject([{ type: "combine-inbox-items", itemIds: ["Inbox/A.md", "Inbox/B.md"], operation: "next-action" }]);
  });

  it("decides each by a letter, and processes none while one is undecided", async () => {
    const view = picked();
    view.press(view.one("dg-inbox-main"), "∂", { altKey: true, code: "KeyD" });
    view.press(view.named("dg-inbox-roles-Inbox/A.md"), "r");
    expect(view.outcome()).toBe("Without a Project · 1 reference noteStill needs a decision for “B”");
    view.process();
    expect(await view.processed()).toEqual([]);
    view.press(view.named("dg-inbox-roles-Inbox/B.md"), "d");
    view.process();
    expect(await view.processed()).toMatchObject([{
      type: "process-inbox-items", decisions: [{ itemId: "Inbox/A.md", role: "note" }, { itemId: "Inbox/B.md", role: "delete" }],
    }]);
  });
});
