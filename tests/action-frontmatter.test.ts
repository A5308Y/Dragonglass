import { describe, expect, it } from "vitest";
import type { TFile } from "obsidian";
import { isActionStatus, parseAction } from "../src/domain/validation";
import { createDefaultViews } from "../src/state/defaults";

const file = (path: string) => ({ path } as TFile);

describe("Actions read from frontmatter", () => {
  it("does not treat inbox as an Action status", () => {
    expect(isActionStatus("inbox")).toBe(false);
    expect(isActionStatus("someday")).toBe(false);
    expect(isActionStatus("next")).toBe(true);
    expect(JSON.stringify(createDefaultViews())).not.toContain("inbox");
    expect(JSON.stringify(createDefaultViews())).not.toContain("someday");
  });

  it("rejects a manually written Someday Action as invalid metadata", () => {
    expect(() => parseAction({
      type: "gtd-action",
      id: "A-LEGACY",
      title: "Old someday item",
      status: "someday",
      created: "2026-09-18",
    }, file("Legacy.md"))).toThrow("Invalid 'status'");
  });

  it("accepts only the energy levels, in any casing, with normal as another word for medium", () => {
    const withEnergy = (energy: unknown) => parseAction({ id: "A-energy", title: "Tidy desk", status: "next", created: "2026-09-19", energy }, file("Energy.md"));
    expect(withEnergy("low").energy).toBe("low");
    expect(withEnergy(" High ").energy).toBe("high");
    expect(withEnergy("medium").energy).toBe("medium");
    expect(withEnergy("Normal").energy).toBe("medium");
    expect(parseAction({ id: "A-none", title: "Tidy desk", status: "next", created: "2026-09-19" }, file("None.md")).energy).toBeUndefined();
    expect(() => withEnergy("exhausted")).toThrow("Invalid 'energy'");
  });

  it("reads an integer Action priority from frontmatter", () => {
    expect(parseAction({ id: "A-priority", title: "First", status: "next", created: "2026-09-19", priority: 1_000 }, file("Priority.md")).priority)
      .toBe(1_000);
    expect(() => parseAction({ id: "A-bad-priority", title: "Broken", status: "next", created: "2026-09-19", priority: 1.5 }, file("Broken.md")))
      .toThrow("Invalid 'priority'");
  });

  it("reads and normalizes scheduled Action timing", () => {
    const parsed = parseAction({
      id: "A10",
      title: "Plan the sprint",
      status: "scheduled",
      created: "2026-09-19",
      scheduled_start: "2026-09-20T14:00:00+02:00",
      duration_minutes: 45,
    }, file("A10.md"));
    expect(parsed.scheduledStart).toBe("2026-09-20T12:00:00.000Z");
    expect(parsed.durationMinutes).toBe(45);
    expect(() => parseAction({
      id: "A11",
      title: "Broken schedule",
      status: "scheduled",
      created: "2026-09-19",
      scheduled_start: "not-a-date",
      duration_minutes: 0,
    }, file("A11.md"))).toThrow("scheduled_start");
    expect(() => parseAction({
      id: "A12",
      title: "Ambiguous local schedule",
      status: "scheduled",
      created: "2026-09-19",
      scheduled_start: "2026-09-20T14:00",
      duration_minutes: 30,
    }, file("A12.md"))).toThrow("scheduled_start");
  });

  it("keeps legacy Scheduled Actions without timing readable", () => {
    const parsed = parseAction({
      id: "A13",
      title: "Legacy calendar item",
      status: "scheduled",
      created: "2026-09-19",
    }, file("A13.md"));
    expect(parsed.scheduledStart).toBeUndefined();
    expect(parsed.durationMinutes).toBeUndefined();
  });
});
