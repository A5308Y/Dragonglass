import { describe, expect, it } from "vitest";
import { addCheckIn, defaultAnswers, emptyCheckInStore, newCheckIn, removeCheckIn } from "../src/domain/check-in";
import { checkInDue } from "../src/domain/check-in-reminder";
import { parseNextMoveSettings } from "../src/domain/next-move";

const TIMES = ["10:00", "15:00", "23:30"];
const on = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes);
const checkedIn = (at: Date, extras = {}) => addCheckIn(emptyCheckInStore(), newCheckIn("a", defaultAnswers(), {}, at, extras));
const none = emptyCheckInStore();

describe("The check-in reminder", () => {
  it("asks once a time has come, and for two hours after it", () => {
    expect(checkInDue(TIMES, "", none, on(26, 9, 59))).toBe(false);
    expect(checkInDue(TIMES, "", none, on(26, 10))).toBe(true);
    expect(checkInDue(TIMES, "", none, on(26, 11, 59))).toBe(true);
    expect(checkInDue(TIMES, "", none, on(26, 12))).toBe(false);
    // The last one of the evening reaches past midnight.
    expect(checkInDue(TIMES, "", none, on(27, 0, 15))).toBe(true);
  });

  it("asks once for each time", () => {
    const asked = on(26, 10, 1).toISOString();
    expect(checkInDue(TIMES, asked, none, on(26, 10, 30))).toBe(false);
    expect(checkInDue(TIMES, asked, none, on(26, 15))).toBe(true);
  });

  it("doesn't ask when there was a check-in around that time", () => {
    expect(checkInDue(TIMES, "", checkedIn(on(26, 9, 15)), on(26, 10))).toBe(false);
    expect(checkInDue(TIMES, "", checkedIn(on(26, 10, 20)), on(26, 10, 30))).toBe(false);
    expect(checkInDue(TIMES, "", checkedIn(on(26, 8)), on(26, 10))).toBe(true);
  });

  it("goes on asking after a quick look or a deleted check-in, which say nothing", () => {
    expect(checkInDue(TIMES, "", checkedIn(on(26, 9, 50), { quick: true }), on(26, 10))).toBe(true);
    expect(checkInDue(TIMES, "", removeCheckIn(checkedIn(on(26, 9, 50)), "a", on(26, 9, 51)), on(26, 10))).toBe(true);
  });

  it("never asks without times", () => {
    expect(checkInDue([], "", none, on(26, 10))).toBe(false);
  });
});

describe("The reminder's times in the settings", () => {
  it("start with three a day, and can be emptied", () => {
    expect(parseNextMoveSettings(undefined).checkInReminders).toEqual(["10:00", "15:00", "20:00"]);
    expect(parseNextMoveSettings({ checkInReminders: [] }).checkInReminders).toEqual([]);
    expect(parseNextMoveSettings({ checkInReminders: ["21:30", "9:00", "25:00", "9:00"] }).checkInReminders).toEqual(["09:00", "21:30"]);
  });
});
