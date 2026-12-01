import { describe, expect, it } from "vitest";
import {
  DENVER,
  addDays,
  byTime,
  dayKeyIn,
  denverMonthKey,
  denverWeekKey,
  formatDayKey,
  formatHour,
  formatLongDayKey,
  hourKey,
  isDayKey,
  isTimeZone,
  zoneAbbreviation,
} from "../../src/core/time";
import { instant, zdt } from "../support/time";

const at = instant;

describe("time (America/Denver)", () => {
  it("handles a summer (MDT) instant", () => {
    const t = at("2026-07-15T18:00:00Z"); // 12:00 MDT
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-15");
    expect(formatHour(t.toZonedDateTimeISO(DENVER))).toBe("12:00");
  });

  it("handles a winter (MST) instant", () => {
    const t = at("2026-01-15T18:00:00Z"); // 11:00 MST
    expect(dayKeyIn(t, DENVER)).toBe("2026-01-15");
    expect(formatHour(t.toZonedDateTimeISO(DENVER))).toBe("11:00");
  });

  it("handles the 2026-11-01 fall-back", () => {
    expect(formatHour(at("2026-11-01T07:30:00Z").toZonedDateTimeISO(DENVER))).toBe("01:00"); // 01:30 MDT
    expect(formatHour(at("2026-11-01T08:30:00Z").toZonedDateTimeISO(DENVER))).toBe("01:00"); // 01:30 MST
    expect(formatHour(at("2026-11-01T09:30:00Z").toZonedDateTimeISO(DENVER))).toBe("02:00"); // 02:30 MST
    expect(dayKeyIn(at("2026-11-01T08:30:00Z"), DENVER)).toBe("2026-11-01");
  });

  it("gives the previous day's key just before local midnight", () => {
    const t = at("2026-07-16T05:59:00Z"); // 23:59 MDT on the 15th
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-15");
    expect(formatHour(t.toZonedDateTimeISO(DENVER))).toBe("23:00");
  });

  it("rolls the day key over at local midnight", () => {
    const t = at("2026-07-16T06:00:00Z"); // 00:00 MDT on the 16th
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-16");
    expect(formatHour(t.toZonedDateTimeISO(DENVER))).toBe("00:00");
  });

  it("formats hours as HH:00", () => {
    expect(formatHour(at("2026-07-15T18:45:00Z").toZonedDateTimeISO(DENVER))).toBe("12:00");
    expect(formatHour(at("2026-07-16T06:10:00Z").toZonedDateTimeISO(DENVER))).toBe("00:00");
    expect(formatHour(at("2026-07-15T15:00:00Z").toZonedDateTimeISO(DENVER))).toBe("09:00");
  });
});

describe("time in other zones", () => {
  const LA = "America/Los_Angeles";
  const ZURICH = "Europe/Zurich";
  const KOLKATA = "Asia/Kolkata";

  it("puts the same instant on different days in different zones", () => {
    const t = at("2026-01-15T07:30:00Z");
    expect(dayKeyIn(t, LA)).toBe("2026-01-14");
    expect(formatHour(t.toZonedDateTimeISO(LA))).toBe("23:00");
    expect(dayKeyIn(t, DENVER)).toBe("2026-01-15");
    expect(formatHour(t.toZonedDateTimeISO(DENVER))).toBe("00:00");
  });

  it("handles the Zurich fall-back on 2026-10-25", () => {
    expect(formatHour(at("2026-10-25T00:30:00Z").toZonedDateTimeISO(ZURICH))).toBe("02:00"); // 02:30 CEST
    expect(formatHour(at("2026-10-25T01:30:00Z").toZonedDateTimeISO(ZURICH))).toBe("02:00"); // 02:30 CET
    expect(formatHour(at("2026-10-25T02:30:00Z").toZonedDateTimeISO(ZURICH))).toBe("03:00");
    expect(dayKeyIn(at("2026-10-25T00:30:00Z"), ZURICH)).toBe("2026-10-25");
    expect(dayKeyIn(at("2026-10-25T01:30:00Z"), ZURICH)).toBe("2026-10-25");
    expect(dayKeyIn(at("2026-10-25T02:30:00Z"), ZURICH)).toBe("2026-10-25");
  });

  it("handles a half-hour offset", () => {
    const t = at("2026-07-15T18:45:00Z"); // 00:15 IST on the 16th
    expect(dayKeyIn(t, KOLKATA)).toBe("2026-07-16");
    expect(formatHour(t.toZonedDateTimeISO(KOLKATA))).toBe("00:00");
  });

  it("formats hours as HH:00 in the given zone", () => {
    expect(formatHour(at("2026-07-15T18:45:00Z").toZonedDateTimeISO(LA))).toBe("11:00");
    expect(formatHour(at("2026-07-15T18:45:00Z").toZonedDateTimeISO(ZURICH))).toBe("20:00");
    expect(formatHour(at("2026-07-15T18:45:00Z").toZonedDateTimeISO(KOLKATA))).toBe("00:00");
  });

  it("names zones with an explicit locale", () => {
    expect(zoneAbbreviation(at("2026-01-15T12:00:00Z").toZonedDateTimeISO(LA), "en-US")).toBe("PST");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z").toZonedDateTimeISO(LA), "en-US")).toBe("PDT");
    expect(zoneAbbreviation(at("2026-01-15T12:00:00Z").toZonedDateTimeISO(ZURICH), "en-US")).toBe("GMT+1");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z").toZonedDateTimeISO(ZURICH), "en-US")).toBe("GMT+2");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z").toZonedDateTimeISO(KOLKATA), "en-US")).toBe("GMT+5:30");
  });

  it("recognizes time zone names", () => {
    expect(isTimeZone("Europe/Zurich")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});

describe("hourKey and byTime", () => {
  it("keys an hour by its exact time, whatever its zone", () => {
    const denver = zdt("2026-07-15T18:00Z", DENVER);
    const la = zdt("2026-07-15T18:00Z", "America/Los_Angeles");
    expect(hourKey(denver)).toBe(1_784_138_400_000);
    expect(hourKey(la)).toBe(hourKey(denver));
  });

  it("indexes items by hourKey, so a separately built equal time finds the item", () => {
    const first = { time: zdt("2026-07-15T18:00Z"), n: 1 };
    const second = { time: zdt("2026-07-15T19:00Z"), n: 2 };
    const later = { time: zdt("2026-07-15T18:00Z"), n: 3 };
    const map = byTime([first, second, later]);
    expect(map.size).toBe(2);
    expect(map.get(hourKey(zdt("2026-07-15T18:00Z")))?.n).toBe(3);
    expect(map.get(hourKey(zdt("2026-07-15T19:00Z")))?.n).toBe(2);
  });

  // The tests compare Temporal values by `toString()` or epoch milliseconds, never with `toEqual`
  // (they have no own enumerable fields, so `toEqual` passes for any two). This shows those
  // comparisons do tell different values apart.
  it("sanity: string and epoch comparisons tell different times apart", () => {
    const a = zdt("2026-07-15T18:00Z");
    const b = a.add({ hours: 1 });
    expect(a.toString()).not.toBe(b.toString());
    expect(a.epochMilliseconds).not.toBe(b.epochMilliseconds);
    expect(a.equals(b)).toBe(false);
    expect(instant("2026-07-15T18:00Z").toString()).not.toBe(instant("2026-07-15T18:00:01Z").toString());
    // The same instant in another zone is a different ZonedDateTime, but the same hour key.
    const elsewhere = a.withTimeZone("America/Los_Angeles");
    expect(elsewhere.toString()).not.toBe(a.toString());
    expect(hourKey(elsewhere)).toBe(hourKey(a));
  });
});

describe("the suite's Temporal equality tester", () => {
  // `test/support/temporal.ts` makes `toEqual` and `toMatchObject` compare Temporal values with
  // `equals`, even nested, where they would otherwise pass for any two.
  const result = (start: string) => ({
    sites: [{ id: "a", best: { window: { start: zdt(start), end: zdt("2026-07-15T21:00Z"), score: 80 } } }],
    fetchedAt: instant("2026-07-15T17:00Z"),
  });

  it("tells apart results that differ only in a nested window start", () => {
    expect(result("2026-07-15T18:00Z")).not.toEqual(result("2026-07-15T19:00Z"));
    expect(result("2026-07-15T18:00Z")).not.toMatchObject({ sites: [{ best: { window: { start: zdt("2026-07-15T19:00Z") } } }] });
  });

  it("still finds separately built equal results equal", () => {
    expect(result("2026-07-15T18:00Z")).toEqual(result("2026-07-15T18:00Z"));
    expect(result("2026-07-15T18:00Z")).toStrictEqual(result("2026-07-15T18:00Z"));
    expect(result("2026-07-15T18:00Z")).toMatchObject({ sites: [{ best: { window: { start: zdt("2026-07-15T18:00Z") } } }] });
  });

  it("needs the same kind, and the same zone for a ZonedDateTime", () => {
    const t = zdt("2026-07-15T18:00Z");
    expect(t).not.toEqual(t.withTimeZone("America/Los_Angeles"));
    expect(t).not.toEqual(t.toInstant());
    expect(t).not.toEqual(t.toString());
    expect(t).not.toEqual({});
    expect(t.toPlainDate()).toEqual(Temporal.PlainDate.from("2026-07-15"));
    expect(t.toPlainDate()).not.toEqual(Temporal.PlainDate.from("2026-07-16"));
    expect(Temporal.Duration.from({ minutes: 60 })).toEqual(Temporal.Duration.from({ minutes: 60 }));
    expect(Temporal.Duration.from({ minutes: 60 })).not.toEqual(Temporal.Duration.from({ minutes: 61 }));
  });
});

describe("day keys", () => {
  it("adds calendar days across DST changes, months and years", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-11-08", 14)).toBe("2026-11-22");
    expect(addDays("2026-11-08", -8)).toBe("2026-10-31");
  });
  it("accepts only real YYYY-MM-DD dates", () => {
    expect(isDayKey("2026-11-08")).toBe(true);
    expect(isDayKey("2028-02-29")).toBe(true);
    expect(isDayKey("2026-02-29")).toBe(false);
    expect(isDayKey("2026-13-01")).toBe(false);
    expect(isDayKey("2026-1-01")).toBe(false);
    expect(isDayKey("tomorrow")).toBe(false);
    expect(() => addDays("nope", 1)).toThrow();
  });
  it("formats a day key without shifting it", () => {
    expect(formatDayKey("2026-11-10")).toBe("Tue, Nov 10");
    expect(formatDayKey("2027-01-01")).toBe("Fri, Jan 1");
  });
  it("writes a day key out in full", () => {
    expect(formatLongDayKey("2026-11-16")).toBe("Monday, November 16, 2026");
    expect(formatLongDayKey("2027-01-01")).toBe("Friday, January 1, 2027");
    expect(() => formatLongDayKey("2026-02-30")).toThrow();
  });
});

describe("denverMonthKey", () => {
  it("is the Denver month, not UTC's, on the evening of the last day", () => {
    expect(denverMonthKey(at("2026-12-01T05:30:00Z"))).toBe("2026-11"); // Nov 30 22:30 MST
    expect(denverMonthKey(at("2026-12-01T07:30:00Z"))).toBe("2026-12"); // Dec 1 00:30 MST
  });
});

describe("denverWeekKey", () => {
  it("gives the Monday of a midweek day", () => {
    expect(denverWeekKey(at("2026-10-28T18:00:00Z"))).toBe("2026-10-26"); // Wed
  });

  it("gives the same day for a Monday just after local midnight", () => {
    expect(denverWeekKey(at("2026-11-16T07:30:00Z"))).toBe("2026-11-16"); // Mon 00:30 MST
  });

  it("gives the previous Monday late on a Sunday, even when UTC is already Monday", () => {
    const t = at("2026-11-16T06:30:00Z"); // Sun 2026-11-15 23:30 MST
    expect(t.toZonedDateTimeISO("UTC").dayOfWeek).toBe(1);
    expect(denverWeekKey(t)).toBe("2026-11-09");
  });

  it("crosses a year boundary", () => {
    expect(denverWeekKey(at("2026-01-01T19:00:00Z"))).toBe("2025-12-29"); // Thu
  });

  it("handles the fall-back week", () => {
    expect(denverWeekKey(at("2026-11-02T06:30:00Z"))).toBe("2026-10-26"); // Sun 11-01 23:30 MST
    expect(denverWeekKey(at("2026-11-02T07:30:00Z"))).toBe("2026-11-02"); // Mon 00:30 MST
  });

  it("handles the spring-forward Sunday", () => {
    expect(denverWeekKey(at("2026-03-08T18:00:00Z"))).toBe("2026-03-02"); // Sun 12:00 MDT
  });
});
