import { beforeAll, describe, expect, it } from "vitest";
import type { ForecastRaw, Transport } from "../../../src/core/forecast/openMeteoClient";
import { createSiteForecastCache } from "../../../src/core/forecast/siteForecastCache";
import { getRecommendations } from "../../../src/core/recommendation/recommendationService";
import type { DaylightRow, RecommendationResult } from "../../../src/core/recommendation/types";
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

// Pins the RRFS-primary output (calls, scores, reasons, windows, ranking) of the recorded forecast,
// including the check model, agreement and the neighbor check, so a change to how the models' roles
// are chosen can't move it by accident. The snapshot must not change except to follow a rename or a
// deliberate scoring change.

/** 2026-11-07 11:00 MST. The fixture covers Nov 7 and Nov 8. */
const NOW = instant("2026-11-07T18:00:00Z");
const DAYS = ["2026-11-07", "2026-11-08"] as const;

let sites: Site[] = [];

beforeAll(async () => {
  sites = await fixtureSites();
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
    { forceRefresh: false, siteIds: sites.map((s) => s.id), day: date(day), model: "rrfs" },
    {
      siteProvider: catalogProvider(sites),
      transport,
      cache: createSiteForecastCache(mapStore()),
      now: () => NOW,
      timeZone: TEST_ZONE,
    },
  );
}

/** The row's primary (RRFS) and check (ECMWF) sides. The only place the snapshot reads the row's field names. */
function sides(row: DaylightRow): { primary: HourResult; check: HourResult | undefined } {
  return { primary: row.primary.result, check: row.check?.result };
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

/** Plain data only, with epoch milliseconds, so the snapshot doesn't depend on the time zone. */
function pin(result: RecommendationResult) {
  const pinned = result.sites.map((s) => ({
    id: s.site.id,
    call: s.call,
    mainReason: s.mainReason === undefined ? null : { kind: s.mainReason.kind, text: s.mainReason.text },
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
        rrfs: pinHour(sides(row).primary),
        ecmwf: pinHour(sides(row).check),
      })),
    })),
  }));
  return plainData(pinned);
}

describe("RRFS-primary characterization", () => {
  it("pin's guard rejects anything but plain data", () => {
    expect(plainData({ a: [1, "x", null, { b: true }] })).toEqual({ a: [1, "x", null, { b: true }] });
    expect(() => plainData({ a: [NOW] })).toThrow("pin.a[0] is not plain data");
    expect(() => plainData(NOW.toZonedDateTimeISO("UTC"))).toThrow();
  });

  for (const day of DAYS) {
    it(`pins the recorded forecast for ${day}`, async () => {
      const result = await recommend({ surface: surfaceJSON, levels: levelsJSON }, day);
      // Guard: this pins RRFS as the primary model with ECMWF as the check, never a fallback to ECMWF.
      for (const id of [GLENWOOD, BUTTE, BOULDER]) {
        const site = result.sites.find((s) => s.site.id === id);
        const launch = site?.launches[0];
        expect(launch, id).toBeDefined();
        expect(launch?.model, `${id} model`).toBe("rrfs");
        expect(launch?.fellBack, `${id} fellBack`).toBeFalsy();
        expect(launch?.daylight.length, `${id} hours`).toBeGreaterThan(0);
        expect(
          launch?.daylight.some((row) => row.check !== undefined),
          `${id} has a check row`,
        ).toBe(true);
      }
      expect(pin(result)).toMatchSnapshot();
    });
  }
});
