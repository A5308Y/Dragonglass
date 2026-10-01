import { describe, expect, it } from "vitest";
import { applyWindow, emptyMonth, parseMonthFile, serializeMonthFile, type MonthFile } from "../src/domain/store";

const window = { start: "2026-09-24", end: "2026-10-01" };
const sleep = (id: string, day: string, score = 80) => ({ id, day, score });
const hr = (timestamp: string, bpm: number) => ({ timestamp, bpm, source: "awake" });

describe("applyWindow", () => {
  it("adds fetched records belonging to the file's month, sorted by day", () => {
    const file = applyWindow(emptyMonth("2026-09"), "daily_sleep", window, [
      sleep("b", "2026-09-30"),
      sleep("a", "2026-09-25"),
      sleep("c", "2026-10-01"),
    ]);
    expect(file.collections.daily_sleep).toEqual([sleep("a", "2026-09-25"), sleep("b", "2026-09-30")]);
  });

  it("replaces revised records and drops ones Oura no longer returns", () => {
    let file = applyWindow(emptyMonth("2026-09"), "sleep", window, [
      sleep("night", "2026-09-28", 70),
      sleep("nap", "2026-09-28", 10),
    ]);
    file = applyWindow(file, "sleep", window, [sleep("night", "2026-09-28", 75)]);
    expect(file.collections.sleep).toEqual([sleep("night", "2026-09-28", 75)]);
  });

  it("keeps cached records outside the window", () => {
    let file = applyWindow(emptyMonth("2026-09"), "daily_sleep", { start: "2026-09-01", end: "2026-09-30" }, [
      sleep("old", "2026-09-10"),
      sleep("recent", "2026-09-26"),
    ]);
    file = applyWindow(file, "daily_sleep", window, []);
    expect(file.collections.daily_sleep).toEqual([sleep("old", "2026-09-10")]);
  });

  it("removes an emptied collection and leaves others alone", () => {
    let file = applyWindow(emptyMonth("2026-09"), "daily_sleep", window, [sleep("a", "2026-09-25")]);
    file = applyWindow(file, "daily_activity", window, [sleep("x", "2026-09-26")]);
    file = applyWindow(file, "daily_sleep", window, []);
    expect(file.collections).toEqual({ daily_activity: [sleep("x", "2026-09-26")] });
  });

  it("keys heart rate by timestamp and files it by UTC date", () => {
    const file = applyWindow(emptyMonth("2026-09"), "heartrate", window, [
      hr("2026-09-30T23:55:00+00:00", 52),
      hr("2026-09-30T08:00:00+00:00", 60),
      hr("2026-09-30T08:00:00+00:00", 61),
      hr("2026-10-01T00:00:00+00:00", 50),
    ]);
    expect(file.collections.heartrate).toEqual([hr("2026-09-30T08:00:00+00:00", 61), hr("2026-09-30T23:55:00+00:00", 52)]);
  });

  it("ignores records without a key or day", () => {
    const file = applyWindow(emptyMonth("2026-09"), "daily_sleep", window, [{ day: "2026-09-25" }, { id: "x" }]);
    expect(file.collections.daily_sleep).toBeUndefined();
  });
});

describe("month file serialization", () => {
  const file: MonthFile = {
    schema: 1,
    month: "2026-09",
    collections: {
      heartrate: [hr("2026-09-30T08:00:00+00:00", 61)],
      daily_sleep: [sleep("a", "2026-09-25"), sleep("b", "2026-09-26")],
    },
  };

  it("round-trips", () => {
    expect(parseMonthFile(serializeMonthFile(file), "2026-09")).toEqual(file);
  });

  it("writes one record per line in a fixed collection order", () => {
    expect(serializeMonthFile(file)).toBe(
      [
        "{",
        '  "schema": 1,',
        '  "month": "2026-09",',
        '  "collections": {',
        '    "daily_sleep": [',
        '      {"id":"a","day":"2026-09-25","score":80},',
        '      {"id":"b","day":"2026-09-26","score":80}',
        "    ],",
        '    "heartrate": [',
        '      {"timestamp":"2026-09-30T08:00:00+00:00","bpm":61,"source":"awake"}',
        "    ]",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("serializes an empty month as valid JSON", () => {
    expect(JSON.parse(serializeMonthFile(emptyMonth("2026-10")))).toEqual(emptyMonth("2026-10"));
  });

  it("rejects files it does not recognise instead of overwriting them", () => {
    expect(() => parseMonthFile('{"something":"else"}', "2026-09")).toThrow();
    expect(() => parseMonthFile("not json", "2026-09")).toThrow();
  });
});
