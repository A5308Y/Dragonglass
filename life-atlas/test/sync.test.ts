import { expect, it } from "vitest";
import type { CollectionName, Core } from "../src/elm/core";
import { OuraApiError, type OuraApi } from "../src/oura/api";
import type { LifeAtlasSettings } from "../src/domain/settings";
import { runSync } from "../src/sync";

const TODAY = "2026-10-08";
const COLLECTIONS: CollectionName[] = ["daily_sleep", "sleep", "workout", "session"];

/** An import against a stand-in for Oura that refuses some collections, and one for the rules in Elm. */
async function sync(refuse: Partial<Record<CollectionName, number>>, backfilled: CollectionName[] = [], light = false) {
  const window = { start: "2026-10-01", end: TODAY };
  const asked: Record<string, unknown>[] = [];
  const written: Record<string, unknown>[] = [];
  const core = {
    call: async (op: string, payload: Record<string, unknown>) => {
      if (op === "importPlan") {
        asked.push(payload);
        return {
          window, days: window, windows: {}, months: ["2026-10"],
          requests: COLLECTIONS.map((collection) => ({ collection, params: {} })),
        };
      }
      written.push(payload.fetched as Record<string, unknown>);
      return { text: "", changed: false };
    },
  };
  const api = {
    fetchAll: async (collection: CollectionName) => {
      const status = refuse[collection];
      if (status) throw new OuraApiError(status, collection, "");
      return [{ id: collection, day: TODAY, ...(collection === "sleep" ? {} : { score: 80 }) }];
    },
  };
  const app = { vault: { getFileByPath: () => null, getAbstractFileByPath: () => ({}), createFolder: async () => undefined } };
  const settings = { lastSyncDay: "2026-10-07", initialDays: 30, overlapDays: 7, backfilled, dataFolder: "data" } as unknown as LifeAtlasSettings;
  const result = await runSync(app as never, core as unknown as Core, api as unknown as OuraApi, settings, TODAY, "2026-06-01", light);
  return { result, settings, asked, written };
}

it("remembers that workouts and sessions were fetched from the start", async () => {
  const { settings, asked } = await sync({});
  expect(asked[0]).toMatchObject({ firstStoredDay: "2026-06-01", backfilled: [] });
  expect(settings).toMatchObject({ lastSyncDay: TODAY, backfilled: ["workout", "session"] });
});

it("does without workouts or sessions Oura doesn't share, and asks for all of them again next time", async () => {
  const { result, settings, written } = await sync({ workout: 403 });
  expect(result).toMatchObject({ failed: [], notShared: ["workout"] });
  expect(settings).toMatchObject({ lastSyncDay: TODAY, backfilled: ["session"] });
  expect(Object.keys(written[0]!)).toEqual(["daily_sleep", "sleep", "session"]);
});

it("still counts any other failure, and one of the rest, as a failed import", async () => {
  expect((await sync({ workout: 500 })).settings).toMatchObject({ lastSyncDay: "2026-10-07", backfilled: ["session"] });
  expect((await sync({ sleep: 403 })).settings.lastSyncDay).toBe("2026-10-07");
});

it("only looks at yesterday and today in a light run, which leaves the rest to the next whole one", async () => {
  const { settings, asked } = await sync({}, [], true);
  expect(asked[0]).toMatchObject({ overlapDays: 1, backfilled: ["workout", "session"] });
  expect(settings.backfilled).toEqual([]);
});

it("knows whether last night's score is in it", async () => {
  expect((await sync({})).result.nightIn).toBe(true);
  expect((await sync({ daily_sleep: 500 })).result.nightIn).toBe(false);
});
