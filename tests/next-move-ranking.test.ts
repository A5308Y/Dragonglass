import { describe, expect, it } from "vitest";
import { defaultAnswers, newCheckIn, chooseInCheckIn, addCheckIn, emptyCheckInStore, type CheckInExtras } from "../src/domain/check-in";
import type { Candidate } from "../src/domain/next-move";
import { parseRanking, rankingInput, recentForRanking } from "../src/domain/next-move-ranking";

const candidate = (id: string, changes: Partial<Candidate> = {}): Candidate => ({
  id,
  bucket: id.split(":")[0]!,
  label: "Action",
  ref: id.split(":")[1]!,
  title: `Title of ${id}`,
  facts: [],
  act: { kind: "none" },
  score: 0,
  ...changes,
});

const ruled = [candidate("actions:a"), candidate("body:walk", { label: "Body" }), candidate("actions:b"), candidate("list:Games.md#0", { label: "Games" })];
const answers = { ...defaultAnswers(), available: "1h" as const };

describe("Reading the model's ranking", () => {
  it("maps its short ids back, drops unknown and repeated ones, and clamps the slice", () => {
    const reply = "Here you go:\n```json\n" + JSON.stringify({
      picks: [{ id: "c3", reason: "Due soon." }, { id: "c9", reason: "?" }, { id: "c3", reason: "again" }, { id: "c2", reason: " Move a bit. " }],
      slice: { minutes: 90, line: "Work on B, then walk." },
      wildcard: { title: "Call a friend", reason: "You sound lonely." },
    }) + "\n```";
    expect(parseRanking(reply, ruled, 60)).toEqual({
      picks: [{ id: "actions:b", reason: "Due soon." }, { id: "body:walk", reason: "Move a bit." }],
      slice: { minutes: 60, line: "Work on B, then walk." },
      wildcard: { title: "Call a friend", reason: "You sound lonely." },
    });
  });

  it("is no answer when nothing in it is usable", () => {
    expect(parseRanking("I can't help with that.", ruled, 60)).toBeNull();
    expect(parseRanking(JSON.stringify({ picks: [{ id: "c42" }] }), ruled, 60)).toBeNull();
  });

  it("takes one wildcard at most, and none without a title", () => {
    const one = parseRanking(JSON.stringify({ picks: [{ id: "c1" }], wildcard: [{ title: "Stretch" }, { title: "Nap" }] }), ruled, 60);
    expect(one?.wildcard).toEqual({ title: "Stretch", reason: "" });
    expect(parseRanking(JSON.stringify({ picks: [{ id: "c1" }], wildcard: { title: " " } }), ruled, 60)?.wildcard).toBeNull();
    expect(parseRanking(JSON.stringify({ picks: [{ id: "c1" }], slice: null }), ruled, 60)?.slice).toBeNull();
  });
});

describe("What the model reads", () => {
  it("names the time, the check-in, health, recent picks and each candidate by its short id", () => {
    const text = rankingInput({
      now: new Date(2026, 11, 8, 14, 5),
      answers: { ...answers, hungry: true, note: "Headache\nsince noon" },
      health: { readiness: 71, sleepMinutes: 412, lastMeal: "07:30" },
      recent: [{ at: new Date(2026, 11, 8, 9, 0).toISOString(), energy: 4, mood: 3, chosen: "Write the draft", dismissed: ["Take a walk outside"] }],
      minutes: 60,
      until: "",
      candidates: [candidate("actions:a", { minutes: 30, energy: "high", project: "Garden", context: "Desk", mode: "focused", facts: ["due today"] })],
    });
    expect(text).toContain("Now: Tuesday, 14:05");
    expect(text).toContain("- hungry");
    expect(text).toContain("- their note: Headache since noon");
    expect(text).toContain("- readiness 71");
    expect(text).toContain("- slept 6 h 52 min");
    expect(text).toContain("chose “Write the draft”; set aside “Take a walk outside”");
    expect(text).toContain("- c1 [Action] Title of actions:a (30 min; high energy; project: Garden; context: Desk; mode: focused; due today)");
  });

  it("says when the next calendar event ends the time, and the mode they are in", () => {
    const text = rankingInput({ now: new Date(), answers: { ...answers, mode: "restless" }, minutes: 40, until: "14:45", health: null, recent: [], candidates: [] });
    expect(text).toContain("- time available: about 40 minutes, until their next calendar event at 14:45");
    expect(text).toContain("- mode they are in: restless");
  });

  it("names the contexts possible now, only when they said", () => {
    const asked = (contexts: string[]) => rankingInput({ now: new Date(), answers: { ...answers, contexts }, minutes: 60, until: "", health: null, recent: [], candidates: [] });
    expect(asked(["Home", "Laptop"])).toContain("- contexts possible now: Home, Laptop");
    expect(asked([])).not.toContain("contexts possible");
  });

  it("says what kept them away, only when they said", () => {
    const away = rankingInput({ now: new Date(), answers: { ...answers, away: ["options", "leisure"] }, health: null, recent: [], candidates: [], minutes: 60, until: "" });
    expect(away).toContain("- what kept them away from their list: “Too many options”, “I needed time off”");
    expect(rankingInput({ now: new Date(), answers, health: null, recent: [], candidates: [], minutes: 60, until: "" })).not.toContain("kept them away");
  });

  it("leaves health out when it isn't to be sent", () => {
    const text = rankingInput({ now: new Date(), answers, health: null, recent: [], candidates: [], minutes: 60, until: "" });
    expect(text).not.toContain("Health");
  });

  it("sends at most ten check-ins of the last two weeks, without the current one", () => {
    let store = emptyCheckInStore();
    for (let day = 1; day <= 20; day += 1) store = addCheckIn(store, newCheckIn(`d${day}`, defaultAnswers(), {}, new Date(Date.UTC(2026, 11, day, 9))));
    store = chooseInCheckIn(store, "d19", { bucket: "body", ref: "walk", title: "Walk" }, new Date(Date.UTC(2026, 11, 19, 9, 5)));
    const recent = recentForRanking(store.entries, new Date(Date.UTC(2026, 11, 20, 10)), "d20");
    expect(recent).toHaveLength(10);
    expect(recent[0]).toMatchObject({ chosen: "Walk", dismissed: [] });
    expect(recent.every((entry) => entry.at >= "2026-12-06")).toBe(true);
  });

  it("leaves out scales nobody answered, feelings, and check-ins made for their own sake", () => {
    const text = rankingInput({ now: new Date(), answers, unsaid: ["mood", "stress"], health: null, recent: [], candidates: [], minutes: 60, until: "" });
    expect(text).toContain("- energy 3");
    expect(text).not.toMatch(/- (mood|stress)/);
    const entry = (id: string, extras: CheckInExtras) => newCheckIn(id, { ...answers, note: "private" }, {}, new Date(Date.UTC(2026, 11, 20, 9)), extras);
    const recent = recentForRanking([entry("own", { moment: true }), entry("asked", { unsaid: ["mood"], feelings: ["angst"], strengths: { angst: 7 } })], new Date(Date.UTC(2026, 11, 20, 10)), "");
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ energy: 3, mood: null });
    expect(JSON.stringify(recent)).not.toContain("angst");
  });
});
