import { TFile, type App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../src/state/defaults";

// The stub has no `moment`; the daily note's name is the day itself here.
vi.mock("obsidian", async (original) => ({ ...(await original<object>()), moment: (day: string) => ({ format: () => day }) }));
const { LIFE_ATLAS_TODAY, readDayHealth } = await import("../src/next-move/day-context");

const TODAY = "2026-12-24";

function health(notes: Record<string, Record<string, unknown>>) {
  const file = (path: string) => (notes[path] ? Object.assign(Object.create(TFile.prototype) as TFile, { path }) : null);
  const app = {
    vault: { getAbstractFileByPath: file },
    metadataCache: { getFileCache: ({ path }: TFile) => ({ frontmatter: notes[path] }) },
  };
  return readDayHealth(app as unknown as App, defaultSettings().nextMove, TODAY);
}

describe("today's health values", () => {
  it("come from Life Atlas's own note when there is no daily note", () => {
    expect(health({ [LIFE_ATLAS_TODAY]: { day: TODAY, oura_sleep_score: 61, oura_steps: 900 } })).toEqual({ sleepScore: 61, steps: 900 });
  });

  it("come from the daily note first, and what it lacks from the other", () => {
    expect(health({ [`${TODAY}.md`]: { oura_sleep_score: 74 }, [LIFE_ATLAS_TODAY]: { day: TODAY, oura_sleep_score: 61, oura_steps: 900 } }))
      .toEqual({ sleepScore: 74, steps: 900 });
  });

  it("are never yesterday's, and none without either note", () => {
    expect(health({ [LIFE_ATLAS_TODAY]: { day: "2026-12-23", oura_sleep_score: 61 } })).toEqual({});
    expect(health({})).toEqual({});
  });
});
