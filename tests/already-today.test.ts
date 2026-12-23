import { describe, expect, it } from "vitest";
import { alreadyToday, type AlreadyTodayInput } from "../src/domain/already-today";
import { addCheckIn, chooseInCheckIn, defaultAnswers, emptyCheckInStore, newCheckIn } from "../src/domain/check-in";

/** Local times on 21.12.2026 and the day before. */
const today = (hour: number) => new Date(2026, 11, 21, hour).toISOString();
const yesterday = (hour: number) => new Date(2026, 11, 20, hour).toISOString();

function input(changes: Partial<AlreadyTodayInput> = {}): AlreadyTodayInput {
  return { today: "2026-12-21", actions: [], sittings: [], checklistRuns: [], lastWeeklyReview: "", inboxCount: 3, checkIns: [], ...changes };
}

describe("Already today", () => {
  it("has nothing to say on an empty day, not even that the Inbox is clear", () => {
    expect(alreadyToday(input())).toEqual([]);
    expect(alreadyToday(input({ inboxCount: 0 }))).toEqual([]);
  });

  it("counts Actions done and let go of today, newest first, naming a few", () => {
    const lines = alreadyToday(input({
      actions: [
        { title: "Old", status: "done", completed: yesterday(10) },
        { title: "A", status: "done", completed: today(8) },
        { title: "B", status: "done", completed: today(9) },
        { title: "C", status: "done", completed: today(10) },
        { title: "D", status: "done", completed: today(11) },
        { title: "Open", status: "next" },
        { title: "Dropped", status: "cancelled", completed: today(12) },
      ],
    }));
    expect(lines).toEqual([
      { kind: "done", text: "✓ 4 Actions done", detail: "D · C · B and 1 more" },
      { kind: "let-go", text: "Let go of 1 commitment", detail: "Dropped" },
    ]);
  });

  it("adds up today's Sittings and names their subjects once", () => {
    const lines = alreadyToday(input({
      sittings: [
        { endedAt: today(9), focusedSeconds: 50 * 60, projectTitle: "Garden" },
        { endedAt: today(11), focusedSeconds: 25 * 60, projectTitle: "Garden" },
        { endedAt: yesterday(11), focusedSeconds: 60 * 60, projectTitle: "Boat" },
      ],
    }));
    expect(lines).toEqual([{ kind: "sittings", text: "1 h 15 min focused in 2 Sittings", detail: "Garden" }]);
  });

  it("names finished checklist runs, the Weekly Review, time for oneself, and then a clear Inbox", () => {
    let store = emptyCheckInStore();
    store = addCheckIn(store, newCheckIn("a", defaultAnswers(), {}, new Date(today(8))));
    store = chooseInCheckIn(store, "a", { bucket: "body", ref: "walk", title: "Take a walk outside" }, new Date(today(8)));
    store = addCheckIn(store, newCheckIn("b", defaultAnswers(), {}, new Date(today(9))));
    store = chooseInCheckIn(store, "b", { bucket: "actions", ref: "x", title: "Write the draft" }, new Date(today(9)));
    const lines = alreadyToday(input({
      checklistRuns: [{ title: "Morning", finishedAt: today(7) }, { title: "Evening", finishedAt: null }],
      lastWeeklyReview: "2026-12-21",
      checkIns: store.entries,
      inboxCount: 0,
    }));
    expect(lines.map((line) => [line.kind, line.text, line.detail])).toEqual([
      ["checklists", "Ran 1 checklist", "Morning"],
      ["review", "Reviewed every Project that was due", ""],
      ["cared", "Made time for yourself", "Take a walk outside"],
      ["inbox", "Inbox is clear", ""],
    ]);
  });
});
