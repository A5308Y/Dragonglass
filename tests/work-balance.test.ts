import { describe, expect, it } from "vitest";
import {
  addDays,
  dailyTargetMinutes,
  dayOffReason,
  defaultWorkBalanceSettings,
  easterSunday,
  formatHours,
  isoWeekday,
  parseDaysOff,
  parseHours,
  parseWorkBalanceSettings,
  publicHolidays,
  targetMinutes,
  workBalance,
  type WorkBalanceSettings,
} from "../src/domain/work-balance";

const settings = (changes: Partial<WorkBalanceSettings> = {}): WorkBalanceSettings => ({
  ...defaultWorkBalanceSettings("2026-12-01"),
  enabled: true,
  weeklyHours: 30,
  ...changes,
});

describe("Working time owed", () => {
  it("spreads the weekly hours over the workdays", () => {
    expect(dailyTargetMinutes(settings())).toBe(360);
    expect(dailyTargetMinutes(settings({ weeklyHours: 32, workdays: [1, 2, 3, 4] }))).toBe(480);
    expect(dailyTargetMinutes(settings({ workdays: [] }))).toBe(0);
  });

  it("owes nothing on weekends, holidays and days off", () => {
    const rules = settings({ holidays: "NW", daysOff: "24.12.2026 Heiligabend\n2026-08-03 .. 2026-08-14 Urlaub" });
    expect(dayOffReason(rules, "2026-12-05")).toBe("Not a workday");
    expect(dayOffReason(rules, "2026-12-25")).toBe("1. Weihnachtstag");
    expect(dayOffReason(rules, "2026-06-04")).toBe("Fronleichnam");
    expect(dayOffReason(rules, "2026-12-24")).toBe("Day off");
    expect(dayOffReason(rules, "2026-08-10")).toBe("Day off");
    expect(dayOffReason(rules, "2026-12-01")).toBeNull();
  });

  it("matches the personal dashboard's 30 hours a week from 2 January 2026", () => {
    // The dashboard owed 6 h on Friday 2 January, 30 h a week after that and 6 h per weekday this week.
    const rules = settings({ start: "2026-01-01", daysOff: "2026-01-01" });
    const dashboard = (6 + 30 * (49 - 2) + 6 * 2) * 60;
    expect(targetMinutes(rules, "2026-01-01", "2026-12-01")).toBe(dashboard);
  });

  it("counts through yesterday, with today apart", () => {
    const rules = settings({ start: "2026-11-30", carriedMinutes: 90 });
    // Monday 30 November owed 6 h; 7 h were logged.
    const balance = workBalance(rules, "2026-12-01", 7 * 60, 2 * 60);
    expect(balance).toEqual({
      balanceMinutes: 90 + 60,
      through: "2026-11-30",
      start: "2026-11-30",
      today: { workedMinutes: 120, targetMinutes: 360, off: null },
    });
  });

  it("goes on into the next year without being reset", () => {
    const rules = settings({ start: "2026-12-28", holidays: "DE" });
    // 28 to 31 December 2026 and Monday 4 January 2027 are workdays; 1 January is Neujahr.
    expect(workBalance(rules, "2027-01-05", 0, 0).balanceMinutes).toBe(-5 * 360);
  });

  it("only carries the balance over while the start day is still ahead", () => {
    const balance = workBalance(settings({ start: "2027-01-01", carriedMinutes: -30 }), "2026-12-01", 999, 999);
    expect(balance.balanceMinutes).toBe(-30);
    expect(balance.through).toBeNull();
    expect(balance.today).toEqual({ workedMinutes: 0, targetMinutes: 0, off: "Before the start day" });
  });

  it("counts the start day itself as today", () => {
    const balance = workBalance(settings({ start: "2026-12-01" }), "2026-12-01", 0, 60);
    expect(balance.through).toBeNull();
    expect(balance.today.targetMinutes).toBe(360);
  });
});

describe("German public holidays", () => {
  it("finds Easter", () => {
    expect(easterSunday(2025)).toBe("2025-04-20");
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
  });

  it("has nine nationwide holidays and the states' own", () => {
    expect([...publicHolidays(2026, "DE").keys()]).toEqual([
      "2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03", "2026-12-25", "2026-12-26",
    ]);
    expect(publicHolidays(2026, "BY").get("2026-01-06")).toBe("Heilige Drei Könige");
    expect(publicHolidays(2026, "BY").has("2026-08-15")).toBe(false);
    expect(publicHolidays(2026, "SL").get("2026-08-15")).toBe("Mariä Himmelfahrt");
    expect(publicHolidays(2026, "SN").get("2026-11-18")).toBe("Buß- und Bettag");
    expect(publicHolidays(2025, "SN").get("2025-11-19")).toBe("Buß- und Bettag");
    expect(publicHolidays(2026, "BE").get("2026-03-08")).toBe("Internationaler Frauentag");
    expect(publicHolidays(2026, "TH").get("2026-09-20")).toBe("Weltkindertag");
    expect(publicHolidays(2026, "HH").get("2026-10-31")).toBe("Reformationstag");
    expect(publicHolidays(2026, "NW").get("2026-11-01")).toBe("Allerheiligen");
    expect(publicHolidays(2026, "none").size).toBe(0);
  });
});

describe("Typed settings", () => {
  it("reads days and ranges either way, with notes, and names the lines it can't read", () => {
    expect(parseDaysOff("# Urlaub\n2026-08-03..2026-08-14\n24.12.2026 - 31.12.2026 Weihnachten\n\n1.5.2027\nnext week\n2026-02-30\n2026-03-05 .. 2026-03-01")).toEqual({
      ranges: [
        { from: "2026-08-03", to: "2026-08-14" },
        { from: "2026-12-24", to: "2026-12-31" },
        { from: "2027-05-01", to: "2027-05-01" },
      ],
      invalidLines: [6, 7, 8],
    });
  });

  it("reads hours as typed and writes them back the same way", () => {
    expect(parseHours("12:30")).toBe(750);
    expect(parseHours("-3.5")).toBe(-210);
    expect(parseHours("−4,25")).toBe(-255);
    expect(parseHours("+2")).toBe(120);
    expect(parseHours("two")).toBeNull();
    expect(formatHours(-185)).toBe("-3:05");
    expect(parseHours(formatHours(-185))).toBe(-185);
  });

  it("doesn't trust saved settings", () => {
    expect(parseWorkBalanceSettings({ workdays: [5, 1, 9, 1], holidays: "XX", weeklyHours: -1, start: "2026-02-31" }, "2026-12-01")).toEqual({
      ...defaultWorkBalanceSettings("2026-12-01"),
      workdays: [1, 5],
    });
  });

  it("does calendar arithmetic without time zones", () => {
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(isoWeekday("2026-12-06")).toBe(7);
  });
});
