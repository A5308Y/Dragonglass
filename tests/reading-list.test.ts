import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import { readingActionsToCancel } from "../src/domain/reading-list";
import type { Action } from "../src/domain/types";

const action = (id: string, created: string, changes: Partial<Action> = {}): Action => ({
  type: "gtd-action",
  id,
  title: id,
  status: "next",
  created,
  context: "Read/Review",
  file: { path: `${id}.md` } as TFile,
  ...changes,
} as Action);

describe("Keeping the newest on the reading list", () => {
  it("cancels every reading Next Action past the newest five, oldest first", () => {
    const actions = [
      action("01A", "2026-11-01"),
      action("01B", "2026-11-02"),
      action("01C", "2026-11-03"),
      action("01D", "2026-11-04"),
      action("01E", "2026-11-05"),
      action("01F", "2026-11-06"),
      action("01G", "2026-11-07"),
    ];
    expect(readingActionsToCancel(actions, "Read/Review").map((entry) => entry.id)).toEqual(["01A", "01B"]);
  });

  it("orders Actions made the same day by their ULID", () => {
    const actions = ["01F", "01A", "01E", "01B", "01D", "01C"].map((id) => action(id, "2026-12-01"));
    expect(readingActionsToCancel(actions, "Read/Review").map((entry) => entry.id)).toEqual(["01A"]);
  });

  it("leaves Actions in focus, scheduled, waiting, finished or in other contexts alone, and doesn't count them", () => {
    const actions = [
      action("00A", "2026-01-01", { focus: true }),
      action("00B", "2026-01-01", { status: "scheduled" }),
      action("00C", "2026-01-01", { status: "waiting" }),
      action("00D", "2026-01-01", { status: "done" }),
      action("00E", "2026-01-01", { status: "cancelled" }),
      action("00F", "2026-01-01", { context: "Laptop" }),
      ...["01A", "01B", "01C", "01D", "01E", "01F"].map((id) => action(id, "2026-11-01")),
    ];
    expect(readingActionsToCancel(actions, " Read/Review ").map((entry) => entry.id)).toEqual(["01A"]);
  });

  it("cancels nothing at five or fewer, or without a context", () => {
    const actions = ["01A", "01B", "01C", "01D", "01E"].map((id) => action(id, "2026-11-01"));
    expect(readingActionsToCancel(actions, "Read/Review")).toEqual([]);
    expect(readingActionsToCancel([...actions, action("01F", "2026-11-02", { context: "" })], "")).toEqual([]);
  });
});
