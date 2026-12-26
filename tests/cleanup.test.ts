import { describe, expect, it } from "vitest";
import {
  cleanupOffer, emptyCleanupStore, mergeCleanupStores, parseCleanupEvery, parseCleanupSpots, parseCleanupStore, withCleaned, withNotToday, withFine,
} from "../src/domain/cleanup";
import { parseNextMoveSettings } from "../src/domain/next-move";

const SPOTS = ["Drawer", "Desk", "Shelf"];
const on = (day: number, hour = 12) => new Date(2026, 11, day, hour);
const none = emptyCleanupStore();
const spot = (store: typeof none, today: string, every = 2) => cleanupOffer(store, SPOTS, every, today)?.spot;

describe("a spot to clean", () => {
  it("comes every few days, by the local day, and the next day after “Not today”", () => {
    expect(spot(none, "2026-12-24")).toBe("Drawer");
    const cleaned = withCleaned(none, "Drawer", on(24, 23));
    expect(spot(cleaned, "2026-12-24")).toBeUndefined();
    expect(spot(cleaned, "2026-12-25")).toBeUndefined();
    expect(spot(cleaned, "2026-12-26")).toBe("Desk");
    expect(spot(cleaned, "2026-12-25", 1)).toBe("Desk");
    const later = withNotToday(none, on(24));
    expect(spot(later, "2026-12-24")).toBeUndefined();
    expect(spot(later, "2026-12-25")).toBe("Drawer");
  });

  it("is the one left alone for longest, and says when it was cleaned", () => {
    let store = withCleaned(none, "Drawer", on(1));
    store = withFine(store, "Desk", on(2));
    expect(spot(store, "2026-12-20")).toBe("Shelf");
    store = withCleaned(store, "Shelf", on(3));
    expect(cleanupOffer(store, SPOTS, 2, "2026-12-20")).toEqual({ spot: "Drawer", lastCleaned: "2026-12-01" });
    // Finding it fine isn't cleaning it.
    expect(cleanupOffer(store, ["Desk"], 2, "2026-12-20")).toEqual({ spot: "Desk", lastCleaned: "" });
  });

  it("doesn't ask again today about a spot that was fine", () => {
    const allFine = SPOTS.reduce((store, entry) => withFine(store, entry, on(24)), none);
    expect(spot(allFine, "2026-12-24")).toBeUndefined();
    expect(spot(allFine, "2026-12-25")).toBe("Drawer");
  });

  it("is off without spots or with 0 days", () => {
    expect(cleanupOffer(none, [], 2, "2026-12-24")).toBeNull();
    expect(cleanupOffer(none, SPOTS, 0, "2026-12-24")).toBeNull();
  });

  it("brings together what two devices did", () => {
    const mine = withCleaned(none, "Drawer", on(24, 8));
    const theirs = withNotToday(withFine(withCleaned(none, "Drawer", on(20)), "Desk", on(24, 9)), on(24, 10));
    const merged = mergeCleanupStores(none, mine, theirs);
    expect(merged).toEqual(mergeCleanupStores(none, theirs, mine));
    expect(merged.cleaned).toEqual({ Drawer: on(24, 8).toISOString() });
    expect(merged.fine).toEqual({ Desk: on(24, 9).toISOString() });
    expect(merged.answer).toEqual({ at: on(24, 10).toISOString(), cleaned: false });
  });

  it("takes a cleanup back in the file too, and keeps what another device did meanwhile", () => {
    const cleaned = withCleaned(none, "Drawer", on(24));
    expect(mergeCleanupStores(cleaned, none, cleaned)).toEqual(none);
    const elsewhere = withFine(cleaned, "Desk", on(24, 13));
    expect(mergeCleanupStores(cleaned, none, elsewhere)).toEqual(withFine(none, "Desk", on(24, 13)));
  });

  it("reads its file and settings without trusting them", () => {
    const store = withFine(withCleaned(none, "Drawer", on(24)), "Desk", on(24));
    expect(parseCleanupStore(JSON.parse(JSON.stringify(store)))).toEqual(store);
    for (const raw of [null, "x", {}, { cleaned: { Drawer: 3 }, fine: "x", answer: { at: "soon", cleaned: true } }]) expect(parseCleanupStore(raw)).toEqual(none);
    expect(parseCleanupSpots(" Drawer \n\nDesk\nDrawer")).toEqual(["Drawer", "Desk"]);
    expect([parseCleanupEvery("3"), parseCleanupEvery("0"), parseCleanupEvery(""), parseCleanupEvery("-1")]).toEqual([3, 0, 2, 2]);
    expect(parseNextMoveSettings(undefined).cleanupSpots).toContain("Clean a drawer");
    expect(parseNextMoveSettings({ cleanupSpots: [], cleanupEveryDays: 0 })).toMatchObject({ cleanupSpots: [], cleanupEveryDays: 0 });
  });
});
