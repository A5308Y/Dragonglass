/**
 * The working time balance: the minutes logged in mite since a start day, against the hours
 * owed on that day's workdays, plus a balance carried over from before. It replaces the
 * personal dashboard's figure, which counted a fixed 30 hours a week from 2 January 2026 in UTC.
 *
 * Here every rule is a setting: the start day and what it carries over, the weekly hours and
 * the workdays they are spread over, a region's German public holidays and days off typed as
 * dates or ranges. Days are local calendar days (`YYYY-MM-DD`). The balance counts up to the
 * end of yesterday, so the morning doesn't open with a whole day's deficit; today is shown
 * apart, as worked against owed.
 */

/** Where public holidays come from: none, only the nationwide ones, or a German state's. */
export const HOLIDAY_REGIONS = [
  "none", "DE", "BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH",
] as const;
export type HolidayRegion = (typeof HOLIDAY_REGIONS)[number];

export const HOLIDAY_REGION_NAMES: Record<HolidayRegion, string> = {
  none: "None",
  DE: "Germany, nationwide only",
  BW: "Baden-Württemberg",
  BY: "Bayern",
  BE: "Berlin",
  BB: "Brandenburg",
  HB: "Bremen",
  HH: "Hamburg",
  HE: "Hessen",
  MV: "Mecklenburg-Vorpommern",
  NI: "Niedersachsen",
  NW: "Nordrhein-Westfalen",
  RP: "Rheinland-Pfalz",
  SL: "Saarland",
  SN: "Sachsen",
  ST: "Sachsen-Anhalt",
  SH: "Schleswig-Holstein",
  TH: "Thüringen",
};

export interface WorkBalanceSettings {
  enabled: boolean;
  /** The first day counted, `YYYY-MM-DD`. */
  start: string;
  /** The balance before the start day, in minutes; negative when behind. */
  carriedMinutes: number;
  weeklyHours: number;
  /** ISO weekdays the weekly hours are spread over: 1 is Monday, 7 Sunday. */
  workdays: number[];
  holidays: HolidayRegion;
  /** One day or range per line, as typed: `2026-12-24`, `24.12.2026`, `2026-08-03 .. 2026-08-14`, with an optional note after it. */
  daysOff: string;
}

export interface WorkBalance {
  /** Carried over, plus worked minus owed from the start day through `through`. */
  balanceMinutes: number;
  /** The last day counted (yesterday), or `null` while the start day hasn't passed. */
  through: string | null;
  start: string;
  today: {
    workedMinutes: number;
    targetMinutes: number;
    /** Why nothing is owed today: a holiday's name, "Day off" or "Not a workday"; `null` on a workday. */
    off: string | null;
  };
}

export const DEFAULT_WEEKLY_HOURS = 40;

export function defaultWorkBalanceSettings(today: string): WorkBalanceSettings {
  return {
    enabled: false,
    start: `${today.slice(0, 4)}-01-01`,
    carriedMinutes: 0,
    weeklyHours: DEFAULT_WEEKLY_HOURS,
    workdays: [1, 2, 3, 4, 5],
    holidays: "none",
    daysOff: "",
  };
}

/** Reads the balance part of saved settings without trusting it. */
export function parseWorkBalanceSettings(raw: unknown, today: string): WorkBalanceSettings {
  const defaults = defaultWorkBalanceSettings(today);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaults;
  const value = raw as Record<string, unknown>;
  const workdays = Array.isArray(value.workdays)
    ? [...new Set(value.workdays.filter((day): day is number => Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 7))].sort()
    : defaults.workdays;
  return {
    enabled: value.enabled === true,
    start: typeof value.start === "string" && isIsoDate(value.start) ? value.start : defaults.start,
    carriedMinutes: Number.isInteger(value.carriedMinutes) ? value.carriedMinutes as number : 0,
    weeklyHours: typeof value.weeklyHours === "number" && value.weeklyHours >= 0 && value.weeklyHours <= 100 ? value.weeklyHours : defaults.weeklyHours,
    workdays,
    holidays: (HOLIDAY_REGIONS as readonly unknown[]).includes(value.holidays) ? value.holidays as HolidayRegion : "none",
    daysOff: typeof value.daysOff === "string" ? value.daysOff : "",
  };
}

/** The minutes owed on a full workday: the weekly hours spread evenly over the workdays. */
export function dailyTargetMinutes(settings: Pick<WorkBalanceSettings, "weeklyHours" | "workdays">): number {
  return settings.workdays.length ? Math.round((settings.weeklyHours * 60) / settings.workdays.length) : 0;
}

export interface DaysOff {
  ranges: { from: string; to: string }[];
  /** Lines that aren't a date or range, numbered from 1. */
  invalidLines: number[];
}

/** Reads the typed days off. Blank lines and lines starting with `#` are skipped. */
export function parseDaysOff(text: string): DaysOff {
  const ranges: { from: string; to: string }[] = [];
  const invalidLines: number[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const date = String.raw`(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})`;
    const match = new RegExp(String.raw`^${date}(?:\s*(?:\.\.|–|—|\s-\s|\sbis\s)\s*${date})?(?:\s.*)?$`).exec(line);
    const from = match ? typedDate(match[1]!) : null;
    const to = match?.[2] ? typedDate(match[2]) : from;
    if (!from || !to || to < from) invalidLines.push(index + 1);
    else ranges.push({ from, to });
  });
  return { ranges, invalidLines };
}

/** Why nothing is owed on a day, or `null` when it is a workday. */
export function dayOffReason(settings: WorkBalanceSettings, day: string): string | null {
  return dayOffReasons(settings)(day);
}

/** `dayOffReason` for many days: the days off are read once and each year's holidays worked out once. */
function dayOffReasons(settings: WorkBalanceSettings): (day: string) => string | null {
  const daysOff = parseDaysOff(settings.daysOff);
  const holidaysByYear = new Map<number, Map<string, string>>();
  return (day) => {
    if (!settings.workdays.includes(isoWeekday(day))) return "Not a workday";
    const year = Number(day.slice(0, 4));
    let holidays = holidaysByYear.get(year);
    if (!holidays) {
      holidays = publicHolidays(year, settings.holidays);
      holidaysByYear.set(year, holidays);
    }
    const holiday = holidays.get(day);
    if (holiday) return holiday;
    return daysOff.ranges.some((range) => range.from <= day && day <= range.to) ? "Day off" : null;
  };
}

/** The minutes owed from `from` through `to`, both included; nothing when `to` is before `from`. */
export function targetMinutes(settings: WorkBalanceSettings, from: string, to: string): number {
  const daily = dailyTargetMinutes(settings);
  const reason = dayOffReasons(settings);
  let total = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    if (reason(day) === null) total += daily;
  }
  return total;
}

/** The day before the start of counting is the last one mite is asked about for the balance. */
export function balanceRange(settings: Pick<WorkBalanceSettings, "start">, today: string): { from: string; to: string } | null {
  const yesterday = addDays(today, -1);
  return settings.start <= yesterday ? { from: settings.start, to: yesterday } : null;
}

/**
 * The balance through yesterday from what mite holds: `workedBefore` from the start day through
 * yesterday, `workedToday` for today alone.
 */
export function workBalance(settings: WorkBalanceSettings, today: string, workedBefore: number, workedToday: number): WorkBalance {
  const range = balanceRange(settings, today);
  const counted = settings.start <= today;
  const off = counted ? dayOffReason(settings, today) : "Before the start day";
  return {
    balanceMinutes: settings.carriedMinutes + (range ? workedBefore - targetMinutes(settings, range.from, range.to) : 0),
    through: range?.to ?? null,
    start: settings.start,
    today: {
      workedMinutes: counted ? workedToday : 0,
      targetMinutes: off === null ? dailyTargetMinutes(settings) : 0,
      off,
    },
  };
}

/** Reads a typed balance in hours: `12`, `-3.5`, `+12:30`, `−4,25`. `null` if it isn't one. */
export function parseHours(text: string): number | null {
  const match = /^([+\-−])?\s*(\d{1,4})(?::([0-5]\d)|[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const sign = match[1] === "-" || match[1] === "−" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = match[3] !== undefined ? Number(match[3]) : match[4] !== undefined ? Math.round(Number(`0.${match[4]}`) * 60) : 0;
  return sign * (hours * 60 + minutes);
}

/** Minutes as typed hours, `12:30` or `-3:05`, the way `parseHours` reads them back. */
export function formatHours(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  const whole = Math.abs(minutes);
  return `${sign}${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * Germany's public holidays in a year: the nationwide ones, plus the region's own. Holidays kept
 * only in some towns of a state (Mariä Himmelfahrt in Bavaria's Catholic communities, Fronleichnam
 * in parts of Saxony and Thuringia, Augsburg's Friedensfest) aren't included; they go in days off.
 */
export function publicHolidays(year: number, region: HolidayRegion): Map<string, string> {
  const holidays = new Map<string, string>();
  if (region === "none") return holidays;
  const easter = easterSunday(year);
  const fixed = (monthDay: string) => `${year}-${monthDay}`;
  const add = (day: string, name: string, regions?: readonly HolidayRegion[]) => {
    if (!regions || regions.includes(region)) holidays.set(day, name);
  };
  add(fixed("01-01"), "Neujahr");
  add(fixed("01-06"), "Heilige Drei Könige", ["BW", "BY", "ST"]);
  if (year >= 2019) add(fixed("03-08"), "Internationaler Frauentag", year >= 2023 ? ["BE", "MV"] : ["BE"]);
  add(addDays(easter, -2), "Karfreitag");
  add(easter, "Ostersonntag", ["BB"]);
  add(addDays(easter, 1), "Ostermontag");
  add(fixed("05-01"), "Tag der Arbeit");
  add(addDays(easter, 39), "Christi Himmelfahrt");
  add(addDays(easter, 49), "Pfingstsonntag", ["BB"]);
  add(addDays(easter, 50), "Pfingstmontag");
  add(addDays(easter, 60), "Fronleichnam", ["BW", "BY", "HE", "NW", "RP", "SL"]);
  add(fixed("08-15"), "Mariä Himmelfahrt", ["SL"]);
  if (year >= 2019) add(fixed("09-20"), "Weltkindertag", ["TH"]);
  add(fixed("10-03"), "Tag der Deutschen Einheit");
  add(fixed("10-31"), "Reformationstag", year >= 2018 ? ["BB", "MV", "SN", "ST", "TH", "HB", "HH", "NI", "SH"] : ["BB", "MV", "SN", "ST", "TH"]);
  add(fixed("11-01"), "Allerheiligen", ["BW", "BY", "NW", "RP", "SL"]);
  add(repentanceDay(year), "Buß- und Bettag", ["SN"]);
  add(fixed("12-25"), "1. Weihnachtstag");
  add(fixed("12-26"), "2. Weihnachtstag");
  return holidays;
}

/** Easter Sunday in the Gregorian calendar (the anonymous Gregorian algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Buß- und Bettag: the Wednesday before 23 November. */
function repentanceDay(year: number): string {
  let day = `${year}-11-22`;
  while (isoWeekday(day) !== 3) day = addDays(day, -1);
  return day;
}

/** Calendar arithmetic on `YYYY-MM-DD`, free of time zones and daylight saving. */
export function addDays(day: string, amount: number): string {
  const date = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) + amount));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** 1 for Monday through 7 for Sunday. */
export function isoWeekday(day: string): number {
  const weekday = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** `2026-12-24` or `24.12.2026` as an ISO day, or `null`. */
function typedDate(text: string): string | null {
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  const iso = german ? `${german[3]}-${pad(Number(german[2]))}-${pad(Number(german[1]))}` : text;
  return isIsoDate(iso) ? iso : null;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
