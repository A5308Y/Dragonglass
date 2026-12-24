import { describe, expect, it } from "vitest";
import {
  emptyLinearStore,
  issueNote,
  issueReference,
  issuesToBringIn,
  issueTitle,
  LINEAR_QUERIES,
  linearIssueView,
  linearLink,
  mergeLinearStores,
  parseIssue,
  parseLinearSettings,
  parseLinearStore,
  projectStatusFor,
  selfAssigned,
  storedIssue,
  type FetchedIssue,
} from "../src/domain/linear";
import { linearNode } from "./fake-linear";

const issue = (id: string, fields: Record<string, unknown> = {}): FetchedIssue => parseIssue(linearNode(id, fields), "me")!;
const history = (nodes: unknown[], hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } });

describe("what is asked of Linear", () => {
  it("can't change anything there", () => {
    for (const query of Object.values(LINEAR_QUERIES)) {
      expect(query).toMatch(/^query /);
      expect(query).not.toMatch(/mutation|subscription/i);
    }
  });
});

describe("who assigned an issue", () => {
  it("is the last one who made it the person's", () => {
    const byOther = { createdAt: "2026-12-01T10:00:00Z", actorId: "max", toAssigneeId: "me" };
    const away = { createdAt: "2026-12-02T10:00:00Z", actorId: "max", toAssigneeId: "max" };
    const byMe = { createdAt: "2026-12-03T10:00:00Z", actorId: "me", toAssigneeId: "me" };
    expect(selfAssigned(history([byMe, away, byOther]), "max", "me")).toBe(true);
    expect(selfAssigned(history([byOther, { createdAt: "2026-12-04T10:00:00Z", actorId: "me", toAssigneeId: null }]), "me", "me")).toBe(false);
  });

  it("is the creator when it was never changed", () => {
    expect(selfAssigned(history([]), "me", "me")).toBe(true);
    expect(selfAssigned(history([]), "max", "me")).toBe(false);
  });

  it("is nobody certain after an automation, a missing name or a history cut short", () => {
    const entry = { createdAt: "2026-12-01T10:00:00Z", actorId: "me", toAssigneeId: "me" };
    expect(selfAssigned(history([{ ...entry, triageResponsibilityAutoAssigned: true }]), "me", "me")).toBe(false);
    expect(selfAssigned(history([{ ...entry, botActor: { id: "bot" } }]), "me", "me")).toBe(false);
    expect(selfAssigned(history([{ ...entry, actorId: null }]), "me", "me")).toBe(false);
    expect(selfAssigned(history([], true), "me", "me")).toBe(false);
    expect(selfAssigned(null, "me", "me")).toBe(false);
  });
});

describe("an issue's text", () => {
  it("is quoted, and nothing in it acts or joins the graph", () => {
    const note = issueNote(issue("1", {
      description: "See [[Heating]] #urgent\n\n## Desired outcome\n- [ ] step\n```dataviewjs\nx\n```\n![x](https://a.example/p.png) [go](obsidian://dragonglass?view=inbox)",
      dueDate: "2026-12-30", priority: 2, priorityLabel: "High",
    }));
    const [facts, blank, ...rest] = note.split("\n");
    expect(facts).toBe("Linear: [ENG-1](https://linear.app/acme/issue/ENG-1/x) · In Progress · High priority · Due 30.12.2026");
    expect(blank).toBe("");
    expect(rest.every((line) => line.startsWith(">"))).toBe(true);
    expect(note).toContain("\\[\\[Heating]] \\#urgent");
    expect(note).toContain("- \\[ ] step");
    expect(note).not.toMatch(/(?<!\\)`|(?<!\\)!\[x|\[go\]\(obsidian/);
  });

  it("gives a title on one line without images", () => {
    expect(issueTitle({ title: "Fix\nlogin ![x](https://a.example)" })).toBe("Fix login ! [x](https://a.example)");
  });

  it("only ever links to Linear", () => {
    expect(issue("1", { url: "https://evil.example/ENG-1" }).url).toBe("");
    expect(linearLink(issue("1", { url: "https://linear.app/a/issue/ENG-1/x) [y](obsidian://z" }))).toBe("ENG-1");
  });
});

describe("what comes in", () => {
  it("is what wasn't handled and isn't in the vault, and on request what was there before", () => {
    const store = { ...emptyLinearStore(), handled: { 1: "before", 2: "inbox" } as const };
    const all = ["1", "2", "3", "4"].map((id) => issue(id));
    expect(issuesToBringIn(all, store, new Set(["4"]), false).map(({ id }) => id)).toEqual(["3"]);
    expect(issuesToBringIn(all, store, new Set(["4"]), true).map(({ id }) => id)).toEqual(["1", "3"]);
  });

  it("starts in the Backlog when Linear has it there", () => {
    expect(projectStatusFor({ stateType: "backlog" })).toBe("backlog");
    expect(projectStatusFor({ stateType: "triage" })).toBe("backlog");
    expect(projectStatusFor({ stateType: "unstarted" })).toBe("active");
  });
});

describe("the store", () => {
  it("survives a file it can't make sense of", () => {
    expect(parseLinearStore("x")).toEqual(emptyLinearStore());
    expect(parseLinearStore({ handled: { 1: "eaten", 2: "inbox" }, issues: { 3: 4 }, baselines: [5, "me"] }))
      .toEqual({ ...emptyLinearStore(), handled: { 2: "inbox" }, baselines: ["me"] });
    expect(parseLinearSettings({ refreshMinutes: 1, storePath: "/x.json/" })).toMatchObject({ enabled: false, refreshMinutes: 10, storePath: "x.json", createProjects: true });
  });

  it("merges two devices: nothing handled is forgotten, and the newer status counts", () => {
    const old = storedIssue(issue("1", { updatedAt: "2026-12-01T00:00:00Z" }));
    const newer = { ...old, state: "Done", updatedAt: "2026-12-02T00:00:00Z" };
    const base = { ...emptyLinearStore(), handled: { 1: "before" } as const };
    const merged = mergeLinearStores(base,
      { ...base, handled: { 1: "project", 2: "inbox" }, issues: { 1: old } },
      { ...base, baselines: ["me"], handled: { 1: "before", 3: "inbox" }, issues: { 1: newer } });
    expect(merged.handled).toEqual({ 1: "project", 2: "inbox", 3: "inbox" });
    expect(merged.issues[1]!.state).toBe("Done");
    expect(merged.baselines).toEqual(["me"]);
  });
});

describe("the issue on a Project", () => {
  const store = (fields: Record<string, unknown>) => ({ ...emptyLinearStore(), issues: { 1: storedIssue(issue("1", fields)) } });

  it("shows its status, and who has it when that isn't the person", () => {
    expect(linearIssueView({}, emptyLinearStore())).toBeNull();
    expect(linearIssueView({ linearIssueId: "1" }, store({}))).toMatchObject({ identifier: "ENG-1", state: "In Progress", icon: { kind: "started", color: "", part: 50 }, facts: [] });
    expect(linearIssueView({ linearIssueId: "1" }, store({ assignee: { id: "max", displayName: "Max" } }))!.facts).toEqual(["Assigned to Max"]);
    expect(linearIssueView({ linearIssueId: "1" }, store({ state: { name: "Shipped", type: "completed" }, assignee: null, dueDate: "2026-12-30" })))
      .toMatchObject({ state: "Shipped", icon: { kind: "completed" }, facts: [] });
  });

  it("falls back on the note while its status isn't known", () => {
    expect(linearIssueView({ linearIssueId: "9", linearIssue: "[ENG-9](https://linear.app/acme/issue/ENG-9)" }, emptyLinearStore()))
      .toMatchObject({ identifier: "ENG-9", url: "https://linear.app/acme/issue/ENG-9", state: "Status not known" });
  });

  it("is named by its address or number", () => {
    expect(issueReference("https://linear.app/acme/issue/eng-12/fix-login")).toBe("ENG-12");
    expect(issueReference(" ENG-12 ")).toBe("ENG-12");
    expect(issueReference("https://evil.example/acme/issue/ENG-12")).toBeNull();
    expect(issueReference("login")).toBeNull();
  });
});
