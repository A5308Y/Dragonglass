import { describe, expect, it } from "vitest";
import { addDays, chunk, isDay, localDay, monthsIn, syncWindow } from "../src/domain/dates";

describe("addDays", () => {
  it("crosses month and year boundaries", () => {
    expect(addDays("2026-09-30", 1)).toBe("2026-10-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("is not shifted by DST changes", () => {
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30");
    expect(addDays("2026-10-25", 1)).toBe("2026-10-26");
  });
});

describe("isDay / localDay", () => {
  it("validates day strings", () => {
    expect(isDay("2026-10-01")).toBe(true);
    expect(isDay("2026-10-1")).toBe(false);
    expect(isDay("2026-13-01")).toBe(false);
  });

  it("uses local calendar components", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("syncWindow", () => {
  it("covers initialDays including today on the first run", () => {
    expect(syncWindow("2026-10-01", null, 30, 7)).toEqual({ start: "2026-09-02", end: "2026-10-01" });
  });

  it("goes back overlapDays before the last sync", () => {
    expect(syncWindow("2026-10-01", "2026-09-20", 30, 7)).toEqual({ start: "2026-09-13", end: "2026-10-01" });
  });

  it("still re-fetches overlapDays when synced earlier today", () => {
    expect(syncWindow("2026-10-01", "2026-10-01", 30, 7)).toEqual({ start: "2026-09-24", end: "2026-10-01" });
  });

  it("does not cap a long gap since the last sync", () => {
    expect(syncWindow("2026-10-01", "2026-03-01", 30, 7).start).toBe("2026-02-22");
  });
});

describe("monthsIn", () => {
  it("lists every touched month", () => {
    expect(monthsIn({ start: "2026-09-02", end: "2026-10-01" })).toEqual(["2026-09", "2026-10"]);
    expect(monthsIn({ start: "2025-12-31", end: "2026-02-01" })).toEqual(["2025-12", "2026-01", "2026-02"]);
    expect(monthsIn({ start: "2026-10-01", end: "2026-10-01" })).toEqual(["2026-10"]);
  });
});

describe("chunk", () => {
  it("splits into consecutive, non-overlapping pieces", () => {
    expect(chunk({ start: "2026-09-01", end: "2026-09-16" }, 7)).toEqual([
      { start: "2026-09-01", end: "2026-09-07" },
      { start: "2026-09-08", end: "2026-09-14" },
      { start: "2026-09-15", end: "2026-09-16" },
    ]);
  });

  it("returns one chunk for a single day", () => {
    expect(chunk({ start: "2026-09-01", end: "2026-09-01" }, 7)).toEqual([{ start: "2026-09-01", end: "2026-09-01" }]);
  });
});
