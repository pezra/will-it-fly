import { describe, expect, it } from "vitest";
import { SCORING_DEFAULTS } from "../../../src/core/scoring/defaults";
import type { HourCall, HourCondition, HourResult, Reason } from "../../../src/core/scoring/hourEvaluator";
import {
  daylightDayFor,
  daylightHours,
  findBestWindow,
  targetDay,
  windowLabel,
} from "../../../src/core/scoring/windowFinder";
import type { Confidence } from "../../../src/core/scoring/windowFinder";
import { DENVER, byTime, formatHour } from "../../../src/core/time";
import { date, instant, zdt } from "../../support/time";

// 2026-06-15, MDT (UTC-6). Denver hour h is (h + 6):00Z.
const at = (h: number): Temporal.ZonedDateTime => zdt("2026-06-15T06:00Z").add({ hours: h });
const DAY = { sunrise: at(6).add({ minutes: 40 }), sunset: at(20).add({ minutes: 10 }) };

function hr(
  h: number,
  call: HourCall,
  score = 80,
  wind = { speedMph: 10, dirDeg: 270 },
  conditions: HourCondition[] = [],
): HourResult {
  return {
    time: at(h),
    call,
    score,
    reasons: [],
    launchWind: call === "noData" ? undefined : wind,
    unpenalizedScore: score,
    conditions,
  };
}

/** RRFS result at hour h that agrees with `hr(h, ...)` defaults, or disagrees by direction. */
function rrfsHr(h: number, agrees: boolean, call: HourCall = "good"): HourResult {
  return hr(h, call, 80, { speedMph: 10, dirDeg: agrees ? 270 : 90 });
}

const NOW_EARLY = at(0).toInstant();

describe("windowLabel", () => {
  it("labels the window's hours in its own zone", () => {
    // 2026-01-15 18:00Z to 21:00Z is 10:00 to 13:00 in Los Angeles and 11:00 to 14:00 in Denver.
    const windowIn = (zone: string) => ({ start: zdt("2026-01-15T18:00Z", zone), end: zdt("2026-01-15T21:00Z", zone) });
    expect(windowLabel(windowIn("America/Los_Angeles"))).toBe("10:00–13:00");
    expect(windowLabel(windowIn(DENVER))).toBe("11:00–14:00");
  });
});

describe("targetDay", () => {
  it("is today before sunset and at sunset, tomorrow after", () => {
    const sunset = DAY.sunset.toInstant();
    expect(targetDay(sunset.subtract({ milliseconds: 1 }), DAY.sunset, date("2026-06-15")).toString()).toBe("2026-06-15");
    expect(targetDay(sunset, DAY.sunset, date("2026-06-15")).toString()).toBe("2026-06-15");
    expect(targetDay(sunset.add({ milliseconds: 1 }), DAY.sunset, date("2026-06-15")).toString()).toBe("2026-06-16");
  });
});

describe("daylightDayFor", () => {
  const tomorrow = { sunrise: DAY.sunrise.add({ hours: 24 }), sunset: DAY.sunset.add({ hours: 24 }) };
  const days = [DAY, tomorrow];

  it("picks the entry by its Denver date", () => {
    expect(daylightDayFor(days, date("2026-06-15"))).toBe(DAY);
    expect(daylightDayFor(days, date("2026-06-16"))).toBe(tomorrow);
  });

  it("is undefined when the day isn't in the response", () => {
    expect(daylightDayFor([DAY], date("2026-06-16"))).toBeUndefined();
    expect(daylightDayFor([tomorrow], date("2026-06-15"))).toBeUndefined();
    expect(daylightDayFor([], date("2026-06-15"))).toBeUndefined();
    expect(daylightDayFor(days, date("2026-06-17"))).toBeUndefined();
  });

  it("matches the sunrise's date in the sunrise's own zone", () => {
    // 07:30Z is 23:30 on Jan 14 in Los Angeles but 00:30 on Jan 15 in Denver.
    const dayIn = (zone: string) => ({ sunrise: zdt("2026-01-15T07:30Z", zone), sunset: zdt("2026-01-15T17:00Z", zone) });
    const la = dayIn("America/Los_Angeles");
    const denver = dayIn(DENVER);
    expect(daylightDayFor([la], date("2026-01-14"))).toBe(la);
    expect(daylightDayFor([la], date("2026-01-15"))).toBeUndefined();
    expect(daylightDayFor([denver], date("2026-01-15"))).toBe(denver);
  });
});

describe("daylightHours", () => {
  const all = Array.from({ length: 24 }, (_, h) => hr(h, "good"));
  const hoursOf = (rs: HourResult[]): number[] => rs.map((r) => r.time.since(at(0)).hours);

  it("before sunrise, all of today's daylight counts: start >= sunrise and < sunset", () => {
    // Sunrise 06:40, so the 06:00 hour starts before sunrise and is out. Sunset 20:10 keeps 20:00.
    expect(hoursOf(daylightHours(all, DAY, NOW_EARLY))).toEqual([
      7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
  });

  it("an hour starting exactly at sunrise counts; one starting exactly at sunset doesn't", () => {
    const exact = { sunrise: at(7), sunset: at(9) };
    expect(hoursOf(daylightHours(all, exact, NOW_EARLY))).toEqual([7, 8]);
  });

  it("at 11:30 the hour containing now counts and hour 10 doesn't", () => {
    const got = hoursOf(daylightHours(all, DAY, at(11).add({ minutes: 30 }).toInstant()));
    expect(got[0]).toBe(11);
    expect(got).not.toContain(10);
  });

  it("at exactly 11:00 hour 11 is the first", () => {
    expect(hoursOf(daylightHours(all, DAY, at(11).toInstant()))[0]).toBe(11);
  });

  it("now between sunrise and the first whole hour doesn't revive the pre-sunrise hour", () => {
    expect(hoursOf(daylightHours(all, DAY, at(6).add({ minutes: 50 }).toInstant()))[0]).toBe(7);
  });

  it("after sunset the target is tomorrow, using tomorrow's daylight hours", () => {
    const tomorrow = { sunrise: DAY.sunrise.add({ hours: 24 }), sunset: DAY.sunset.add({ hours: 24 }) };
    const now = DAY.sunset.add({ minutes: 30 }).toInstant();
    const which = targetDay(now, DAY.sunset, date("2026-06-15"));
    expect(which.toString()).toBe("2026-06-16");
    const day = daylightDayFor([DAY, tomorrow], which);
    expect(day).toBe(tomorrow);
    const twoDays = Array.from({ length: 48 }, (_, h) => hr(h, "good"));
    const got = daylightHours(twoDays, tomorrow, now).map((r) => r.time.since(at(0)).hours);
    expect(got[0]).toBe(31);
    expect(got[got.length - 1]).toBe(44);
  });

  it("returns the results in time order", () => {
    const shuffled = [hr(9, "good"), hr(8, "good"), hr(10, "good")];
    expect(hoursOf(daylightHours(shuffled, DAY, NOW_EARLY))).toEqual([8, 9, 10]);
  });
});

describe("findBestWindow", () => {
  const find = (
    ecmwf: HourResult[],
    rrfs: HourResult[] = [],
    now = NOW_EARLY,
  ) => findBestWindow(daylightHours(ecmwf, DAY, now), byTime(rrfs));

  it("is undefined with no hours", () => {
    expect(find([])).toBeUndefined();
  });

  it("an all-flyable run is a window", () => {
    const w = find([hr(10, "flyable"), hr(11, "flyable"), hr(12, "flyable")]);
    expect(w?.start.toString()).toBe(at(10).toString());
    expect(w?.end.toString()).toBe(at(13).toString());
  });

  it("a higher-scoring good run beats a lower-scoring flyable run", () => {
    const w = find([
      hr(9, "flyable", 45),
      hr(10, "flyable", 45),
      hr(11, "flyable", 45),
      hr(12, "noGo"),
      hr(13, "good", 80),
      hr(14, "good", 80),
      hr(15, "good", 80),
    ]);
    expect(w?.start.toString()).toBe(at(13).toString());
  });

  it("an all-noGo day has no window", () => {
    expect(find([hr(10, "noGo"), hr(11, "noGo")])).toBeUndefined();
  });

  it("a run with one good hour among flyable hours is a window, flyable edges kept", () => {
    const w = find([hr(9, "flyable"), hr(10, "good"), hr(11, "flyable")]);
    expect(w?.start.toString()).toBe(at(9).toString());
    expect(w?.end.toString()).toBe(at(12).toString());
    expect(w?.hours.length).toBe(3);
  });

  it("start is the first hour's start, end is the last hour's start plus an hour", () => {
    const w = find([hr(11, "good"), hr(12, "good"), hr(13, "good")]);
    expect(w?.start.toString()).toBe(at(11).toString());
    expect(w?.end.toString()).toBe(at(14).toString());
  });

  it("a 1-hour run gets weight 0.6", () => {
    const w = find([hr(11, "good", 80)]);
    expect(w?.score).toBeCloseTo(80 * 0.6 * SCORING_DEFAULTS.primaryOnlyConfidenceWeight, 9);
  });

  it("a 2-hour run gets weight 0.8 and a 3-hour run 1.0", () => {
    const two = find([hr(11, "good", 80), hr(12, "good", 80)]);
    expect(two?.score).toBeCloseTo(80 * 0.8 * 0.85, 9);
    const three = find([hr(11, "good", 80), hr(12, "good", 80), hr(13, "good", 80)]);
    expect(three?.score).toBeCloseTo(80 * 1.0 * 0.85, 9);
  });

  it("the score is the mean hour score", () => {
    const w = find([hr(11, "good", 60), hr(12, "good", 80), hr(13, "good", 70)]);
    expect(w?.score).toBeCloseTo(70 * 0.85, 9);
  });

  it("with two runs, the higher-scoring run wins", () => {
    const w = find([
      hr(8, "good", 60),
      hr(9, "good", 60),
      hr(10, "good", 60),
      hr(11, "noGo"),
      hr(12, "good", 90),
      hr(13, "good", 90),
      hr(14, "good", 90),
    ]);
    expect(w?.start.toString()).toBe(at(12).toString());
  });

  it("a short high-scoring run can lose to a longer run", () => {
    const w = find([
      hr(8, "good", 80),
      hr(9, "noGo"),
      hr(10, "good", 70),
      hr(11, "good", 70),
      hr(12, "good", 70),
    ]);
    expect(w?.start.toString()).toBe(at(10).toString());
  });

  it("when two runs tie, the earlier one wins", () => {
    const w = find([
      hr(8, "good", 70),
      hr(9, "good", 70),
      hr(10, "good", 70),
      hr(11, "noGo"),
      hr(12, "good", 70),
      hr(13, "good", 70),
      hr(14, "good", 70),
    ]);
    expect(w?.start.toString()).toBe(at(8).toString());
  });

  it("a noGo hour splits a run", () => {
    const w = find([hr(10, "good"), hr(11, "noGo"), hr(12, "good")]);
    expect(w?.hours.length).toBe(1);
  });

  it("a no-data hour splits a run", () => {
    const w = find([hr(10, "good"), hr(11, "good"), hr(12, "noData"), hr(13, "good")]);
    expect(w?.start.toString()).toBe(at(10).toString());
    expect(w?.end.toString()).toBe(at(12).toString());
  });

  it("a missing hour (gap in the array) splits a run", () => {
    const w = find([hr(10, "good", 80), hr(11, "good", 80), hr(13, "good", 80), hr(14, "good", 50)]);
    expect(w?.start.toString()).toBe(at(10).toString());
    expect(w?.end.toString()).toBe(at(12).toString());
  });

  it("only daylight hours are considered", () => {
    expect(find([hr(2, "good"), hr(3, "good"), hr(23, "good")])).toBeUndefined();
  });

  it("only hours from now onward are considered today", () => {
    const w = find([hr(9, "good"), hr(10, "good"), hr(11, "good"), hr(12, "good")], [], at(11).add({ minutes: 30 }).toInstant());
    expect(w?.start.toString()).toBe(at(11).toString());
  });

  describe("confidence", () => {
    const run = (n: number): HourResult[] => Array.from({ length: n }, (_, i) => hr(10 + i, "good", 80));
    const confidenceOf = (agreeing: boolean[], noRrfs: number[] = []): Confidence | undefined => {
      const ecmwf = run(agreeing.length);
      const rrfs = agreeing.flatMap((a, i) => (noRrfs.includes(i) ? [] : [rrfsHr(10 + i, a)]));
      return find(ecmwf, rrfs)?.confidence;
    };

    it("is primaryOnly with no RRFS at all, weight 0.85", () => {
      const w = find(run(4), []);
      expect(w?.confidence).toBe("primaryOnly");
      expect(w?.score).toBeCloseTo(80 * 0.85, 9);
    });

    it("75% agreement is high, 2 of 3 is medium", () => {
      expect(confidenceOf([true, true, true, false])).toBe("high");
      expect(confidenceOf([true, true, false])).toBe("medium");
    });

    it("40% agreement is medium, 2 of 6 is low", () => {
      expect(confidenceOf([true, true, false, false, false])).toBe("medium");
      expect(confidenceOf([true, true, false, false, false, false])).toBe("low");
    });

    it("weights are 1.0 high, 0.85 medium, 0.7 low", () => {
      const score = (agreeing: boolean[]): number | undefined =>
        find(run(agreeing.length), agreeing.map((a, i) => rrfsHr(10 + i, a)))?.score;
      expect(score([true, true, true, true])).toBeCloseTo(80, 9);
      expect(score([true, true, false])).toBeCloseTo(80 * 0.85, 9);
      expect(score([false, false, false, false])).toBeCloseTo(80 * 0.7, 9);
    });

    it("a run with half its RRFS hours missing is graded on the other half", () => {
      // 4 hours, RRFS covers 2 (50%, enough) and both agree -> high, not 2/4 = medium.
      expect(confidenceOf([true, true, true, true], [1, 3])).toBe("high");
    });

    it("RRFS under 50% present gives primaryOnly", () => {
      // 1 of 3 covered (33%).
      expect(confidenceOf([true, true, true], [1, 2])).toBe("primaryOnly");
    });

    it("exactly 50% coverage is enough", () => {
      expect(confidenceOf([true, true], [1])).toBe("high");
    });

    it("an RRFS noData hour counts as not covered", () => {
      const ecmwf = run(4);
      const rrfs = [
        rrfsHr(10, true),
        rrfsHr(11, true),
        hr(12, "noData"),
        hr(13, "noData"),
      ];
      expect(find(ecmwf, rrfs)?.confidence).toBe("high");
      expect(find(ecmwf, rrfs.slice(0, 1))?.confidence).toBe("primaryOnly");
    });

    it("a covered RRFS noGo hour counts as a disagreement", () => {
      const ecmwf = run(4);
      const rrfs = [rrfsHr(10, true), rrfsHr(11, true), rrfsHr(12, true, "noGo"), rrfsHr(13, true, "noGo")];
      expect(find(ecmwf, rrfs)?.confidence).toBe("medium");
    });

    it("matches RRFS hours by time, not array index", () => {
      const ecmwf = run(3);
      // Shuffled order and an extra hour outside the run.
      const rrfs = [rrfsHr(12, true), rrfsHr(5, false), rrfsHr(10, true), rrfsHr(11, true)];
      expect(find(ecmwf, rrfs)?.confidence).toBe("high");
    });

    it("RRFS hours outside the run don't count toward coverage", () => {
      const ecmwf = [...run(2), hr(13, "noGo")];
      const rrfs = [rrfsHr(13, true)];
      expect(find(ecmwf, rrfs)?.confidence).toBe("primaryOnly");
    });
  });

  it("takes the daylight hours as given and doesn't reselect them", () => {
    // Hours 3 and 4 are before DAY's sunrise; daylightHours would drop them, findBestWindow doesn't.
    const w = findBestWindow([hr(3, "good"), hr(4, "good")], new Map());
    expect(w?.start.toString()).toBe(at(3).toString());
    expect(w?.hours.length).toBe(2);
  });

  it("looks RRFS up by time in the given map", () => {
    const daylight = [hr(10, "good"), hr(11, "good")];
    const agreeing = byTime([rrfsHr(10, true), rrfsHr(11, true)]);
    expect(findBestWindow(daylight, agreeing)?.confidence).toBe("high");
    expect(findBestWindow(daylight, new Map())?.confidence).toBe("primaryOnly");
  });

  describe("warnings", () => {
    const gusts = (text: string): Reason => ({ kind: "highGusts", severity: "warning", text });
    const caution: Reason = { kind: "nearMaxWind", severity: "caution", text: "near max" };
    const withReasons = (h: number, call: HourCall, reasons: Reason[]): HourResult => ({
      ...hr(h, call),
      reasons,
    });

    it("are the run's warning reasons, one per kind, first occurrence kept", () => {
      const w = find([
        withReasons(10, "good", [gusts("first")]),
        withReasons(11, "flyable", [caution, gusts("second")]),
        hr(12, "good"),
      ]);
      expect(w?.warnings).toEqual([gusts("first")]);
    });

    it("are empty without warning reasons, and ignore hours outside the run", () => {
      const w = find([
        withReasons(8, "good", [gusts("outside")]),
        hr(9, "noGo"),
        hr(10, "good", 90),
        withReasons(11, "flyable", [caution]),
        hr(12, "good", 90),
      ]);
      expect(w?.start.toString()).toBe(at(10).toString());
      expect(w?.warnings).toEqual([]);
    });
  });

  describe("conditions", () => {
    const withConditions = (h: number, conditions: HourCondition[]): HourResult =>
      hr(h, "good", 80, undefined, conditions);

    it("are the union of soar and xc over the run's hours, soar first", () => {
      const w = find([
        withConditions(10, ["xc"]),
        withConditions(11, ["sledder"]),
        withConditions(12, ["soar"]),
      ]);
      expect(w?.conditions).toEqual(["soar", "xc"]);
    });

    it("are sledder when no hour has soar or xc", () => {
      const w = find([withConditions(10, ["sledder"]), withConditions(11, ["sledder"])]);
      expect(w?.conditions).toEqual(["sledder"]);
    });

    it("show only xc for a window mixing xc and sledder hours", () => {
      const w = find([withConditions(10, ["xc"]), withConditions(11, ["sledder"])]);
      expect(w?.conditions).toEqual(["xc"]);
    });

    it("are kite for a run of kiting hours", () => {
      const w = find([withConditions(10, ["kite"]), withConditions(11, ["kite"])]);
      expect(w?.conditions).toEqual(["kite"]);
    });
  });

  describe("cautions", () => {
    const reason = (kind: Reason["kind"], severity: Reason["severity"], text: string): Reason => ({
      kind,
      severity,
      text,
    });
    const withReasons = (h: number, reasons: Reason[]): HourResult => ({ ...hr(h, "flyable"), reasons });

    it("are one per caution kind, first occurrence's text kept", () => {
      const w = find([
        withReasons(10, [reason("nearMaxWind", "caution", "first")]),
        withReasons(11, [reason("nearMaxWind", "caution", "second")]),
      ]);
      expect(w?.cautions).toEqual([reason("nearMaxWind", "caution", "first")]);
    });

    it("are ordered by kind, not by when they first occur", () => {
      const low = reason("lowCloud", "caution", "low cloud");
      const aloft = reason("aloftWind", "caution", "aloft");
      const w = find([withReasons(10, [low]), withReasons(11, [aloft])]);
      expect(w?.cautions).toEqual([aloft, low]);
    });

    it("exclude warning and other severities, and are empty without cautions", () => {
      const w = find([
        withReasons(10, [reason("highGusts", "warning", "gusts"), reason("sledder", "penalty", "sled")]),
        hr(11, "good"),
      ]);
      expect(w?.cautions).toEqual([]);
      expect(w?.warnings).toEqual([reason("highGusts", "warning", "gusts")]);
    });
  });

  it("uses the supplied defaults", () => {
    const d = { ...SCORING_DEFAULTS, oneHourRunWeight: 0.5, primaryOnlyConfidenceWeight: 1 };
    const w = findBestWindow([hr(11, "good", 80)], new Map(), d);
    expect(w?.score).toBeCloseTo(40, 9);
  });
});

describe("DST fall-back (2026-11-01, 25-hour day)", () => {
  // Denver midnight is 06:00Z (MDT). At 02:00 MDT clocks go back to 01:00 MST, so local hours
  // run 0,1,1,2,...,23. Sunrise 06:20 MST (13:20Z), sunset 16:50 MST (23:50Z).
  const midnight = zdt("2026-11-01T06:00Z");
  const dayHours = Array.from({ length: 25 }, (_, i) => midnight.add({ hours: i }));
  const day = { sunrise: zdt("2026-11-01T13:20Z"), sunset: zdt("2026-11-01T23:50Z") };
  const results = dayHours.map((time): HourResult => ({
    time,
    call: "good",
    score: 80,
    reasons: [],
    launchWind: { speedMph: 10, dirDeg: 270 },
    unpenalizedScore: 80,
    conditions: [],
  }));

  it("labels a window from 18Z to 21Z as 11:00-14:00 local", () => {
    const from = zdt("2026-11-01T18:00Z");
    const to = zdt("2026-11-01T21:00Z");
    const sel = results.filter(
      (r) => Temporal.ZonedDateTime.compare(r.time, from) >= 0 && Temporal.ZonedDateTime.compare(r.time, to) < 0,
    );
    const w = findBestWindow(daylightHours(sel, day, instant("2026-11-01T07:00Z")), new Map());
    expect(w).toBeDefined();
    expect(windowLabel(w!)).toBe("11:00–14:00");
  });

  it("labels the daylight hours after the change in MST", () => {
    const w = findBestWindow(daylightHours(results, day, midnight.toInstant()), new Map());
    // First daylight hour is 14Z (07:00 MST); last is 23Z (16:00 MST).
    expect(windowLabel(w!)).toBe("07:00–17:00");
    expect(w!.hours.length).toBe(10);
  });

  it("a window across the repeated hour: 06Z-09Z labels 00:00-03:00 and shows 01:00 twice", () => {
    // 06Z is 00:00 MDT, 07Z is 01:00 MDT, 08Z is 01:00 MST (the change), 09Z is 02:00 MST.
    const early = { sunrise: midnight, sunset: midnight.add({ hours: 4 }) };
    const w = findBestWindow(daylightHours(results, early, midnight.toInstant()), new Map());
    expect(w?.hours.map((h) => h.time.toString())).toEqual(dayHours.slice(0, 4).map((t) => t.toString()));
    expect(windowLabel(w!)).toBe("00:00–03:00");
    expect(formatHour(w!.hours[1]!.time)).toBe("01:00");
    expect(formatHour(w!.hours[2]!.time)).toBe("01:00");
  });

  it("daylight selection and day lookup use the Denver calendar", () => {
    const nextDay = { sunrise: day.sunrise.add({ hours: 24 }), sunset: day.sunset.add({ hours: 24 }) };
    const now = instant("2026-11-01T05:30Z"); // 23:30 MDT on Oct 31
    expect(daylightDayFor([nextDay, day], date("2026-11-01"))).toBe(day);
    expect(daylightDayFor([day, nextDay], date("2026-10-31"))).toBeUndefined();
    const sel = daylightHours(results, day, now);
    expect(sel.length).toBe(10);
  });

  it("after sunset on Oct 31 the target is Nov 1", () => {
    const oct31 = { sunrise: zdt("2026-10-31T13:20Z"), sunset: zdt("2026-10-31T23:55Z") };
    const now = oct31.sunset.add({ hours: 3 }).toInstant();
    expect(targetDay(now, oct31.sunset, date("2026-10-31")).toString()).toBe("2026-11-01");
    expect(daylightDayFor([oct31, day], date("2026-11-01"))).toBe(day);
  });
});
