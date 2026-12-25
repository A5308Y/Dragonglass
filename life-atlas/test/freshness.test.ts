import { describe, expect, it } from "vitest";
import { dueOnReturn, freshnessLine, imported, NEVER_IMPORTED, nextImport, type Freshness } from "../src/domain/freshness";

const at = (hours: number, minutes = 0, day = 8) => new Date(2026, 9, day, hours, minutes);
const TODAY = "2026-10-08";
const minutesUntilNext = (state: Freshness, now: Date) => (nextImport(state, now) - state.triedAt!) / 60_000;
const good = (when: Date, night: string | null = TODAY): Freshness =>
  imported(NEVER_IMPORTED, { ok: ["oura", "calendar"], failed: [], night }, when.getTime());

/** Imports that failed in a row, the last one at `when`. */
function failing(times: number, when: Date, before = NEVER_IMPORTED): Freshness {
  let state = before;
  for (let i = 0; i < times; i++) state = imported(state, { ok: [], failed: ["oura"], night: null }, when.getTime());
  return state;
}

describe("when to import", () => {
  it("is at once when nothing was imported yet, or the clock was set back", () => {
    expect(nextImport(NEVER_IMPORTED, at(8))).toBe(at(8).getTime());
    expect(nextImport(good(at(9)), at(8))).toBe(at(8).getTime());
  });

  it("is hourly once last night is there", () => {
    expect(minutesUntilNext(good(at(8)), at(8, 5))).toBe(60);
  });

  it("is every quarter of an hour in the morning until last night is there", () => {
    const afterMidnight = good(at(0, 5), "2026-10-07");
    expect(minutesUntilNext(afterMidnight, at(0, 30))).toBe(60);
    expect(minutesUntilNext(afterMidnight, at(4))).toBe(15);
    expect(minutesUntilNext(good(at(11), null), at(11, 5))).toBe(15);
    // A night without the ring isn't asked for all day.
    expect(minutesUntilNext(good(at(12), null), at(12, 5))).toBe(60);
  });

  it("comes soon after a failure, and later the more there were", () => {
    const night = good(at(8));
    expect([1, 2, 3, 4, 9].map((n) => minutesUntilNext(failing(n, at(9), night), at(9, 1)))).toEqual([5, 15, 30, 60, 60]);
    // One that works starts over.
    expect(imported(failing(3, at(9)), { ok: ["oura"], failed: [], night: TODAY }, at(10).getTime()).failures).toBe(0);
  });

  it("is on coming back to Obsidian, but not each time the window changes", () => {
    expect(dueOnReturn(NEVER_IMPORTED, at(8))).toBe(true);
    expect(dueOnReturn(good(at(8)), at(8, 5))).toBe(false);
    expect(dueOnReturn(good(at(8)), at(8, 10))).toBe(true);
    expect(dueOnReturn(failing(1, at(8)), at(8, 1))).toBe(true);
  });
});

describe("what the import leaves behind", () => {
  it("keeps when a source last worked while it fails, and the night once it is there", () => {
    const state = imported(good(at(8)), { ok: ["calendar"], failed: ["oura"], night: null }, at(9).getTime());
    expect(state).toEqual({
      at: { oura: at(8).getTime(), calendar: at(9).getTime() }, night: TODAY, triedAt: at(9).getTime(), failed: ["oura"], failures: 1,
    });
  });
});

describe("how fresh the data is", () => {
  const on = { connected: true, automatic: true, calendar: true };
  const line = (state: Freshness, now: Date, how = on) => freshnessLine(state, how, now);

  it("names the time and whether last night is in it", () => {
    expect(line(good(at(8, 10)), at(9))).toEqual({ text: "Oura 08:10, last night included · Calendar 08:10", problem: false });
    expect(line(good(at(8, 10), null), at(8, 12), { ...on, calendar: false })?.text).toBe("Oura 08:10, last night not in yet");
  });

  it("says nothing of a night that may not have happened yet, and names another day", () => {
    const evening = good(at(22, 14, 7), "2026-10-07");
    expect(line(evening, at(0, 30), { ...on, calendar: false })?.text).toBe("Oura yesterday 22:14");
    expect(line(evening, at(9, 0, 10), { ...on, calendar: false })?.text).toBe("Oura 7 Oct 22:14, last night not in yet");
  });

  it("says what failed, and when it is tried again if it is", () => {
    const state = failing(1, at(9), good(at(8)));
    expect(line(state, at(9, 2))).toEqual({
      text: "Oura 08:00, last night included · Calendar 08:00 · Oura failed 09:00, next try 09:05", problem: true,
    });
    const told = imported(state, { ok: [], failed: ["calendar"], night: null, why: "The bridge didn't answer (500)." }, at(9, 5).getTime());
    expect(line(told, at(9, 6))?.text).toMatch(/Calendar failed 09:05 \(The bridge didn't answer \(500\)\), next try 09:20$/);
    expect(line(state, at(9, 2), { ...on, automatic: false })?.text).toMatch(/Oura failed 09:00$/);
    const both = imported(good(at(8)), { ok: [], failed: ["weather", "calendar"], night: null }, at(9).getTime());
    expect(line(both, at(9))?.text).toContain("Weather and calendar failed 09:00");
    expect(line(failing(1, at(9)), at(9, 1))?.text).toBe("Oura not imported yet · Oura failed 09:00, next try 09:05");
  });

  it("asks to connect again after the sign-in ran out, and is empty where Oura never was", () => {
    expect(line(good(at(8)), at(9), { ...on, connected: false })).toMatchObject({ text: expect.stringContaining("connect again"), problem: true });
    expect(line(NEVER_IMPORTED, at(9), { ...on, connected: false })).toBeNull();
    expect(line(NEVER_IMPORTED, at(9))).toBeNull();
  });
});
