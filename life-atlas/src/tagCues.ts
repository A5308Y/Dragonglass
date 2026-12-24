import type { CalendarData } from "./calendar";
import type { CheckInLog } from "./checkIns";
import type { Core, DayCues } from "./elm/core";
import type { OuraData } from "./ouraData";
import { localDay } from "./vault";
import { zoneEras } from "./zone";

/** How far back to look for days like this one; the first calendar import reaches about as far. */
const DAYS_BACK = 90;

/** What the calendar, workouts and check-ins of a day and the 90 before it say (elm/src/Atlas/TagCues.elm). */
export async function readTagCues(
  core: Core,
  data: OuraData,
  calendar: CalendarData,
  checkIns: CheckInLog,
  day: string,
): Promise<DayCues[]> {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const from = new Date(y, m - 1, d - DAYS_BACK);
  const to = new Date(y, m - 1, d + 1);
  const months = Array.from({ length: DAYS_BACK + 1 }, (_, i) => localDay(new Date(y, m - 1, d - i)).slice(0, 7));
  return core.call("tagCues", {
    range: { start: localDay(from), end: day },
    months: await data.texts(months),
    calendar: calendar.enabled() ? await calendar.texts(from.getTime(), to.getTime()) : null,
    // The check-ins of a day reach 4:00 the morning after.
    checkIns: await checkIns.input(from.getTime(), to.getTime() + 86_400_000),
    zone: zoneEras(from.getTime(), to.getTime()),
    now: Date.now(),
  });
}
