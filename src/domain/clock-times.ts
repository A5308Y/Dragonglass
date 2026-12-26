/** Local `HH:MM` times as saved or typed (comma-separated) in the settings: the valid ones, once each, sorted. */
export function parseClockTimes(value: unknown): string[] {
  const times = (Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [])
    .map((time) => (typeof time === "string" ? /^\s*(\d{1,2}):(\d{2})\s*$/.exec(time) : null))
    .filter((match): match is RegExpExecArray => match !== null && Number(match[1]) < 24 && Number(match[2]) < 60)
    .map((match) => `${match[1]!.padStart(2, "0")}:${match[2]}`);
  return [...new Set(times)].sort();
}

/** Each of these times on the day `dayOffset` days from `now`. */
export function clockTimesOn(times: readonly string[], now: Date, dayOffset: number): Date[] {
  return times.map((time) => {
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hours, minutes);
  });
}
