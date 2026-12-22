import { describe, expect, it, vi } from "vitest";
import { CalendarReader } from "../src/calendar/calendar-reader";
import type { GoogleCalendarSettings } from "../src/domain/types";

const settings = (changes: Partial<GoogleCalendarSettings> = {}): GoogleCalendarSettings => ({
  enabled: true, endpointUrl: "https://script.google.com/macros/s/abc/exec", sharedSecret: "secret", sourceId: "source-123456", defaultDurationMinutes: 30, ...changes,
});
const answer = (json: unknown, status = 200) => vi.fn().mockResolvedValue({ status, json });
const dentist = { id: "1", summary: "Dentist", start: "2026-12-08T14:00:00+01:00", end: "2026-12-08T15:00:00+01:00", allDay: false };

describe("Reading Google Calendar", () => {
  it("asks the bridge for today and tomorrow, once while the answer is fresh", async () => {
    const request = answer({ ok: true, calendars: [{ calendarId: "primary", calendar: "Me", events: [dentist, { summary: "broken" }] }] });
    const reader = new CalendarReader(() => settings(), () => ["primary"], request);
    const heard = vi.fn();
    reader.subscribe(heard);
    await Promise.all([reader.refresh(), reader.refresh()]);
    await reader.refresh();
    expect(request).toHaveBeenCalledTimes(1);
    const body = JSON.parse(request.mock.calls[0]![0].body);
    expect(body).toMatchObject({ version: 2, operation: "list", secret: "secret", calendarIds: ["primary"] });
    expect(Date.parse(body.timeMax)).toBeGreaterThan(Date.now());
    expect(reader.getEvents().map((event) => event.summary)).toEqual(["Dentist"]);
    expect(reader.problem()).toBe("");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while the calendar is off or no calendar is named", async () => {
    const request = answer({ ok: true, calendars: [] });
    await new CalendarReader(() => settings({ enabled: false }), () => ["primary"], request).refresh();
    await new CalendarReader(() => settings(), () => [], request).refresh();
    expect(request).not.toHaveBeenCalled();
  });

  it("names a calendar that couldn't be read, beside the events of the others", async () => {
    const reader = new CalendarReader(() => settings(), () => ["primary", "x"], answer({
      ok: true, calendars: [{ calendarId: "primary", events: [dentist] }, { calendarId: "x", error: "Not Found" }],
    }));
    await reader.refresh();
    expect(reader.getEvents()).toHaveLength(1);
    expect(reader.problem()).toBe("x: Not Found");
  });

  it("says when the deployed bridge is from before it could read", async () => {
    const reader = new CalendarReader(() => settings(), () => ["primary"], answer({ ok: false, error: "Invalid Dragonglass source ID." }));
    await reader.refresh();
    expect(reader.problem()).toContain("deploy a new version of its Code.gs");
    expect(reader.getEvents()).toEqual([]);
  });
});
