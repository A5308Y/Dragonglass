import { describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import {
  DEFAULT_GITHUB, describeGithubSync, GITHUB_QUERIES, isProjectSized, linesToReview, mergeGithubStores, overviewTitle, parseDetails, parseGithubSettings,
  parseGithubStore, reviewEnd, reviewNotes, reviewProjectTitle, reviewTitle, waitingSearch, type GithubStoreData, type TrackedReview,
} from "../src/domain/github";
import { linksPullRequest } from "../src/domain/pull-request";
import type { Action, Project } from "../src/domain/types";
import { githubAnswer, githubRequest, GithubTokenError } from "../src/github/github-request";
import { GithubService } from "../src/github/github-service";
import type { GtdIndex } from "../src/repository/gtd-index";
import { GtdRepository } from "../src/repository/gtd-repository";
import { defaultSettings } from "../src/state/defaults";
import { action, project } from "./fake-elm";

vi.mock("obsidian", async (original) => ({ ...await original<typeof import("obsidian")>(), stringifyYaml: (value: unknown) => `${JSON.stringify(value)}\n` }));

type Node = Record<string, unknown>;

/** A pull request as GitHub answers it: open, small and asked of "me". */
function node(number: number, fields: Node = {}): Node {
  return {
    id: `PR${number}`, number, title: `Change ${number}`, url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", isDraft: false,
    additions: 40, deletions: 10, changedFiles: 1, author: { login: "max" }, repository: { name: "app", owner: { login: "acme" } }, viewerLatestReview: null,
    reviewRequests: { nodes: [{ requestedReviewer: { login: "me" } }] }, files: { nodes: [{ path: "src/a.ts", additions: 40, deletions: 10 }] }, ...fields,
  };
}
const reviewed = (at: string) => ({ viewerLatestReview: { submittedAt: at } });
const large = { additions: 600, deletions: 100 };

describe("what is asked of GitHub", () => {
  it("can't change anything there", () => {
    for (const query of Object.values(GITHUB_QUERIES)) {
      expect(query).toMatch(/^query /);
      expect(query).not.toMatch(/mutation|subscription/i);
    }
  });

  it("includes the teams' requests unless they are left out", () => {
    expect(waitingSearch(true)).toContain(" review-requested:@me");
    expect(waitingSearch(false)).toContain(" user-review-requested:@me");
  });

  it("keeps settings within their limits", () => {
    expect(parseGithubSettings(undefined)).toEqual(DEFAULT_GITHUB);
    expect(parseGithubSettings({ enabled: true, projectLines: 0, refreshMinutes: 1, storePath: "/x.json/" }))
      .toMatchObject({ enabled: true, projectLines: 0, refreshMinutes: 10, storePath: "x.json" });
  });
});

describe("a review's size and words", () => {
  it("doesn't count generated files", () => {
    const pr = parseDetails(node(1, { additions: 900, deletions: 50, files: { nodes: [{ path: "package-lock.json", additions: 850, deletions: 20 }, { path: "src/a.ts", additions: 50, deletions: 30 }] } }))!;
    expect(linesToReview(pr)).toBe(80);
    expect(isProjectSized(pr, 500)).toBe(false);
    expect(isProjectSized(parseDetails(node(1, large))!, 500)).toBe(true);
    expect(isProjectSized(parseDetails(node(1, large))!, 0)).toBe(false);
  });

  it("links only the pull request's own page, whatever its title says", () => {
    const pr = parseDetails(node(7, { title: "Fix [[Home]](https://evil.example) now", url: "https://evil.example" }))!;
    expect(reviewTitle(pr)).toBe("Review [app#7: Fix Homehttps://evil.example now](https://github.com/acme/app/pull/7)");
    expect(reviewProjectTitle(pr)).toBe("Review app#7: Fix Homehttps://evil.example now");
    expect(linksPullRequest(overviewTitle(pr), pr.link)).toBe(true);
    expect(parseDetails(node(7, { repository: { name: "a)b", owner: { login: "acme" } } }))).toBeNull();
  });

  it("says where the changes are, largest first", () => {
    const pr = parseDetails(node(7, { changedFiles: 3, files: { nodes: [
      { path: "README.md", additions: 1, deletions: 0 }, { path: "src/elm/Gtd/A.elm", additions: 30, deletions: 5 }, { path: "src/elm/B.elm", additions: 9, deletions: 5 },
    ] } }))!;
    expect(reviewNotes(pr)).toBe("GitHub: [acme/app#7](https://github.com/acme/app/pull/7) · by max · +40 −10 in 3 files\n\nWhere the changes are:\n\n"
      + "- `src/elm`: +39 −10 in 2 files\n- `Top level`: +1 −0 in 1 file");
  });

  it("tells what a look changed", () => {
    expect(describeGithubSync({ actions: 2, projects: 1, reviewed: 1, gone: 0 })).toBe("From GitHub: 2 reviews to do, 1 large review as a Project, 1 ticked off.");
  });
});

describe("why a review is no longer waiting", () => {
  const tracked: TrackedReview = { url: "", actionId: "A", reviewedAt: "2026-12-01T00:00:00Z" };
  const nobody = { reviewRequests: { nodes: [{ requestedReviewer: {} }, { requestedReviewer: null }] } };
  it("is a review since, a merge, or a request taken back", () => {
    expect(reviewEnd(node(1, { ...reviewed("2026-12-02T00:00:00Z"), state: "MERGED" }), tracked, "me")).toBe("reviewed");
    expect(reviewEnd(node(1, { ...reviewed("2026-12-01T00:00:00Z"), state: "MERGED" }), tracked, "me")).toBe("gone");
    expect(reviewEnd(node(1, nobody), tracked, "me")).toBe("gone");
  });
  it("stays open while it isn't certain", () => {
    expect(reviewEnd(node(1), tracked, "me")).toBeNull();
    expect(reviewEnd(node(1, { ...nobody, isDraft: true }), tracked, "me")).toBeNull();
    expect(reviewEnd(node(1, nobody), tracked, "")).toBeNull();
    expect(reviewEnd(null, tracked, "me")).toBeNull();
  });
});

describe("what GitHub answers", () => {
  const answer = (status: number, body: unknown) => () => githubAnswer({ status, text: typeof body === "string" ? body : JSON.stringify(body) });
  it("counts even when one pull request couldn't be read", () => {
    expect(answer(200, { data: { viewer: { login: "me" }, nodes: [null] }, errors: [{ type: "NOT_FOUND", message: "x" }] })()).toEqual({ viewer: { login: "me" }, nodes: [null] });
  });
  it("is told plainly when it failed", () => {
    expect(answer(401, { message: "Bad credentials" })).toThrow(GithubTokenError);
    expect(answer(403, { message: "API rate limit exceeded" })).toThrow("asked too often");
    expect(answer(200, { data: { node: null }, errors: [{ message: "Resource not accessible" }] })).toThrow("GitHub answered: Resource not accessible");
    expect(answer(502, "<html>")).toThrow("status 502");
  });
  it("is asked for with the token, and not without one", async () => {
    const sent: { url: string; headers: Record<string, string> }[] = [];
    const post = async (request: { url: string; headers: Record<string, string> }) => {
      sent.push(request);
      return { status: 200, text: '{"data":{"viewer":{"login":"me"}}}' };
    };
    await githubRequest(() => "github_pat_x", post)("query X { viewer { login } }", {});
    expect(sent).toMatchObject([{ url: "https://api.github.com/graphql", headers: { Authorization: "Bearer github_pat_x" } }]);
    await expect(githubRequest(() => "", post)("query X { viewer { login } }", {})).rejects.toThrow("no GitHub access token");
    expect(sent).toHaveLength(1);
    await expect(githubRequest(() => "x", async () => { throw new Error("net"); })("query X { viewer { login } }", {})).rejects.toThrow("could not be reached");
  });
});

describe("devices that both look", () => {
  const store = (reviews: GithubStoreData["reviews"]): GithubStoreData => ({ version: 1, reviews });
  const review = (actionId: string, reviewedAt = ""): TrackedReview => ({ url: "", actionId, reviewedAt });
  it("keep what either noted, and a review taken off stays off", () => {
    const base = store({ a: review("1"), b: review("2") });
    expect(mergeGithubStores(base, store({ b: review("2"), c: review("3") }), store({ a: review("1"), b: review("4", "2026") })).reviews)
      .toEqual({ b: review("4", "2026"), c: review("3") });
  });
});

/** GitHub with these pull requests, and a vault that takes what comes in. */
function setup(options: { projects?: Project[]; actions?: Action[] } = {}) {
  const prs = new Map<string, Node>();
  const waiting = new Set<string>();
  const broken = new Set<string>();
  const failure: { error?: Error } = {};
  const refusals: string[] = [];
  const add = (number: number, fields: Node = {}) => {
    prs.set(`PR${number}`, node(number, fields));
    waiting.add(`PR${number}`);
  };
  /** GitHub stops asking. */
  const leave = (number: number, fields: Node = {}) => {
    prs.set(`PR${number}`, node(number, { reviewRequests: { nodes: [] }, ...fields }));
    waiting.delete(`PR${number}`);
  };
  const request = async (query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (failure.error) throw failure.error;
    if (query.startsWith("query Waiting")) {
      // Two a page, so that paging is walked.
      const from = Number(variables.after ?? 0);
      const all = [...waiting];
      return { search: { nodes: all.slice(from, from + 2).map((id) => prs.get(id)), pageInfo: { hasNextPage: from + 2 < all.length, endCursor: String(from + 2) } } };
    }
    if (query.startsWith("query Details")) {
      if (broken.has(variables.id as string)) throw new Error("GitHub took too long to answer.");
      return { node: prs.get(variables.id as string) };
    }
    return { viewer: { login: "me" }, nodes: (variables.ids as string[]).map((id) => prs.get(id) ?? null) };
  };
  const files: Record<string, string> = {};
  const written: string[] = [];
  const projects = options.projects ?? [];
  const actions = options.actions ?? [];
  let made = 0;
  const createAction = async (input: Partial<Action>) => {
    const id = `A${++made}`;
    actions.push(action(id, { status: "next", ...input }));
    return id;
  };
  const repository = {
    index: { getSnapshot: () => ({ projects, actions, actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])) }) },
    createAction,
    createProjectWithAction: async ({ title, inFocus }: { title: string; inFocus: boolean }, first: Partial<Action>) => {
      const id = `P${++made}`;
      projects.push(project(id, { title, status: "active", ...(inFocus ? { focusSince: "2026-12-24" } : {}) }));
      return { projectId: id, actionId: await createAction({ ...first, projectId: id }) };
    },
    updateAction: async (id: string, changes: Partial<Action>) => void Object.assign(actions.find((item) => item.id === id)!, changes),
    setProjectStatus: async (id: string, status: Project["status"]) => void Object.assign(projects.find((item) => item.id === id)!, { status }),
  } as unknown as GtdRepository;
  const app = {
    secretStorage: { getSecret: () => "github_pat_x" },
    vault: {
      on: () => ({}), offref: () => undefined,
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
  const settings = { ...DEFAULT_GITHUB, enabled: true, tokenSecret: "github" };
  const service = new GithubService(app, repository, () => settings, () => "Laptop", undefined, (message) => void refusals.push(message), request);
  return { service, add, leave, prs, waiting, broken, projects, actions, settings, written, failure, refusals, stored: () => parseGithubStore(JSON.parse(files["GTD/github.json"]!)).reviews };
}
const nothing = { actions: 0, projects: 0, reviewed: 0, gone: 0 };

describe("reviews waiting on GitHub", () => {
  it("become Actions in focus, once, and nothing is written while nothing changes", async () => {
    const github = setup();
    expect(await github.service.sync()).toEqual(nothing);
    for (const number of [1, 2, 3]) github.add(number);
    expect(await github.service.sync()).toEqual({ ...nothing, actions: 3 });
    expect(github.actions[0]).toMatchObject({ title: "Review [app#1: Change 1](https://github.com/acme/app/pull/1)", context: "Laptop", focus: true, estimate: 15 });
    const writes = github.written.length;
    expect(await github.service.sync()).toEqual(nothing);
    expect(github.written).toHaveLength(writes);
    expect(github.service.getStatus()).toMatchObject({ state: "success", waiting: 3 });
  });

  it("are ticked off once reviewed, and cancelled once merged or withdrawn", async () => {
    const github = setup();
    for (const number of [1, 2, 3, 4]) github.add(number);
    await github.service.sync();
    github.leave(1, reviewed("2026-12-24T08:00:00Z"));
    github.leave(2, { state: "MERGED" });
    github.leave(3);
    github.prs.delete("PR4");
    github.waiting.delete("PR4");
    expect(await github.service.sync()).toEqual({ ...nothing, reviewed: 1, gone: 2 });
    expect(github.actions.map(({ status }) => status)).toEqual(["done", "cancelled", "cancelled", "next"]);
    expect(Object.keys(github.stored())).toEqual(["PR4"]);
  });

  it("are Projects when large, finished with the review unless something else is open there", async () => {
    const github = setup({ projects: [project("F1", { focusSince: "2026-12-01" })] });
    github.add(1, large);
    github.add(2, large);
    expect(await github.service.sync()).toEqual({ ...nothing, projects: 2 });
    const [, first, second] = github.projects;
    expect(first).toMatchObject({ title: "Review app#1: Change 1", focusSince: "2026-12-24" });
    // Two are in focus by now, so the star is on the step.
    expect(second!.focusSince).toBeUndefined();
    expect(github.actions.map(({ focus }) => focus)).toEqual([false, true]);

    github.actions.push(action("MINE", { status: "next", projectId: second!.id }));
    github.leave(1, reviewed("2026-12-24T08:00:00Z"));
    github.leave(2, reviewed("2026-12-24T08:00:00Z"));
    await github.service.sync();
    expect([first!.status, second!.status]).toEqual(["completed", "active"]);
    expect(github.actions.map(({ status }) => status)).toEqual(["done", "done", "next"]);
  });

  it("take over an open Action that links the pull request already", async () => {
    const github = setup({ actions: [action("MAIL", { status: "next", title: "Review [app#1: From the mail](https://github.com/acme/app/pull/1)" })] });
    github.add(1, large);
    expect(await github.service.sync()).toEqual(nothing);
    expect(github.actions).toHaveLength(1);
    github.leave(1, reviewed("2026-12-24T08:00:00Z"));
    expect(await github.service.sync()).toEqual({ ...nothing, reviewed: 1 });
    expect(github.actions[0]!.status).toBe("done");
  });

  it("stay off once ticked off by hand, until they are asked for again", async () => {
    const github = setup();
    github.add(1);
    await github.service.sync();
    github.actions[0]!.status = "done";
    expect(await github.service.sync()).toEqual(nothing);
    // Reviewed and asked again between two looks.
    github.add(1, reviewed("2026-12-24T08:00:00Z"));
    expect(await github.service.sync()).toEqual({ ...nothing, actions: 1 });
    github.leave(1, reviewed("2026-12-24T09:00:00Z"));
    await github.service.sync();
    github.add(1, reviewed("2026-12-24T09:00:00Z"));
    expect(await github.service.sync()).toEqual({ ...nothing, actions: 1 });
    expect(github.actions).toHaveLength(3);
  });

  it("get no star when many come at once, or when it is switched off", async () => {
    const many = setup();
    for (let number = 1; number <= 6; number += 1) many.add(number);
    await many.service.sync();
    expect(many.actions.some(({ focus }) => focus)).toBe(false);
    const off = setup();
    off.settings.focus = false;
    off.add(1);
    await off.service.sync();
    expect(off.actions[0]!.focus).toBe(false);
  });

  it("survive a failed look, and one that can't be read doesn't hold up the others", async () => {
    const github = setup();
    github.add(1);
    github.add(2);
    github.broken.add("PR1");
    await expect(github.service.sync()).rejects.toThrow("too long");
    expect(github.actions.map(({ title }) => title)).toEqual([expect.stringContaining("app#2")]);
    github.failure.error = new Error("GitHub could not be reached.");
    await expect(github.service.sync()).rejects.toThrow("could not be reached");
    expect(github.service.getStatus()).toMatchObject({ state: "error", error: "GitHub could not be reached." });
    expect(github.actions[0]!.status).toBe("next");
  });
});

describe("a token GitHub refuses", () => {
  it("is told once while nobody changes it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    const github = setup();
    github.failure.error = new GithubTokenError("It may have expired.");
    const stop = github.service.start();
    await vi.advanceTimersByTimeAsync(40 * 60_000);
    expect(github.refusals).toEqual(["It may have expired."]);
    delete github.failure.error;
    github.add(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(github.actions).toHaveLength(1);
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});

describe("a large review in the vault", () => {
  it("is a Project note in focus and an Action note that names it", async () => {
    const notes: string[] = [];
    const app = {
      vault: {
        getAbstractFileByPath: () => null, createFolder: async (path: string) => ({ path }), getAllLoadedFiles: () => [], adapter: { stat: async () => null },
        create: async (path: string, text: string) => {
          notes.push(text);
          return { path, basename: "Review", extension: "md" } as TFile;
        },
      },
    } as unknown as App;
    const index = { getSnapshot: () => ({ projects: [], actions: [], projectsById: new Map(), actionsById: new Map() }) } as unknown as GtdIndex;
    const made = await new GtdRepository(app, index, defaultSettings).createProjectWithAction(
      { title: "Review app#1", desiredOutcome: "It is reviewed.", inFocus: true }, { title: "Look", status: "next", context: "Laptop" }, { automatic: true });
    expect(notes[0]).toMatch(/"focus_since":"\d{4}-\d{2}-\d{2}"/);
    expect(notes[0]).toContain("## Desired outcome\n\nIt is reviewed.");
    expect(notes[1]).toContain(`"project_id":"${made.projectId}"`);
  });
});
