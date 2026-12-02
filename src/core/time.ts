/** An IANA time zone name, e.g. "America/Los_Angeles". */
export type TimeZone = string;

export const DENVER: TimeZone = "America/Denver";

/** The date it is in `zone` at `now`. */
export function todayIn(now: Temporal.Instant, zone: TimeZone): Temporal.PlainDate {
  return now.toZonedDateTimeISO(zone).toPlainDate();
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
 * True when `a` and `b` are the same zone as Temporal sees it, so an alias ("Asia/Calcutta" for
 * "Asia/Kolkata") or another case matches. Names are never compared as text.
 */
export function sameZone(a: TimeZone, b: TimeZone): boolean {
  const t = Temporal.Instant.fromEpochMilliseconds(0);
  return t.toZonedDateTimeISO(a).equals(t.toZonedDateTimeISO(b));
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

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The date written as "YYYY-MM-DD", or undefined when `text` isn't exactly that or isn't a real
 * date. Stricter than `Temporal.PlainDate.from`, which also takes times, offsets and other forms.
 */
export function parseDate(text: string): Temporal.PlainDate | undefined {
  if (!DATE.test(text)) return undefined;
  try {
    return Temporal.PlainDate.from(text);
  } catch {
    return undefined;
  }
}

/**
 * True when `a` and `b` are the same date, or both undefined (the default day). Two equal dates are
 * different objects, so this, never `===`.
 */
export function sameDay(a: Temporal.PlainDate | undefined, b: Temporal.PlainDate | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.equals(b);
}

const DATE_LABEL: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };

/** "Tue, Nov 10". */
export function formatDate(date: Temporal.PlainDate): string {
  return date.toLocaleString("en-US", DATE_LABEL);
}

const LONG_DATE_LABEL: Intl.DateTimeFormatOptions = {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
};

/** "Monday, November 16, 2026". */
export function formatLongDate(date: Temporal.PlainDate): string {
  return date.toLocaleString("en-US", LONG_DATE_LABEL);
}
