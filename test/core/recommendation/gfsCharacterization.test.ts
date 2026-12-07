import { beforeAll, describe, expect, it } from "vitest";
import { FORECAST_MODELS, MODEL_NAMES } from "../../../src/core/forecast/forecastModels";
import type { ModelName, RequestKind } from "../../../src/core/forecast/forecastModels";
import type { Transport } from "../../../src/core/forecast/openMeteoClient";
import { createSiteForecastCache } from "../../../src/core/forecast/siteForecastCache";
import { getRecommendations } from "../../../src/core/recommendation/recommendationService";
import type { LaunchEvaluation, RecommendationResult } from "../../../src/core/recommendation/types";
import type { HourResult } from "../../../src/core/scoring/hourEvaluator";
import type { Site } from "../../../src/core/sites/site";
import { TEST_ZONE, mapStore } from "../../support/builders";
import {
  BOULDER,
  BUTTE,
  GLENWOOD,
  LOS_TANQUES,
  RECORDED_NEED,
  fixtureResponse,
  fixtureSites,
  outsideSite,
} from "../../support/fixtureWeather";
import { catalogProvider } from "../../support/catalog";
import { date, instant } from "../../support/time";

// Pins what the recorded forecast gives with GFS in a pair (calls, scores, reasons, windows and
// their confidence, ranking): GFS chosen for the three US sites (GFS primary, RRFS check) and Los
// Tanques (GFS primary, ECMWF check), and Los Tanques with RRFS chosen (ECMWF primary, GFS check).
// The snapshot must not change except to follow a rename or a deliberate scoring change.

/** 2026-11-07 11:00 MST. The fixture covers Nov 7 and Nov 8. */
const NOW = instant("2026-11-07T18:00:00Z");
const DAYS = ["2026-11-07", "2026-11-08"] as const;
const US = [GLENWOOD, BUTTE, BOULDER] as const;

let sites: Site[] = [];

beforeAll(async () => {
  sites = [...(await fixtureSites()), outsideSite()];
});

/** One request a load sent, as "model kind locations". */
function sentOf(url: string): string {
  const params = new URL(url).searchParams;
  const kind: RequestKind = (params.get("hourly") ?? "").includes("hPa")
    ? "levels"
    : (params.get("elevation") ?? "").split(",").every((e) => e === "nan")
      ? "neighbors"
      : "surface";
  const model = MODEL_NAMES.find((m) => FORECAST_MODELS[m].ids[kind] === params.get("models"));
  if (model === undefined) throw new Error(`no model for ${url}`);
  return `${model} ${kind} ${params.get("latitude")?.split(",").length ?? 0}`;
}

/** The recommendations for `ids` with `model` chosen, from a fresh cache, and the requests sent. */
async function recommend(
  ids: readonly string[],
  model: ModelName,
  day: string,
): Promise<{ result: RecommendationResult; sent: string[] }> {
  const sent: string[] = [];
  const need = { ...RECORDED_NEED, chosen: model };
  const transport: Transport = async (url) => {
    sent.push(sentOf(url));
    const body = fixtureResponse(sites, ids, url, need);
    if (body === undefined) throw new Error(`unexpected request: ${url}`);
    return { status: 200, body };
  };
  const result = await getRecommendations(
    { forceRefresh: false, siteIds: [...ids], day: date(day), model },
    {
      siteProvider: catalogProvider(sites),
      transport,
      cache: createSiteForecastCache(mapStore()),
      now: () => NOW,
      timeZone: TEST_ZONE,
    },
  );
  return { result, sent: sent.sort() };
}

function launchOf(result: RecommendationResult, id: string): LaunchEvaluation {
  const launch = result.sites.find((s) => s.site.id === id)?.launches[0];
  if (launch === undefined) throw new Error(`no launch for ${id}`);
  return launch;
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
      primary: l.model,
      check: l.check ?? null,
      fellBack: l.fellBack ?? null,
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
        primary: pinHour(row.primary.result),
        check: pinHour(row.check?.result),
      })),
    })),
  }));
  return plainData(pinned);
}

describe("GFS characterization", () => {
  /** Every window's confidence across the pinned loads. */
  const confidences = new Set<string>();

  for (const day of DAYS) {
    it(`pins GFS chosen for the recorded forecast for ${day}`, async () => {
      const { result, sent } = await recommend([...US, LOS_TANQUES], "gfs", day);
      // Guard: GFS is primary everywhere, checked by RRFS in the US and by ECMWF in Colombia.
      for (const id of US) {
        const launch = launchOf(result, id);
        expect([launch.model, launch.check, launch.fellBack], id).toEqual(["gfs", "rrfs", undefined]);
        expect(launch.daylight.length, `${id} hours`).toBeGreaterThan(0);
        expect(launch.daylight.some((row) => row.check !== undefined), `${id} has a check row`).toBe(true);
      }
      const tanques = launchOf(result, LOS_TANQUES);
      expect([tanques.model, tanques.check, tanques.fellBack]).toEqual(["gfs", "ecmwf", undefined]);
      expect(tanques.daylight.some((row) => row.check !== undefined)).toBe(true);
      // GFS for every site, RRFS (with its ring, the finest grid) for the US sites, ECMWF (with its
      // ring) for Los Tanques alone.
      expect(sent).toEqual([
        "ecmwf levels 1",
        "ecmwf neighbors 5",
        "ecmwf surface 1",
        "gfs levels 4",
        "gfs surface 4",
        "rrfs levels 3",
        "rrfs neighbors 15",
        "rrfs surface 3",
      ]);
      for (const s of result.sites) for (const l of s.launches) if (l.window !== undefined) confidences.add(l.window.confidence);
      expect(pin(result)).toMatchSnapshot();
    });

    it(`pins Los Tanques with RRFS chosen for ${day}`, async () => {
      const { result, sent } = await recommend([LOS_TANQUES], "rrfs", day);
      // RRFS doesn't cover Colombia: ECMWF decides, GFS checks, and no RRFS request is sent.
      const launch = launchOf(result, LOS_TANQUES);
      expect([launch.model, launch.check, launch.fellBack]).toEqual(["ecmwf", "gfs", "area"]);
      expect(launch.daylight.some((row) => row.check !== undefined)).toBe(true);
      expect(sent).toEqual(["ecmwf levels 1", "ecmwf neighbors 5", "ecmwf surface 1", "gfs levels 1", "gfs surface 1"]);
      if (launch.window !== undefined) confidences.add(launch.window.confidence);
      expect(pin(result)).toMatchSnapshot();
    });
  }

  it("has windows of high, medium and low confidence", () => {
    for (const level of ["high", "medium", "low"]) expect(confidences.has(level), level).toBe(true);
  });
});
