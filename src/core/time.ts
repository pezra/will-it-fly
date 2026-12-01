/** An IANA time zone name, e.g. "America/Los_Angeles". */
export type TimeZone = string;

export const DENVER: TimeZone = "America/Denver";

/** Calendar day of `instant` in `zone`, as "YYYY-MM-DD". */
export function dayKeyIn(instant: Temporal.Instant, zone: TimeZone): DayKey {
  return instant.toZonedDateTimeISO(zone).toPlainDate().toString();
}

/** "HH:00" for the hour containing `time`, in its own zone. */
export function formatHour(time: Temporal.ZonedDateTime): string {
  return `${String(time.hour).padStart(2, "0")}:00`;
}

/**
 * The short name of `time`'s zone at that time ("PST", "GMT+1"), in `locale` (the runtime's default
 * when omitted).
 */
export function zoneAbbreviation(time: Temporal.ZonedDateTime, locale?: string): string {
  // `Intl.DateTimeFormat` can't format a ZonedDateTime, so it gets the epoch milliseconds.
  const name = new Intl.DateTimeFormat(locale, { timeZone: time.timeZoneId, timeZoneName: "short" })
    .formatToParts(time.epochMilliseconds)
    .find((p) => p.type === "timeZoneName");
  if (name === undefined) throw new Error(`Intl returned no time zone name for ${time.timeZoneId}`);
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

/**
 * One hour of exact time, to step a `ZonedDateTime` by, so a DST change still steps one real hour.
 * A `Duration` rather than `{ hours: 1 }`, which the polyfill parses on every call.
 */
export const ONE_HOUR = Temporal.Duration.from({ hours: 1 });

/**
 * The key that indexes an hour by its time in a map or set: its epoch milliseconds. Temporal values
 * compare by identity there, so they are never keys themselves. Never stored as a value.
 */
export function hourKey(time: Temporal.ZonedDateTime): number {
  return time.epochMilliseconds;
}

/** Indexes items by the `hourKey` of their `time`. A later item with the same time wins. */
export function byTime<T extends { time: Temporal.ZonedDateTime }>(items: readonly T[]): Map<number, T> {
  return new Map(items.map((item) => [hourKey(item.time), item] as const));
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

/** One calendar day in milliseconds, for stepping a UTC noon. */
const DAY_MS = 86_400_000;

/** The day key `days` calendar days after `key` (calendar arithmetic, so DST never shifts it). */
export function addDays(key: DayKey, days: number): DayKey {
  return new Date(dayKeyNoon(key) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday of the Denver week (ISO, Monday start) containing `instant`, as a day key. */
export function denverWeekKey(instant: Temporal.Instant): DayKey {
  const key = dayKeyIn(instant, DENVER);
  const sinceMonday = (new Date(dayKeyNoon(key)).getUTCDay() + 6) % 7;
  return addDays(key, -sinceMonday);
}

/** The Denver calendar month containing `instant`, as "YYYY-MM". */
export function denverMonthKey(instant: Temporal.Instant): string {
  return dayKeyIn(instant, DENVER).slice(0, 7);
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
