import {
  levelsRequestURL,
  neighborRequestURL,
  siteModels,
  surfaceRequestURL,
} from "../../src/core/forecast/openMeteoClient";
import type { ForecastDates, ForecastRaw, ModelRaw } from "../../src/core/forecast/openMeteoClient";
import { MODEL_NAMES } from "../../src/core/scoring/hourEvaluator";
import type { ModelName } from "../../src/core/scoring/hourEvaluator";
import { appSites } from "./catalog";
import type { Launch, Site } from "../../src/core/sites/site";
import { testLaunch, testSite } from "./builders";
import { date } from "./time";
import ecmwfLevelsJSON from "../fixtures/openmeteo-ecmwf-levels.json?raw";
import ecmwfNeighborsJSON from "../fixtures/openmeteo-ecmwf-neighbors.json?raw";
import ecmwfSurfaceJSON from "../fixtures/openmeteo-ecmwf-surface.json?raw";
import outsideLevelsJSON from "../fixtures/openmeteo-outside-ecmwf-levels.json?raw";
import outsideNeighborsJSON from "../fixtures/openmeteo-outside-ecmwf-neighbors.json?raw";
import outsideSurfaceJSON from "../fixtures/openmeteo-outside-ecmwf-surface.json?raw";
import rrfsLevelsJSON from "../fixtures/openmeteo-rrfs-levels.json?raw";
import rrfsNeighborsJSON from "../fixtures/openmeteo-rrfs-neighbors.json?raw";
import rrfsSurfaceJSON from "../fixtures/openmeteo-rrfs-surface.json?raw";

export const GLENWOOD = "rmhpa/glenwood-lookout-mtn";
export const BUTTE = "rmhpa/crested-butte";
export const BOULDER = "rmhpa/boulder-wonderland";
export const COPPER = "rmhpa/copper-mountain";
/** Los Tanques, Roldanillo (Colombia), outside RRFS's area. See `outsideSite`. */
export const LOS_TANQUES = "appi/roldanillo-los-tanques";

/** The days the fixture was recorded for, as its URLs ask for them. */
export const RECORDED_DATES: ForecastDates = { start: date("2026-11-07"), end: date("2026-11-08") };

/** Each model's recorded bodies for Glenwood, Crested Butte and Boulder, in that order. */
export const RECORDED: Readonly<Record<ModelName, ModelRaw>> = {
  ecmwf: { surface: ecmwfSurfaceJSON, levels: ecmwfLevelsJSON, neighbors: ecmwfNeighborsJSON },
  rrfs: { surface: rrfsSurfaceJSON, levels: rrfsLevelsJSON, neighbors: rrfsNeighborsJSON },
};

/**
 * ECMWF's recorded bodies for Los Tanques alone. Its surface and levels bodies are single objects, as
 * Open-Meteo answers a request for one location.
 */
export const RECORDED_OUTSIDE: ModelRaw = {
  surface: outsideSurfaceJSON,
  levels: outsideLevelsJSON,
  neighbors: outsideNeighborsJSON,
};

/** Each kind of request a model sends, with its URL builder, in the order a load sends them. */
export const REQUEST_KINDS = [
  ["surface", surfaceRequestURL],
  ["levels", levelsRequestURL],
  ["neighbors", neighborRequestURL],
] as const;

/** A model's three request URLs for these sites. */
export function requestURLs(model: ModelName, sites: readonly (readonly Launch[])[], dates: ForecastDates): ModelRaw {
  return {
    surface: surfaceRequestURL(model, sites, dates),
    levels: levelsRequestURL(model, sites, dates),
    neighbors: neighborRequestURL(model, sites, dates),
  };
}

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
  const all = appSites();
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

/**
 * Los Tanques as the outside fixture was recorded for it: one launch at its coordinate and elevation.
 * The catalog on this branch has no Colombian sites, so it is built here.
 */
export function outsideSite(): Site {
  return testSite({
    id: LOS_TANQUES,
    name: "Los Tanques",
    launches: [
      testLaunch({
        id: `${LOS_TANQUES}/main`,
        name: "Main",
        coordinate: { latitude: 4.4763, longitude: -76.1535 },
        elevationFt: 5702,
      }),
    ],
  });
}

/** Each recording's site ids, in recorded order, and its bodies. */
const RECORDINGS: readonly { ids: readonly string[]; bodies: Partial<Record<ModelName, ModelRaw>> }[] = [
  { ids: [GLENWOOD, BUTTE, BOULDER], bodies: RECORDED },
  { ids: [LOS_TANQUES], bodies: { ecmwf: RECORDED_OUTSIDE } },
];

/** A body's locations. A single-location body is a bare object. */
function locationsOf(body: string): unknown[] {
  const value = JSON.parse(body) as unknown;
  return Array.isArray(value) ? value : [value];
}

/** Site `i`'s slice of a recording's bodies. Every recorded site is one launch: one point and one ring. */
function sliceOf(raw: ModelRaw, i: number): ModelRaw {
  const ring = 1 + 4;
  return {
    surface: JSON.stringify(locationsOf(raw.surface).slice(i, i + 1)),
    levels: JSON.stringify(locationsOf(raw.levels).slice(i, i + 1)),
    neighbors: JSON.stringify(locationsOf(raw.neighbors).slice(i * ring, (i + 1) * ring)),
  };
}

const slices = new Map<string, ForecastRaw>(
  RECORDINGS.flatMap(({ ids, bodies: { ecmwf, rrfs } }) =>
    ids.map((id, i): [string, ForecastRaw] => {
      if (ecmwf === undefined) throw new Error("a recording has no ECMWF bodies");
      return [id, rrfs === undefined ? { ecmwf: sliceOf(ecmwf, i) } : { ecmwf: sliceOf(ecmwf, i), rrfs: sliceOf(rrfs, i) }];
    }),
  ),
);

/** A fixture site's slice of the recorded responses: an open US site's, or Los Tanques'. */
export function fixtureSlice(id: string): ForecastRaw {
  const slice = slices.get(id);
  if (slice === undefined) throw new Error(`no recorded slice for ${id}`);
  return slice;
}

/**
 * Each model's recorded bodies for exactly these fixture sites, in this order: the sites' slices
 * joined, so any order of the same sites reads the same. A model none of the sites has is left out.
 */
export function fixtureBodies(ids: readonly string[]): Partial<Record<ModelName, ModelRaw>> {
  const result: Partial<Record<ModelName, ModelRaw>> = {};
  for (const model of MODEL_NAMES) {
    const modelSlices = ids.flatMap((id) => fixtureSlice(id)[model] ?? []);
    if (modelSlices.length === 0) continue;
    const join = (kind: keyof ModelRaw): string =>
      JSON.stringify(modelSlices.flatMap((slice) => locationsOf(slice[kind])));
    result[model] = { surface: join("surface"), levels: join("levels"), neighbors: join("neighbors") };
  }
  return result;
}

/**
 * Serves the recorded bodies for the requests of exactly these sites (in this order), for any dates,
 * and returns undefined for any other URL: each model's three requests for the sites it is fetched
 * for (see `siteModels`). The bodies are served as recorded, so a request for other days gets the
 * recorded days.
 */
export function fixtureResponse(sites: readonly Site[], ids: readonly string[], url: string): string | undefined {
  const launches = ids.map((id) => sites.find((s) => s.id === id)?.launches ?? []);
  const request = withoutDates(url);
  for (const model of MODEL_NAMES) {
    const modelSites = launches.filter((l) => l.length > 0 && siteModels(l).includes(model));
    if (modelSites.length === 0) continue;
    for (const [kind, build] of REQUEST_KINDS) {
      if (request === withoutDates(build(model, modelSites, RECORDED_DATES))) return fixtureBodies(ids)[model]?.[kind];
    }
  }
  return undefined;
}
