import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import type { GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { drawFrame, inboxItem, loadElm, start } from "./fake-elm";

let elm: Awaited<ReturnType<typeof loadElm>>;
beforeAll(async () => { elm = await loadElm(); });

function process(path: string, transcribe = false) {
  const item = inboxItem(path);
  const vault: GtdSnapshot = {
    revision: 1, inboxItems: [item], actions: [], projects: [], inboxItemsById: new Map([[item.id, item]]),
    actionsById: new Map(), projectsById: new Map(), issues: [],
  };
  const snapshot = elmSnapshot(vault, defaultSettings(), "2026-12-21", () => "");
  return start(elm.Inbox!, { snapshot, initialProcessing: true, projectIssues: 0, mac: true, partner: false, transcribe }).page;
}

describe("processing an Inbox Item", () => {
  it("doesn't take the Item's title as a new Project by itself", () => {
    const note = process("Inbox/Birthday present.md");
    expect(note.withClass("dg-processor-outcome")[0]!.content).toBe("OutcomeCreate Next ActionStill needs an Action and a context");
    expect(note.withClass("dg-processing-use-title")).toHaveLength(2);
  });

  it("says a recording goes to the trash, and offers no Project named after its file", () => {
    const memo = process("Inbox/Voice memo.wav");
    const outcome = memo.withClass("dg-processor-outcome")[0]!.content;
    expect(outcome).toContain("Create Next Action");
    expect(outcome).toContain("The recording then goes to the trash.");
    expect(memo.withClass("dg-processing-use-title")).toHaveLength(1);
  });

  it("asks for the Action first, and folds what is rarely used", () => {
    const form = process("Inbox/Note.md").withClass("dg-processing-form")[0]!;
    const at = (label: string) => form.content.indexOf(label);
    expect(at("Action(Use title)")).toBe(0);
    expect(at("Context")).toBeGreaterThan(0);
    expect(at("Project(Use title)")).toBeGreaterThan(at("Context"));
    expect(at("Desired outcome")).toBeGreaterThan(at("Project(Use title)"));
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
});
