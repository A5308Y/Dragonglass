import { beforeAll, describe, expect, it } from "vitest";
import { elmSnapshot } from "../src/adapter/protocol";
import { ageSuggestion, openFor } from "../src/domain/action-age";
import { attention } from "../src/domain/attention";
import type { Action, GtdSnapshot } from "../src/domain/types";
import { defaultSettings } from "../src/state/defaults";
import { action, loadElm, project, start } from "./fake-elm";

const TODAY = "2026-12-22";
const since = (created: string, fields: Partial<Action> = {}) => action("A1", { created, ...fields });

describe("an Action's age", () => {
  it("says nothing for the first four weeks", () => {
    expect(openFor(since("2026-11-25"), TODAY)).toBeUndefined();
    expect(openFor(since("2026-11-24"), TODAY)).toBe("4 weeks");
  });

  it("goes on in months and years", () => {
    expect(openFor(since("2026-10-01"), TODAY)).toBe("11 weeks");
    expect(openFor(since("2026-09-29"), TODAY)).toBe("2 months");
    expect(openFor(since("2026-06-20"), TODAY)).toBe("6 months");
    expect(openFor(since("2024-01-01"), TODAY)).toBe("2 years");
  });

  it("belongs to Next Actions only: the others wait for something", () => {
    for (const status of ["waiting", "scheduled", "done", "cancelled"] as const) {
      expect(openFor(since("2025-01-01", { status }), TODAY)).toBeUndefined();
      expect(ageSuggestion(since("2025-01-01", { status }), TODAY)).toBeUndefined();
    }
  });

  it("ignores a date it can't read", () => {
    expect(openFor(since(""), TODAY)).toBeUndefined();
  });

  it("suggests a smaller step for a big Action and asks about a very old one", () => {
    expect(ageSuggestion(since("2026-11-20", { estimate: 60 }), TODAY)).toBe("maybe a smaller first step?");
    expect(ageSuggestion(since("2026-11-20"), TODAY)).toBeUndefined();
    expect(ageSuggestion(since("2026-08-01"), TODAY)).toBe("still worth doing?");
  });
});

describe("the hint in the views", () => {
  let elm: Awaited<ReturnType<typeof loadElm>>;
  beforeAll(async () => { elm = await loadElm(); });

  const vault = (actions: Action[]): GtdSnapshot => {
    const projects = [project("P1", { reviewed: TODAY })];
    return {
      revision: 1, inboxItems: [], actions, projects, inboxItemsById: new Map(),
      actionsById: new Map(actions.map((item) => [item.id, item])), projectsById: new Map(projects.map((item) => [item.id, item])), issues: [],
    };
  };
  const board = (actions: Action[]) => start(elm.ActionBoard!, elmSnapshot(vault(actions), defaultSettings(), TODAY, () => "")).page.content;

  it("shows on an old card, not on a new one", () => {
    expect(board([since("2026-11-01")])).toContain("Open for 7 weeks");
    expect(board([since("2026-12-15")])).not.toContain("Open for");
  });

  it("asks for no attention, so it holds up no review", () => {
    const settings = { ...defaultSettings(), lastWeeklyReview: TODAY };
    expect(attention(vault([since("2025-01-01")]), false, settings, TODAY, false)).toMatchObject({ board: false, projects: false, review: false });
    expect(board([since("2025-01-01")])).not.toContain("Needs attention:");
  });
});
