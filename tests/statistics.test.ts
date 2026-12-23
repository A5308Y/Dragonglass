import { beforeAll, describe, expect, it } from "vitest";
import { statistics, type StatisticsInput } from "../src/domain/statistics";
import type { GtdSnapshot } from "../src/domain/types";
import { action, drawFrame, loadElm, project, start } from "./fake-elm";

// A Wednesday; its week starts on 21.12.
const TODAY = "2026-12-23";
type Actions = GtdSnapshot["actions"];

const of = (input: Partial<StatisticsInput>) => statistics({ actions: [], projects: [], sessions: [], checkIns: [], today: TODAY, ...input });
const session = (projectId: string, endedAt: string, hours: number) => ({ projectId, endedAt, focusedSeconds: hours * 3600 });
const checkIn = (at: string, energy: number, mood: number, more: { quick?: true; deleted?: boolean } = {}) =>
  ({ at, energy, mood, deleted: false, ...more }) as StatisticsInput["checkIns"][number];
const done = (count: number, context: string | undefined, completed = "2026-12-01") =>
  Array.from({ length: count }, (_, index) => action(`${context}-${index}`, { status: "done", completed, ...(context === undefined ? { context: undefined } : { context }) } as Partial<Actions[number]>));

describe("Statistics", () => {
  it("shows twelve weeks from Monday, ending with this one", () => {
    const { weeks, days } = of({});
    expect(weeks).toHaveLength(12);
    expect(weeks[0]!.start).toBe("2026-10-05");
    expect(weeks.at(-1)!.start).toBe("2026-12-21");
    expect(days.at(-1)!.date).toBe(TODAY);
  });

  it("counts Actions in the week they were added and the week they were done", () => {
    const { weeks, totals } = of({
      actions: [
        action("a", { created: "2026-12-15", status: "done", completed: "2026-12-22" }),
        action("b", { created: "2026-12-21", status: "next" }),
        // Cancelled Actions carry a completed date too, but nothing got done.
        action("c", { created: "2026-12-21", status: "cancelled", completed: "2026-12-22" }),
        action("old", { created: "2024-01-01", status: "done", completed: "2024-02-01" }),
      ],
    });
    expect(weeks.at(-2)).toMatchObject({ added: 1, finished: 0 });
    expect(weeks.at(-1)).toMatchObject({ added: 2, finished: 1 });
    expect(totals).toMatchObject({ done: 1, activeDays: 1 });
  });

  it("adds up a year's focus and completed Projects", () => {
    const { totals } = of({
      projects: [
        project("p", { status: "completed", completed: "2026-03-01" }),
        project("q", { status: "cancelled", completed: "2026-03-01" }),
        project("r", { status: "completed", completed: "2024-03-01" }),
      ],
      sessions: [session("p", "2026-12-22T10:00:00Z", 2), session("p", "2026-02-02T10:00:00Z", 1), session("p", "2024-02-02T10:00:00Z", 9)],
    });
    expect(totals).toMatchObject({ focusSeconds: 3 * 3600, projects: 1, activeDays: 2 });
  });

  it("gives a Sitting its top-level Project's area, and folds areas past the fourth and Sittings without one", () => {
    const areas = ["Work", "Home", "Family", "Learning", "Garden"];
    const projects = [...areas.map((area) => project(area, { area })), project("sub", { parentProjectId: "Work" })];
    const { areas: shown, weeks } = of({
      projects,
      sessions: [
        session("sub", "2026-12-22T10:00:00Z", 6),
        ...areas.slice(1).map((area, index) => session(area, "2026-12-22T10:00:00Z", 5 - index)),
        session("", "2026-12-22T10:00:00Z", 0.5),
      ],
    });
    expect(shown.map((area) => area.name)).toEqual(["Work", "Home", "Family", "Learning", "Other"]);
    expect(shown.at(-1)!.rest).toBe(true);
    expect(weeks.at(-1)!.focus.map((seconds) => seconds / 3600)).toEqual([6, 5, 4, 3, 2.5]);
  });

  it("ranks areas by the year and leaves out those without time in the weeks shown", () => {
    const { areas } = of({
      projects: [project("a", { area: "Now" }), project("b", { area: "Before" }), project("c", { area: "Both" })],
      sessions: [
        session("a", "2026-12-22T10:00:00Z", 3), session("b", "2026-02-02T10:00:00Z", 20),
        session("c", "2026-02-02T10:00:00Z", 5), session("c", "2026-12-22T10:00:00Z", 1), session("", "2026-12-22T10:00:00Z", 1),
      ],
    });
    expect(areas).toEqual([{ name: "Both", rest: false }, { name: "Now", rest: false }, { name: "No area", rest: true }]);
  });

  it("averages filled-in check-ins only, and says nothing about a week without any", () => {
    const { weeks } = of({
      checkIns: [
        checkIn("2026-12-21T09:00:00Z", 2, 4),
        checkIn("2026-12-22T09:00:00Z", 3, 5),
        checkIn("2026-12-22T12:00:00Z", 5, 1, { quick: true }),
        checkIn("2026-12-22T13:00:00Z", 5, 1, { deleted: true }),
      ],
    });
    expect(weeks.at(-1)).toMatchObject({ energy: 2.5, mood: 4.5 });
    expect(weeks.at(-2)).toMatchObject({ energy: null, mood: null });
  });

  it("adds up contexts past the fifth, and names a sixth on its own", () => {
    const five = [...done(9, "A"), ...done(8, "B"), ...done(7, "C"), ...done(6, "D"), ...done(5, "E")];
    const names = (actions: Actions) => of({ actions }).contexts.map((context) => `${context.name} ${context.done}`);
    expect(names([...five, ...done(1, "F")])).toEqual(["A 9", "B 8", "C 7", "D 6", "E 5", "F 1"]);
    expect(names([...five, ...done(2, "F"), ...done(1, "G"), ...done(4, undefined)]))
      .toEqual(["A 9", "B 8", "C 7", "D 6", "E 5", "Other 3", "No context 4"]);
  });
});

describe("The Statistics view", () => {
  let elm: Awaited<ReturnType<typeof loadElm>>;
  beforeAll(async () => { elm = await loadElm(); });

  const numbers = () => of({
    actions: [action("a", { created: "2026-12-15", status: "done", completed: "2026-12-22" })],
    projects: [project("p", { area: "Work" })],
    sessions: [session("p", "2026-12-15T10:00:00Z", 1.5)],
    checkIns: [checkIn("2026-12-15T09:00:00Z", 3, 4)],
  });
  const readouts = (page: ReturnType<typeof start>["page"]) => page.withClass("dg-stat-readout").map((node) => node.content);

  it("says what this week held, and the picked week in every graph", () => {
    const { page } = start(elm.Statistics!, numbers());
    expect(readouts(page)).toEqual([
      "Today: nothing done yet", "This week: 0 added, 1 finished", "This week: no Sittings", "This week: no check-in",
    ]);
    page.click("Week of 14.12.2026: Work 1.5 h");
    drawFrame();
    expect(readouts(page).slice(1)).toEqual([
      "Week of 14.12.2026: 1 added, 0 finished", "Week of 14.12.2026: Work 1.5 h", "Week of 14.12.2026: energy 3.0, mood 4.0",
    ]);
  });

  it("says what a picked day held", () => {
    const { page } = start(elm.Statistics!, numbers());
    page.click("22.12.2026: 1 Action done");
    drawFrame();
    expect(readouts(page)[0]).toBe("22.12.2026: 1 Action done");
  });

  it("follows changes, and ignores being told it was closed", () => {
    const { page, ports } = start(elm.Statistics!, of({}));
    expect(page.content).toContain("No Sittings in the last 12 weeks.");
    ports.statisticsFromHost!.send({ type: "statistics", statistics: numbers() });
    ports.statisticsFromHost!.send({ type: "closed" });
    drawFrame();
    expect(page.content).toContain("focused in Sittings");
    expect(page.content).toContain("Work");
    expect(page.withClass("dg-error")).toEqual([]);
  });
});
