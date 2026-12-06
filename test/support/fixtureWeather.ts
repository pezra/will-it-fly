import {
  REQUEST_URLS,
  levelsRequestURL,
  neighborRequestURL,
  siteModels,
  surfaceRequestURL,
} from "../../src/core/forecast/openMeteoClient";
import type { ForecastDates, ForecastRaw, ModelRaw } from "../../src/core/forecast/openMeteoClient";
import { MODEL_NAMES, ringModel } from "../../src/core/forecast/forecastModels";
import type { ModelName } from "../../src/core/forecast/forecastModels";
import { appSites } from "./catalog";
import type { Launch, Site } from "../../src/core/sites/site";
import { testLaunch, testSite } from "./builders";
import { date } from "./time";
import ecmwfLevelsJSON from "../fixtures/openmeteo-ecmwf-levels.json?raw";
import ecmwfNeighborsJSON from "../fixtures/openmeteo-ecmwf-neighbors.json?raw";
import ecmwfSurfaceJSON from "../fixtures/openmeteo-ecmwf-surface.json?raw";
import gfsLevelsJSON from "../fixtures/openmeteo-gfs-levels.json?raw";
import gfsSurfaceJSON from "../fixtures/openmeteo-gfs-surface.json?raw";
import outsideLevelsJSON from "../fixtures/openmeteo-outside-ecmwf-levels.json?raw";
import outsideNeighborsJSON from "../fixtures/openmeteo-outside-ecmwf-neighbors.json?raw";
import outsideSurfaceJSON from "../fixtures/openmeteo-outside-ecmwf-surface.json?raw";
import outsideGfsLevelsJSON from "../fixtures/openmeteo-outside-gfs-levels.json?raw";
import outsideGfsSurfaceJSON from "../fixtures/openmeteo-outside-gfs-surface.json?raw";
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

/**
 * Each model's recorded bodies for Glenwood, Crested Butte and Boulder, in that order. GFS has no
 * neighbor body: its grid is never the finest a site has, so it never gets the ring.
 */
export const RECORDED: {
  readonly rrfs: Required<ModelRaw>;
  readonly ecmwf: Required<ModelRaw>;
  readonly gfs: ModelRaw;
} = {
  rrfs: { surface: rrfsSurfaceJSON, levels: rrfsLevelsJSON, neighbors: rrfsNeighborsJSON },
  ecmwf: { surface: ecmwfSurfaceJSON, levels: ecmwfLevelsJSON, neighbors: ecmwfNeighborsJSON },
  gfs: { surface: gfsSurfaceJSON, levels: gfsLevelsJSON },
};

/**
 * ECMWF's recorded bodies for Los Tanques alone. Its surface and levels bodies are single objects, as
 * Open-Meteo answers a request for one location.
 */
export const RECORDED_OUTSIDE: Required<ModelRaw> = {
  surface: outsideSurfaceJSON,
  levels: outsideLevelsJSON,
  neighbors: outsideNeighborsJSON,
};

/** GFS's recorded bodies for Los Tanques alone, single objects like `RECORDED_OUTSIDE`'s. No ring, as for `RECORDED.gfs`. */
export const RECORDED_OUTSIDE_GFS: ModelRaw = { surface: outsideGfsSurfaceJSON, levels: outsideGfsLevelsJSON };

/** A model's three request URLs for these sites. */
export function requestURLs(
  model: ModelName,
  sites: readonly (readonly Launch[])[],
  dates: ForecastDates,
): Required<ModelRaw> {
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
  { ids: [LOS_TANQUES], bodies: { ecmwf: RECORDED_OUTSIDE, gfs: RECORDED_OUTSIDE_GFS } },
];

/** A body's locations. A single-location body is a bare object. */
function locationsOf(body: string): unknown[] {
  const value = JSON.parse(body) as unknown;
  return Array.isArray(value) ? value : [value];
}

/**
 * Site `i`'s slice of a recording's bodies. Every recorded site is one launch: one point and one ring.
 * The ring is kept only when `withRing`, as a load fetches it only for the site's ring model.
 */
function sliceOf(raw: ModelRaw, i: number, withRing: boolean): ModelRaw {
  const ring = 1 + 4;
  const slice: ModelRaw = {
    surface: JSON.stringify(locationsOf(raw.surface).slice(i, i + 1)),
    levels: JSON.stringify(locationsOf(raw.levels).slice(i, i + 1)),
  };
  if (withRing) {
    if (raw.neighbors === undefined) throw new Error("a recording has no neighbor body");
    slice.neighbors = JSON.stringify(locationsOf(raw.neighbors).slice(i * ring, (i + 1) * ring));
  }
  return slice;
}

/** Each recorded site's slice of every model recorded for it, each with its ring if one was recorded. */
const fullSlices = new Map<string, ForecastRaw>(
  RECORDINGS.flatMap(({ ids, bodies }) =>
    ids.map((id, i): [string, ForecastRaw] => {
      const slice: ForecastRaw = {};
      for (const model of MODEL_NAMES) {
        const raw = bodies[model];
        if (raw !== undefined) slice[model] = sliceOf(raw, i, raw.neighbors !== undefined);
      }
      return [id, slice];
    }),
  ),
);

/**
 * A fixture site's slice of every recorded model, each with its ring, to serve whichever ring a load
 * asks for.
 */
export function fixtureSliceWithRings(id: string): ForecastRaw {
  const full = fullSlices.get(id);
  if (full === undefined) throw new Error(`no recorded slice for ${id}`);
  return full;
}

/**
 * A recorded site's slice of `models` only, with the ring of `ring` only, as a load fetches it for a
 * site that needs those models.
 */
function sliceFor(id: string, models: readonly ModelName[], ring: ModelName | undefined): ForecastRaw {
  const full = fixtureSliceWithRings(id);
  const slice: ForecastRaw = {};
  for (const model of models) {
    const raw = full[model];
    if (raw === undefined) continue;
    const { neighbors, ...rest } = raw;
    slice[model] = model === ring && neighbors !== undefined ? { ...rest, neighbors } : rest;
  }
  return slice;
}

/** The launch each US recording holds for its site. */
const RECORDED_LAUNCH: Readonly<Record<string, string>> = {
  [GLENWOOD]: `${GLENWOOD}/north`,
  [BUTTE]: `${BUTTE}/browns`,
  [BOULDER]: `${BOULDER}/upper`,
};

/** A recorded site's launches, as `fixtureSites` and `outsideSite` give them. */
function recordedLaunches(id: string): readonly Launch[] {
  if (id === LOS_TANQUES) return outsideSite().launches;
  const launch = appSites()
    .find((s) => s.id === id)
    ?.launches.find((l) => l.id === RECORDED_LAUNCH[id]);
  if (launch === undefined) throw new Error(`no recorded launch for ${id}`);
  return [launch];
}

/**
 * A fixture site's slice of the recorded responses, as a load with `need` returns it: an open US
 * site's, or Los Tanques'. The models `siteModels` picks, and only the site's ring model (see
 * `ringModel`) has neighbors. With the default need, RRFS and ECMWF for the US sites, ECMWF and GFS
 * for Los Tanques.
 */
export function fixtureSlice(id: string, need: Need = RECORDED_NEED): ForecastRaw {
  const models = siteModels(recordedLaunches(id), need.chosen, need.lastDate, need.today);
  return sliceFor(id, models, ringModel(models));
}

/**
 * Each model's recorded bodies for exactly these slices, in this order: the slices joined, so any
 * order of the same sites reads the same. The neighbor body joins only the rings the slices have, and
 * is absent when there are none. A model none of the slices has is left out.
 */
function joinSlices(siteSlices: readonly ForecastRaw[]): Partial<Record<ModelName, ModelRaw>> {
  const result: Partial<Record<ModelName, ModelRaw>> = {};
  for (const model of MODEL_NAMES) {
    const modelSlices = siteSlices.flatMap((slice) => slice[model] ?? []);
    if (modelSlices.length === 0) continue;
    const join = (bodies: readonly string[]): string => JSON.stringify(bodies.flatMap(locationsOf));
    const bodies: ModelRaw = {
      surface: join(modelSlices.map((slice) => slice.surface)),
      levels: join(modelSlices.map((slice) => slice.levels)),
    };
    const rings = modelSlices.flatMap((slice) => slice.neighbors ?? []);
    if (rings.length > 0) bodies.neighbors = join(rings);
    result[model] = bodies;
  }
  return result;
}

/** What a load asks `siteModels` for: the pilot's model, the fetch's last day and the device's today. */
export interface Need {
  chosen: ModelName;
  lastDate: Temporal.PlainDate;
  today: Temporal.PlainDate;
}

/** A main load on the fixture's first day, which every recorded model covers. */
export const RECORDED_NEED: Need = { chosen: "rrfs", lastDate: RECORDED_DATES.end, today: RECORDED_DATES.start };

/**
 * Serves the recorded bodies for the requests of exactly these sites (in this order), for any dates,
 * and returns undefined for any other URL: each model's surface and levels requests for the sites
 * that need it (see `siteModels`, asked with `need`), and its neighbor request for the sites whose
 * ring model it is (see `ringModel`). The bodies are served as recorded, so a request for other days
 * gets the recorded days.
 */
export function fixtureResponse(
  sites: readonly Site[],
  ids: readonly string[],
  url: string,
  need: Need = RECORDED_NEED,
): string | undefined {
  const loads = ids.flatMap((id) => {
    const launches = sites.find((s) => s.id === id)?.launches ?? [];
    if (launches.length === 0) return [];
    const models = siteModels(launches, need.chosen, need.lastDate, need.today);
    return [{ id, launches, models, ring: ringModel(models) }];
  });
  const bodies = joinSlices(loads.map(({ id, models, ring }) => sliceFor(id, models, ring)));
  const request = withoutDates(url);
  for (const model of MODEL_NAMES) {
    const modelSites = loads.filter((l) => l.models.includes(model)).map((l) => l.launches);
    const ringSites = loads.filter((l) => l.ring === model).map((l) => l.launches);
    for (const [kind, build] of REQUEST_URLS) {
      const forSites = kind === "neighbors" ? ringSites : modelSites;
      if (forSites.length === 0) continue;
      if (request === withoutDates(build(model, forSites, RECORDED_DATES))) return bodies[model]?.[kind];
    }
  }
  return undefined;
}
