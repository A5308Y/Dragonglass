import { describe, expect, it } from "vitest";
import {
  CHECK_IN_LIMIT,
  QUICK_ENERGY,
  addCheckIn,
  chooseInCheckIn,
  completeAnswers,
  capacityLevel,
  defaultAnswers,
  dismissInCheckIn,
  emptyCheckInStore,
  healthFromProperties,
  latestCheckIn,
  mergeCheckInStores,
  newCheckIn,
  parseCheckInStore,
  recentCheckIn,
  removeCheckIn,
  saidExtras,
  saidScale,
  type CheckInStore,
  type SaidAnswers,
} from "../src/domain/check-in";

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
    expect(newCheckIn("b", defaultAnswers(), {}, at("2026-12-06T09:00:00Z"), { quick: true }).quick).toBe(true);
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
    const store = addCheckIn(emptyCheckInStore(), newCheckIn("q", defaultAnswers(), {}, at("2026-12-06T09:00:00Z"), { quick: true }));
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

describe("What was said", () => {
  const said = (changes: Partial<SaidAnswers>): SaidAnswers => ({
    energy: null, tiredness: null, mood: null, stress: null, hungry: false, thirsty: false, restless: false, note: "", away: [], feelings: [], strengths: {}, ...changes,
  });
  const base = { ...defaultAnswers(), energy: 4, tiredness: 2, stress: 5, mode: "focused", contexts: ["Home"] };
  const file = (answers: SaidAnswers, extras = {}) =>
    newCheckIn("a", completeAnswers(answers, base), {}, at("2026-12-06T09:00:00Z"), { ...saidExtras(answers), ...extras });

  it("keeps the values from before for what was left out, without passing them off as answers", () => {
    const entry = file(said({ mood: 5, hungry: true }));
    expect(entry).toMatchObject({ energy: 4, tiredness: 2, mood: 5, stress: 5, hungry: true, mode: "focused", contexts: ["Home"], unsaid: ["energy", "tiredness", "stress"] });
    expect([saidScale(entry, "mood"), saidScale(entry, "energy")]).toEqual([5, null]);
  });

  it("takes tiredness for energy, and energy for tiredness, when only one was said", () => {
    expect(completeAnswers(said({ tiredness: 5 }), base)).toMatchObject({ energy: 1, tiredness: 5 });
    expect(completeAnswers(said({ energy: 5 }), base)).toMatchObject({ energy: 5, tiredness: 1 });
    expect(completeAnswers(said({ energy: 5, tiredness: 4 }), base)).toMatchObject({ energy: 5, tiredness: 4 });
  });

  it("keeps the feelings and their strength in the file", () => {
    const entry = file(said({ feelings: ["Angst", "gleichgültigkeit", "angst"], strengths: { angst: 7, freude: 3 } }), { moment: true });
    expect(entry).toMatchObject({ feelings: ["angst", "gleichgültigkeit"], strengths: { angst: 7 }, moment: true });
    const store = addCheckIn(emptyCheckInStore(), entry);
    expect(parseCheckInStore(JSON.parse(JSON.stringify(store)))).toEqual(store);
  });

  it("reads check-ins from before the feelings, with every scale as said", () => {
    const old = parseCheckInStore({ schema: 1, entries: [{ id: "x", at: "2026-12-06T09:00:00Z", energy: 2, tiredness: 4, mood: 1, stress: 5 }] }).entries[0]!;
    expect(old.feelings).toEqual([]);
    expect([saidScale(old, "energy"), saidScale(old, "mood")]).toEqual([2, 1]);
    expect(old).not.toHaveProperty("unsaid");
  });

  it("leaves nothing of a removed check-in to come back from another device", () => {
    const store = addCheckIn(emptyCheckInStore(), file(said({ note: "Long day", feelings: ["angst"], strengths: { angst: 7 } })));
    const removed = removeCheckIn(store, "a", at("2026-12-06T09:01:00Z"));
    expect(removed.entries[0]).toMatchObject({ deleted: true, note: "", feelings: [], strengths: {} });
    expect(latestCheckIn(mergeCheckInStores(store, removed, store))).toBeUndefined();
    expect(latestCheckIn(mergeCheckInStores(store, store, removed))).toBeUndefined();
  });

  it("keeps the feelings when a device with an older version wrote the file without them", () => {
    const store = addCheckIn(emptyCheckInStore(), file(said({ feelings: ["angst"], strengths: { angst: 7 } })));
    const older = { ...store, entries: store.entries.map((entry) => ({ ...entry, feelings: [], strengths: {} })) };
    expect(mergeCheckInStores(store, store, older).entries[0]!.feelings).toEqual(["angst"]);
  });
});
