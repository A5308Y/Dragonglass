import { describe, expect, it } from "vitest";
import { addLocalDays } from "../src/utils/date";
import {
  celebration,
  memoryOf,
  progress,
  PROGRESS_WEEKS,
  streakOf,
  weekdayIndex,
  type CelebratedAction,
  type CelebrationInput,
} from "../src/domain/progress";

// A Thursday.
const today = "2026-11-26";
/** A local wall-clock time on a day, as a stored timestamp. */
const at = (day: string, hour = 10) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, hour).toISOString();
};
const activeOn = (days: string[]) => (day: string) => days.includes(day);
const back = (n: number) => addLocalDays(today, -n);

describe("progress", () => {
  it("counts Done Actions and Sittings by local day", () => {
    const result = progress(
      [
        { status: "done", completed: at(today, 9) },
        { status: "done", completed: at(today, 23) },
        { status: "done", completed: back(1) },
        { status: "next", completed: at(today) },
        { status: "done" },
      ],
      [{ endedAt: at(today, 8) }, { endedAt: at(back(1)) }, { endedAt: "nonsense" }],
      today,
    );
    expect(result.today).toEqual({ date: today, done: 2, sittings: 1 });
    expect(result.days.at(-2)).toEqual({ date: back(1), done: 1, sittings: 1 });
  });

  it("lists today's finished Actions, latest first", () => {
    const action = (id: string, completed: string, status = "done", context?: string) => ({ id, title: `Action ${id}`, status, completed, ...(context ? { context } : {}), file: { path: `${id}.md` } });
    const { doneToday } = progress(
      [action("a", at(today, 9)), action("b", at(today, 15), "done", "phone "), action("c", back(1)), action("d", at(today, 11), "next")],
      [],
      today,
    );
    expect(doneToday).toEqual([
      { id: "b", title: "Action b", path: "b.md", context: "phone" },
      { id: "a", title: "Action a", path: "a.md", context: null },
    ]);
  });

  it("shows whole weeks from Monday up to today", () => {
    const { days } = progress([], [], today);
    expect(weekdayIndex(days[0]!.date)).toBe(0);
    expect(days.at(-1)!.date).toBe(today);
    expect(days.length).toBe(7 * (PROGRESS_WEEKS - 1) + weekdayIndex(today) + 1);
  });
});

describe("streakOf", () => {
  it("doesn't let today's empty start break a streak", () => {
    expect(streakOf(activeOn([back(1), back(2), back(3)]), today).days).toBe(3);
  });

  it("forgives two rest days a week and ends at the third", () => {
    // This week (Mon 23.–Thu 26.): Monday rests. Last week (16.–22.): Saturday and Sunday rest.
    // The week before: Friday to Sunday rest, the third ends it.
    const active = [today, back(1), back(2), back(6), back(7), back(8), back(9), back(10)];
    expect(streakOf(activeOn(active), today)).toEqual({ days: 8, restDaysLeft: 1 });
  });

  it("ends at the third rest day of one week", () => {
    expect(streakOf(activeOn([today, back(4)]), today).days).toBe(1);
  });

  it("says how many rest days this week has left", () => {
    expect(streakOf(activeOn([today, back(1), back(2), back(3)]), today).restDaysLeft).toBe(2);
    expect(streakOf(activeOn([]), today).restDaysLeft).toBe(0);
  });
});

describe("celebration", () => {
  const roof: CelebratedAction = { id: "A1", title: "Call roofer", status: "done", projectId: "P1", completed: at(today) };
  const input = (changes: Partial<CelebrationInput> = {}): CelebrationInput => ({
    action: { ...roof, status: "next" },
    actions: [roof],
    projectTitle: (id) => (id === "P1" ? "Roof" : undefined),
    today,
    images: [],
    random: () => 0.99,
    ...changes,
  });

  it("counts what was done today", () => {
    const other = { id: "A2", title: "Buy nails", status: "done", completed: at(today, 8) };
    expect(celebration(input({ actions: [roof, other] })).headline).toBe("Done · 2 today");
  });

  it("makes the last open Action of a Project a big one", () => {
    expect(celebration(input())).toMatchObject({ big: true, note: "That was the last open Action of “Roof”." });
    const open = { id: "A2", title: "Pay roofer", status: "waiting", projectId: "P1" };
    expect(celebration(input({ actions: [roof, open] })).big).toBe(false);
  });

  it("makes finishing on time a big one", () => {
    const loose: CelebratedAction = { id: "A3", title: "Post letter", status: "done", completed: at(today) };
    expect(celebration(input({ action: { ...loose, status: "next", due: addLocalDays(today, 2) }, actions: [loose] })).note)
      .toBe("Done before its due date.");
    expect(celebration(input({ action: { ...loose, status: "next", due: back(1) }, actions: [loose] })).big).toBe(false);
    expect(celebration(input({ action: { ...loose, status: "scheduled", scheduledStart: at(today, 14) }, actions: [loose] })).note)
      .toBe("Done on the day it was planned for.");
  });

  it("now and then shows an image or something finished a while ago", () => {
    const old = { id: "A9", title: "Fix gutter", status: "done", completed: at(back(30)) };
    const rolls = (...values: number[]) => () => values.shift() ?? 0;
    expect(celebration(input({ images: ["app://one.png"], random: rolls(0.1, 0) })).image).toBe("app://one.png");
    expect(celebration(input({ actions: [roof, old], random: rolls(0.3, 0) })).memory)
      .toBe("About a month ago you finished “Fix gutter”.");
    const plain = celebration(input({ actions: [roof, old], images: ["app://one.png"], random: rolls(0.9) }));
    expect(plain.image).toBeUndefined();
    expect(plain.memory).toBeUndefined();
  });
});

describe("memoryOf", () => {
  it("falls back to anything a week old or more, with its date", () => {
    const actions = [{ id: "A1", title: "Fix gutter", status: "done", completed: "2026-11-10" }];
    expect(memoryOf(actions, today, () => 0)).toBe("On 10.11.2026 you finished “Fix gutter”.");
    expect(memoryOf([{ ...actions[0]!, completed: back(2) }], today, () => 0)).toBeUndefined();
  });
});
