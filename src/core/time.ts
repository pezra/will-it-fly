/** An IANA time zone name, e.g. "America/Los_Angeles". */
export type TimeZone = string;

export const DENVER: TimeZone = "America/Denver";

type PartType = "year" | "month" | "day" | "hour";

const partsFormats = new Map<TimeZone, Intl.DateTimeFormat>();

function partsFormat(zone: TimeZone): Intl.DateTimeFormat {
  let format = partsFormats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    });
    partsFormats.set(zone, format);
  }
  return format;
}

/** The calendar parts of ms in `zone`, from a single `formatToParts` call. */
function parts(ms: number, zone: TimeZone): Record<PartType, string> {
  const found = new Map<string, string>(
    partsFormat(zone)
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
  const get = (type: PartType): string => {
    const value = found.get(type);
    if (value === undefined) throw new Error(`Intl returned no ${type} part`);
    return value;
  };
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") };
}

/** Calendar day in `zone`, as "YYYY-MM-DD". */
export function dayKeyIn(ms: number, zone: TimeZone): DayKey {
  const { year, month, day } = parts(ms, zone);
  return `${year}-${month}-${day}`;
}

/** Hour of day (0-23) in `zone`. */
export function hourIn(ms: number, zone: TimeZone): number {
  return Number(parts(ms, zone).hour);
}

/** "HH:00" for the hour containing ms in `zone`. */
export function formatHourIn(ms: number, zone: TimeZone): string {
  return `${String(hourIn(ms, zone)).padStart(2, "0")}:00`;
}

/** The short name of `zone` at ms ("PST", "GMT+1"), in `locale` (the runtime's default when omitted). */
export function zoneAbbreviation(ms: number, zone: TimeZone, locale?: string): string {
  const name = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" })
    .formatToParts(ms)
    .find((p) => p.type === "timeZoneName");
  if (name === undefined) throw new Error(`Intl returned no time zone name for ${zone}`);
  return name.value;
}

/** True when `Intl` accepts value as a time zone. */
export function isTimeZone(value: string): boolean {
  if (value === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** One hour in milliseconds. */
export const HOUR_MS = 3_600_000;

/** Indexes items by their `time`. A later item with the same time wins. */
export function byTime<T extends { time: number }>(items: readonly T[]): Map<number, T> {
  return new Map(items.map((item) => [item.time, item] as const));
}

/** A "YYYY-MM-DD" calendar day in some time zone, as from `dayKeyIn`. */
export type DayKey = string;

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The UTC noon of a day key's date, or undefined when it isn't a real "YYYY-MM-DD" date. */
function utcNoon(key: string): number | undefined {
  const match = DAY_KEY.exec(key);
  if (match === null) return undefined;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(y, m - 1, d, 12);
  const date = new Date(ms);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return undefined;
  }
  return ms;
}

/** `utcNoon`, throwing when `key` isn't a day key. */
function dayKeyNoon(key: DayKey): number {
  const noon = utcNoon(key);
  if (noon === undefined) throw new Error(`not a day key: ${key}`);
  return noon;
}

/** True for a real calendar date written as "YYYY-MM-DD". */
export function isDayKey(key: string): boolean {
  return utcNoon(key) !== undefined;
}

/** The day key `days` calendar days after `key` (calendar arithmetic, so DST never shifts it). */
export function addDays(key: DayKey, days: number): DayKey {
  return new Date(dayKeyNoon(key) + days * 24 * HOUR_MS).toISOString().slice(0, 10);
}

/** The Monday of the Denver week (ISO, Monday start) containing ms, as a day key. */
export function denverWeekKey(ms: number): DayKey {
  const key = dayKeyIn(ms, DENVER);
  const sinceMonday = (new Date(dayKeyNoon(key)).getUTCDay() + 6) % 7;
  return addDays(key, -sinceMonday);
}

/** The Denver calendar month containing ms, as "YYYY-MM". */
export function denverMonthKey(ms: number): string {
  return dayKeyIn(ms, DENVER).slice(0, 7);
}

const dayLabelFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
  day: "numeric",
});

/** "Tue, Nov 10" for a day key. */
export function formatDayKey(key: DayKey): string {
  return dayLabelFormat.format(dayKeyNoon(key));
}

const longDayLabelFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/** "Monday, November 16, 2026" for a day key. */
export function formatLongDayKey(key: DayKey): string {
  return longDayLabelFormat.format(dayKeyNoon(key));
}
