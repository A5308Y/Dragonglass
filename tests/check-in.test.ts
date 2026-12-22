import { describe, expect, it } from "vitest";
import {
  CHECK_IN_LIMIT,
  QUICK_ENERGY,
  addCheckIn,
  chooseInCheckIn,
  defaultAnswers,
  dismissInCheckIn,
  emptyCheckInStore,
  healthFromProperties,
  latestCheckIn,
  newCheckIn,
  parseCheckInStore,
  recentCheckIn,
  type CheckInStore,
} from "../src/domain/check-in";
import { capacityLevel } from "../src/domain/next-move";

const at = (iso: string) => new Date(iso);

function stored(...ids: Array<[string, string]>): CheckInStore {
  return ids.reduce((store, [id, when]) => addCheckIn(store, newCheckIn(id, defaultAnswers(), {}, at(when))), emptyCheckInStore());
}

describe("A check-in", () => {
  it("keeps its answers within their ranges", () => {
    const checkIn = newCheckIn("a", { ...defaultAnswers(), energy: 9, stress: 0, available: "forever" as never, note: "  tired  " }, {}, at("2026-12-06T09:00:00Z"));
    expect(checkIn).toMatchObject({ energy: 5, stress: 1, available: "1h", note: "tired", chosen: null, dismissed: [], rankedBy: "rules", deleted: false });
    expect(checkIn.updatedAt).toBe(checkIn.at);
  });

  it("reads Life Atlas's daily-note properties, leaving out what is missing or unreadable", () => {
    expect(healthFromProperties({
      oura_readiness: 82,
      oura_sleep_total: "431",
      oura_hrv: "n/a",
      atlas_last_meal: "8:15",
      atlas_last_caffeine: "late",
      atlas_tags: ["coffee"],
    })).toEqual({ readiness: 82, sleepMinutes: 431, lastMeal: "08:15" });
    expect(healthFromProperties(undefined)).toEqual({});
  });

  it("is offered again only while it is recent", () => {
    const store = stored(["a", "2026-12-06T09:00:00Z"]);
    expect(recentCheckIn(store, at("2026-12-06T09:30:00Z"))?.id).toBe("a");
    expect(recentCheckIn(store, at("2026-12-06T10:00:00Z"))).toBeUndefined();
  });

  it("records one choice, replaced by a later one, and each set-aside suggestion once", () => {
    let store = stored(["a", "2026-12-06T09:00:00Z"]);
    const walk = { bucket: "body", ref: "walk", title: "Take a walk outside" };
    store = dismissInCheckIn(store, "a", walk, at("2026-12-06T09:01:00Z"));
    store = dismissInCheckIn(store, "a", walk, at("2026-12-06T09:02:00Z"));
    store = chooseInCheckIn(store, "a", { bucket: "actions", ref: "x", title: "Write the draft" }, at("2026-12-06T09:03:00Z"));
    store = chooseInCheckIn(store, "a", { bucket: "actions", ref: "y", title: "Call Anna" }, at("2026-12-06T09:04:00Z"));
    expect(latestCheckIn(store)).toMatchObject({
      dismissed: [walk],
      chosen: { ref: "y", at: "2026-12-06T09:04:00.000Z" },
      updatedAt: "2026-12-06T09:04:00.000Z",
    });
  });

  it("marks a quick look, whose energy level reads back as chosen", () => {
    expect(newCheckIn("a", defaultAnswers(), {}, at("2026-12-06T09:00:00Z")).quick).toBeUndefined();
    expect(newCheckIn("b", defaultAnswers(), {}, at("2026-12-06T09:00:00Z"), true).quick).toBe(true);
    for (const level of ["low", "normal", "high"] as const) {
      expect(capacityLevel({ ...defaultAnswers(), ...QUICK_ENERGY[level] })).toBe(level);
    }
  });

  it("keeps the contexts possible now, once each; older check-ins have none", () => {
    const checkIn = newCheckIn("a", { ...defaultAnswers(), contexts: [" Home", "Laptop", "Home", ""] }, {}, at("2026-12-06T09:00:00Z"));
    expect(checkIn.contexts).toEqual(["Home", "Laptop"]);
    expect(parseCheckInStore({ entries: [checkIn] }).entries[0]!.contexts).toEqual(["Home", "Laptop"]);
    expect(parseCheckInStore({ entries: [{ id: "x", at: "2026-12-06T09:00:00Z" }] }).entries[0]!.contexts).toEqual([]);
  });

  it("keeps only known reasons for staying away, once each, in their order", () => {
    const checkIn = newCheckIn("a", { ...defaultAnswers(), away: ["leisure", "bored", "options", "leisure"] as never }, {}, at("2026-12-06T09:00:00Z"));
    expect(checkIn.away).toEqual(["options", "leisure"]);
    expect(parseCheckInStore({ entries: [{ id: "x", at: "2026-12-06T09:00:00Z" }] }).entries[0]!.away).toEqual([]);
  });

  it("refuses to change a check-in that isn't there", () => {
    expect(() => chooseInCheckIn(emptyCheckInStore(), "gone", { bucket: "body", ref: "walk", title: "Walk" }, new Date())).toThrow();
  });
});

describe("The check-in file", () => {
  it("reads back what it wrote, newest first", () => {
    const store = chooseInCheckIn(stored(["a", "2026-12-06T09:00:00Z"], ["b", "2026-12-06T12:00:00Z"]), "a", { bucket: "wildcard", ref: "", title: "Stretch" }, at("2026-12-06T09:05:00Z"));
    const read = parseCheckInStore(JSON.parse(JSON.stringify(store)));
    expect(read).toEqual(store);
    expect(read.entries.map((entry) => entry.id)).toEqual(["b", "a"]);
  });

  it("keeps a quick look's mark", () => {
    const store = addCheckIn(emptyCheckInStore(), newCheckIn("q", defaultAnswers(), {}, at("2026-12-06T09:00:00Z"), true));
    expect(parseCheckInStore(JSON.parse(JSON.stringify(store)))).toEqual(store);
    expect(parseCheckInStore({ entries: [{ id: "x", at: "2026-12-06T09:00:00Z", quick: "yes" }] }).entries[0]).not.toHaveProperty("quick");
  });

  it("drops malformed check-ins instead of failing", () => {
    const read = parseCheckInStore({ schema: 1, entries: [{ id: "a", at: "not a date" }, { at: "2026-12-06T09:00:00Z" }, "x", { id: "b", at: "2026-12-06T09:00:00Z", energy: "high", chosen: { bucket: "body" } }] });
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]).toMatchObject({ id: "b", energy: 3, chosen: null, health: {} });
    expect(parseCheckInStore(null)).toEqual(emptyCheckInStore());
  });

  it("keeps no more than its limit", () => {
    const entries = Array.from({ length: CHECK_IN_LIMIT + 3 }, (_, index) => ({ id: `id${index}`, at: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString() }));
    const read = parseCheckInStore({ entries });
    expect(read.entries).toHaveLength(CHECK_IN_LIMIT);
    expect(read.entries[0]!.id).toBe(`id${CHECK_IN_LIMIT + 2}`);
  });
});
