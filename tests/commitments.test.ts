import { describe, expect, it } from "vitest";
import { availableFor, commitments, freeTime, horizonSchedule, minutesUntil, type CalendarEvent } from "../src/domain/commitments";
import { action } from "./fake-elm";

/** A Tuesday at 10:00, local time. */
const now = new Date(2026, 11, 8, 10, 0);
const at = (hours: number, minutes = 0) => new Date(2026, 11, 8, hours, minutes).toISOString();
const event = (summary: string, start: string, end: string, allDay = false): CalendarEvent => ({ summary, start, end, allDay });
const next = (minutes: number) => ({ title: "Dentist", start: new Date(now.getTime() + minutes * 60_000), end: new Date(now.getTime() + (minutes + 30) * 60_000) });

describe("What the calendar says about now", () => {
  it("finds the commitment under way and the next one, from Calendar Actions and events alike", () => {
    const call = action("A1", { title: "Call [Kim](https://example.com)", status: "scheduled", scheduledStart: at(11), durationMinutes: 30 });
    const found = commitments([call, action("A2")], [event("Dentist", at(12), at(13)), event("Stand-up", at(9, 45), at(10, 15))], now);
    expect(found.current?.title).toBe("Stand-up");
    expect(found.next?.title).toBe("Call Kim");
    expect(minutesUntil(found.next!, now)).toBe(60);
  });

  it("doesn't count all-day events, past ones, or those hours away", () => {
    const events = [event("Holiday", "2026-12-08", "2026-12-09", true), event("Breakfast", at(8), at(9)), event("Dinner", at(19), at(20))];
    expect(commitments([], events, now)).toEqual({ current: null, next: null });
  });

  it("names an event without a title, and drops one without a readable time", () => {
    expect(commitments([], [event("?", "soon", "later"), event(" ", at(11), at(12))], now).next?.title).toBe("Busy");
  });
});

describe("The time there is", () => {
  it("is shortened by the next commitment, never lengthened", () => {
    expect(freeTime("auto", "1h", next(40), now)).toEqual({ minutes: 40, untilNext: true });
    expect(freeTime("auto", "1h", next(150), now)).toEqual({ minutes: 60, untilNext: false });
    expect(freeTime("auto", "1h", null, now)).toEqual({ minutes: 60, untilNext: false });
  });

  it("is what the person picks, whatever the calendar says", () => {
    expect(freeTime("chosen", "2h", next(40), now)).toEqual({ minutes: 120, untilNext: false });
    expect(freeTime("next", "1h", next(150), now)).toEqual({ minutes: 150, untilNext: true });
    // The commitment has started meanwhile: back to the last time named.
    expect(freeTime("next", "1h", null, now)).toEqual({ minutes: 60, untilNext: false });
  });

  it("is recorded as the answer that doesn't promise more", () => {
    expect([5, 40, 60, 150, 240].map(availableFor)).toEqual(["15m", "15m", "1h", "2h", "open"]);
  });
});

describe("Horizon schedule", () => {
  it("only shows actual gaps, including when a meeting falls inside another", () => {
    const meeting = { ...next(-20), end: new Date(at(11)) };
    const slots = horizonSchedule([meeting, next(5), next(75)], now, "");
    expect(slots.map(slot => [slot.free, slot.minutes])).toEqual([[false, 60], [false, 30], [true, 15], [false, 30]]);
    expect(slots[2]?.time).toBe("11:00");
    expect(horizonSchedule([], now, "")).toEqual([]);
  });

  it("keeps appointments but avoids promising free time for an unavailable calendar", () => {
    expect(horizonSchedule([next(10)], now, "Offline")).toEqual([
      { title: "Dentist", time: "10:10 – 10:40", free: false, minutes: 30 },
    ]);
  });
});
