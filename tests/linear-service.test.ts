import { describe, expect, it } from "vitest";
import type { App } from "obsidian";
import { DEFAULT_LINEAR, parseLinearStore, type LinearStoreData } from "../src/domain/linear";
import type { InboxItem, Project } from "../src/domain/types";
import { LinearService, type LinearRequest } from "../src/linear/linear-service";
import type { GtdRepository } from "../src/repository/gtd-repository";
import { inboxItem, project } from "./fake-elm";
import { linearNode } from "./fake-linear";

type Node = Record<string, unknown> & { state: { type: string }; assignee: { id: string } | null };

/** Linear with these issues, and a vault that takes what comes in. */
function setup(options: { key?: string; file?: LinearStoreData; projects?: Project[] } = {}) {
  const issues = new Map<string, Node>();
  const histories: Record<string, unknown[]> = {};
  const requests: Array<{ query: string; variables: Record<string, unknown> }> = [];
  const states: unknown[] = [];
  const failure: { status?: number; text?: string } = {};
  const add = (id: string, fields: Record<string, unknown> = {}, assignedBy = "max") => {
    issues.set(id, linearNode(id, fields) as Node);
    histories[id] = [{ createdAt: "2026-12-01T00:00:00Z", actorId: assignedBy, toAssigneeId: "me" }];
  };
  const answer = (query: string, variables: Record<string, unknown>): unknown => {
    const all = [...issues.values()];
    if (query.startsWith("query Assigned")) {
      const open = all.filter((issue) => issue.assignee?.id === "me" && !["completed", "canceled"].includes(issue.state.type));
      // Two a page, so that paging is walked.
      const from = Number(variables.after ?? 0);
      return { viewer: { id: "me", assignedIssues: { nodes: open.slice(from, from + 2), pageInfo: { hasNextPage: from + 2 < open.length, endCursor: String(from + 2) } } } };
    }
    if (query.startsWith("query Started")) return { workflowStates: { nodes: states } };
    if (query.startsWith("query Linked")) return { viewer: { id: "me" }, issues: { nodes: all.filter((issue) => (variables.ids as string[]).includes(issue.id as string)) } };
    if (query.startsWith("query History")) return { issue: { history: { nodes: histories[variables.id as string], pageInfo: { hasNextPage: false } } } };
    return { viewer: { id: "me" }, issue: all.find((issue) => issue.identifier === variables.id) };
  };
  const request: LinearRequest = async ({ body, headers }) => {
    expect(headers.Authorization).toBe("lin_api_x");
    const asked = JSON.parse(body) as (typeof requests)[number];
    requests.push(asked);
    return { status: failure.status ?? 200, text: failure.text ?? JSON.stringify({ data: answer(asked.query, asked.variables) }) };
  };

  const files: Record<string, string> = options.file ? { "GTD/linear.json": JSON.stringify(options.file) } : {};
  const written: string[] = [];
  const projects = options.projects ?? [];
  const inboxItems: InboxItem[] = [];
  const repository = {
    index: { getSnapshot: () => ({ projects, inboxItems }) },
    createLinearProject: async (input: { title: string; status: Project["status"]; linear: { id: string; link: string } }) => {
      projects.push(project(`P-${input.linear.id}`, { title: input.title, status: input.status, linearIssueId: input.linear.id }));
    },
    createLinearInboxItem: async (title: string, _details: string, linear: { id: string }) => {
      inboxItems.push({ ...inboxItem(`Inbox/${title}.md`), linearIssueId: linear.id });
    },
    setProjectLinearIssue: async (id: string, linear: { id: string } | null) => {
      const linked = projects.find((candidate) => candidate.id === id)!;
      if (linear) linked.linearIssueId = linear.id;
      else delete linked.linearIssueId;
    },
  } as unknown as GtdRepository;
  const app = {
    secretStorage: { getSecret: () => options.key ?? "lin_api_x" },
    vault: {
      getAbstractFileByPath: () => ({}), createFolder: async () => undefined,
      adapter: {
        exists: async (path: string) => path in files,
        mkdir: async () => undefined,
        read: async (path: string) => files[path]!,
        write: async (path: string, text: string) => {
          files[path] = text;
          written.push(text);
        },
      },
    },
  } as unknown as App;
  const settings = { ...DEFAULT_LINEAR, enabled: true, apiKeySecret: "linear" };
  const service = new LinearService(app, repository, () => settings, undefined, request);
  const stored = () => parseLinearStore(JSON.parse(files["GTD/linear.json"]!));
  return { service, add, issues, states, projects, inboxItems, settings, stored, written, requests, failure };
}

describe("reading Linear", () => {
  it("leaves out what was assigned before, then brings in what is new, by who assigned it", async () => {
    const linear = setup();
    for (const id of ["1", "2", "3"]) linear.add(id);
    expect(await linear.service.sync()).toEqual({ projects: 0, inbox: 0, baselined: 3 });
    expect(linear.projects).toEqual([]);

    linear.add("4", {}, "me");
    linear.add("5", {}, "max");
    linear.add("6", { state: { name: "Backlog", type: "backlog" } }, "me");
    expect(await linear.service.sync()).toEqual({ projects: 2, inbox: 1, baselined: null });
    expect(linear.projects.map(({ title, status }) => [title, status])).toEqual([["Issue 4", "active"], ["Issue 6", "backlog"]]);
    expect(linear.inboxItems.map(({ linearIssueId }) => linearIssueId)).toEqual(["5"]);
    expect(linear.service.leftOut()).toBe(3);

    expect(await linear.service.sync({ leftOut: true })).toEqual({ projects: 0, inbox: 3, baselined: null });
    expect(linear.service.leftOut()).toBe(0);
  });

  it("brings nothing in twice, not even after it was deleted or on another device, and doesn't write when nothing changed", async () => {
    const linear = setup();
    await linear.service.sync();
    linear.add("4", {}, "me");
    await linear.service.sync();
    linear.projects.length = 0;
    const writes = linear.written.length;
    expect(await linear.service.sync()).toMatchObject({ projects: 0, inbox: 0 });
    expect(linear.written).toHaveLength(writes);

    const other = setup({ file: linear.stored() });
    other.add("4", {}, "me");
    expect(await other.service.sync()).toEqual({ projects: 0, inbox: 0, baselined: null });
  });

  it("sends self-assigned ones to the Inbox too when asked", async () => {
    const linear = setup();
    await linear.service.sync();
    linear.settings.createProjects = false;
    linear.add("4", {}, "me");
    expect(await linear.service.sync()).toMatchObject({ projects: 0, inbox: 1 });
  });

  it("keeps the status of a linked issue current, also once it is done, someone else's or gone", async () => {
    const linear = setup({ projects: [project("P1", { linearIssueId: "7" }), project("P2", { linearIssueId: "8", status: "completed" })] });
    linear.add("7", { state: { name: "In Review", type: "started" } });
    await linear.service.sync();
    const shown = () => linear.service.view(linear.projects[0]!);
    expect(shown()).toMatchObject({ state: "In Review" });

    linear.add("7", { state: { name: "Done", type: "completed" }, updatedAt: "2026-12-02T00:00:00Z" });
    await linear.service.sync();
    expect(shown()).toMatchObject({ state: "Done", icon: { kind: "completed" } });
    expect(linear.requests.filter(({ query }) => query.startsWith("query Linked")).at(-1)!.variables.ids).toEqual(["7"]);

    linear.issues.delete("7");
    await linear.service.sync();
    expect(shown()).toMatchObject({ state: "Not found in Linear", icon: { kind: "canceled" } });
    expect(linear.projects[0]!.status).toBe("active");
  });

  it("links a Project by number, one Project an issue", async () => {
    const linear = setup({ projects: [project("P1"), project("P2")] });
    linear.add("9", { assignee: null });
    await linear.service.link("P1", "https://linear.app/acme/issue/ENG-9/x");
    expect(linear.projects[0]!.linearIssueId).toBe("9");
    expect(linear.service.view(linear.projects[0]!)).toMatchObject({ identifier: "ENG-9", facts: ["Assigned to nobody"] });
    await expect(linear.service.link("P2", "ENG-9")).rejects.toThrow("already linked");
    await expect(linear.service.link("P2", "ENG-404")).rejects.toThrow("no issue ENG-404");
  });

  it("links another issue instead of the one before", async () => {
    const linear = setup({ projects: [project("P1", { linearIssueId: "8" })] });
    linear.add("8");
    linear.add("9");
    await linear.service.link("P1", "ENG-9");
    expect(linear.projects[0]!.linearIssueId).toBe("9");
    expect(linear.service.view(linear.projects[0]!)).toMatchObject({ identifier: "ENG-9" });
  });

  it("draws a started status as full as it stands among the team's started ones", async () => {
    const linear = setup({ projects: [project("P1", { linearIssueId: "7" })] });
    linear.states.push({ id: "review", position: 3, team: { id: "T" } }, { id: "progress", position: 1, team: { id: "T" } }, { id: "other", position: 2, team: { id: "U" } });
    const icon = () => linear.service.view(linear.projects[0]!)!.icon;
    linear.add("7", { state: { id: "progress", name: "In Progress", type: "started", color: "#f2c94c" } });
    await linear.service.sync();
    expect(icon()).toEqual({ kind: "started", color: "#f2c94c", part: 50 });
    linear.add("7", { state: { id: "review", name: "In Review", type: "started", color: "#0f783c" } });
    await linear.service.sync();
    expect(icon()).toEqual({ kind: "started", color: "#0f783c", part: 75 });
    linear.add("7", { state: { id: "other", name: "Doing", type: "started", color: "url(x)" } });
    await linear.service.sync();
    expect(icon()).toEqual({ kind: "started", color: "", part: 50 });
  });

  it("says what is wrong with the key or the answer, and keeps what it knew", async () => {
    const linear = setup({ projects: [project("P1", { linearIssueId: "7" })] });
    linear.add("7");
    await linear.service.sync();
    Object.assign(linear.failure, { status: 400, text: JSON.stringify({ errors: [{ message: "x", extensions: { code: "AUTHENTICATION_ERROR" } }] }) });
    await expect(linear.service.sync()).rejects.toThrow("didn't accept the API key");
    expect(linear.service.getStatus().state).toBe("error");
    expect(linear.service.view(linear.projects[0]!)).toMatchObject({ state: "In Progress" });
    Object.assign(linear.failure, { status: 502, text: "<html>" });
    await expect(linear.service.sync()).rejects.toThrow("status 502");
    await expect(setup({ key: "" }).service.sync()).rejects.toThrow("no Linear API key");
  });
});
