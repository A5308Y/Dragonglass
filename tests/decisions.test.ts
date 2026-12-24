import { describe, expect, it } from "vitest";
import {
  anotherWeekChanges, askedToday, decisionMinutes, decisions, doTodayChanges, forToday, parsePutOff, putOffUntilTomorrow,
} from "../src/domain/decisions";
import type { Action, GtdSnapshot, InboxItem, Project } from "../src/domain/types";
import { action, inboxItem, project } from "./fake-elm";

const TODAY = "2026-12-23";
const vault = (actions: Action[], projects: Project[] = [], inboxItems: InboxItem[] = []): GtdSnapshot => ({
  revision: 1, inboxItems, actions, projects, issues: [],
  inboxItemsById: new Map(inboxItems.map((item) => [item.id, item])),
  actionsById: new Map(actions.map((item) => [item.id, item])),
  projectsById: new Map(projects.map((item) => [item.id, item])),
});

describe("what needs a decision", () => {
  it("asks about photos in the order they were taken in, without their file names", () => {
    const names = ["10", "2", ""].map((count) => `Inbox/Photo 2026-12-24 06.51${count && ` ${count}`}.jpg`);
    const photos = decisions(vault([], [], names.map(inboxItem)), "2026-12-24");
    expect(photos.map((decision) => decision.id)).toEqual([...names].reverse());
    expect(photos[0]).toMatchObject({ title: "Photo", words: "" });
    expect(photos[0]!.options.map(({ choice }) => choice)).toEqual(["next-step", "did-it", "delete", "open"]);
  });

  it("asks for passed days, follow-ups, stuck Projects and the Inbox, in that order", () => {
    const all = decisions(vault(
      [
        action("wait", { status: "waiting", waitingSince: "2026-12-08", followUp: "2026-12-18" }),
        action("due", { due: "2026-12-21" }),
        action("missed", { status: "scheduled", scheduledStart: "2026-12-20" }),
      ],
      [project("P1"), project("P2")],
      [inboxItem("Inbox/Note.md")],
    ), TODAY);
    expect(all.map((decision) => decision.key)).toEqual(["passed:missed", "passed:due", "follow-up:wait", "stuck:P2", "inbox:Inbox/Note.md"]);
    expect(all.map((decision) => decision.source)).toEqual([
      "Was on the calendar for 20.12.2026", "Was due 21.12.2026", "Waiting since 08.12.2026", "Active Project with nothing to do next",
      "Inbox, captured 20.12.2026",
    ]);
  });

  it("leaves alone what has its place: today's, later ones, finished ones, and old Next Actions", () => {
    expect(decisions(vault([
      action("a", { due: TODAY }), action("b", { status: "waiting", followUp: "2026-12-24" }),
      action("c", { status: "done", due: "2026-12-01" }), action("old", { created: "2026-01-01" }),
    ], [project("P1"), project("P2", { status: "someday" })]), TODAY)).toEqual([]);
  });

  it("asks again tomorrow what is put off today, and forgets it then", () => {
    const all = decisions(vault([action("a", { due: "2026-12-21" }), action("b", { due: "2026-12-22" })]), TODAY);
    const putOff = putOffUntilTomorrow({ "passed:gone": "2026-12-22" }, "passed:a", TODAY);
    expect(putOff).toEqual({ "passed:a": "2026-12-24" });
    expect(askedToday(all, putOff, TODAY)).toMatchObject({ open: [{ id: "b" }], putOff: 1 });
    expect(askedToday(all, putOff, "2026-12-24").putOff).toBe(0);
  });

  it("reads only days from what a device stored", () => {
    expect(parsePutOff({ a: "2026-12-24", b: 3, c: "soon" })).toEqual({ a: "2026-12-24" });
    expect(parsePutOff("x")).toEqual({});
  });

  it("never promises less than a minute", () => {
    expect([decisionMinutes(1), decisionMinutes(6)]).toEqual([1, 4]);
  });
});

describe("what an answer writes", () => {
  it("moves a passed day to today, in focus, and leaves a later one", () => {
    expect(doTodayChanges(action("a", { due: "2026-12-21" }), TODAY)).toEqual({ due: TODAY, focus: true });
    expect(doTodayChanges(action("a", { status: "scheduled", scheduledStart: "2026-12-20", due: "2026-12-30" }), TODAY))
      .toEqual({ scheduledStart: TODAY, focus: true });
  });

  it("moves a passed day by a week from today, at the time it had", () => {
    expect(anotherWeekChanges(action("a", { due: "2026-12-21" }), TODAY)).toEqual({ due: "2026-12-30" });
    const start = new Date(2026, 11, 20, 14, 30).toISOString();
    expect(anotherWeekChanges(action("a", { status: "scheduled", scheduledStart: start, durationMinutes: 30 }), TODAY))
      .toEqual({ scheduledStart: new Date(2026, 11, 30, 14, 30).toISOString() });
  });

  it("follows up a wait in a week", () => {
    expect(anotherWeekChanges(action("a", { status: "waiting", followUp: "2026-12-18", due: "2026-12-20" }), TODAY))
      .toEqual({ due: "2026-12-30", followUp: "2026-12-30" });
  });

  it("settles every decision it answers", () => {
    for (const fields of [
      { due: "2026-12-01" }, { status: "scheduled", scheduledStart: "2026-12-01" },
      { status: "scheduled", scheduledStart: "2026-12-01", due: "2026-12-02" }, { status: "waiting", followUp: "2026-12-01" },
      { status: "waiting", due: "2026-12-01" }, { status: "waiting", due: "2026-12-01", followUp: "2026-12-02" },
    ] as Partial<Action>[]) {
      const late = action("a", fields);
      const after = { ...late, ...anotherWeekChanges(late, TODAY) } as Action;
      expect(decisions(vault([after]), TODAY)).toEqual([]);
    }
  });
});

it("lists for today what is in focus, due or all day today, but not what has a time", () => {
  expect(forToday([
    action("focus", { focus: true }), action("due", { due: TODAY }), action("day", { status: "scheduled", scheduledStart: TODAY }),
    action("timed", { status: "scheduled", scheduledStart: new Date(2026, 11, 23, 9).toISOString(), durationMinutes: 30, focus: true }),
    action("done", { status: "done", due: TODAY }), action("later", { due: "2026-12-24" }),
  ], TODAY).map((entry) => entry.id)).toEqual(["focus", "day", "due"]);
});
