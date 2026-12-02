import {
  levelsRequestURL,
  neighborRequestURL,
  splitRaw,
  surfaceRequestURL,
} from "../../src/core/forecast/openMeteoClient";
import type { ForecastDates, ForecastRaw } from "../../src/core/forecast/openMeteoClient";
import { bundledSiteProvider } from "../../src/core/sites/siteProvider";
import type { Site } from "../../src/core/sites/site";
import { testLaunch } from "./builders";
import { date } from "./time";
import levelsJSON from "../fixtures/openmeteo-levels.json?raw";
import neighborsJSON from "../fixtures/openmeteo-neighbors.json?raw";
import surfaceJSON from "../fixtures/openmeteo-surface.json?raw";

export const GLENWOOD = "rmhpa/glenwood-lookout-mtn";
export const BUTTE = "rmhpa/crested-butte";
export const BOULDER = "rmhpa/boulder-wonderland";
export const COPPER = "rmhpa/copper-mountain";

/** The days the fixture was recorded for, as its URLs ask for them. */
export const RECORDED_DATES: ForecastDates = { start: date("2026-11-07"), end: date("2026-11-08") };

/** The URL without `start_date` and `end_date`, so requests for any days compare equal. */
export function withoutDates(url: string): string {
  const q = url.indexOf("?");
  if (q < 0) return url;
  const kept = url
    .slice(q + 1)
    .split("&")
    .filter((pair) => !pair.startsWith("start_date=") && !pair.startsWith("end_date="));
  return `${url.slice(0, q)}?${kept.join("&")}`;
}

/**
 * The three real sites the Open-Meteo fixture was recorded for, trimmed to the recorded launch and
 * in the recorded order, and Copper (closed).
 */
export async function fixtureSites(): Promise<Site[]> {
  const all = await bundledSiteProvider().sites();
  const trimmed = (siteID: string, launchID: string): Site => {
    const site = all.find((s) => s.id === siteID);
    const launch = site?.launches.find((l) => l.id === launchID);
    if (site === undefined || launch === undefined) throw new Error(`no ${launchID}`);
    return { ...site, launches: [launch] };
  };
  const copper = all.find((s) => s.id === COPPER);
  if (copper === undefined) throw new Error("no copper");
  return [
    trimmed(GLENWOOD, `${GLENWOOD}/north`),
    trimmed(BUTTE, `${BUTTE}/browns`),
    trimmed(BOULDER, `${BOULDER}/upper`),
    copper,
  ];
}

const RECORDED = [GLENWOOD, BUTTE, BOULDER];
// `splitRaw` reads only each site's layout, and every recorded site is one launch: one point and one ring.
const recordedSlices = splitRaw(
  { surface: surfaceJSON, levels: levelsJSON, neighbors: neighborsJSON },
  RECORDED.map(() => [testLaunch()]),
);

/** An open fixture site's slice of the recorded responses. */
export function fixtureSlice(id: string): ForecastRaw {
  const slice = recordedSlices[RECORDED.indexOf(id)];
  if (slice === undefined) throw new Error(`no recorded slice for ${id}`);
  return slice;
}

/** The recorded response bodies for exactly these fixture sites, in this order. */
export function fixtureBodies(ids: readonly string[]): ForecastRaw {
  const join = (part: keyof ForecastRaw): string =>
    JSON.stringify(ids.flatMap((id) => JSON.parse(fixtureSlice(id)[part]) as unknown[]));
  return { surface: join("surface"), levels: join("levels"), neighbors: join("neighbors") };
}

/**
 * Serves the recorded bodies for the three requests of exactly these sites (in this order), for any
 * dates, and returns undefined for any other URL. The bodies are served as recorded, so a request for
 * other days gets the recorded days.
 */
export function fixtureResponse(sites: readonly Site[], ids: readonly string[], url: string): string | undefined {
  const launches = ids.map((id) => sites.find((s) => s.id === id)?.launches ?? []);
  const request = withoutDates(url);
  if (request === withoutDates(surfaceRequestURL(launches, RECORDED_DATES))) return fixtureBodies(ids).surface;
  if (request === withoutDates(levelsRequestURL(launches, RECORDED_DATES))) return fixtureBodies(ids).levels;
  if (request === withoutDates(neighborRequestURL(launches, RECORDED_DATES))) return fixtureBodies(ids).neighbors;
  return undefined;
}
