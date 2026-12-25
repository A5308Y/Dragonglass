import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { DEFAULT_SETTINGS, type SharedSettings } from "../src/domain/settings";
import type { Core } from "../src/elm/core";

const requestUrl = vi.hoisted(() => vi.fn());
vi.mock("obsidian", async (original) => ({ ...(await original<object>()), requestUrl }));
const { CalendarData } = await import("../src/calendar");

const shared = { calendarEndpointUrl: "https://script.google.com/macros/s/x/exec", calendarSecret: "secret", calendarIds: ["primary"] };
const good = { status: 200, json: { ok: true, calendars: [{ calendarId: "primary", events: [] }] } };
const errorPage = { status: 500, get json(): unknown { throw new Error("not JSON"); } };

/** Asks for today's events, as the import does, and gives what reached the Elm core. */
async function ask(settings: Partial<typeof shared> = {}): Promise<unknown> {
  const core = { call: vi.fn(async (_op: string, payload: { response: unknown }) => ({ events: 0, calendars: 1, problems: [], response: payload.response })) };
  const calendar = new CalendarData({} as App, core as unknown as Core, () => DEFAULT_SETTINGS, () => ({ ...shared, ...settings }) as unknown as SharedSettings);
  const asked = calendar.test("2026-12-25").then(() => core.call.mock.calls[0]![1].response, (error: Error) => error.message);
  await vi.runAllTimersAsync();
  return asked;
}

describe("asking the calendar bridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    requestUrl.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks once when the answer is whole", async () => {
    requestUrl.mockResolvedValue(good);
    expect(await ask()).toBe(good.json);
    expect(requestUrl).toHaveBeenCalledTimes(1);
  });

  it("asks once more after an error page, no network, or a calendar that couldn't be read", async () => {
    for (const first of [errorPage, new Error("net::ERR"), { status: 200, json: { ok: true, calendars: [{ calendarId: "primary", error: "Service error" }] } }]) {
      requestUrl.mockReset();
      if (first instanceof Error) requestUrl.mockRejectedValueOnce(first);
      else requestUrl.mockResolvedValueOnce(first);
      requestUrl.mockResolvedValueOnce(good);
      expect(await ask()).toBe(good.json);
      expect(requestUrl).toHaveBeenCalledTimes(2);
    }
  });

  it("gives up after the second time", async () => {
    requestUrl.mockResolvedValue(errorPage);
    expect(await ask()).toBe("The calendar bridge returned an unreadable response (500).");
    expect(requestUrl).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask at all without a secret", async () => {
    expect(await ask({ calendarSecret: "" })).toContain("shared secret");
    expect(requestUrl).not.toHaveBeenCalled();
  });
});
