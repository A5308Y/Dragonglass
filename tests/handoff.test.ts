import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import {
  conversationNote, handoffBrief, handoffStatusText, mergeHandoffStores, parseHandoffSettings, parseHandoffStore, parseReport, reported, resultPath,
  waitsFor, withoutOldHandoffs, type Handoff, type HandoffAgent,
} from "../src/domain/handoff";
import type { Action, ActionChanges, Project } from "../src/domain/types";
import { HandoffService } from "../src/handoff/handoff-service";
import type { GtdRepository } from "../src/repository/gtd-repository";
import { action, project } from "./fake-elm";
import { FakeHandoffGithub } from "./fake-handoff-github";

const ID = "20261226-101500-abc123";
const AGENT: HandoffAgent = { provider: "claude", name: "Claude", detail: "Your Claude plan", device: "Studio" };
const task = (fields: Partial<Handoff> = {}): Handoff => ({
  id: ID, title: "Compare tiles", provider: "claude", agent: "Claude", device: "Studio", createdAt: "2026-12-26T10:15:00.000Z",
  state: "sent", questions: [], answered: [], updatedAt: "2026-12-26T10:15:00.000Z", ...fields,
});
const QUESTION = { id: "q1", question: "Which room?", askedAt: "2026-12-26T10:20:00Z" };

describe("a hand-off", () => {
  it("tells the agent the task, its surroundings and which notes go along", () => {
    const brief = handoffBrief({
      instructions: " Compare them. ", action: { title: "Compare tiles", body: "White ones" },
      project: { breadcrumb: "House / Bathroom", desiredOutcome: "" }, notes: ["Notes/Tiles.md"],
    });
    expect(brief).toContain("# Task\n\nCompare them.\n\n## The Action this is about\n\nCompare tiles\n\nWhite ones\n");
    expect(brief).toContain("House / Bathroom");
    expect(brief).toContain("- `material/Notes/Tiles.md`");
    expect(brief).not.toContain("meant to achieve");
  });

  it("reads settings, and a repository given as an address", () => {
    expect(parseHandoffSettings({ repository: "https://github.com/andy/handoff", directory: "/Agents/" }))
      .toEqual({ repository: "andy/handoff", tokenSecret: "", directory: "Agents", storePath: "GTD/handoffs.json" });
    expect(parseHandoffSettings(null).repository).toBe("");
  });

  it("follows the report, and doesn't undo a stop with older news", () => {
    const waiting = parseReport({ state: "waiting", questions: [QUESTION, { id: "../x", question: "?" }] })!;
    const asked = reported(task({ state: "running" }), waiting, "later");
    expect(asked).toMatchObject({ state: "waiting", questions: [QUESTION], updatedAt: "later" });
    expect(waitsFor(asked)).toBe("Claude on Studio asks: Which room?");
    expect(reported(asked, waiting, "even later")).toBe(asked);
    expect(handoffStatusText({ ...asked, answered: ["q1"] })).toBe("Your answer is on its way");
    expect(reported(task({ state: "stopping" }), parseReport({ state: "running" })!, "later").state).toBe("stopping");
    expect(parseReport({ state: "sent" })).toBeNull();
  });

  it("merges what two devices know: dealt with stays, answers add up, else the later one counts", () => {
    const store = (one: Handoff) => ({ version: 1, tasks: { [ID]: one } });
    const base = store(task());
    const settled = task({ state: "finished", settled: true, updatedAt: "1" });
    expect(mergeHandoffStores(base, store(settled), store(task({ updatedAt: "9" }))).tasks[ID]).toMatchObject({ settled: true });
    const merged = mergeHandoffStores(base, store(task({ answered: ["q1"], updatedAt: "8" })), store(task({ state: "running", answered: ["q2"], updatedAt: "9" })));
    expect(merged.tasks[ID]).toMatchObject({ state: "running", answered: ["q1", "q2"] });
    expect(parseHandoffStore(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
  });

  it("forgets only old ones that are dealt with", () => {
    const store = { version: 1, tasks: { a: task({ settled: true }), b: task() } };
    expect(Object.keys(withoutOldHandoffs(store, new Date("2027-12-26")).tasks)).toEqual(["b"]);
  });

  it("writes the conversation as a note, with headings below the speakers'", () => {
    const note = conversationNote("Tiles", "Claude", "# Task\n\nCompare", '{"role":"agent","text":"# Found\\n```\\n# no heading\\n```"}\nbroken\n{"role":"answer","text":"Yes"}');
    expect(note).toBe("# Tiles\n\n## You\n\n### Task\n\nCompare\n\n## Claude\n\n### Found\n```\n# no heading\n```\n\n## You\n\nYes\n");
    expect(conversationNote("Tiles", "Claude", "x", "")).toBe("");
  });

  it("keeps results inside their folder", () => {
    expect(resultPath("A", "data/x.csv")).toBe("A/data/x.csv");
    for (const name of ["../x.md", ".obsidian/app.json", "a//b", "/x", "what?.md"]) expect(resultPath("A", name)).toBeNull();
  });
});

describe("the hand-off service", () => {
  let github: FakeHandoffGithub;
  let vault: Vault;
  beforeEach(() => {
    // The tests look by themselves; no timer goes off.
    vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => undefined });
    github = new FakeHandoffGithub();
    vault = new Vault();
  });
  afterEach(() => void vi.unstubAllGlobals());

  /** A vault synced between devices; each device has its own storage. */
  class Vault {
    readonly files = new Map<string, string | Uint8Array>([["Notes/Tiles.md", "White tiles"], ["Notes/Paint.md", "Blue"]]);
    readonly folders = new Set<string>();
    readonly actions = new Map<string, Action>([["A1", action("A1", { title: "Compare tiles", energy: "low", followUp: "2027-01-05" } as Partial<Action>)]]);
    readonly projects = new Map<string, Project>([["P1", project("P1", { title: "Bathroom", supportPath: "Support/Bathroom" } as Partial<Project>)]]);
    readonly inbox: Array<{ title: string; body: string }> = [];
    file(path: string): TFile {
      return { path, extension: path.split(".").pop() } as unknown as TFile;
    }
    text(path: string): string {
      const data = this.files.get(path)!;
      return typeof data === "string" ? data : new TextDecoder().decode(data);
    }
  }

  function device(settings = {}) {
    const local = new Map<string, unknown>();
    const told: string[] = [];
    const create = async (path: string, data: string | ArrayBuffer) => {
      expect(vault.folders.has(path.split("/").slice(0, -1).join("/"))).toBe(true);
      expect(vault.files.has(path)).toBe(false);
      vault.files.set(path, typeof data === "string" ? data : new Uint8Array(data));
    };
    const app = {
      secretStorage: { getSecret: (name: string) => (name === "github" ? "token" : null) },
      loadLocalStorage: (key: string) => local.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => local.set(key, value),
      vault: {
        readBinary: async (file: TFile) => new TextEncoder().encode(vault.text(file.path)).buffer,
        getAbstractFileByPath: (path: string) => (vault.files.has(path) || vault.folders.has(path) ? vault.file(path) : null),
        createFolder: async (path: string) => void vault.folders.add(path),
        create,
        createBinary: create,
        adapter: {
          exists: async (path: string) => vault.files.has(path),
          mkdir: async (path: string) => void vault.folders.add(path),
          read: async (path: string) => vault.text(path),
          write: async (path: string, text: string) => void vault.files.set(path, text),
        },
      },
    } as unknown as App;
    const repository = {
      index: { getSnapshot: () => ({ actionsById: vault.actions, projectsById: vault.projects }) },
      updateAction: async (id: string, changes: ActionChanges) => {
        const next = { ...vault.actions.get(id)!, ...changes } as Action;
        // As the repository does: a Waiting Action keeps neither.
        if (next.status === "waiting") {
          delete next.context;
          delete next.energy;
        }
        vault.actions.set(id, next);
      },
      createAction: async (input: Partial<Action>) => {
        vault.actions.set("made", action("made", input));
        return "made";
      },
      createInboxItem: async (title: string, body: string) => void vault.inbox.push({ title, body }),
    } as unknown as GtdRepository;
    const service = new HandoffService(app, repository, () => ({ ...parseHandoffSettings({ repository: github.name, tokenSecret: "github" }), ...settings }),
      (message) => told.push(message), github.request);
    return { service, told };
  }

  const helper = (id: string, status: object, outbox: Record<string, string> = {}, more: Record<string, string> = {}) => github.write({
    [`runs/${id}/status.json`]: JSON.stringify(status),
    ...Object.fromEntries(Object.entries(outbox).map(([name, text]) => [`runs/${id}/outbox/${name}`, text])),
    ...Object.fromEntries(Object.entries(more).map(([name, text]) => [`runs/${id}/${name}`, text])),
  });
  const sendAction = (service: HandoffService, notes = ["Notes/Tiles.md"]) => service.send({
    agent: AGENT, instructions: "Compare tiles", brief: "# Task\n\nCompare tiles\n", notes: notes.map((path) => vault.file(path)),
    action: vault.actions.get("A1")!, project: vault.projects.get("P1")!,
  });

  it("sends exactly the ticked notes, and takes out the ones that aren't ticked any more", async () => {
    github.write({ "projects/P1/notes/Notes/Paint.md": "Blue", "projects/P2/notes/x.md": "other" });
    const { service } = device();
    const id = await sendAction(service);
    const files = github.files();
    expect(files["projects/P1/notes/Notes/Tiles.md"]).toBe("White tiles");
    expect(files["projects/P1/notes/Notes/Paint.md"]).toBeUndefined();
    expect(files["projects/P2/notes/x.md"]).toBe("other");
    expect(files[`tasks/${id}/brief.md`]).toContain("Compare tiles");
    expect(JSON.parse(files[`tasks/${id}/task.json`]!)).toMatchObject({ id, device: "Studio", provider: "claude", folder: "P1", notes: ["Notes/Tiles.md"] });
    expect(vault.actions.get("A1")).toMatchObject({ status: "waiting", delegatedTo: "Claude on Studio", followUp: "" });
    await expect(sendAction(service)).rejects.toThrow("already");
  });

  it("sends nothing to a public repository", async () => {
    github.private = false;
    const { service } = device();
    await expect(sendAction(service)).rejects.toThrow(/public|private/);
    expect(Object.keys(github.files())).toEqual(["README.md"]);
    expect(vault.actions.get("A1")!.status).toBe("next");
  });

  it("knows the agents and what is shared", async () => {
    github.write({ "helpers/Studio.json": JSON.stringify({ device: "Studio", providers: [{ id: "claude", name: "Claude", detail: "Your Claude plan" }] }), "projects/P1/notes/a/b.md": "x" });
    const { service } = device();
    expect(service.ready()).toBe(true);
    expect(device({ tokenSecret: "other" }).service.ready()).toBe(false);
    expect(await service.overview("P1")).toEqual({ agents: [AGENT], shared: ["a/b.md"] });
    expect(service.agents()).toEqual([AGENT]);
  });

  it("brings a question to the Action, and the answer back", async () => {
    const { service, told } = device();
    const id = await sendAction(service);
    helper(id, { state: "waiting", questions: [QUESTION] });
    await service.look();
    expect(vault.actions.get("A1")!.delegatedTo).toBe("Claude on Studio asks: Which room?");
    expect(vault.actions.get("A1")!.followUp).not.toBe("");
    expect(told[0]).toContain("Which room?");
    await service.answer(id, "q1", " The bath ");
    expect(JSON.parse(github.files()[`tasks/${id}/answers/q1.json`]!)).toMatchObject({ id: "q1", answer: "The bath" });
    await expect(service.answer(id, "q1", "again")).rejects.toThrow("isn't open");
    helper(id, { state: "running" });
    await service.look();
    expect(vault.actions.get("A1")).toMatchObject({ delegatedTo: "Claude on Studio", followUp: "" });
  });

  it("brings results in once, whichever devices look", async () => {
    const first = device();
    const second = device();
    const id = await sendAction(first.service);
    helper(id, { state: "finished", model: "opus", left: ["link"] },
      { "REPORT.md": "---\ntype: gtd-action\nid: A1\n---\nBuy the white ones.", "data/prices.csv": "a,b", "what?.md": "x" },
      { "conversation.jsonl": '{"role":"agent","text":"Done"}\n' });
    await Promise.all([first.service.look(), second.service.look()]);
    await first.service.look();
    await second.service.look();
    expect(vault.inbox).toHaveLength(1);
    const report = [...vault.files.keys()].find((path) => path.endsWith("REPORT.md"))!;
    expect(report).toMatch(/^Support\/Bathroom\/Agent runs\/.*Compare tiles\/REPORT\.md$/);
    expect(vault.text(report)).not.toContain("gtd-action");
    const folder = report.replace("/REPORT.md", "");
    expect(vault.text(`${folder}/data/prices.csv`)).toBe("a,b");
    expect(vault.text(`${folder}/Conversation.md`)).toContain("## Claude\n\nDone");
    expect(vault.inbox[0]!.body).toContain("Buy the white ones.");
    expect(vault.inbox[0]!.body).toContain("`link`, `what?.md`");
    expect(vault.actions.get("A1")).toMatchObject({ status: "done", delegatedTo: "Claude on Studio" });
    expect(first.service.forAction("A1")).toBeUndefined();
  });

  it("goes on in the same folder after a crash halfway", async () => {
    const { service } = device();
    const id = await sendAction(service);
    helper(id, { state: "finished" }, { "REPORT.md": "Fine", "a.csv": "1" });
    const before = vault.files.set.bind(vault.files);
    vault.files.set = (path, data) => {
      if (path.endsWith("a.csv")) throw new Error("disk");
      return before(path, data);
    };
    await expect(service.look()).rejects.toThrow("disk");
    vault.files.set = before;
    await service.look();
    expect([...vault.files.keys()].filter((path) => path.endsWith("REPORT.md"))).toHaveLength(1);
    expect(vault.inbox).toHaveLength(1);
  });

  it("gives the Action back as it was when the task failed or was taken back", async () => {
    const was = vault.actions.get("A1")!;
    const { service } = device();
    const id = await sendAction(service);
    expect(vault.actions.get("A1")!.context).toBeUndefined();
    helper(id, { state: "failed", error: "The plan's limit is reached." });
    await service.look();
    expect(vault.actions.get("A1")).toMatchObject({ status: "next", context: was.context, energy: "low", followUp: "2027-01-05", delegatedTo: "" });
    expect(vault.inbox[0]!.body).toContain("limit is reached");

    const again = await sendAction(service);
    await service.stop(again);
    expect(github.files()[`tasks/${again}/stop.json`]).toBeDefined();
    expect(vault.actions.get("A1")!.status).toBe("next");
    expect(vault.inbox).toHaveLength(1);
  });

  it("leaves an Action alone that the person changed meanwhile", async () => {
    const { service } = device();
    const id = await sendAction(service);
    vault.actions.set("A1", { ...vault.actions.get("A1")!, status: "next" });
    helper(id, { state: "failed", error: "No" });
    await service.look();
    expect(vault.actions.get("A1")).toMatchObject({ status: "next", delegatedTo: "Claude on Studio" });
  });

  it("makes a Waiting Action for a Project's task, which ends with it", async () => {
    const { service } = device();
    const id = await service.send({ agent: AGENT, instructions: "Find tilers", brief: "x", notes: [], project: vault.projects.get("P1")! });
    expect(vault.actions.get("made")).toMatchObject({ title: "Agent: Find tilers", status: "waiting" });
    helper(id, { state: "waiting", questions: [QUESTION] });
    await service.look();
    expect(vault.actions.get("made")!.title).toContain("Which room?");
    helper(id, { state: "finished" }, { "REPORT.md": "Two." });
    await service.look();
    expect(vault.actions.get("made")).toMatchObject({ title: "Agent: Find tilers", status: "done" });
  });

  it("notices a task that reaches this device after its results did", async () => {
    const first = device();
    const second = device();
    const old = await sendAction(first.service);
    helper(old, { state: "running" });
    await second.service.look();
    const id = await first.service.send({ agent: AGENT, instructions: "Find tilers", brief: "x", notes: [], project: vault.projects.get("P1")! });
    helper(id, { state: "running" });
    const synced = vault.files.get("GTD/handoffs.json")!;
    const store = JSON.parse(synced as string) as { tasks: Record<string, unknown> };
    delete store.tasks[id];
    vault.files.set("GTD/handoffs.json", JSON.stringify(store));
    await second.service.look();
    vault.files.set("GTD/handoffs.json", synced);
    await second.service.look();
    expect(second.service.views().find((view) => view.id === id)?.status).toBe("running");
  });

  it("asks nothing while nothing is under way", async () => {
    const { service } = device();
    await service.look();
    expect(github.requests).toEqual([]);
  });
});
