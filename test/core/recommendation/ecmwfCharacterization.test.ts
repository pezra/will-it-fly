import { beforeAll, describe, expect, it } from "vitest";
import type { ForecastRaw, Transport } from "../../../src/core/forecast/openMeteoClient";
import { createSiteForecastCache } from "../../../src/core/forecast/siteForecastCache";
import { getRecommendations } from "../../../src/core/recommendation/recommendationService";
import type { DaylightRow, MainReason, RecommendationResult } from "../../../src/core/recommendation/types";
import type { HourResult } from "../../../src/core/scoring/hourEvaluator";
import type { Site } from "../../../src/core/sites/site";
import levelsJSON from "../../fixtures/openmeteo-levels.json?raw";
import neighborsJSON from "../../fixtures/openmeteo-neighbors.json?raw";
import surfaceJSON from "../../fixtures/openmeteo-surface.json?raw";
import levelsURL from "../../fixtures/openmeteo-levels.url.txt?raw";
import neighborsURL from "../../fixtures/openmeteo-neighbors.url.txt?raw";
import surfaceURL from "../../fixtures/openmeteo-surface.url.txt?raw";
import { TEST_ZONE, mapStore } from "../../support/builders";
import { BOULDER, BUTTE, GLENWOOD, fixtureSites } from "../../support/fixtureWeather";
import { catalogProvider } from "../../support/catalog";
import { date, instant } from "../../support/time";

// Pins the ECMWF-primary output (calls, scores, reasons, windows, ranking) of the recorded forecast
// so a change to how the models' roles are chosen can't move it by accident. The snapshot must not
// change except to follow a rename or a deliberate scoring change.

/** 2026-11-07 11:00 MST. The fixture covers Nov 7 and Nov 8. */
const NOW = instant("2026-11-07T18:00:00Z");
const DAYS = ["2026-11-07", "2026-11-08"] as const;

// Hourly index 0 is 2026-11-07 00:00 MST, so Nov 8 07:00 MST (14:00 UTC) is index 31.
const NOV8_0700_MST = 31;
const NOV8_1000_MST = 34;
const NOV8_1500_MST = 39;
const NOV8_1600_MST = 40;

let sites: Site[] = [];

beforeAll(async () => {
  sites = await fixtureSites();
});

type Hourly = Record<string, (number | string | null)[]>;
type Responses = { hourly: Hourly }[];
/** One site's hourly series from the surface and levels responses (the sites are in the order Glenwood, Crested Butte, Boulder). */
type Location = { surface: Hourly; levels: Hourly };

/** The recorded surface and levels responses, with edits to the sites' hours. */
function editedLaunches(edit: (locations: Location[]) => void): Pick<ForecastRaw, "surface" | "levels"> {
  const surface = JSON.parse(surfaceJSON) as Responses;
  const levels = JSON.parse(levelsJSON) as Responses;
  edit(surface.map((s, i) => ({ surface: s.hourly, levels: levels[i]?.hourly ?? {} })));
  return { surface: JSON.stringify(surface), levels: JSON.stringify(levels) };
}

/** Sets the ECMWF precipitation for the hourly indexes from `from` to `to`, inclusive. */
function rainECMWF(location: Location | undefined, from: number, to: number): void {
  const precip = location?.surface["precipitation_ecmwf_ifs"];
  if (precip === undefined) throw new Error("no ECMWF precipitation");
  for (let i = from; i <= to; i++) precip[i] = 2;
}

/** Nulls every RRFS field for the hourly indexes from `from` to `to`, inclusive. */
function blankRRFS(location: Location | undefined, from: number, to: number): void {
  if (location === undefined) throw new Error("no such location");
  for (const hourly of [location.surface, location.levels]) {
    for (const [key, values] of Object.entries(hourly)) {
      if (!key.endsWith("_ncep_rrfs_conus")) continue;
      for (let i = from; i <= to; i++) values[i] = null;
    }
  }
}

/**
 * The variant, for Nov 8:
 * - Boulder's RRFS is missing for most of the daylight, so its window has no cross-check.
 * - Glenwood's RRFS has a rainy hour at 15:00 MST inside a stretch where ECMWF says go, so
 *   ECMWF's 14:00 and 15:00 hours carry "RRFS sees storms".
 * - Crested Butte's ECMWF has rain all day (and its RRFS doesn't), so it has no window and
 *   a main reason that only ECMWF's reasons give.
 */
const VARIANT = editedLaunches((locations) => {
  blankRRFS(locations[2], NOV8_1000_MST, NOV8_1600_MST);
  rainECMWF(locations[1], NOV8_0700_MST, NOV8_1600_MST);
  const glenwood = locations[0];
  const precip = glenwood?.surface["precipitation_ncep_rrfs_conus"];
  if (precip === undefined) throw new Error("no RRFS precipitation");
  precip[NOV8_1500_MST] = 2;
});

async function recommend(
  launchBodies: Pick<ForecastRaw, "surface" | "levels">,
  day: string,
): Promise<RecommendationResult> {
  const transport: Transport = async (url) => {
    if (url === surfaceURL.trim()) return { status: 200, body: launchBodies.surface };
    if (url === levelsURL.trim()) return { status: 200, body: launchBodies.levels };
    if (url === neighborsURL.trim()) return { status: 200, body: neighborsJSON };
    throw new Error(`unexpected request: ${url}`);
  };
  // A fresh cache each time, so runs never share a forecast.
  return getRecommendations(
    { forceRefresh: false, siteIds: sites.map((s) => s.id), day: date(day), model: "ecmwf" },
    {
      siteProvider: catalogProvider(sites),
      transport,
      cache: createSiteForecastCache(mapStore()),
      now: () => NOW,
      timeZone: TEST_ZONE,
    },
  );
}

/** The row's ECMWF and RRFS sides. The only place the snapshot reads the row's field names. */
function sides(row: DaylightRow): { ecmwf: HourResult; rrfs: HourResult | undefined } {
  return { ecmwf: row.primary.result, rrfs: row.check?.result };
}

function pinHour(r: HourResult | undefined): { call: string; score: number; kinds: string[] } | null {
  return r === undefined ? null : { call: r.call, score: r.score, kinds: r.reasons.map((x) => x.kind) };
}

/**
 * Throws unless `value` is plain data: primitives, arrays and plain objects. A Temporal value has no
 * own enumerable fields, so it would snapshot as an empty object and pin nothing.
 */
function plainData<T>(value: T, path = "pin"): T {
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value) as unknown;
  if (Array.isArray(value)) value.forEach((v, i) => plainData(v, `${path}[${i}]`));
  else if (proto === Object.prototype) for (const [k, v] of Object.entries(value)) plainData(v, `${path}.${k}`);
  else throw new Error(`${path} is not plain data`);
  return value;
}

/** A reason's kind and values, with a storm's time as epoch milliseconds. */
function pinReason(r: MainReason) {
  return r.kind === "stormsComing" ? { ...r, by: r.by.epochMilliseconds } : { ...r };
}

/** Plain data only, with epoch milliseconds, so the snapshot doesn't depend on the time zone. */
function pin(result: RecommendationResult) {
  const pinned = result.sites.map((s) => ({
    id: s.site.id,
    call: s.call,
    mainReason: s.mainReason === undefined ? null : pinReason(s.mainReason),
    best: s.best === undefined ? null : s.best.launch.id,
    launches: s.launches.map((l) => ({
      id: l.launch.id,
      window:
        l.window === undefined
          ? null
          : {
              start: l.window.start.epochMilliseconds,
              end: l.window.end.epochMilliseconds,
              score: l.window.score,
              confidence: l.window.confidence,
              cautions: l.window.cautions.map((c) => c.kind),
            },
      hours: l.daylight.map((row) => ({
        time: row.time.epochMilliseconds,
        ecmwf: pinHour(sides(row).ecmwf),
        rrfs: pinHour(sides(row).rrfs),
      })),
    })),
  }));
  return plainData(pinned);
}

describe("ECMWF-primary characterization", () => {
  it("pin's guard rejects anything but plain data", () => {
    expect(plainData({ a: [1, "x", null, { b: true }] })).toEqual({ a: [1, "x", null, { b: true }] });
    expect(() => plainData({ a: [NOW] })).toThrow("pin.a[0] is not plain data");
    expect(() => plainData(NOW.toZonedDateTimeISO("UTC"))).toThrow();
  });

  for (const day of DAYS) {
    it(`pins the recorded forecast for ${day}`, async () => {
      expect(pin(await recommend({ surface: surfaceJSON, levels: levelsJSON }, day))).toMatchSnapshot();
    });

    it(`pins the variant (RRFS gap and RRFS storm) for ${day}`, async () => {
      expect(pin(await recommend(VARIANT, day))).toMatchSnapshot();
    });
  }

  it("the variant reaches the paths the snapshot is for", async () => {
    const result = await recommend(VARIANT, "2026-11-08");
    const boulder = result.sites.find((s) => s.site.id === BOULDER);
    const glenwood = result.sites.find((s) => s.site.id === GLENWOOD);
    expect(boulder?.best?.window.confidence).toBe("primaryOnly");

    const stormy = (glenwood?.launches[0]?.daylight ?? []).filter((row) =>
      sides(row).ecmwf.reasons.some((r) => r.kind === "rrfsSeesStorms"),
    );
    expect(stormy.length).toBeGreaterThan(0);
    expect(stormy.every((row) => sides(row).ecmwf.call !== "noGo")).toBe(true);

    // Butte has no window, so its main reason comes from the primary model's hours alone.
    const butte = result.sites.find((s) => s.site.id === BUTTE);
    const reason = butte?.mainReason;
    expect(butte?.best).toBeUndefined();
    expect(reason).toBeDefined();
    const rows = butte?.launches[0]?.daylight ?? [];
    expect(rows.some((row) => sides(row).ecmwf.reasons.some((r) => r.kind === reason?.kind))).toBe(true);
    expect(rows.some((row) => sides(row).rrfs?.reasons.some((r) => r.kind === reason?.kind))).toBe(false);
    // ... and it ranks below the sites that have one.
    const ranked = result.sites.map((s) => s.best !== undefined);
    expect(ranked).toEqual([...ranked].sort((a, b) => Number(b) - Number(a)));
    expect(result.sites.findIndex((s) => s.site.id === BUTTE)).toBeGreaterThan(
      result.sites.findIndex((s) => s.site.id === BOULDER),
    );
  });
});
