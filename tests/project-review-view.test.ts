import { beforeAll, describe, expect, it, vi } from "vitest";
import type { TFile } from "obsidian";
import { elmSnapshot } from "../src/adapter/protocol";
import type { GtdSnapshot, Project } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";

/**
 * Runs the compiled Review as its host does, for what it asks for and what it would
 * save. Only the first draw happens (no animation frame ever comes), so a node that
 * can be built is all the document it needs.
 */
class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  style = {};
  listeners = new Map<string, (event: unknown) => void>();
  constructor(readonly text = "") {}
  appendChild(child: FakeNode): FakeNode { child.parentNode = this; this.childNodes.push(child); return child; }
  replaceChild(child: FakeNode): FakeNode { child.parentNode = this; this.childNodes = [child]; return child; }
  setAttribute(): void { /* not read */ }
  removeAttribute(): void { /* not read */ }
  addEventListener(name: string, listener: (event: unknown) => void): void { this.listeners.set(name, listener); }
  /** Clicks the button that shows `label`. */
  click(label: string): void {
    const find = (node: FakeNode): FakeNode | undefined =>
      node.listeners.has("click") && node.childNodes.some((child) => child.text === label)
        ? node : node.childNodes.map(find).find(Boolean);
    const button = find(this);
    if (!button) throw new Error(`No button '${label}'.`);
    button.listeners.get("click")!({});
  }
}

type Command = { type: string; projectId?: string; desiredOutcome?: string };

let init: (options: { node: HTMLElement; flags: unknown }) => {
  ports: { reviewFromHost: { send(event: unknown): void }; reviewToHost: { subscribe(listener: (value: unknown) => void): void } };
};

beforeAll(async () => {
  const create = () => new FakeNode();
  vi.stubGlobal("document", { createElement: create, createElementNS: create, createTextNode: (text: string) => new FakeNode(text), createDocumentFragment: create });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  init = (await import("../.generated/elm-runtime.js")).Elm.ProjectReview.init as unknown as typeof init;
});

const project = (id: string): Project => ({
  type: "gtd-project", id, title: `Project ${id}`, status: "active", created: "2026-09-20",
  file: { path: `GTD/Projects/${id}.md`, name: `${id}.md`, basename: id, extension: "md" } as unknown as TFile,
} as Project);

function snapshot(ids: string[]) {
  const vault: GtdSnapshot = {
    revision: ids.length ? 1 : 0, inboxItems: [], actions: [], projects: ids.map(project),
    inboxItemsById: new Map(), actionsById: new Map(), projectsById: new Map(), issues: [],
  };
  return elmSnapshot(vault, defaultSettings(), "2026-09-20", () => "");
}

function open(ids: string[]) {
  const parent = new FakeNode();
  const node = parent.appendChild(new FakeNode());
  const app = init({
    node: node as unknown as HTMLElement,
    flags: { snapshot: snapshot(ids), queue: ids, health: { needsAction: [], blockers: [] }, supportCounts: [] },
  });
  const commands: Command[] = [];
  app.ports.reviewToHost.subscribe((value) => {
    commands.push((value as { command: Command }).command);
  });
  return {
    send: (event: unknown) => app.ports.reviewFromHost.send(event),
    click: (label: string) => parent.click(label),
    /** The commands sent since the last call; Elm hands them out a moment after the event. */
    sent: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return commands.splice(0);
    },
  };
}

const loads = (commands: Command[]) => commands
  .filter((command) => command.type === "load-review-project").map((command) => command.projectId);

describe("the Project Review's current tree", () => {
  it("is loaded when the vault is read after the view opened, whichever event comes first", async () => {
    const queueFirst = open([]);
    queueFirst.send({ type: "review-queue", queue: ["P1", "P2"] });
    queueFirst.send({ type: "snapshot", snapshot: snapshot(["P1", "P2"]) });
    expect(loads(await queueFirst.sent())).toEqual(["P1"]);

    const snapshotFirst = open([]);
    snapshotFirst.send({ type: "snapshot", snapshot: snapshot(["P1", "P2"]) });
    snapshotFirst.send({ type: "review-queue", queue: ["P1", "P2"] });
    expect(loads(await snapshotFirst.sent())).toEqual(["P1"]);
  });

  it("is loaded when the tree in front of it was deleted elsewhere, and not again on other changes", async () => {
    const review = open(["P1", "P2"]);
    expect(loads(await review.sent())).toEqual(["P1"]);
    review.send({ type: "snapshot", snapshot: snapshot(["P1", "P2"]) });
    expect(loads(await review.sent())).toEqual([]);
    review.send({ type: "snapshot", snapshot: snapshot(["P2"]) });
    expect(loads(await review.sent())).toEqual(["P2"]);
  });
});

describe("a Project Review decision", () => {
  const loaded = { type: "review-project-data", data: { projectId: "P1", desiredOutcome: "Booked.", diary: [] } };

  for (const [label, type] of [
    ["Mark reviewed and continue →", "complete-project-review"],
    ["Move to Someday/Maybe", "move-review-to-someday"],
    ["✓ Complete Project", "complete-review-project"],
  ] as const) {
    it(`carries the Desired outcome only once it was loaded (${type})`, async () => {
      const early = open(["P1"]);
      early.click(label);
      const before = (await early.sent()).find((command) => command.type === type);
      expect(before).toBeDefined();
      expect(before).not.toHaveProperty("desiredOutcome");

      const ready = open(["P1"]);
      ready.send(loaded);
      ready.click(label);
      expect((await ready.sent()).find((command) => command.type === type)?.desiredOutcome).toBe("Booked.");
    });
  }
});
