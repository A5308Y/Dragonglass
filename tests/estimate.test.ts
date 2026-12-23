import type { TFile } from "obsidian";
import { describe, expect, it } from "vitest";
import { estimateLabel, estimateStep } from "../src/domain/estimate";
import { parseAction } from "../src/domain/validation";

const file = { path: "GTD/Actions/Call.md" } as TFile;
const frontmatter = (changes: Record<string, unknown>) => ({
  type: "gtd-action", id: "01J0000000000000000000000A", title: "Call", status: "next", created: "2026-10-01", context: "Phone",
  ...changes,
});

describe("Estimates", () => {
  it("come in rough steps; other minutes count as the next step up", () => {
    expect([1, 5, 6, 20, 45, 61, 500].map(estimateStep)).toEqual([5, 5, 15, 30, 60, 120, 120]);
    expect([5, 15, 60, 120].map((minutes) => estimateLabel(estimateStep(minutes)))).toEqual(["5 min", "15 min", "1 h", "2 h"]);
  });

  it("are read from estimate_minutes, written by hand too, and dropped by Waiting Actions", () => {
    expect(parseAction(frontmatter({ estimate_minutes: 15 }), file).estimate).toBe(15);
    expect(parseAction(frontmatter({ estimate_minutes: "45" }), file).estimate).toBe(60);
    expect(parseAction(frontmatter({ estimate_minutes: null }), file).estimate).toBeUndefined();
    expect(parseAction(frontmatter({ status: "waiting", estimate_minutes: 15 }), file).estimate).toBeUndefined();
    expect(() => parseAction(frontmatter({ estimate_minutes: "soon" }), file)).toThrow("Invalid 'estimate_minutes'");
  });
});
