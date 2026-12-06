import { describe, expect, it } from "vitest";
import type { LaunchForecast, ModelHour, NeighborWind } from "../../../src/core/forecast/models";
import { chooseRoles, evaluateForecast, evaluateLaunch } from "../../../src/core/recommendation/evaluateLaunch";
import type { Roles } from "../../../src/core/recommendation/evaluateLaunch";
import { modelOrder } from "../../../src/core/forecast/forecastModels";
import type { ModelName } from "../../../src/core/forecast/forecastModels";
import { findBestWindow } from "../../../src/core/scoring/windowFinder";
import type { FlyingWindow } from "../../../src/core/scoring/windowFinder";
import type { HourResult, ReasonKind } from "../../../src/core/scoring/hourEvaluator";
import type { Launch, Site } from "../../../src/core/sites/site";
import { byTime, formatHour } from "../../../src/core/time";
import { METERS_PER_FOOT } from "../../../src/core/units";
import { kinds, testLaunch, testSite } from "../../support/builders";
import { REFERENCE_TIME, perfectHour } from "../../support/hourBuilder";
import { date, zdt } from "../../support/time";

const launch: Launch = testLaunch({
  directions: { ok: [{ from: 225, to: 315 }], ideal: [{ from: 250, to: 290 }] },
});
const site: Site = testSite({ launches: [launch] });

const t = (k: number): Temporal.ZonedDateTime => REFERENCE_TIME.add({ hours: k });
/** Times as strings to compare: `toEqual` can't tell two Temporal values apart. */
const iso = (times: readonly (Temporal.ZonedDateTime | undefined)[]): (string | undefined)[] =>
  times.map((x) => x?.toString());

/** `toEqual`, plus the start and end, which `toEqual` can't compare. */
function expectSameWindow(actual: FlyingWindow | undefined, expected: FlyingWindow | undefined): void {
  expect(actual).toEqual(expected);
  expect(iso([actual?.start, actual?.end])).toEqual(iso([expected?.start, expected?.end]));
  expect(iso(actual?.hours.map((h) => h.time) ?? [])).toEqual(iso(expected?.hours.map((h) => h.time) ?? []));
}
const hour = (k: number): ModelHour => perfectHour(t(k)).build();
const stormHour = (k: number): ModelHour =>
  perfectHour(t(k))
    .with((h) => {
      h.precipMm = 2;
      h.capeJkg = 500;
    })
    .build();
const wind = (k: number, windMph: number, windDir: number): NeighborWind => ({
  time: t(k),
  windMph,
  windDir,
});
const calm = (ks: number[]): NeighborWind[] => ks.map((k) => wind(k, 10, 270));

function forecast(parts: Partial<LaunchForecast>): LaunchForecast {
  return {
    launchID: launch.id,
    pointElevationFt: launch.elevationFt,
    series: { ecmwf: [], rrfs: [] },
    ring: undefined,
    noData: [],
    days: [],
    ...parts,
  };
}

/** `evaluateForecast`, with a model it didn't evaluate as no results. */
function evaluated(
  s: Site,
  l: Launch,
  f: LaunchForecast,
  primary: ModelName,
): Record<ModelName, HourResult[]> {
  const results = evaluateForecast(s, l, f, primary);
  return { ecmwf: results.ecmwf ?? [], rrfs: results.rrfs ?? [], gfs: results.gfs ?? [] };
}

describe("evaluateForecast", () => {
  it("measuresCloudBaseFromTheForecastPoint", () => {
    // The perfect hour's spread gives (20 - 5) * 125 = 1875 m. A point 300 m above the launch adds 300.
    const own = evaluated(site, launch, forecast({ series: { ecmwf: [hour(0)], rrfs: [] } }), "ecmwf");
    expect(own.ecmwf[0]?.cloudBaseM).toBeCloseTo(1875, 9);
    const higher = forecast({ series: { ecmwf: [hour(0)], rrfs: [] }, pointElevationFt: launch.elevationFt + 300 / METERS_PER_FOOT });
    const shared = evaluated(site, launch, higher, "ecmwf");
    expect(shared.ecmwf[0]?.cloudBaseM).toBeCloseTo(2175, 9);
  });

  it("alignsRRFSByTimeNotIndexWhenAnHourIsMissing", () => {
    // RRFS has no hour 1, and storms at hour 2. By index, RRFS[1] (hour 2) would pair with ECMWF
    // hour 1, and ECMWF hour 0 would see hour 2's rain as its "next".
    const f = forecast({
      series: { ecmwf: [0, 1, 2, 3].map(hour), rrfs: [hour(0), stormHour(2), hour(3)] },
    });
    const { ecmwf, rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(iso(ecmwf.map((r) => r.time))).toEqual(iso([t(0), t(1), t(2), t(3)]));
    expect(iso(rrfs.map((r) => r.time))).toEqual(iso([t(0), t(2), t(3)]));
    expect(ecmwf.map((r) => kinds(r).includes("rrfsSeesStorms"))).toEqual([false, false, true, false]);
  });

  it("runsTheStormLookaheadByTimeAcrossAGap", () => {
    // RRFS has no hour 1. The storm at hour 2 is two hours after hour 0, so hour 0 is warned.
    const f = forecast({ series: { ecmwf: [], rrfs: [hour(0), stormHour(2), hour(3)] } });
    const { rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(iso(rrfs.map((r) => r.time))).toEqual(iso([t(0), t(2), t(3)]));
    expect(rrfs.map((r) => r.call)).toEqual(["flyable", "noGo", "good"]);
    expect(rrfs[0]?.reasons.find((x) => x.kind === "stormsComing")?.text).toBe(
      "storms forecast by 14:00",
    );
  });

  it("aGapDoesNotMakeADistantStormLookAdjacent", () => {
    // The storm is three hours after hour 0 (look-ahead is two), though it is the next result.
    const f = forecast({ series: { ecmwf: [], rrfs: [hour(0), stormHour(3)] } });
    const { rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(rrfs.map((r) => r.call)).toEqual(["good", "noGo"]);
  });

  it("appliesTheStormLookaheadWithinAStretch", () => {
    const f = forecast({ series: { ecmwf: [hour(0), hour(1), stormHour(2)], rrfs: [] } });
    const { ecmwf } = evaluated(site, launch, f, "ecmwf");
    // Hour 1 is already a no-go (precipitation is the max of the hour and the next), hour 2 is the storm.
    expect(ecmwf.map((r) => r.call)).toEqual(["flyable", "noGo", "noGo"]);
    expect(kinds(ecmwf[0] as HourResult)).toContain("stormsComing");
  });

  it("pairsNeighborWindsByTimeInAnyOrder", () => {
    // The east neighbor disagrees violently at hour 2 only, and its series is in reverse order.
    const east = [3, 2, 1, 0].map((k) => (k === 2 ? wind(k, 15, 90) : wind(k, 10, 270)));
    const f = forecast({
      series: { ecmwf: [0, 1, 2, 3].map(hour), rrfs: [] },
      ring: {
        model: "ecmwf",
        center: calm([0, 1, 2, 3]),
        neighbors: [
          { bearingDeg: 0, winds: calm([0, 1, 2, 3]) },
          { bearingDeg: 90, winds: east },
        ],
      },
    });
    const { ecmwf } = evaluated(site, launch, f, "ecmwf");
    expect(ecmwf.map((r) => kinds(r).includes("neighborWindStrong"))).toEqual([false, false, true, false]);
  });

  it("evaluatesOnlyThePrimaryAndCheckModels", () => {
    const f = forecast({ series: { ecmwf: [hour(0)] } });
    const results = evaluateForecast(site, launch, f, "ecmwf");
    expect(Object.keys(results)).toEqual(["ecmwf"]);
    const withCheck = evaluateForecast(site, launch, forecast({ series: { ecmwf: [hour(0)], rrfs: [hour(0)] } }), "rrfs");
    expect(Object.keys(withCheck)).toEqual(["rrfs", "ecmwf"]);
  });

  it("sortsUnorderedInputAndEvaluatesEveryHour", () => {
    const f = forecast({ series: { ecmwf: [hour(2), hour(0), hour(1)], rrfs: [] } });
    const { ecmwf, rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(iso(ecmwf.map((r) => r.time))).toEqual(iso([t(0), t(1), t(2)]));
    expect(rrfs).toEqual([]);
  });
});

describe("evaluateLaunch", () => {
  const day = { sunrise: t(0).subtract({ minutes: 30 }), sunset: t(4) };

  it("joinsEachDaylightHourWithBothModelsByTime", () => {
    const f = forecast({ series: { ecmwf: [0, 1, 2, 3, 4].map(hour), rrfs: [0, 2, 3, 4].map(hour) }, days: [day] });
    const e = evaluateLaunch(site, launch, f, t(0).toPlainDate(), t(0).toInstant(), "ecmwf");
    const { ecmwf, rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(e.model).toBe("ecmwf");
    expect(e.fellBack).toBeUndefined();
    expect(iso(e.daylight.map((row) => row.time))).toEqual(iso([t(0), t(1), t(2), t(3)]));
    expect(e.daylight.map((row) => row.primary.result)).toEqual(ecmwf.slice(0, 4));
    expect(e.daylight.map((row) => row.primary.hour)).toEqual(f.series.ecmwf?.slice(0, 4));
    expect(iso(e.daylight.map((row) => row.check?.result.time))).toEqual(iso([t(0), undefined, t(2), t(3)]));
    expect(e.daylight.map((row) => row.check?.hour)).toEqual([f.series.rrfs?.[0], undefined, f.series.rrfs?.[1], f.series.rrfs?.[2]]);
    expect(e.window).toBeDefined();
    expectSameWindow(e.window, findBestWindow(ecmwf.slice(0, 4), byTime(rrfs)));
  });

  it("hasNoDaylightOrWindowWhenTheDayIsNotCovered", () => {
    const f = forecast({ series: { ecmwf: [0, 1].map(hour), rrfs: [] }, days: [] });
    for (const model of ["ecmwf", "rrfs"] as const) {
      const e = evaluateLaunch(site, launch, f, t(0).toPlainDate(), t(0).toInstant(), model);
      expect(e.model).toBe(model);
      expect(e.fellBack).toBeUndefined();
      expect(e.daylight).toEqual([]);
      expect(e.window).toBeUndefined();
    }
  });

  describe("in another zone", () => {
    // Sunrise 2026-01-15 07:30Z is 23:30 on Jan 14 in Los Angeles but 00:30 on Jan 15 in Denver.
    const LA = "America/Los_Angeles";
    const sunrise = zdt("2026-01-15T07:30Z", LA);
    const winterHour = (k: number): ModelHour => perfectHour(zdt("2026-01-15T08:00Z", LA).add({ hours: k })).build();
    const laForecast = forecast({
      series: { ecmwf: [0, 1, 2, 3].map(winterHour), rrfs: [] },
      days: [{ sunrise, sunset: zdt("2026-01-15T17:00Z", LA) }],
    });

    it("finds the daylight by the day key in the forecast's zone and keeps the zone", () => {
      const e = evaluateLaunch(site, launch, laForecast, date("2026-01-14"), sunrise.toInstant(), "ecmwf");
      expect(e.daylight.length).toBe(4);
      expect(e.daylight.map((row) => row.time.timeZoneId)).toEqual([LA, LA, LA, LA]);
      expect(e.window?.start.timeZoneId).toBe(LA);
      expect(e.window?.end.timeZoneId).toBe(LA);
    });

    it("has no daylight for the day key the sunrise has in Denver", () => {
      const e = evaluateLaunch(site, launch, laForecast, date("2026-01-15"), sunrise.toInstant(), "ecmwf");
      expect(e.daylight).toEqual([]);
      expect(e.window).toBeUndefined();
    });

    it("names the storm hour in the forecast's zone", () => {
      const storm = perfectHour(zdt("2026-01-15T11:00Z", LA))
        .with((h) => ((h.precipMm = 2), (h.capeJkg = 500)))
        .build();
      const f = { ...laForecast, series: { ...laForecast.series, ecmwf: [0, 1, 2].map(winterHour).concat([storm]) } };
      const { ecmwf } = evaluated(site, launch, f, "ecmwf");
      // The precipitation at 11:00Z also makes 10:00Z convective. That's 02:00 in Los Angeles and
      // 03:00 in Denver. Hour 1 (09:00Z) looks ahead to it.
      const text = ecmwf[1]?.reasons.find((r) => r.kind === "stormsComing")?.text;
      expect(text).toBe("storms forecast by 02:00");
    });
  });
});

describe("evaluateLaunch with RRFS primary", () => {
  /** Four daylight hours, 0 to 3. */
  const day = { sunrise: t(0).subtract({ minutes: 30 }), sunset: t(4) };
  /** Twelve daylight hours, 0 to 11. */
  const longDay = { sunrise: t(0).subtract({ minutes: 30 }), sunset: t(12) };
  const key = t(0).toPlainDate();
  const range = (from: number, to: number): number[] =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const windy = (k: number, windMph: number): ModelHour =>
    perfectHour(t(k))
      .with((h) => (h.windMph = windMph))
      .build();
  /** An hour that is present but has no precipitation, so it is no data. */
  const noDataHour = (k: number): ModelHour =>
    perfectHour(t(k))
      .with((h) => (h.precipMm = undefined))
      .build();

  it("usesRRFSForTheCallsAndTheWindowWithECMWFAsTheCheck", () => {
    // ECMWF is stronger, so its hours score differently, but within the agreement limit.
    const f = forecast({ series: { ecmwf: range(0, 3).map((k) => windy(k, 14)), rrfs: range(0, 3).map(hour) }, days: [day] });
    const e = evaluateLaunch(site, launch, f, key, t(0).toInstant(), "rrfs");
    const { ecmwf, rrfs } = evaluated(site, launch, f, "rrfs");
    expect(rrfs[0]?.score).not.toBe(ecmwf[0]?.score);
    expect(e.model).toBe("rrfs");
    expect(e.fellBack).toBeUndefined();
    expect(iso(e.daylight.map((row) => row.time))).toEqual(iso(rrfs.map((r) => r.time)));
    expect(e.daylight.map((row) => row.primary.result)).toEqual(rrfs);
    expect(e.daylight.map((row) => row.primary.hour)).toEqual(f.series.rrfs);
    expect(e.daylight.map((row) => row.check?.result)).toEqual(ecmwf);
    expect(e.daylight.map((row) => row.check?.hour)).toEqual(f.series.ecmwf);
    expect(e.window?.hours).toEqual(rrfs);
    expectSameWindow(e.window, findBestWindow(rrfs, byTime(ecmwf)));
  });

  it("judgesConfidenceByECMWFAgreeingWithRRFS", () => {
    // ECMWF is 6 mph stronger at hours 0 and 1 (over the 5 mph limit): 2 of 4 agree, medium.
    // Checking RRFS against itself would give high.
    const rrfs = range(0, 3).map(hour);
    const disagreeing = forecast({ series: { ecmwf: [windy(0, 16), windy(1, 16), hour(2), hour(3)], rrfs }, days: [day] });
    const e = evaluateLaunch(site, launch, disagreeing, key, t(0).toInstant(), "rrfs");
    expect(e.window?.hours).toEqual(evaluated(site, launch, disagreeing, "rrfs").rrfs);
    expect(e.window?.confidence).toBe("medium");

    const agreeing = forecast({ series: { ecmwf: range(0, 3).map(hour), rrfs }, days: [day] });
    expect(evaluateLaunch(site, launch, agreeing, key, t(0).toInstant(), "rrfs").window?.confidence).toBe("high");
  });

  /** RRFS covering hours 0 to `covered - 1` of the long day, the rest absent or no data. */
  function coveredBy(covered: number, uncovered: "absent" | "noData"): LaunchForecast {
    const rrfs = range(0, 11).flatMap((k) => {
      if (k < covered) return [k === 2 ? stormHour(k) : hour(k)];
      return uncovered === "absent" ? [] : [noDataHour(k)];
    });
    return forecast({ series: { ecmwf: range(0, 11).map(hour), rrfs }, days: [longDay] });
  }

  for (const uncovered of ["absent", "noData"] as const) {
    it(`staysOnRRFSAtThreeQuartersOfTheWindowHours (${uncovered})`, () => {
      const e = evaluateLaunch(site, launch, coveredBy(9, uncovered), key, t(0).toInstant(), "rrfs");
      expect(e.model).toBe("rrfs");
      expect(e.fellBack).toBeUndefined();
    });

    it(`fallsBackToECMWFUnderThreeQuartersOfTheWindowHours (${uncovered})`, () => {
      const f = coveredBy(8, uncovered);
      const e = evaluateLaunch(site, launch, f, key, t(0).toInstant(), "rrfs");
      expect(e.model).toBe("ecmwf");
      expect(e.fellBack).toBe("range");
      const ecmwf = evaluateLaunch(site, launch, f, key, t(0).toInstant(), "ecmwf");
      expect({ ...e, fellBack: undefined }).toEqual(ecmwf);
      expect(iso(e.daylight.map((row) => row.time))).toEqual(iso(ecmwf.daylight.map((row) => row.time)));
      expectSameWindow(e.window, ecmwf.window);
      // ECMWF is evaluated again as the primary model, so it sees RRFS's storm at hour 2.
      expect(kinds(e.daylight[2]?.primary.result as HourResult)).toContain("rrfsSeesStorms");
    });
  }

  it("fallsBackWithNoRRFS", () => {
    const f = forecast({ series: { ecmwf: range(0, 11).map(hour), rrfs: [] }, days: [longDay] });
    const e = evaluateLaunch(site, launch, f, key, t(0).toInstant(), "rrfs");
    expect(e.model).toBe("ecmwf");
    expect(e.fellBack).toBe("range");
  });

  it("fallsBackWhenRRFSEndsInTheMorning", () => {
    // A November day: sunrise 06:45, sunset 16:52, so the window hours are 07:00 to 16:00 (10).
    // RRFS runs out after 11:00: 5 of 10, under three quarters. t(0) is noon.
    const november = { sunrise: t(-5).subtract({ minutes: 15 }), sunset: t(4).add({ minutes: 52 }) };
    const f = forecast({ series: { ecmwf: range(-6, 5).map(hour), rrfs: range(-6, -1).map(hour) }, days: [november] });
    const e = evaluateLaunch(site, launch, f, key, t(-6).toInstant(), "rrfs");
    expect(iso(e.daylight.map((row) => row.time))).toEqual(iso(range(-5, 4).map(t)));
    expect([formatHour(t(-5)), formatHour(t(-1)), formatHour(t(4))]).toEqual([
      "07:00",
      "11:00",
      "16:00",
    ]);
    expect(e.model).toBe("ecmwf");
    expect(e.fellBack).toBe("range");
  });

  it("todayCountsOnlyTheHoursFromNow", () => {
    // RRFS has only hours 9 to 11, 3 of the day's 12 but all of the 3 left from now.
    const f = forecast({ series: { ecmwf: range(0, 11).map(hour), rrfs: range(9, 11).map(hour) }, days: [longDay] });
    const e = evaluateLaunch(site, launch, f, key, t(9).add({ minutes: 30 }).toInstant(), "rrfs");
    expect(e.model).toBe("rrfs");
    expect(e.fellBack).toBeUndefined();
    expect(iso(e.daylight.map((row) => row.time))).toEqual(iso([t(9), t(10), t(11)]));

    // A morning that's over doesn't count for RRFS either: 0 of the 3 hours left.
    const morning = forecast({ series: { ecmwf: range(0, 11).map(hour), rrfs: range(0, 2).map(hour) }, days: [longDay] });
    const m = evaluateLaunch(site, launch, morning, key, t(9).add({ minutes: 30 }).toInstant(), "rrfs");
    expect(m.model).toBe("ecmwf");
    expect(m.fellBack).toBe("range");
  });

  it("keepsRRFSWithNoWindowHoursLeft", () => {
    const f = forecast({ series: { ecmwf: range(0, 11).map(hour), rrfs: [] }, days: [longDay] });
    const e = evaluateLaunch(site, launch, f, key, t(12).add({ minutes: 1 }).toInstant(), "rrfs");
    expect(e.model).toBe("rrfs");
    expect(e.fellBack).toBeUndefined();
    expect(e.daylight).toEqual([]);
    expect(e.window).toBeUndefined();
  });

  describe("outside RRFS's area", () => {
    /** Los Tanques, Colombia, which RRFS doesn't cover. */
    const tanques = testLaunch({ ...launch, coordinate: { latitude: 4.4763, longitude: -76.1535 } });
    const tanquesSite = testSite({ launches: [tanques] });
    const outside = () => forecast({ series: { ecmwf: range(0, 11).map(hour) }, days: [longDay] });

    it("fallsBackToECMWFForTheAreaWhenRRFSIsAskedFor", () => {
      const f = outside();
      const e = evaluateLaunch(tanquesSite, tanques, f, key, t(0).toInstant(), "rrfs");
      expect(e.model).toBe("ecmwf");
      expect(e.fellBack).toBe("area");
      expect(e.daylight.length).toBeGreaterThan(0);
      expect(e.daylight.every((row) => row.check === undefined)).toBe(true);
    });

    it("doesNotFallBackWhenECMWFIsAskedFor", () => {
      const e = evaluateLaunch(tanquesSite, tanques, outside(), key, t(0).toInstant(), "ecmwf");
      expect(e.model).toBe("ecmwf");
      expect(e.fellBack).toBeUndefined();
      expect(e.daylight.every((row) => row.check === undefined)).toBe(true);
    });

    it("saysAreaEvenWhenTheForecastHasNoDayForTheRequestedDate", () => {
      const noDays = forecast({ series: { ecmwf: range(0, 11).map(hour) }, days: [] });
      const e = evaluateLaunch(tanquesSite, tanques, noDays, key, t(0).toInstant(), "rrfs");
      expect(e.model).toBe("ecmwf");
      expect(e.fellBack).toBe("area");
      expect(e.window).toBeUndefined();
    });

    it("saysAreaEvenWithNoWindowHoursLeft", () => {
      const e = evaluateLaunch(tanquesSite, tanques, outside(), key, t(12).add({ minutes: 1 }).toInstant(), "rrfs");
      expect(e.fellBack).toBe("area");
    });
  });
});

describe("chooseRoles", () => {
  /** Twelve daylight hours, 0 to 11. */
  const longDay = { sunrise: t(0).subtract({ minutes: 30 }), sunset: t(12) };
  const range = (from: number, to: number): number[] =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const full = () => range(0, 11).map(hour);
  /** Hours 0 to 5: half the window. */
  const half = () => range(0, 5).map(hour);
  /** Hours 0 to 2: a quarter of the window. */
  const quarter = () => range(0, 2).map(hour);
  /** All twelve hours, but only 0 to 5 with precipitation: half the window covered. */
  const halfData = () =>
    range(0, 11).map((k) => (k < 6 ? hour(k) : perfectHour(t(k)).with((h) => (h.precipMm = undefined)).build()));
  const morning = t(0).toInstant();
  const afterSunset = t(12).add({ minutes: 1 }).toInstant();

  const cases: {
    name: string;
    chosen: ModelName;
    series: LaunchForecast["series"];
    now?: Temporal.Instant;
    noDay?: boolean;
    roles: Roles;
  }[] = [
    { name: "RRFS chosen and covering", chosen: "rrfs", series: { ecmwf: full(), rrfs: full() }, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "RRFS chosen at half the window: ECMWF decides, RRFS's partial hours check", chosen: "rrfs", series: { ecmwf: full(), rrfs: half() }, roles: { primary: "ecmwf", check: "rrfs" } },
    { name: "RRFS chosen with no RRFS series: ECMWF alone", chosen: "rrfs", series: { ecmwf: full() }, roles: { primary: "ecmwf", check: undefined } },
    { name: "ECMWF chosen with RRFS at half the window", chosen: "ecmwf", series: { ecmwf: full(), rrfs: half() }, roles: { primary: "ecmwf", check: "rrfs" } },
    { name: "ECMWF chosen at half the window with RRFS covering", chosen: "ecmwf", series: { ecmwf: half(), rrfs: full() }, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "neither covers: the chosen model with a series stays primary", chosen: "rrfs", series: { ecmwf: halfData(), rrfs: quarter() }, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "no window hours left: the chosen model stays primary", chosen: "rrfs", series: { ecmwf: full(), rrfs: [] }, now: afterSunset, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "no window hours left, chosen model without a series", chosen: "rrfs", series: { ecmwf: full() }, now: afterSunset, roles: { primary: "ecmwf", check: undefined } },
    { name: "no daylight day: the chosen model stays primary", chosen: "rrfs", series: { ecmwf: full(), rrfs: [] }, noDay: true, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "no daylight day, chosen model without a series", chosen: "rrfs", series: { ecmwf: full() }, noDay: true, roles: { primary: "ecmwf", check: undefined } },
    // With a GFS series too.
    { name: "with GFS: RRFS chosen and covering", chosen: "rrfs", series: { ecmwf: full(), rrfs: full(), gfs: full() }, roles: { primary: "rrfs", check: "ecmwf" } },
    { name: "with GFS: RRFS chosen at half the window: ECMWF decides, RRFS checks", chosen: "rrfs", series: { ecmwf: full(), rrfs: half(), gfs: full() }, roles: { primary: "ecmwf", check: "rrfs" } },
    { name: "with GFS: RRFS chosen with no RRFS series: ECMWF decides, GFS checks", chosen: "rrfs", series: { ecmwf: full(), gfs: full() }, roles: { primary: "ecmwf", check: "gfs" } },
    { name: "with GFS: ECMWF chosen at half the window without RRFS: GFS decides", chosen: "ecmwf", series: { ecmwf: half(), gfs: full() }, roles: { primary: "gfs", check: "ecmwf" } },
    { name: "with GFS: GFS chosen and covering, RRFS checks", chosen: "gfs", series: { ecmwf: full(), rrfs: full(), gfs: full() }, roles: { primary: "gfs", check: "rrfs" } },
    { name: "with GFS: GFS chosen without RRFS, ECMWF checks", chosen: "gfs", series: { ecmwf: full(), gfs: full() }, roles: { primary: "gfs", check: "ecmwf" } },
    { name: "with GFS: GFS chosen at half the window: RRFS decides, GFS checks", chosen: "gfs", series: { ecmwf: full(), rrfs: full(), gfs: half() }, roles: { primary: "rrfs", check: "gfs" } },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const f = forecast({ series: c.series, days: [longDay] });
      const day = c.noDay === true ? undefined : longDay;
      expect(chooseRoles(modelOrder(c.chosen), launch, f, day, c.now ?? morning)).toEqual(c.roles);
    });
  }

  it("passesTheRolesToTheEvaluation", () => {
    const f = forecast({ series: { ecmwf: full(), rrfs: half() }, days: [longDay] });
    const e = evaluateLaunch(site, launch, f, t(0).toPlainDate(), morning, "rrfs");
    expect([e.model, e.check]).toEqual(["ecmwf", "rrfs"]);
    const noDay = evaluateLaunch(site, launch, forecast({ series: { ecmwf: full() } }), t(0).toPlainDate(), morning, "rrfs");
    expect([noDay.model, noDay.check]).toEqual(["ecmwf", undefined]);
  });

  it("saysRangeWhenTheChosenModelCoversTheSiteButHasNoSeries", () => {
    // The test launch is in Colorado, inside RRFS's area. Los Tanques (area) is tested above.
    const f = forecast({ series: { ecmwf: full() }, days: [longDay] });
    const e = evaluateLaunch(site, launch, f, t(0).toPlainDate(), morning, "rrfs");
    expect(e.model).toBe("ecmwf");
    expect(e.fellBack).toBe("range");
  });

  it("saysAreaWhenTheChosenModelHadNoDataForTheSite", () => {
    // Inside RRFS's area, but Open-Meteo answered "No data is available" for RRFS.
    const f = forecast({ series: { ecmwf: full() }, noData: ["rrfs"], days: [longDay] });
    const e = evaluateLaunch(site, launch, f, t(0).toPlainDate(), morning, "rrfs");
    expect([e.model, e.check, e.fellBack]).toEqual(["ecmwf", undefined, "area"]);
    // With ECMWF chosen nothing fell back.
    expect(evaluateLaunch(site, launch, f, t(0).toPlainDate(), morning, "ecmwf").fellBack).toBeUndefined();
  });
});

describe("the other model sees storms", () => {
  // ECMWF rains at hour 1 and RRFS at hour 4.
  const f = forecast({
    series: {
      ecmwf: [hour(0), stormHour(1), hour(2), hour(3), hour(4), hour(5)],
      rrfs: [hour(0), hour(1), hour(2), hour(3), stormHour(4), hour(5)],
    },
  });
  const has = (results: HourResult[], kind: ReasonKind): boolean => results.some((r) => kinds(r).includes(kind));

  it("isOnlyOnRRFSWhenRRFSIsPrimary", () => {
    const { ecmwf, rrfs } = evaluated(site, launch, f, "rrfs");
    expect(has(rrfs, "ecmwfSeesStorms")).toBe(true);
    expect(has(rrfs, "rrfsSeesStorms")).toBe(false);
    expect(has(ecmwf, "ecmwfSeesStorms")).toBe(false);
    expect(has(ecmwf, "rrfsSeesStorms")).toBe(false);
  });

  it("isOnlyOnECMWFWhenECMWFIsPrimary", () => {
    const { ecmwf, rrfs } = evaluated(site, launch, f, "ecmwf");
    expect(has(ecmwf, "rrfsSeesStorms")).toBe(true);
    expect(has(ecmwf, "ecmwfSeesStorms")).toBe(false);
    expect(has(rrfs, "ecmwfSeesStorms")).toBe(false);
    expect(has(rrfs, "rrfsSeesStorms")).toBe(false);
  });
});
