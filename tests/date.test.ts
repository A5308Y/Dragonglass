import { describe, expect, it } from "vitest";
import { displayDate, displayDateTime } from "../src/utils/date";

describe("Dates as they are shown", () => {
  it("writes a stored day the German way", () => {
    expect(displayDate("2026-11-26")).toBe("26.11.2026");
  });

  it("keeps the time of a day with one, whichever way it was joined", () => {
    expect(displayDate("2026-11-26 08:30")).toBe("26.11.2026 08:30");
    expect(displayDate("2026-11-26T08:30")).toBe("26.11.2026 08:30");
    expect(displayDate("2026-11-26T08:30:00")).toBe("26.11.2026 08:30");
  });

  it("leaves anything that isn't a stored day as it is", () => {
    expect(displayDate("")).toBe("");
    expect(displayDate("tomorrow")).toBe("tomorrow");
    expect(displayDate("26.11.2026")).toBe("26.11.2026");
  });

  it("shows a moment in local time", () => {
    expect(displayDateTime(new Date(2026, 10, 26, 8, 5))).toBe("26.11.2026 08:05");
  });
});
