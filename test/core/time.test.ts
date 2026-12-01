import { describe, expect, it } from "vitest";
import {
  DENVER,
  addDays,
  dayKeyIn,
  denverMonthKey,
  denverWeekKey,
  formatDayKey,
  formatHourIn,
  formatLongDayKey,
  hourIn,
  isDayKey,
  isTimeZone,
  zoneAbbreviation,
} from "../../src/core/time";

const at = (iso: string) => Date.parse(iso);

describe("time (America/Denver)", () => {
  it("handles a summer (MDT) instant", () => {
    const t = at("2026-07-15T18:00:00Z"); // 12:00 MDT
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-15");
    expect(hourIn(t, DENVER)).toBe(12);
  });

  it("handles a winter (MST) instant", () => {
    const t = at("2026-01-15T18:00:00Z"); // 11:00 MST
    expect(dayKeyIn(t, DENVER)).toBe("2026-01-15");
    expect(hourIn(t, DENVER)).toBe(11);
  });

  it("handles the 2026-11-01 fall-back", () => {
    expect(hourIn(at("2026-11-01T07:30:00Z"), DENVER)).toBe(1); // 01:30 MDT
    expect(hourIn(at("2026-11-01T08:30:00Z"), DENVER)).toBe(1); // 01:30 MST
    expect(hourIn(at("2026-11-01T09:30:00Z"), DENVER)).toBe(2); // 02:30 MST
    expect(dayKeyIn(at("2026-11-01T08:30:00Z"), DENVER)).toBe("2026-11-01");
  });

  it("gives the previous day's key just before local midnight", () => {
    const t = at("2026-07-16T05:59:00Z"); // 23:59 MDT on the 15th
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-15");
    expect(hourIn(t, DENVER)).toBe(23);
  });

  it("rolls the day key over at local midnight", () => {
    const t = at("2026-07-16T06:00:00Z"); // 00:00 MDT on the 16th
    expect(dayKeyIn(t, DENVER)).toBe("2026-07-16");
    expect(hourIn(t, DENVER)).toBe(0);
  });

  it("formats hours as HH:00", () => {
    expect(formatHourIn(at("2026-07-15T18:45:00Z"), DENVER)).toBe("12:00");
    expect(formatHourIn(at("2026-07-16T06:10:00Z"), DENVER)).toBe("00:00");
    expect(formatHourIn(at("2026-07-15T15:00:00Z"), DENVER)).toBe("09:00");
  });
});

describe("time in other zones", () => {
  const LA = "America/Los_Angeles";
  const ZURICH = "Europe/Zurich";
  const KOLKATA = "Asia/Kolkata";

  it("puts the same instant on different days in different zones", () => {
    const t = at("2026-01-15T07:30:00Z");
    expect(dayKeyIn(t, LA)).toBe("2026-01-14");
    expect(hourIn(t, LA)).toBe(23);
    expect(dayKeyIn(t, DENVER)).toBe("2026-01-15");
    expect(hourIn(t, DENVER)).toBe(0);
  });

  it("handles the Zurich fall-back on 2026-10-25", () => {
    expect(hourIn(at("2026-10-25T00:30:00Z"), ZURICH)).toBe(2); // 02:30 CEST
    expect(hourIn(at("2026-10-25T01:30:00Z"), ZURICH)).toBe(2); // 02:30 CET
    expect(hourIn(at("2026-10-25T02:30:00Z"), ZURICH)).toBe(3);
    expect(dayKeyIn(at("2026-10-25T00:30:00Z"), ZURICH)).toBe("2026-10-25");
    expect(dayKeyIn(at("2026-10-25T01:30:00Z"), ZURICH)).toBe("2026-10-25");
    expect(dayKeyIn(at("2026-10-25T02:30:00Z"), ZURICH)).toBe("2026-10-25");
  });

  it("handles a half-hour offset", () => {
    const t = at("2026-07-15T18:45:00Z"); // 00:15 IST on the 16th
    expect(dayKeyIn(t, KOLKATA)).toBe("2026-07-16");
    expect(hourIn(t, KOLKATA)).toBe(0);
  });

  it("formats hours as HH:00 in the given zone", () => {
    expect(formatHourIn(at("2026-07-15T18:45:00Z"), LA)).toBe("11:00");
    expect(formatHourIn(at("2026-07-15T18:45:00Z"), ZURICH)).toBe("20:00");
    expect(formatHourIn(at("2026-07-15T18:45:00Z"), KOLKATA)).toBe("00:00");
  });

  it("names zones with an explicit locale", () => {
    expect(zoneAbbreviation(at("2026-01-15T12:00:00Z"), LA, "en-US")).toBe("PST");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z"), LA, "en-US")).toBe("PDT");
    expect(zoneAbbreviation(at("2026-01-15T12:00:00Z"), ZURICH, "en-US")).toBe("GMT+1");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z"), ZURICH, "en-US")).toBe("GMT+2");
    expect(zoneAbbreviation(at("2026-07-15T12:00:00Z"), KOLKATA, "en-US")).toBe("GMT+5:30");
  });

  it("recognizes time zone names", () => {
    expect(isTimeZone("Europe/Zurich")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
    expect(isTimeZone("")).toBe(false);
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
    expect(new Date(t).getUTCDay()).toBe(1);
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
