import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchForecasts,
  levelsRequestURL,
  NEIGHBOR_POINTS_PER_SITE,
  neighborRequestURL,
  OpenMeteoError,
  parseSiteForecasts,
  siteModels,
  surfaceRequestURL,
} from "../../../src/core/forecast/openMeteoClient";
import type { FetchOptions, FetchedSite, TransportResponse } from "../../../src/core/forecast/openMeteoClient";
import { rateLimitScope } from "../../../src/core/forecast/fetchFailure";
import type { ForecastRaw, ModelRaw, Transport } from "../../../src/core/forecast/openMeteoClient";
import type { LaunchForecast, ModelHour } from "../../../src/core/forecast/models";
import { FORECAST_MODELS, MODEL_NAMES, ringModel } from "../../../src/core/forecast/forecastModels";
import type { ForecastModel, ModelName } from "../../../src/core/forecast/forecastModels";
import type { Coordinate, Launch } from "../../../src/core/sites/site";
import { DENVER } from "../../../src/core/time";
import { testLaunch } from "../../support/builders";
import {
  BOULDER,
  BUTTE,
  GLENWOOD,
  RECORDED,
  RECORDED_DATES,
  RECORDED_OUTSIDE,
  RECORDED_OUTSIDE_GFS,
  fixtureSlice,
  fixtureSliceWithRings,
  outsideSite,
  requestURLs,
} from "../../support/fixtureWeather";
import { date } from "../../support/time";
import ecmwfLevelsURL from "../../fixtures/openmeteo-ecmwf-levels.url.txt?raw";
import ecmwfNeighborsURL from "../../fixtures/openmeteo-ecmwf-neighbors.url.txt?raw";
import ecmwfSurfaceURL from "../../fixtures/openmeteo-ecmwf-surface.url.txt?raw";
import gfsLevelsURL from "../../fixtures/openmeteo-gfs-levels.url.txt?raw";
import gfsSurfaceURL from "../../fixtures/openmeteo-gfs-surface.url.txt?raw";
import outsideLevelsURL from "../../fixtures/openmeteo-outside-ecmwf-levels.url.txt?raw";
import outsideNeighborsURL from "../../fixtures/openmeteo-outside-ecmwf-neighbors.url.txt?raw";
import outsideSurfaceURL from "../../fixtures/openmeteo-outside-ecmwf-surface.url.txt?raw";
import outsideGfsLevelsURL from "../../fixtures/openmeteo-outside-gfs-levels.url.txt?raw";
import outsideGfsSurfaceURL from "../../fixtures/openmeteo-outside-gfs-surface.url.txt?raw";
import rrfsLevelsURL from "../../fixtures/openmeteo-rrfs-levels.url.txt?raw";
import rrfsNeighborsURL from "../../fixtures/openmeteo-rrfs-neighbors.url.txt?raw";
import rrfsSurfaceURL from "../../fixtures/openmeteo-rrfs-surface.url.txt?raw";

function launch(id: string, latitude: number, longitude: number, elevationFt: number): Launch {
  return testLaunch({ id, name: id, coordinate: { latitude, longitude }, elevationFt });
}

/** Elevations match the region files under sites/. Ids never reach the URLs. */
const launches: Launch[] = [
  launch("rmhpa/glenwood-lookout-mtn/north", 39.5428, -107.3003, 7830),
  launch("rmhpa/crested-butte/browns", 38.8897, -106.9455, 11300),
  launch("rmhpa/boulder-wonderland/upper", 40.0562, -105.3, 6260),
];

/** The recording's sites: each fixture launch alone, in recorded order. */
const recordedSites: Launch[][] = launches.map((l) => [l]);
const recordedIds = [GLENWOOD, BUTTE, BOULDER];

/** The recorded URLs, per model and kind. GFS has no neighbor recording, as it never gets the ring. */
const recordedURLs: { rrfs: Required<ModelRaw>; ecmwf: Required<ModelRaw>; gfs: ModelRaw } = {
  rrfs: { surface: rrfsSurfaceURL.trim(), levels: rrfsLevelsURL.trim(), neighbors: rrfsNeighborsURL.trim() },
  ecmwf: { surface: ecmwfSurfaceURL.trim(), levels: ecmwfLevelsURL.trim(), neighbors: ecmwfNeighborsURL.trim() },
  gfs: { surface: gfsSurfaceURL.trim(), levels: gfsLevelsURL.trim() },
};
const KINDS = ["surface", "levels", "neighbors"] as const;
/**
 * The recorded URLs a load of the recorded sites sends, in order: RRFS's surface, levels and
 * neighbors (the sites' ring model), then ECMWF's surface and levels. No GFS: it isn't in the pair.
 */
const loadURLs = [
  ...KINDS.map((kind) => recordedURLs.rrfs[kind]),
  recordedURLs.ecmwf.surface,
  recordedURLs.ecmwf.levels,
];

/** Los Tanques' one launch, outside RRFS's area. */
const outside = (): Launch[] => outsideSite().launches;

/** `count` locations that share the one hour the synthetic bodies below use. */
function locationsBody(count: number): string {
  const one = '{"timezone":"America/Denver","hourly":{"time":[1794034800]},"daily":{"time":[1794034800]}}';
  return `[${Array<string>(count).fill(one).join(",")}]`;
}

/** A one-point site's ECMWF bodies where only `surface` matters: `levels` and the ring have the same hour. */
function oneModel(surface: string): ModelRaw {
  return { surface, levels: locationsBody(1), neighbors: locationsBody(5) };
}

/** Each site's request as a load of the recorded days sends it: its models, and their ring model. */
function requestsFor(sites: readonly (readonly Launch[])[]) {
  return sites.map((launches) => {
    const models = siteModels(launches, "rrfs", RECORDED_DATES.end, RECORDED_DATES.start);
    return { launches, models, ring: ringModel(models) };
  });
}

/** `fetchForecasts` for every model covering each site, with each site's slice parsed as a load parses it. */
async function fetchParsed(
  sites: readonly (readonly Launch[])[],
  options: FetchOptions,
): Promise<{ forecasts: LaunchForecast[]; raw: ForecastRaw[]; noData: FetchedSite["noData"][] }> {
  const fetched = await fetchForecasts(requestsFor(sites), options);
  return {
    forecasts: fetched.flatMap(({ raw, noData }, i) => parseSiteForecasts(raw, sites[i] ?? [], noData)),
    raw: fetched.map(({ raw }) => raw),
    noData: fetched.map(({ noData }) => noData),
  };
}

/** Each recorded site's forecasts, from its slice. */
function parsed(): LaunchForecast[] {
  return recordedSites.flatMap((site, i) => parseSiteForecasts(fixtureSlice(recordedIds[i] ?? ""), site));
}

/** `f`'s series for `model`, which the test expects it to have. */
function seriesOf(f: LaunchForecast | undefined, model: ModelName): ModelHour[] {
  const series = f?.series[model];
  if (series === undefined) throw new Error(`no ${model} series`);
  return series;
}

/** Glenwood's slice with ECMWF's recorded ring too, as a raw holding several models' rings might. */
function glenwoodWithBothRings(): ForecastRaw {
  const slice = fixtureSlice(GLENWOOD);
  const ring = (JSON.parse(RECORDED.ecmwf.neighbors) as unknown[]).slice(0, NEIGHBOR_POINTS_PER_SITE);
  return { ...slice, ecmwf: { ...slice.ecmwf!, neighbors: JSON.stringify(ring) } };
}

/** Glenwood's ECMWF bodies alone, with ECMWF's ring: a site ECMWF is the ring model of. */
function glenwoodECMWFOnly(): ForecastRaw {
  return { ecmwf: glenwoodWithBothRings().ecmwf! };
}

function queryParam(url: string, name: string): string | undefined {
  const query = url.slice(url.indexOf("?") + 1);
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    if (pair.slice(0, eq) === name) return pair.slice(eq + 1);
  }
  return undefined;
}

function shapeError(fn: () => unknown): OpenMeteoError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(OpenMeteoError);
    const err = e as OpenMeteoError;
    expect(err.kind).toBe("unexpectedShape");
    expect(err.detail).not.toBe("");
    return err;
  }
  throw new Error("expected parse to throw");
}

async function rejection(promise: Promise<unknown>): Promise<OpenMeteoError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(OpenMeteoError);
    return e as OpenMeteoError;
  }
  throw new Error("expected fetch to reject");
}

/**
 * `value` through JSON, which writes -0 as 0 (`toEqual` tells them apart) and each Temporal value as
 * its string, which `toEqual` can compare.
 */
function zeroSign(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

type RawSeries = Record<string, (number | null)[]>;
function rawHourly(json: string): RawSeries[] {
  const arr = JSON.parse(json) as { hourly: RawSeries }[];
  return arr.map((el) => el.hourly);
}

/** Serves `bodies` by URL, recording each request, and answers anything else with a 404. */
function bodiesTransport(bodies: ReadonlyMap<string, string>, requested: string[] = []): Transport {
  return (url) => {
    requested.push(url);
    const body = bodies.get(url);
    return Promise.resolve(body === undefined ? { status: 404, body: "" } : { status: 200, body });
  };
}

/** The recorded bodies by their recorded URLs. */
function recordedBodies(): Map<string, string> {
  return new Map(
    MODEL_NAMES.flatMap((model) =>
      KINDS.flatMap((kind) => {
        const url = recordedURLs[model][kind];
        const body = RECORDED[model][kind];
        return url === undefined || body === undefined ? [] : [[url, body] as const];
      }),
    ),
  );
}

describe("OpenMeteoClient", () => {
  it("buildersMatchRecordedURLs", () => {
    for (const model of MODEL_NAMES) {
      expect(surfaceRequestURL(model, recordedSites, RECORDED_DATES)).toBe(recordedURLs[model].surface);
      expect(levelsRequestURL(model, recordedSites, RECORDED_DATES)).toBe(recordedURLs[model].levels);
    }
    expect(neighborRequestURL("rrfs", recordedSites, RECORDED_DATES)).toBe(recordedURLs.rrfs.neighbors);
    expect(neighborRequestURL("ecmwf", recordedSites, RECORDED_DATES)).toBe(recordedURLs.ecmwf.neighbors);
    expect(surfaceRequestURL("ecmwf", [outside()], RECORDED_DATES)).toBe(outsideSurfaceURL.trim());
    expect(levelsRequestURL("ecmwf", [outside()], RECORDED_DATES)).toBe(outsideLevelsURL.trim());
    expect(neighborRequestURL("ecmwf", [outside()], RECORDED_DATES)).toBe(outsideNeighborsURL.trim());
    expect(surfaceRequestURL("gfs", [outside()], RECORDED_DATES)).toBe(outsideGfsSurfaceURL.trim());
    expect(levelsRequestURL("gfs", [outside()], RECORDED_DATES)).toBe(outsideGfsLevelsURL.trim());
  });

  it("baseURLTrailingSlashIsIgnored", () => {
    const base = "https://api.open-meteo.com/";
    expect(surfaceRequestURL("ecmwf", recordedSites, RECORDED_DATES, base)).toBe(recordedURLs.ecmwf.surface);
    expect(levelsRequestURL("rrfs", recordedSites, RECORDED_DATES, base)).toBe(recordedURLs.rrfs.levels);
    expect(neighborRequestURL("rrfs", recordedSites, RECORDED_DATES, base)).toBe(recordedURLs.rrfs.neighbors);
  });

  it("surfaceURLAsksForOneModelsSurfaceVariablesAndOnlyDaylightModelsForDaylight", () => {
    for (const [model, models, daily] of [
      ["ecmwf", "ecmwf_ifs", "sunrise,sunset"],
      ["rrfs", "ncep_rrfs_conus", undefined],
      ["gfs", "gfs_global", "sunrise,sunset"],
    ] as const) {
      const url = surfaceRequestURL(model, recordedSites, RECORDED_DATES);
      const hourly = (queryParam(url, "hourly") ?? "").split(",");
      expect(hourly).toHaveLength(9);
      expect(hourly.some((v) => v.endsWith("hPa"))).toBe(false);
      expect(queryParam(url, "daily")).toBe(daily);
      expect(queryParam(url, "models")).toBe(models);
      expect((queryParam(url, "elevation") ?? "").split(",")).toEqual(["2386.6", "3444.2", "1908.0"]);
    }
  });

  it("levelsURLAsksOnlyForPressureLevelsFromIFS025RRFSOrGFS", () => {
    for (const [model, models] of [
      ["ecmwf", "ecmwf_ifs025"],
      ["rrfs", "ncep_rrfs_conus"],
      ["gfs", "gfs_global"],
    ] as const) {
      const url = levelsRequestURL(model, recordedSites, RECORDED_DATES);
      const surface = surfaceRequestURL(model, recordedSites, RECORDED_DATES);
      const hourly = (queryParam(url, "hourly") ?? "").split(",");
      expect(hourly).toHaveLength(12);
      expect(hourly.every((v) => v.endsWith("hPa"))).toBe(true);
      expect(queryParam(url, "daily")).toBeUndefined();
      expect(queryParam(url, "models")).toBe(models);
      expect(queryParam(url, "latitude")).toBe(queryParam(surface, "latitude"));
      expect(queryParam(url, "elevation")).toBe(queryParam(surface, "elevation"));
    }
  });

  it("neighborURLAsksOneModelForWindAndNoDaylight", () => {
    for (const [model, models] of [
      ["ecmwf", "ecmwf_ifs"],
      ["rrfs", "ncep_rrfs_conus"],
      ["gfs", "gfs_global"],
    ] as const) {
      const url = neighborRequestURL(model, recordedSites, RECORDED_DATES);
      expect(queryParam(url, "hourly")).toBe("wind_speed_10m,wind_direction_10m");
      expect(queryParam(url, "daily")).toBeUndefined();
      expect(queryParam(url, "models")).toBe(models);
    }
  });

  it("singleDayRequestsCarryTheDayInEveryURL", () => {
    const day = { start: date("2026-11-12"), end: date("2026-11-12") };
    for (const model of MODEL_NAMES) {
      for (const url of Object.values(requestURLs(model, recordedSites, day))) {
        expect(queryParam(url, "start_date")).toBe("2026-11-12");
        expect(queryParam(url, "end_date")).toBe("2026-11-12");
        expect(queryParam(url, "forecast_days")).toBeUndefined();
      }
    }
  });

  it("requestsAskForEachLocationsOwnZoneAndTheGivenDates", () => {
    for (const model of MODEL_NAMES) {
      for (const url of Object.values(requestURLs(model, recordedSites, RECORDED_DATES))) {
        expect(queryParam(url, "timezone")).toBe("auto");
        expect(queryParam(url, "start_date")).toBe("2026-11-07");
        expect(queryParam(url, "end_date")).toBe("2026-11-08");
        expect(queryParam(url, "forecast_days")).toBeUndefined();
      }
    }
  });

  it("neighborURLHasFivePointsPerSiteCenteredOnTheHighestLaunchAllNan", () => {
    const low = launch("x/low", 39.0, -106.0, 9000);
    const high = launch("x/high", 39.0100, -106.0100, 9500);
    const url = neighborRequestURL("ecmwf", [[low, high], [launches[0]!]], RECORDED_DATES);
    const lat = (queryParam(url, "latitude") ?? "").split(",");
    const lon = (queryParam(url, "longitude") ?? "").split(",");
    const elev = (queryParam(url, "elevation") ?? "").split(",");
    expect(lat).toHaveLength(10);
    expect(elev).toHaveLength(10);
    expect(elev.every((e) => e === "nan")).toBe(true);
    // Site-major: center, N, E, S, W. The center is the site's highest launch, even listed second.
    expect([lat[0], lon[0]]).toEqual(["39.0100", "-106.0100"]);
    expect(Number(lat[1])).toBeGreaterThan(39.01);
    expect(Math.abs(Number(lat[2]) - 39.01)).toBeLessThan(0.001);
    expect(Number(lat[3])).toBeLessThan(39.01);
    expect(Number(lat[5])).toBe(39.5428);
  });

  it("aTwoLaunchSiteWithin1000FtAsksForOnePoint", () => {
    const site = [launch("x/upper", 39.0, -106.0, 9000), launch("x/lower", 39.01, -106.01, 8500)];
    for (const model of MODEL_NAMES) {
      for (const url of [surfaceRequestURL(model, [site], RECORDED_DATES), levelsRequestURL(model, [site], RECORDED_DATES)]) {
        expect(queryParam(url, "latitude")).toBe("39.0000");
        expect(queryParam(url, "longitude")).toBe("-106.0000");
        expect(queryParam(url, "elevation")).toBe("2743.2");
      }
      expect((queryParam(neighborRequestURL(model, [site], RECORDED_DATES), "latitude") ?? "").split(",")).toHaveLength(5);
    }
  });

  describe("siteModels", () => {
    const today = date("2026-11-07");
    const boulder = recordedSites[2] ?? [];
    const plus = (days: number): Temporal.PlainDate => today.add({ days });
    const modelsOn = (launches: readonly Launch[], chosen: ModelName, lastDate: Temporal.PlainDate) =>
      siteModels(launches, chosen, lastDate, today);

    it.each([
      // chosen, site, last day (days after today), models
      ["rrfs", "Boulder", 0, ["rrfs", "ecmwf"]],
      ["rrfs", "Boulder", 2, ["rrfs", "ecmwf"]],
      ["rrfs", "Boulder", 3, ["ecmwf", "gfs"]],
      ["rrfs", "Boulder", 14, ["ecmwf", "gfs"]],
      ["rrfs", "Boulder", 15, ["gfs"]],
      ["ecmwf", "Boulder", 0, ["ecmwf", "rrfs"]],
      ["ecmwf", "Boulder", 2, ["ecmwf", "rrfs"]],
      ["ecmwf", "Boulder", 3, ["ecmwf", "gfs"]],
      ["ecmwf", "Boulder", 14, ["ecmwf", "gfs"]],
      ["gfs", "Boulder", 0, ["gfs", "rrfs"]],
      ["gfs", "Boulder", 2, ["gfs", "rrfs"]],
      ["gfs", "Boulder", 3, ["gfs", "ecmwf"]],
      ["gfs", "Boulder", 14, ["gfs", "ecmwf"]],
      ["rrfs", "Los Tanques", 0, ["ecmwf", "gfs"]],
      ["rrfs", "Los Tanques", 2, ["ecmwf", "gfs"]],
      ["rrfs", "Los Tanques", 3, ["ecmwf", "gfs"]],
      ["rrfs", "Los Tanques", 14, ["ecmwf", "gfs"]],
      ["rrfs", "Los Tanques", 15, ["gfs"]],
      ["ecmwf", "Los Tanques", 0, ["ecmwf", "gfs"]],
      ["ecmwf", "Los Tanques", 3, ["ecmwf", "gfs"]],
      ["ecmwf", "Los Tanques", 14, ["ecmwf", "gfs"]],
      ["gfs", "Los Tanques", 0, ["gfs", "ecmwf"]],
      ["gfs", "Los Tanques", 3, ["gfs", "ecmwf"]],
      ["gfs", "Los Tanques", 14, ["gfs", "ecmwf"]],
    ] as const)("chosen %s at %s through today + %i → %j", (chosen, where, days, expected) => {
      const site = where === "Boulder" ? boulder : outside();
      expect(modelsOn(site, chosen, plus(days))).toEqual(expected);
    });

    it("everyRecordedSiteHasBothModelsOnTheRecordedDays", () => {
      for (const site of recordedSites) {
        expect(siteModels(site, "rrfs", RECORDED_DATES.end, RECORDED_DATES.start)).toEqual(["rrfs", "ecmwf"]);
      }
    });

    it("aSiteIsOutsideWhenAnyOfItsPointsIs", () => {
      // 51.55 N is inside the area's top inset and 51.65 N within it (see rrfsArea.test.ts).
      expect(modelsOn([launch("x/well-inside", 51.4, -114.0, 9000)], "rrfs", today)).toEqual(["rrfs", "ecmwf"]);
      // The ring's north point, 8 km on, is past the inset.
      expect(modelsOn([launch("x/near-the-top", 51.55, -114.0, 9000)], "rrfs", today)).toEqual(["ecmwf", "gfs"]);
      // A launch more than 1,000 ft lower has its own point, past the inset.
      const site = [launch("x/upper", 51.4, -114.0, 9000), launch("x/lower", 51.65, -114.0, 7000)];
      expect(modelsOn(site, "rrfs", today)).toEqual(["ecmwf", "gfs"]);
    });

    describe("with other metadata", () => {
      /** A model that covers everywhere for `hours`, with or without daylight. */
      const fake = (hours: number, daylight: boolean, covers: (c: Coordinate) => boolean = () => true): ForecastModel => ({
        ...FORECAST_MODELS.ecmwf,
        range: Temporal.Duration.from({ hours }),
        covers,
        daylight,
      });
      const nowhere = (): boolean => false;

      it("addsTheFirstDaylightModelWhenNeitherOfThePairHasOne", () => {
        const models = { rrfs: fake(120, false), ecmwf: fake(120, false), gfs: fake(120, true) };
        expect(siteModels(boulder, "ecmwf", today, today, models)).toEqual(["ecmwf", "rrfs", "gfs"]);
      });

      it("keepsThePairWhenOneHasDaylight", () => {
        const models = { rrfs: fake(120, false), ecmwf: fake(120, true), gfs: fake(120, true) };
        expect(siteModels(boulder, "rrfs", today, today, models)).toEqual(["rrfs", "ecmwf"]);
      });

      it("skipsModelsOutOfRangeOrArea", () => {
        const models = { rrfs: fake(48, true), ecmwf: fake(120, true, nowhere), gfs: fake(120, true) };
        // Through today + 2: RRFS's range ends at today + 1, and ECMWF doesn't cover the site.
        expect(siteModels(boulder, "rrfs", plus(2), today, models)).toEqual(["gfs"]);
        expect(siteModels(boulder, "rrfs", plus(1), today, models)).toEqual(["rrfs", "gfs"]);
      });

      it("usesTheFirstAreaCoveringModelAloneWhenNoneIsInRange", () => {
        const models = { rrfs: fake(48, false, nowhere), ecmwf: fake(72, true), gfs: fake(48, true) };
        expect(siteModels(boulder, "rrfs", plus(5), today, models)).toEqual(["ecmwf"]);
      });

      it("addsTheFirstDaylightModelWhenTheOneOutOfRangeHasNone", () => {
        const models = { rrfs: fake(48, false, nowhere), ecmwf: fake(72, false), gfs: fake(48, true) };
        expect(siteModels(boulder, "rrfs", plus(5), today, models)).toEqual(["ecmwf", "gfs"]);
      });
    });
  });

  it("parsesShapeAndReadsEachModel", () => {
    const forecasts = parsed();
    expect(forecasts.map((f) => f.launchID)).toEqual(launches.map((l) => l.id));
    for (const f of forecasts) {
      expect(seriesOf(f, "ecmwf")).toHaveLength(48);
      expect(seriesOf(f, "rrfs")).toHaveLength(48);
      // The ring is RRFS's, the finer grid; ECMWF's isn't fetched.
      expect(f.ring?.model).toBe("rrfs");
      expect(f.ring?.center).toHaveLength(48);
      expect(f.ring?.neighbors.map((n) => n.bearingDeg)).toEqual([0, 90, 180, 270]);
      expect(f.ring?.neighbors.every((n) => n.winds.length === 48)).toBe(true);
      expect(f.days).toHaveLength(2);
      // ecmwf_ifs BLH and the ecmwf_ifs025 700 hPa fields are present at every hour.
      expect(seriesOf(f, "ecmwf").every((h) => h.blhM !== undefined)).toBe(true);
      expect(
        seriesOf(f, "ecmwf").every((h) => h.levels[700]?.windMph !== undefined && h.levels[700]?.heightM !== undefined),
      ).toBe(true);
      expect(seriesOf(f, "ecmwf").every((h) => h.windMph !== undefined && h.precipMm !== undefined)).toBe(true);
      expect(seriesOf(f, "ecmwf").every((h) => h.levels[500]?.tempC !== undefined)).toBe(true);
    }
  });

  it("recordedResponsesHoldOnlyPlainKeys", () => {
    // RRFS is complete at all 48 hours. Each response is one model, so no key names a model.
    const rrfs = parsed().flatMap((f) => seriesOf(f, "rrfs"));
    expect(
      rrfs.every(
        (h) => h.windMph !== undefined && h.blhM !== undefined && h.levels[500]?.heightM !== undefined,
      ),
    ).toBe(true);
    for (const model of MODEL_NAMES) {
      for (const kind of KINDS) {
        const body = RECORDED[model][kind];
        if (body === undefined) continue;
        for (const hourly of rawHourly(body)) {
          expect(Object.keys(hourly).filter((k) => MODEL_NAMES.some((name) => k.includes(name)))).toEqual([]);
        }
      }
      expect(rawHourly(RECORDED[model].surface).every((h) => !Object.keys(h).some((k) => k.endsWith("hPa")))).toBe(true);
      expect(
        rawHourly(RECORDED[model].levels).every((h) => Object.keys(h).every((k) => k === "time" || k.endsWith("hPa"))),
      ).toBe(true);
    }
    const daily = (body: string) => (JSON.parse(body) as { daily?: unknown }[]).map((l) => l.daily);
    expect(daily(RECORDED.ecmwf.surface).every((d) => d !== undefined)).toBe(true);
    expect(daily(RECORDED.rrfs.surface).every((d) => d === undefined)).toBe(true);
    expect(daily(RECORDED.gfs.surface).every((d) => d !== undefined)).toBe(true);
  });

  it("nullsBecomeUndefined", () => {
    const surface = `{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400],
      "wind_speed_10m":[10,null]},
     "daily":{"time":[1794034800],"sunrise":[1794059075],"sunset":[1794096063]}}`;
    const levels = `{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400],
      "wind_speed_700hPa":[null,25]}}`;
    const f = parseSiteForecasts({ ecmwf: { ...oneModel(surface), levels } }, [launches[0]!])[0]!;
    expect(seriesOf(f, "ecmwf").map((h) => h.windMph)).toEqual([10, undefined]);
    expect(seriesOf(f, "ecmwf").map((h) => h.levels[700]?.windMph)).toEqual([undefined, 25]);
    expect(f.days).toHaveLength(1); // single-object response accepted
    expect(f.ring?.neighbors).toHaveLength(4);
  });

  it("missingAndShortSeriesGiveUndefined", () => {
    const body = `[{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400],"wind_speed_10m":[5]},
      "daily":{"sunrise":[1,2,3],"sunset":[4,5]}}]`;
    const levels = '[{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400]}}]';
    const f = parseSiteForecasts({ ecmwf: { ...oneModel(body), levels } }, [launches[0]!])[0]!;
    expect(seriesOf(f, "ecmwf").map((h) => h.windMph)).toEqual([5, undefined]);
    expect(seriesOf(f, "ecmwf").map((h) => h.gustMph)).toEqual([undefined, undefined]);
    expect(f.days.map((d) => [d.sunrise.epochMilliseconds, d.sunset.epochMilliseconds])).toEqual([
      [1000, 4000],
      [2000, 5000],
    ]);
  });

  it("theDaylightComesFromECMWFsSurfaceOnly", () => {
    const withDays = (rise: number, set: number) =>
      `[{"timezone":"America/Denver","hourly":{"time":[1794034800]},"daily":{"sunrise":[${rise}],"sunset":[${set}]}}]`;
    const f = parseSiteForecasts(
      { ecmwf: oneModel(withDays(10, 20)), rrfs: oneModel(withDays(30, 40)) },
      [launches[0]!],
    )[0]!;
    expect(f.days.map((d) => [d.sunrise.epochMilliseconds, d.sunset.epochMilliseconds])).toEqual([[10_000, 20_000]]);
    const noECMWFDays = parseSiteForecasts(
      { ecmwf: oneModel(locationsBody(1).replace(',"daily":{"time":[1794034800]}', "")), rrfs: oneModel(withDays(30, 40)) },
      [launches[0]!],
    )[0]!;
    expect(noECMWFDays.days).toEqual([]);
  });

  it("wrongTypesAndNullTimesAreUnexpectedShape", () => {
    const one = [launches[0]!];
    /** The detail of the error parsing ECMWF's `surface`, with `levels` (the same body by default). */
    const detail = (surface: string, levels = surface): string =>
      shapeError(() => parseSiteForecasts({ ecmwf: { ...oneModel(surface), levels } }, one)).detail;
    const zone = '"timezone":"America/Denver"';
    expect(detail(`[{${zone},"hourly":{"time":[1794034800],"wind_speed_10m":["x"]}}]`)).toBe(
      "ecmwf surface location 0.hourly.wind_speed_10m has a non-numeric value",
    );
    expect(detail(`[{${zone},"hourly":{"time":[1794034800,null]}}]`)).toBe("null timestamp");
    expect(detail(`[{${zone},"hourly":{"wind_speed_10m":[1]}}]`)).toBe("ecmwf point location 0 has no hourly time");
    expect(detail(`[{${zone},"daily":{}}]`)).toBe("ecmwf point location 0 has no hourly time");
    const nullSunrise = `[{${zone},"hourly":{"time":[1794034800]},"daily":{"sunrise":[null],"sunset":[2]}}]`;
    expect(detail(nullSunrise, locationsBody(1))).toBe("null timestamp");
    // The levels body is held to the same checks.
    expect(detail(locationsBody(1), `[{${zone},"hourly":{"time":[1794034800],"x":["x"]}}]`)).toBe(
      "ecmwf levels location 0.hourly.x has a non-numeric value",
    );
    expect(detail(locationsBody(1), `[{${zone},"daily":{}}]`)).toBe(
      "ecmwf point location 0 has no hourly time in the levels response",
    );
    // So are RRFS's bodies and the rings.
    const rrfs = (raw: Partial<ModelRaw>): string =>
      shapeError(() => parseSiteForecasts({ ecmwf: oneModel(locationsBody(1)), rrfs: { ...oneModel(locationsBody(1)), ...raw } }, one))
        .detail;
    expect(rrfs({ surface: `[{${zone},"hourly":{"time":[1794034800],"cape":["x"]}}]` })).toBe(
      "rrfs surface location 0.hourly.cape has a non-numeric value",
    );
    expect(rrfs({ levels: `[{${zone}}]` })).toBe("rrfs point location 0 has no hourly time in the levels response");
    expect(rrfs({ neighbors: `[{${zone},"hourly":{"time":[1794034800]}},4,{},{},{}]` })).toBe(
      "rrfs neighbor location 1 is not an object",
    );
    expect(rrfs({ neighbors: `[{${zone},"hourly":{"time":[1794034800]}},{},{},{},{}]` })).toBe(
      "rrfs neighbor location 1 has no hourly time",
    );
  });

  it("aTimeThatIsNoInstantIsUnexpectedShape", () => {
    const body = '[{"timezone":"America/Denver","hourly":{"time":[1794034800.0001]}}]';
    const err = shapeError(() => parseSiteForecasts({ ecmwf: { ...oneModel(body), levels: body } }, [launches[0]!]));
    expect(err.detail).toContain("invalid timestamp");
  });

  it("datesDecodeToDenverLocalTime", () => {
    const f = parsed()[0]!;
    const first = seriesOf(f, "ecmwf")[0]!.time;
    expect(first.toString()).toBe("2026-11-07T00:00:00-07:00[America/Denver]");
    expect(first.epochMilliseconds % 3_600_000).toBe(0);
    expect(seriesOf(f, "ecmwf")[1]!.time.since(first).total("milliseconds")).toBe(3_600_000);
    const last = seriesOf(f, "ecmwf")[47]!.time;
    expect(last.toString()).toBe("2026-11-08T23:00:00-07:00[America/Denver]");
    // Sunrise before sunset, both on the right local day, in the plausible range for Nov in Colorado.
    const day0 = f.days[0]!;
    expect(Temporal.ZonedDateTime.compare(day0.sunrise, day0.sunset)).toBe(-1);
    expect(day0.sunrise.toPlainDate().toString()).toBe("2026-11-07");
    expect(day0.sunrise.hour).toBeGreaterThanOrEqual(6);
    expect(day0.sunrise.hour).toBeLessThanOrEqual(8);
    expect(day0.sunset.hour).toBeGreaterThanOrEqual(16);
    expect(day0.sunset.hour).toBeLessThanOrEqual(18);
    expect(f.days[1]!.sunrise.toPlainDate().toString()).toBe("2026-11-08");
  });

  it("eachForecastsTimesAreInItsLocationsZone", () => {
    for (const f of parsed()) {
      const ring = f.ring ?? { center: [], neighbors: [] };
      const times = [...seriesOf(f, "ecmwf"), ...seriesOf(f, "rrfs"), ...ring.center, ...ring.neighbors.flatMap((n) => n.winds)];
      expect(times.length).toBeGreaterThan(96);
      expect(new Set(times.map((h) => h.time.timeZoneId))).toEqual(new Set([DENVER]));
      expect(new Set(f.days.flatMap((d) => [d.sunrise.timeZoneId, d.sunset.timeZoneId]))).toEqual(new Set([DENVER]));
    }
  });

  it("aSitesSeriesShareOneSetOfTimes", () => {
    const [glenwood, butte] = parsed();
    const f = glenwood!;
    expect(seriesOf(f, "ecmwf")).toHaveLength(48);
    seriesOf(f, "ecmwf").forEach((h, i) => {
      expect(seriesOf(f, "rrfs")[i]!.time).toBe(h.time);
      expect(f.ring?.center[i]!.time).toBe(h.time);
      for (const n of f.ring?.neighbors ?? []) expect(n.winds[i]!.time).toBe(h.time);
    });
    // Another site has its own, equal times.
    expect(seriesOf(butte!, "ecmwf")[0]!.time).not.toBe(seriesOf(f, "ecmwf")[0]!.time);
    expect(seriesOf(butte!, "ecmwf")[0]!.time.equals(seriesOf(f, "ecmwf")[0]!.time)).toBe(true);
  });

  /** Glenwood's slice (or `slice`) with `edit` applied to the locations of one of its bodies. */
  function editGlenwood(
    model: ModelName,
    kind: keyof ModelRaw,
    edit: (locs: Record<string, unknown>[]) => void,
    slice: ForecastRaw = fixtureSlice(GLENWOOD),
  ): ForecastRaw {
    const bodies = slice[model];
    const body = bodies?.[kind];
    if (bodies === undefined || body === undefined) throw new Error(`no ${model} ${kind}`);
    const locs = JSON.parse(body) as Record<string, unknown>[];
    edit(locs);
    return { ...slice, [model]: { ...bodies, [kind]: JSON.stringify(locs) } };
  }

  /** The hourly times of a location, moved by `seconds`, and cut to `[from, to)`. */
  function moveTimes(loc: Record<string, unknown> | undefined, seconds: number, from = 0, to?: number): void {
    const hourly = loc?.["hourly"] as RawSeries | undefined;
    if (hourly === undefined) throw new Error("no hourly");
    for (const [name, values] of Object.entries(hourly)) {
      const cut = values.slice(from, to);
      hourly[name] = name === "time" ? cut.map((t) => (t ?? 0) + seconds) : cut;
    }
  }

  it("aRingPointWithOtherHoursGetsItsOwnTimesJoinedByInstant", () => {
    // Across a zone line, a ring point's dates start at another hour. Its winds keep their own
    // times, in the site's zone, and match the site's hours by instant.
    for (const model of ["rrfs", "ecmwf"] as const) {
      // Each model as the ring model: RRFS with both models, ECMWF alone. GFS never is.
      const base = model === "rrfs" ? fixtureSlice(GLENWOOD) : glenwoodECMWFOnly();
      const raw = editGlenwood(model, "neighbors", (locs) => moveTimes(locs[2], 3600), base);
      const f = parseSiteForecasts(raw, recordedSites[0]!)[0]!;
      expect(f.ring?.model).toBe(model);
      const shifted = f.ring?.neighbors[1]!.winds ?? [];
      expect(shifted[0]!.time).not.toBe(seriesOf(f, "ecmwf")[1]!.time);
      expect(shifted[0]!.time.toString()).toBe(seriesOf(f, "ecmwf")[1]!.time.toString());
      expect(f.ring?.neighbors[0]!.winds[0]!.time).toBe(seriesOf(f, "ecmwf")[0]!.time);
    }
  });

  it("rrfsWithOtherHoursThanECMWFGetsItsOwnTimes", () => {
    // RRFS answers in its own response, so its hours can differ from ECMWF's: shorter here (its
    // first 18 hours), and an hour later. Each hour keeps its own time, and matches ECMWF's by instant.
    const shorter = (locs: Record<string, unknown>[]) => moveTimes(locs[0], 0, 0, 18);
    const later = (locs: Record<string, unknown>[]) => moveTimes(locs[0], 3600);
    for (const [edit, firstECMWFHour, length] of [
      [shorter, 0, 18],
      [later, 1, 48],
    ] as const) {
      const surfaceEdited = editGlenwood("rrfs", "surface", edit);
      const rrfs = surfaceEdited.rrfs!;
      const locs = JSON.parse(rrfs.levels) as Record<string, unknown>[];
      edit(locs);
      const raw = { ...surfaceEdited, rrfs: { ...rrfs, levels: JSON.stringify(locs) } };
      const f = parseSiteForecasts(raw, recordedSites[0]!)[0]!;
      const whole = parsed()[0]!;
      expect(seriesOf(f, "ecmwf")).toHaveLength(48);
      expect(seriesOf(f, "rrfs")).toHaveLength(length);
      expect(seriesOf(f, "rrfs")[0]!.time.toString()).toBe(seriesOf(f, "ecmwf")[firstECMWFHour]!.time.toString());
      expect(seriesOf(f, "rrfs")[0]!.time.timeZoneId).toBe(DENVER);
      // The values stay with their own hours.
      expect(seriesOf(f, "rrfs").map((h) => h.windMph)).toEqual(seriesOf(whole, "rrfs").slice(0, length).map((h) => h.windMph));
      // Only identical hours share ECMWF's instances.
      expect(seriesOf(f, "rrfs")[0]!.time).not.toBe(seriesOf(f, "ecmwf")[firstECMWFHour]!.time);
    }
  });

  it("rrfsInAnotherZoneIsBuiltInEcmwfsZone", () => {
    const toLA = (locs: Record<string, unknown>[]) => {
      locs[0]!["timezone"] = "America/Los_Angeles";
      locs[0]!["utc_offset_seconds"] = -28800;
    };
    const surface = editGlenwood("rrfs", "surface", toLA);
    const rrfs = surface.rrfs!;
    const levels = JSON.parse(rrfs.levels) as Record<string, unknown>[];
    toLA(levels);
    const otherZone = { ...surface, rrfs: { ...rrfs, levels: JSON.stringify(levels) } };
    const f = parseSiteForecasts(otherZone, recordedSites[0]!)[0]!;
    const whole = parsed()[0]!;
    expect(seriesOf(f, "rrfs")).toHaveLength(seriesOf(whole, "rrfs").length);
    expect(new Set(seriesOf(f, "rrfs").map((h) => h.time.timeZoneId))).toEqual(new Set([DENVER]));
    expect(seriesOf(f, "rrfs").map((h) => h.time.epochMilliseconds)).toEqual(seriesOf(whole, "rrfs").map((h) => h.time.epochMilliseconds));
  });

  it("rrfsWithOtherLevelsHoursIsUnexpectedShape", () => {
    const otherHours = editGlenwood("rrfs", "levels", (locs) => moveTimes(locs[0], 3600));
    expect(shapeError(() => parseSiteForecasts(otherHours, recordedSites[0]!)).detail).toBe(
      "rrfs point location 0 has different times in the surface and levels responses",
    );
  });

  it("aMissingInvalidOrMismatchedZoneIsUnexpectedShape", () => {
    const site = recordedSites[0]!;
    // Glenwood's slice with GFS's bodies too, so every model's zone is checked.
    const slice: ForecastRaw = { ...fixtureSlice(GLENWOOD), gfs: fixtureSliceWithRings(GLENWOOD).gfs! };
    for (const model of MODEL_NAMES) {
      const edit = (kind: keyof ModelRaw, change: (locs: Record<string, unknown>[]) => void) =>
        editGlenwood(model, kind, change, slice);
      const missing = edit("surface", (locs) => {
        delete locs[0]!["timezone"];
      });
      expect(shapeError(() => parseSiteForecasts(missing, site)).detail).toContain("timezone");
      const invalid = edit("surface", (locs) => {
        locs[0]!["timezone"] = "Mars/Base";
      });
      expect(shapeError(() => parseSiteForecasts(invalid, site)).detail).toContain("timezone");
      const notAString = edit("surface", (locs) => {
        locs[0]!["timezone"] = 7;
      });
      expect(shapeError(() => parseSiteForecasts(notAString, site)).detail).toContain("timezone");
      const mismatched = edit("levels", (locs) => {
        locs[0]!["timezone"] = "America/Los_Angeles";
      });
      expect(shapeError(() => parseSiteForecasts(mismatched, site)).detail).toContain("time zones");
      const levelsMissing = edit("levels", (locs) => {
        delete locs[0]!["timezone"];
      });
      expect(shapeError(() => parseSiteForecasts(levelsMissing, site)).detail).toContain("time zones");
    }
  });

  it("apiErrorBodyThrowsApiError", () => {
    const body = '{"error":true,"reason":"Latitude must be in range of -90 to 90"}';
    const bodies = { surface: body, levels: body, neighbors: body };
    for (const raw of [{ ecmwf: bodies }, { ecmwf: fixtureSlice(GLENWOOD).ecmwf!, rrfs: bodies }]) {
      try {
        parseSiteForecasts(raw, recordedSites[0]!);
        throw new Error("expected throw");
      } catch (e) {
        expect(e).toBeInstanceOf(OpenMeteoError);
        expect((e as OpenMeteoError).kind).toBe("api");
        expect((e as OpenMeteoError).detail).toBe("Latitude must be in range of -90 to 90");
      }
    }
  });

  it("wrongElementCountInAnyBodyIsUnexpectedShape", () => {
    // Both models carry a ring here, so each model's neighbor body is checked.
    const glenwood = glenwoodWithBothRings();
    const site = recordedSites[0]!;
    const detail = (raw: ForecastRaw, own: Launch[] = site): string => shapeError(() => parseSiteForecasts(raw, own)).detail;
    // One site of all three launches: 3 points (they are far apart in elevation).
    expect(detail(glenwood, launches)).toBe(
      "expected 3 surface, 3 levels and 5 neighbor locations from rrfs, got 1, 1 and 5",
    );
    // A model without a ring is held to no neighbor locations.
    expect(detail({ ecmwf: fixtureSlice(GLENWOOD).ecmwf! }, launches)).toBe(
      "expected 3 surface, 3 levels and 0 neighbor locations from ecmwf, got 1, 1 and 0",
    );
    for (const model of ["rrfs", "ecmwf"] as const) {
      const bodies = glenwood[model]!;
      const edited = (part: Partial<ModelRaw>): ForecastRaw => ({ ...glenwood, [model]: { ...bodies, ...part } });
      expect(detail(edited({ surface: locationsBody(2) }))).toBe(
        `expected 1 surface, 1 levels and 5 neighbor locations from ${model}, got 2, 1 and 5`,
      );
      expect(detail(edited({ levels: locationsBody(0) }))).toBe(
        `expected 1 surface, 1 levels and 5 neighbor locations from ${model}, got 1, 0 and 5`,
      );
      expect(detail(edited({ neighbors: locationsBody(4) }))).toBe(
        `expected 1 surface, 1 levels and 5 neighbor locations from ${model}, got 1, 1 and 4`,
      );
      const err = shapeError(() => parseSiteForecasts(edited({ surface: "nonsense" }), site));
      expect(err.detail).toBe("body is not valid JSON");
      expect(err.cause).toBeDefined();
      expect(detail(edited({ levels: "nonsense" }))).toBe("body is not valid JSON");
    }
  });

  it("differentSurfaceAndLevelsTimesAreUnexpectedShape", () => {
    const surface = '[{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400]}}]';
    const one = [launches[0]!];
    const parse = (levels: string): unknown => parseSiteForecasts({ ecmwf: { ...oneModel(surface), levels } }, one);
    parse('[{"timezone":"America/Denver","hourly":{"time":[1794034800,1794038400]}}]');
    for (const times of ["[1794034800,1794042000]", "[1794034800]", "[1794034800,1794038400,1794042000]"]) {
      const err = shapeError(() => parse(`[{"timezone":"America/Denver","hourly":{"time":${times}}}]`));
      expect(err.detail).toBe("ecmwf point location 0 has different times in the surface and levels responses");
    }
  });

  it("everyHourFieldComesFromTheMatchingModelAndBody", () => {
    // Every model x variable x point has its own value, so a field read from the wrong model, the
    // wrong body or the wrong point can't pass. The site's launches are 2,000 ft apart: two points.
    const site = [launch("x/upper", 39.0, -106.0, 10000), launch("x/lower", 39.0, -106.0, 8000)];
    const hours = "[1794034800,1794038400]";
    const surface = (base: number) => `[
      {"timezone":"America/Denver","hourly":{"time":${hours},
        "wind_speed_10m":[${base + 1},${base + 2}],"temperature_2m":[${base + 11},${base + 12}],
        "precipitation":[${base + 0.1},${base + 0.2}]}},
      {"timezone":"America/Denver","hourly":{"time":${hours},
        "wind_speed_10m":[${base + 101},${base + 102}],"temperature_2m":[${base + 111},${base + 112}],
        "precipitation":[${base + 1.1},${base + 1.2}]}}]`;
    const levels = (base: number) => `[
      {"timezone":"America/Denver","hourly":{"time":${hours},"wind_speed_700hPa":[${base + 51},${base + 52}]}},
      {"timezone":"America/Denver","hourly":{"time":${hours},"wind_speed_700hPa":[${base + 151},${base + 152}]}}]`;
    const model = (base: number): ModelRaw => ({ surface: surface(base), levels: levels(base), neighbors: locationsBody(5) });
    const [upper, lower] = parseSiteForecasts({ ecmwf: model(0), rrfs: model(1000) }, site);
    const t0 = 1794034800_000;
    const t1 = 1794038400_000;
    expect([seriesOf(upper!, "ecmwf")[0]!.time, seriesOf(upper!, "ecmwf")[1]!.time, seriesOf(upper!, "rrfs")[0]!.time, seriesOf(upper!, "rrfs")[1]!.time].map((t) => t.epochMilliseconds)).toEqual(
      [t0, t1, t0, t1],
    );
    expect(seriesOf(upper!, "ecmwf")[0]).toMatchObject({ windMph: 1, tempC: 11, precipMm: 0.1, levels: { 700: { windMph: 51 } } });
    expect(seriesOf(upper!, "ecmwf")[1]).toMatchObject({ windMph: 2, tempC: 12, precipMm: 0.2, levels: { 700: { windMph: 52 } } });
    expect(seriesOf(upper!, "rrfs")[0]).toMatchObject({ windMph: 1001, tempC: 1011, precipMm: 1000.1, levels: { 700: { windMph: 1051 } } });
    expect(seriesOf(upper!, "rrfs")[1]).toMatchObject({ windMph: 1002, tempC: 1012, precipMm: 1000.2, levels: { 700: { windMph: 1052 } } });
    expect(seriesOf(lower!, "ecmwf")[1]).toMatchObject({ windMph: 102, tempC: 112, precipMm: 1.2, levels: { 700: { windMph: 152 } } });
    expect(seriesOf(lower!, "rrfs")[0]).toMatchObject({ windMph: 1101, tempC: 1111, precipMm: 1001.1, levels: { 700: { windMph: 1151 } } });
    expect(seriesOf(upper!, "ecmwf")[0]!.gustMph).toBeUndefined();
  });

  it("aSiteWithNoRRFSHasNoRRFSSeriesAndECMWFsRing", () => {
    const [f] = parseSiteForecasts(glenwoodECMWFOnly(), recordedSites[0]!);
    expect(f!.series.rrfs).toBeUndefined();
    expect(seriesOf(f!, "ecmwf")).toHaveLength(48);
    expect(f!.ring?.model).toBe("ecmwf");
    expect(f!.ring?.center).toHaveLength(48);
    expect(f!.ring?.neighbors.map((n) => [n.bearingDeg, n.winds.length])).toEqual([
      [0, 48],
      [90, 48],
      [180, 48],
      [270, 48],
    ]);
    // ECMWF's series are as with RRFS.
    expect(zeroSign(seriesOf(f!, "ecmwf"))).toEqual(zeroSign(seriesOf(parsed()[0], "ecmwf")));
  });

  it("aSiteWhoseRingModelHasNoRingHasNone", () => {
    // RRFS had no data for a site it was the ring model of: ECMWF was fetched without a ring.
    const [f] = parseSiteForecasts({ ecmwf: fixtureSlice(GLENWOOD).ecmwf! }, recordedSites[0]!);
    expect(seriesOf(f, "ecmwf")).toHaveLength(48);
    expect(f!.ring).toBeUndefined();
  });

  it("theRingIsTheRingModelsWhenSeveralModelsCarryOne", () => {
    const [f] = parseSiteForecasts(glenwoodWithBothRings(), recordedSites[0]!);
    expect(f!.ring?.model).toBe("rrfs");
    expect(zeroSign(f!.ring)).toEqual(zeroSign(parsed()[0]!.ring));
  });

  it("aSingleObjectBodyIsOneLocation", () => {
    // The outside recording's surface and levels bodies are bare objects, as Open-Meteo answers one location.
    expect(Array.isArray(JSON.parse(RECORDED_OUTSIDE.surface))).toBe(false);
    expect(Array.isArray(JSON.parse(RECORDED_OUTSIDE.levels))).toBe(false);
    const [f] = parseSiteForecasts({ ecmwf: RECORDED_OUTSIDE }, outside());
    expect(f!.launchID).toBe(outside()[0]!.id);
    expect(f!.series.rrfs).toBeUndefined();
    expect(seriesOf(f!, "ecmwf")).toHaveLength(48);
    expect(seriesOf(f!, "ecmwf").every((h) => h.windMph !== undefined && h.precipMm !== undefined)).toBe(true);
    expect(seriesOf(f!, "ecmwf").every((h) => h.levels[700]?.windMph !== undefined)).toBe(true);
    expect(seriesOf(f!, "ecmwf")[0]!.time.timeZoneId).toBe("America/Bogota");
    expect(f!.days).toHaveLength(2);
    expect(f!.ring?.model).toBe("ecmwf");
    expect(f!.ring?.center).toHaveLength(48);
  });

  it("fetchRoundTripWithStubTransport", async () => {
    const requested: string[] = [];
    const transport = bodiesTransport(recordedBodies(), requested);
    const result = await fetchParsed(recordedSites, { dates: RECORDED_DATES, transport });
    expect(requested).toEqual(loadURLs);
    // The sites are in RRFS's area, so only RRFS's ring is asked for.
    expect(requested).not.toContain(recordedURLs.ecmwf.neighbors);
    expect(result.forecasts).toHaveLength(3);
    // One slice per site, each parsing as the whole load does.
    expect(result.raw).toEqual(recordedIds.map((id) => fixtureSlice(id)));
    expect(zeroSign(result.forecasts)).toEqual(zeroSign(parsed()));
  });

  it("eachSiteIsAskedOnlyForItsModelsAndItsRingOnlyWithItsRingModel", async () => {
    // Glenwood asks for ECMWF alone (no ring), Crested Butte for RRFS with its ring, and Boulder for
    // both with RRFS's ring, as a load does when only some of a site's models are stale.
    const [glenwood, butte, boulder] = recordedSites as [Launch[], Launch[], Launch[]];
    const requests = [
      { launches: glenwood, models: ["ecmwf"], ring: undefined },
      { launches: butte, models: ["rrfs"], ring: "rrfs" },
      { launches: boulder, models: ["ecmwf", "rrfs"], ring: "rrfs" },
    ] as const;
    const join = (ids: readonly string[], model: ModelName, kind: keyof ModelRaw): string =>
      JSON.stringify(ids.flatMap((id) => JSON.parse(fixtureSlice(id)[model]?.[kind] ?? "") as unknown[]));
    const ecmwfURLs = requestURLs("ecmwf", [glenwood, boulder], RECORDED_DATES);
    const rrfsURLs = requestURLs("rrfs", [butte, boulder], RECORDED_DATES);
    const bodies = new Map([
      [ecmwfURLs.surface, join([GLENWOOD, BOULDER], "ecmwf", "surface")],
      [ecmwfURLs.levels, join([GLENWOOD, BOULDER], "ecmwf", "levels")],
      ...KINDS.map((kind) => [rrfsURLs[kind], join([BUTTE, BOULDER], "rrfs", kind)] as const),
    ]);
    const requested: string[] = [];
    const result = await fetchForecasts(requests, { dates: RECORDED_DATES, transport: bodiesTransport(bodies, requested) });
    expect(requested).toEqual([...KINDS.map((kind) => rrfsURLs[kind]), ecmwfURLs.surface, ecmwfURLs.levels]);
    expect(result).toEqual([
      { raw: { ecmwf: fixtureSlice(GLENWOOD).ecmwf }, noData: [] },
      { raw: { rrfs: fixtureSlice(BUTTE).rrfs }, noData: [] },
      { raw: fixtureSlice(BOULDER), noData: [] },
    ]);
  });

  it("aBatchOutsideRRFSsAreaSendsNoRRFSRequest", async () => {
    // ECMWF and GFS, with ECMWF's ring: the finer of the two.
    const requested: string[] = [];
    const bodies = new Map([
      [outsideSurfaceURL.trim(), RECORDED_OUTSIDE.surface],
      [outsideLevelsURL.trim(), RECORDED_OUTSIDE.levels],
      [outsideNeighborsURL.trim(), RECORDED_OUTSIDE.neighbors],
      [outsideGfsSurfaceURL.trim(), RECORDED_OUTSIDE_GFS.surface],
      [outsideGfsLevelsURL.trim(), RECORDED_OUTSIDE_GFS.levels],
    ]);
    const result = await fetchParsed([outside()], { dates: RECORDED_DATES, transport: bodiesTransport(bodies, requested) });
    expect(requested).toEqual([...bodies.keys()]);
    expect(result.raw).toEqual([fixtureSlice(outsideSite().id)]);
    expect(result.raw[0]).not.toHaveProperty("rrfs");
    expect(
      result.forecasts.map((f) => [f.series.rrfs, seriesOf(f, "ecmwf").length, seriesOf(f, "gfs").length, f.ring?.model]),
    ).toEqual([[undefined, 48, 48, "ecmwf"]]);
    expect(seriesOf(result.forecasts[0], "gfs")[0]!.time.timeZoneId).toBe("America/Bogota");
  });

  it("aMixedBatchAsksRRFSForTheSitesInItsAreaOnlyAndEachModelForItsRingSites", async () => {
    // Out, in, out: the RRFS requests hold only the middle site, ECMWF's neighbor request only the
    // outer two (its ring sites), and each slice lands on its site.
    const sites = [outside(), recordedSites[0]!, outside().map((l) => ({ ...l, id: `${l.id}-again` }))];
    const outsideECMWF = fixtureSlice(outsideSite().id).ecmwf!;
    const outsideGFS = fixtureSlice(outsideSite().id).gfs!;
    const glenwood = fixtureSlice(GLENWOOD);
    const join = (parts: readonly (string | undefined)[]): string =>
      JSON.stringify(parts.flatMap((p) => JSON.parse(p ?? "") as unknown[]));
    const ecmwfParts = [outsideECMWF, glenwood.ecmwf!, outsideECMWF];
    const ecmwfURLs = {
      surface: surfaceRequestURL("ecmwf", sites, RECORDED_DATES),
      levels: levelsRequestURL("ecmwf", sites, RECORDED_DATES),
      neighbors: neighborRequestURL("ecmwf", [sites[0]!, sites[2]!], RECORDED_DATES),
    };
    const rrfsURLs = requestURLs("rrfs", [recordedSites[0]!], RECORDED_DATES);
    const gfsURLs = {
      surface: surfaceRequestURL("gfs", [sites[0]!, sites[2]!], RECORDED_DATES),
      levels: levelsRequestURL("gfs", [sites[0]!, sites[2]!], RECORDED_DATES),
    };
    const bodies = new Map([
      [ecmwfURLs.surface, join(ecmwfParts.map((p) => p.surface))],
      [ecmwfURLs.levels, join(ecmwfParts.map((p) => p.levels))],
      [ecmwfURLs.neighbors, join([outsideECMWF.neighbors, outsideECMWF.neighbors])],
      ...KINDS.map((kind) => [rrfsURLs[kind], glenwood.rrfs![kind]!] as const),
      [gfsURLs.surface, join([outsideGFS.surface, outsideGFS.surface])],
      [gfsURLs.levels, join([outsideGFS.levels, outsideGFS.levels])],
    ]);
    const requested: string[] = [];
    const result = await fetchParsed(sites, { dates: RECORDED_DATES, transport: bodiesTransport(bodies, requested) });
    expect(requested).toEqual([
      ...KINDS.map((k) => rrfsURLs[k]),
      ...KINDS.map((k) => ecmwfURLs[k]),
      gfsURLs.surface,
      gfsURLs.levels,
    ]);
    expect(queryParam(rrfsURLs.surface, "latitude")).toBe("39.5428");
    expect((queryParam(rrfsURLs.neighbors, "latitude") ?? "").split(",")).toHaveLength(5);
    expect((queryParam(ecmwfURLs.surface, "latitude") ?? "").split(",")).toEqual(["4.4763", "39.5428", "4.4763"]);
    const ecmwfRing = (queryParam(ecmwfURLs.neighbors, "latitude") ?? "").split(",");
    expect(ecmwfRing).toHaveLength(10);
    expect([ecmwfRing[0], ecmwfRing[5]]).toEqual(["4.4763", "4.4763"]);

    const outsideRaw = { ecmwf: outsideECMWF, gfs: outsideGFS };
    expect(result.raw).toEqual([outsideRaw, glenwood, outsideRaw]);
    expect(result.forecasts.map((f) => [f.launchID, f.series.rrfs?.length, f.ring?.model])).toEqual([
      [sites[0]![0]!.id, undefined, "ecmwf"],
      [sites[1]![0]!.id, 48, "rrfs"],
      [sites[2]![0]!.id, undefined, "ecmwf"],
    ]);
    expect(zeroSign(result.forecasts[1])).toEqual(zeroSign(parsed()[0]));
    const [outsideParsed] = parseSiteForecasts({ ecmwf: RECORDED_OUTSIDE }, outside());
    expect(zeroSign(result.forecasts[2]!.ring)).toEqual(zeroSign(outsideParsed!.ring));
    expect(seriesOf(result.forecasts[0]!, "ecmwf")[0]!.time.timeZoneId).toBe("America/Bogota");
  });

  it("anRRFSResponseForTheWrongNumberOfLocationsIsUnexpectedShape", async () => {
    const bodies = recordedBodies();
    bodies.set(recordedURLs.rrfs.surface, locationsBody(2));
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: bodiesTransport(bodies) }));
    expect(err.kind).toBe("unexpectedShape");
    expect(err.detail).toBe("expected 3 surface, 3 levels and 15 neighbor locations from rrfs, got 2, 3 and 15");
  });

  it("fetchHonorsBaseURL", async () => {
    const requested: string[] = [];
    const transport: Transport = (url) => {
      requested.push(url);
      return Promise.resolve({ status: 500, body: "" });
    };
    await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport, baseURL: "http://localhost:9/" }));
    expect(requested).toHaveLength(loadURLs.length);
    expect(requested.every((u) => u.startsWith("http://localhost:9/v1/forecast?"))).toBe(true);
  });

  it("anyOneRequestFailingFailsTheFetch", async () => {
    const bodies = recordedBodies();
    for (const failing of loadURLs) {
      const transport: Transport = (url) =>
        Promise.resolve(
          url === failing ? { status: 503, body: "busy" } : { status: 200, body: bodies.get(url) ?? "" },
        );
      const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
      expect(err.status).toBe(503);
    }
  });

  it("anRRFS400FailsTheFetch", async () => {
    // Only "No data is available" is excepted; any other RRFS 400 fails the batch.
    const bodies = recordedBodies();
    const transport: Transport = (url) =>
      Promise.resolve(
        url === recordedURLs.rrfs.levels
          ? { status: 400, body: '{"error":true,"reason":"Cannot initialize WeatherVariable from invalid String value"}' }
          : { status: 200, body: bodies.get(url) ?? "" },
      );
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.kind).toBe("api");
    expect(err.detail).toBe("Cannot initialize WeatherVariable from invalid String value");
  });

  describe("RRFS no data", () => {
    afterEach(() => vi.restoreAllMocks());

    const NO_DATA = '{"error":true,"reason":"No data is available for this location"}';

    /** The recorded bodies, with `failing` URLs answered by `answer` instead. */
    function failing(urls: readonly string[], answer: TransportResponse): Transport {
      const bodies = recordedBodies();
      return (url) => Promise.resolve(urls.includes(url) ? answer : { status: 200, body: bodies.get(url) ?? "" });
    }
    const noData: TransportResponse = { status: 400, body: NO_DATA };
    const allRRFS = KINDS.map((kind) => recordedURLs.rrfs[kind]);

    it("aDroppedSurfaceRequestLoadsWithECMWFOnly", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const transport = failing([recordedURLs.rrfs.surface], noData);
      const result = await fetchParsed(recordedSites, { dates: RECORDED_DATES, transport });
      expect(result.raw.every((slice) => !("rrfs" in slice))).toBe(true);
      // Each site says RRFS had no data, and so does each of its forecasts.
      expect(result.noData).toEqual([["rrfs"], ["rrfs"], ["rrfs"]]);
      expect(result.forecasts.map((f) => f.noData)).toEqual([["rrfs"], ["rrfs"], ["rrfs"]]);
      expect(result.forecasts).toHaveLength(3);
      // RRFS was their ring model, so they have no ring: no ECMWF ring request follows.
      expect(result.forecasts.map((f) => [f.series.rrfs, f.ring])).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
      ]);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("3"));
    });

    it("allThreeRRFSRequestsWithNoDataLoadWithECMWFOnly", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const result = await fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: failing(allRRFS, noData) });
      expect(result.raw.every((slice) => !("rrfs" in slice))).toBe(true);
      expect(result.forecasts.every((f) => f.series.rrfs === undefined && f.ring === undefined)).toBe(true);
      expect(result.forecasts.every((f) => seriesOf(f, "ecmwf").length > 0)).toBe(true);
    });

    it("noDataPlusAnotherRRFSFailureFails", async () => {
      const bodies = recordedBodies();
      const transport: Transport = (url) =>
        Promise.resolve(
          url === recordedURLs.rrfs.surface
            ? { status: 400, body: NO_DATA }
            : url === recordedURLs.rrfs.levels
              ? { status: 502, body: "" }
              : { status: 200, body: bodies.get(url) ?? "" },
        );
      const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
      expect(err.status).toBe(502);
    });

    it("noDataPlusAnECMWFFailureFailsWithTheECMWFError", async () => {
      const bodies = recordedBodies();
      const transport: Transport = (url) =>
        Promise.resolve(
          url === recordedURLs.rrfs.surface
            ? { status: 400, body: NO_DATA }
            : url === recordedURLs.ecmwf.levels
              ? { status: 502, body: "" }
              : { status: 200, body: bodies.get(url) ?? "" },
        );
      const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
      expect(err.kind).toBe("http");
      expect(err.status).toBe(502);
    });

    it("noDataPlusA429ElsewhereIsThe429", async () => {
      const bodies = recordedBodies();
      const transport: Transport = (url) =>
        Promise.resolve(
          url === recordedURLs.rrfs.surface
            ? { status: 400, body: NO_DATA }
            : url === recordedURLs.ecmwf.levels
              ? { status: 429, body: "{}" }
              : { status: 200, body: bodies.get(url) ?? "" },
        );
      const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
      expect(err.status).toBe(429);
    });
  });

  it("anECMWFFailureFailsTheFetchWhenRRFSSucceeds", async () => {
    const bodies = recordedBodies();
    const transport: Transport = (url) =>
      Promise.resolve(url === recordedURLs.ecmwf.levels ? { status: 502, body: "" } : { status: 200, body: bodies.get(url) ?? "" });
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.status).toBe(502);
  });

  it("fetchMapsHTTPAndAPIErrors", async () => {
    const server: Transport = () => Promise.resolve({ status: 503, body: "busy" });
    const http = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: server }));
    expect(http.kind).toBe("http");
    expect(http.status).toBe(503);

    const api: Transport = () =>
      Promise.resolve({ status: 400, body: '{"error":true,"reason":"nope"}' });
    const apiErr = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: api }));
    expect(apiErr.kind).toBe("api");
    expect(apiErr.detail).toBe("nope");
  });

  it("rateLimitWithErrorJSONIsHTTP429", async () => {
    const limited: Transport = () =>
      Promise.resolve({ status: 429, body: '{"error":true,"reason":"Too many requests"}' });
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: limited }));
    expect(err.kind).toBe("http");
    expect(err.status).toBe(429);
    expect(err.message).toContain("429");
    expect(err.detail).toBe("Too many requests");
  });

  it("rateLimitKeepsTheReasonAndItsScope", async () => {
    const cases: [string, "minute" | "long"][] = [
      ["Daily API request limit exceeded. Please try again tomorrow.", "long"],
      ["Hourly API request limit exceeded. Please try again in the next hour.", "long"],
      ["Minutely API request limit exceeded. Please try again in one minute.", "minute"],
      ["Too many concurrent requests", "minute"],
    ];
    for (const [reason, scope] of cases) {
      const transport: Transport = () =>
        Promise.resolve({ status: 429, body: JSON.stringify({ error: true, reason }) });
      const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
      expect(err.status).toBe(429);
      expect(err.detail).toBe(reason);
      expect(rateLimitScope(err)).toBe(scope);
    }
  });

  it("rateLimitWithoutAJSONBodyIsRequestFailedAndMinutely", async () => {
    const transport: Transport = () => Promise.resolve({ status: 429, body: "<html>slow down</html>" });
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.status).toBe(429);
    expect(err.detail).toBe("request failed");
    expect(rateLimitScope(err)).toBe("minute");
  });

  it("a429WinsOverAnEarlierFailureInTheSameFetch", async () => {
    const bodies = recordedBodies();
    const transport: Transport = (url) => {
      if (url === recordedURLs.ecmwf.levels) return Promise.resolve({ status: 503, body: "busy" });
      if (url === recordedURLs.ecmwf.surface) {
        return new Promise((resolve) => setTimeout(() => resolve({ status: 429, body: "" }), 5));
      }
      return Promise.resolve({ status: 200, body: bodies.get(url) ?? "" });
    };
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.status).toBe(429);
  });

  it("a429OnAnRRFSRequestWinsAmongTheBatchsRequests", async () => {
    const bodies = recordedBodies();
    const transport: Transport = (url) => {
      if (url === recordedURLs.ecmwf.surface) return Promise.resolve({ status: 503, body: "busy" });
      if (url === recordedURLs.rrfs.neighbors) return Promise.resolve({ status: 429, body: "" });
      return Promise.resolve({ status: 200, body: bodies.get(url) ?? "" });
    };
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.status).toBe(429);
  });

  it("a429BeatsATimeoutInTheSameFetch", async () => {
    const bodies = recordedBodies();
    const transport: Transport = (url) => {
      if (url === recordedURLs.ecmwf.surface) return Promise.reject(new DOMException("x", "TimeoutError"));
      if (url === recordedURLs.ecmwf.levels) return Promise.resolve({ status: 429, body: "" });
      return Promise.resolve({ status: 200, body: bodies.get(url) ?? "" });
    };
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport }));
    expect(err.status).toBe(429);
  });

  it("withoutA429TheFirstFailureInRequestOrderWins", async () => {
    const bodies = recordedBodies();
    const failing = (failures: ReadonlyMap<string, number>): Transport => (url) => {
      const status = failures.get(url);
      return Promise.resolve(status === undefined ? { status: 200, body: bodies.get(url) ?? "" } : { status, body: "" });
    };
    const order = async (failures: [string, number][]) =>
      (await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: failing(new Map(failures)) }))).status;
    expect(await order([[recordedURLs.ecmwf.levels, 502], [recordedURLs.ecmwf.surface, 503]])).toBe(503);
    // RRFS's requests come before ECMWF's.
    expect(await order([[recordedURLs.rrfs.surface, 504], [recordedURLs.ecmwf.levels, 502]])).toBe(504);
    expect(await order([[recordedURLs.ecmwf.surface, 503], [recordedURLs.rrfs.levels, 502]])).toBe(502);
    expect(await order([[recordedURLs.rrfs.neighbors, 502], [recordedURLs.rrfs.surface, 504]])).toBe(504);
  });

  it("errorJSONWithStatus200StillThrowsApi", async () => {
    const odd: Transport = () =>
      Promise.resolve({ status: 200, body: '{"error":true,"reason":"odd"}' });
    const err = await rejection(fetchParsed(recordedSites, { dates: RECORDED_DATES, transport: odd }));
    expect(err.kind).toBe("api");
    expect(err.status).toBeUndefined();
  });

  it("theSlicesHoldEachSitesOwnLocations", () => {
    for (const [i, id] of recordedIds.entries()) {
      const slice = fixtureSlice(id);
      // A load of the recorded days asks for RRFS and ECMWF, not GFS.
      expect(Object.keys(slice)).toEqual(["rrfs", "ecmwf"]);
      for (const model of ["rrfs", "ecmwf"] as const) {
        const bodies = slice[model]!;
        // Re-serializing writes the recording's -0 as 0, which is the same number.
        expect(JSON.parse(bodies.surface)).toEqual(zeroSign([(JSON.parse(RECORDED[model].surface) as unknown[])[i]]));
        expect(JSON.parse(bodies.levels)).toHaveLength(1);
        // Only RRFS, the recorded sites' ring model, has the ring.
        if (model === "rrfs") expect(JSON.parse(bodies.neighbors ?? "")).toHaveLength(NEIGHBOR_POINTS_PER_SITE);
        else expect(bodies).not.toHaveProperty("neighbors");
      }
    }
  });

  it("parsedValuesComeFromTheMatchingRawElements", () => {
    const forecasts = parsed();
    const at = (s: RawSeries | undefined, key: string, i: number): number | undefined =>
      s?.[key]?.[i] ?? undefined;
    const raw = (model: "rrfs" | "ecmwf", kind: keyof ModelRaw) => rawHourly(RECORDED[model][kind]);
    forecasts.forEach((f, li) => {
      for (const i of [0, 14, 47]) {
        const es = raw("ecmwf", "surface")[li];
        const el = raw("ecmwf", "levels")[li];
        const rs = raw("rrfs", "surface")[li];
        const rl = raw("rrfs", "levels")[li];
        expect(seriesOf(f, "ecmwf")[i]!.blhM).toBe(at(es, "boundary_layer_height", i));
        expect(seriesOf(f, "ecmwf")[i]!.windMph).toBe(at(es, "wind_speed_10m", i));
        expect(seriesOf(f, "ecmwf")[i]!.levels[700]?.heightM).toBe(at(el, "geopotential_height_700hPa", i));
        expect(seriesOf(f, "ecmwf")[i]!.levels[500]?.windDir).toBe(at(el, "wind_direction_500hPa", i));
        expect(seriesOf(f, "rrfs")[i]!.gustMph).toBe(at(rs, "wind_gusts_10m", i));
        expect(seriesOf(f, "rrfs")[i]!.levels[600]?.tempC).toBe(at(rl, "temperature_600hPa", i));
        const rc = raw("rrfs", "neighbors")[li * 5];
        expect(f.ring?.center[i]!.windMph).toBe(at(rc, "wind_speed_10m", i));
        expect(f.ring?.center[i]!.windDir).toBe(at(rc, "wind_direction_10m", i));
        expect(f.ring?.neighbors).toHaveLength(4);
        f.ring?.neighbors.forEach((n, b) => {
          expect(n.winds[i]!.windMph).toBe(at(raw("rrfs", "neighbors")[li * 5 + 1 + b], "wind_speed_10m", i));
          expect(n.winds[i]!.windDir).toBe(at(raw("rrfs", "neighbors")[li * 5 + 1 + b], "wind_direction_10m", i));
        });
      }
    });
    // Launches genuinely differ, so a wrong index mapping could not pass by coincidence.
    expect(seriesOf(forecasts[0]!, "ecmwf")[14]!.levels[700]?.heightM).not.toBe(
      seriesOf(forecasts[1]!, "ecmwf")[14]!.levels[700]?.heightM,
    );
    // And so do the models.
    expect(seriesOf(forecasts[0]!, "ecmwf").map((h) => h.windMph)).not.toEqual(seriesOf(forecasts[0]!, "rrfs").map((h) => h.windMph));
  });

  describe("layout of several sites", () => {
    // C has one launch. B's launches share a coordinate and are listed 8,930, 10,400 and 9,400 ft:
    // the anchor is listed second, 9,400 is exactly 1,000 ft below it, and 8,930 gets its own point.
    // A's two launches share A's one point. Requested as [C, B, A], so the site with two points
    // isn't first, the global points are C0, B0, B1, A0 and the rings start at 0, 5 and 10.
    const c = [launch("c/only", 40.1, -107.1, 7000)];
    const b = [
      launch("b/low", 38.2, -105.2, 8930),
      launch("b/top", 38.2, -105.2, 10400),
      launch("b/mid", 38.2, -105.2, 9400),
    ];
    const a = [launch("a/upper", 39.3, -106.3, 9000), launch("a/lower", 39.31, -106.31, 8500)];
    const sites = [c, b, a];
    /** Each launch's global point and its site's first neighbor, in parse order. */
    const expected = [
      { id: "c/only", point: 0, ring: 0 },
      { id: "b/low", point: 2, ring: 5 },
      { id: "b/top", point: 1, ring: 5 },
      { id: "b/mid", point: 1, ring: 5 },
      { id: "a/upper", point: 3, ring: 10 },
      { id: "a/lower", point: 3, ring: 10 },
    ];
    const hours = [1794034800, 1794038400];
    /** Location `n`'s value at hour `h`: ECMWF n * 100 + h, RRFS 50 more. */
    const enc = (n: number, model: ModelName, h: number): number => n * 100 + (model === "rrfs" ? 50 : 0) + h;
    const series = (n: number, model: ModelName): number[] => hours.map((_, h) => enc(n, model, h));
    const body = (count: number, location: (n: number) => object): string =>
      JSON.stringify(Array.from({ length: count }, (_, n) => location(n)));

    /** A model's bodies for the load. Only ECMWF's surface has the daylight. */
    const modelBodies = (model: ModelName): ModelRaw => ({
      surface: body(4, (n) => ({
        timezone: "America/Denver",
        hourly: { time: hours, temperature_2m: series(n, model), wind_speed_10m: series(n, model) },
        ...(model === "ecmwf" ? { daily: { sunrise: [n * 1000 + 1], sunset: [n * 1000 + 2] } } : {}),
      })),
      levels: body(4, (n) => ({
        timezone: "America/Denver",
        hourly: { time: hours, temperature_700hPa: series(n, model), wind_speed_700hPa: series(n, model) },
      })),
      neighbors: body(15, (n) => ({ hourly: { time: hours, wind_speed_10m: series(n, model) } })),
    });

    /** Fetches the layout's sites, with `edit` applied to each model's bodies. */
    const load = async (edit: (raw: ModelRaw) => ModelRaw = (raw) => raw) => {
      const bodies = new Map(
        MODEL_NAMES.flatMap((model) => {
          const urls = requestURLs(model, sites, RECORDED_DATES);
          const raw = edit(modelBodies(model));
          return KINDS.map((kind) => [urls[kind], raw[kind] ?? ""] as const);
        }),
      );
      return fetchParsed(sites, { dates: RECORDED_DATES, transport: bodiesTransport(bodies) });
    };

    it("eachLaunchGetsItsOwnPointAndItsSitesRing", async () => {
      const { forecasts } = await load();
      expect(forecasts.map((f) => f.launchID)).toEqual(expected.map((e) => e.id));
      forecasts.forEach((f, i) => {
        const { point, ring } = expected[i]!;
        // The sites' pair on the recorded days: RRFS and ECMWF.
        for (const model of ["rrfs", "ecmwf"] as const) {
          const own = series(point, model);
          expect(seriesOf(f, model).map((h) => h.tempC)).toEqual(own);
          expect(seriesOf(f, model).map((h) => h.windMph)).toEqual(own);
          expect(seriesOf(f, model).map((h) => h.levels[700]?.tempC)).toEqual(own);
          expect(seriesOf(f, model).map((h) => h.levels[700]?.windMph)).toEqual(own);
        }
        // The sites are in RRFS's area, so the ring is RRFS's.
        expect(f.ring?.model).toBe("rrfs");
        expect(f.ring?.center.map((h) => h.windMph)).toEqual(series(ring, "rrfs"));
        expect(f.ring?.neighbors).toHaveLength(4);
        f.ring?.neighbors.forEach((n, k) => {
          expect(n.winds.map((h) => h.windMph)).toEqual(series(ring + 1 + k, "rrfs"));
        });
        expect(f.days.map((d) => [d.sunrise.epochMilliseconds, d.sunset.epochMilliseconds])).toEqual([
          [(point * 1000 + 1) * 1000, (point * 1000 + 2) * 1000],
        ]);
      });
    });

    it("aSitesPointsShareTheSitesTimes", async () => {
      const { forecasts } = await load();
      // b/low is B's second point and b/top its first; A's launches share one point.
      const [, low, top, , upper, lower] = forecasts;
      seriesOf(low!, "ecmwf").forEach((h, i) => expect(h.time).toBe(seriesOf(top!, "ecmwf")[i]!.time));
      seriesOf(low!, "rrfs").forEach((h, i) => expect(h.time).toBe(seriesOf(top!, "ecmwf")[i]!.time));
      expect(low!.ring?.neighbors[0]!.winds[1]!.time).toBe(seriesOf(top!, "rrfs")[1]!.time);
      expect(seriesOf(upper!, "ecmwf")).toBe(seriesOf(lower!, "ecmwf"));
      expect(seriesOf(upper!, "rrfs")).toBe(seriesOf(lower!, "rrfs"));
      expect(seriesOf(upper!, "ecmwf")[0]!.time).not.toBe(seriesOf(top!, "ecmwf")[0]!.time);
    });

    it("aPointInAnotherZoneKeepsItsOwnTimes", async () => {
      // B's second point (global point 2) reports Los Angeles in both models, so its days start an hour later.
      type Loc = { timezone: string; hourly: Record<string, unknown> };
      const shift = (json: string): string => {
        const locs = JSON.parse(json) as Loc[];
        locs[2]!.timezone = "America/Los_Angeles";
        locs[2]!.hourly["time"] = hours.map((t) => t + 3600);
        return JSON.stringify(locs);
      };
      const { forecasts } = await load((raw) => ({ ...raw, surface: shift(raw.surface), levels: shift(raw.levels) }));
      const [, low, top] = forecasts;
      expect(seriesOf(low!, "ecmwf")[0]!.time.toString()).toBe("2026-11-07T00:00:00-08:00[America/Los_Angeles]");
      expect(seriesOf(low!, "rrfs")[0]!.time.toString()).toBe("2026-11-07T00:00:00-08:00[America/Los_Angeles]");
      expect(seriesOf(low!, "rrfs")[0]!.time).toBe(seriesOf(low!, "ecmwf")[0]!.time);
      expect(seriesOf(top!, "ecmwf")[0]!.time.toString()).toBe("2026-11-07T00:00:00-07:00[America/Denver]");
      expect(low!.days[0]!.sunrise.timeZoneId).toBe("America/Los_Angeles");
    });

    it("eachLaunchCarriesItsPointsElevation", async () => {
      const { forecasts } = await load();
      expect(forecasts.map((f) => [f.launchID, f.pointElevationFt])).toEqual([
        ["c/only", 7000],
        ["b/low", 8930],
        ["b/top", 10400],
        ["b/mid", 10400],
        ["a/upper", 9000],
        ["a/lower", 9000],
      ]);
    });

    it("theURLsAskForEachSitesPointsInOrderAndOneRingPerSite", () => {
      const elevations = [7000, 10400, 8930, 9000].map((ft) => (ft * 0.3048).toFixed(1));
      for (const model of MODEL_NAMES) {
        for (const url of [surfaceRequestURL(model, sites, RECORDED_DATES), levelsRequestURL(model, sites, RECORDED_DATES)]) {
          expect((queryParam(url, "latitude") ?? "").split(",")).toEqual(["40.1000", "38.2000", "38.2000", "39.3000"]);
          expect((queryParam(url, "elevation") ?? "").split(",")).toEqual(elevations);
        }
        const ring = (queryParam(neighborRequestURL(model, sites, RECORDED_DATES), "latitude") ?? "").split(",");
        expect(ring).toHaveLength(15);
        expect([ring[0], ring[5], ring[10]]).toEqual(["40.1000", "38.2000", "39.3000"]);
      }
    });

    it("eachSitesSliceParsesLikeTheWholeLoad", async () => {
      const { forecasts, raw } = await load();
      expect(raw.map((s) => (JSON.parse(s.ecmwf!.surface) as unknown[]).length)).toEqual([1, 2, 1]);
      expect(raw.map((s) => (JSON.parse(s.rrfs!.levels) as unknown[]).length)).toEqual([1, 2, 1]);
      expect(raw.map((s) => (JSON.parse(s.rrfs!.neighbors ?? "") as unknown[]).length)).toEqual([5, 5, 5]);
      expect(raw.every((s) => s.ecmwf !== undefined && !("neighbors" in s.ecmwf))).toBe(true);
      let start = 0;
      raw.forEach((slice, i) => {
        const own = sites[i]!;
        expect(zeroSign(parseSiteForecasts(slice, own))).toEqual(zeroSign(forecasts.slice(start, start + own.length)));
        start += own.length;
      });
    });
  });
});
