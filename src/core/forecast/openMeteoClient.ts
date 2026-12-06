import { isRecord } from "../isRecord";
import { tryParseJSON } from "../json";
import { offset } from "../sites/coordinate";
import { elevationM } from "../sites/site";
import type { Coordinate, Launch } from "../sites/site";
import { isTimeZone } from "../time";
import type { TimeZone } from "../time";
import { PRESSURE_LEVELS } from "./models";
import { FORECAST_MODELS, MODEL_NAMES, modelOrder, ringModel } from "./forecastModels";
import type { ForecastModel, ModelName, RequestKind } from "./forecastModels";
import { sitePoints } from "./sitePoints";
import type {
  DaylightDay,
  LaunchForecast,
  LevelData,
  ModelHour,
  NeighborWind,
  PressureLevel,
  SiteRing,
} from "./models";

export type OpenMeteoErrorKind = "api" | "http" | "unexpectedShape";

/** `status` is set only for `http`. `detail` is never empty. */
export class OpenMeteoError extends Error {
  readonly kind: OpenMeteoErrorKind;
  readonly status: number | undefined;
  readonly detail: string;

  constructor(
    kind: OpenMeteoErrorKind,
    detail: string,
    options?: { status?: number; cause?: unknown },
  ) {
    const status = options?.status;
    const prefix =
      kind === "http"
        ? status === 429
          ? "Open-Meteo rate limit (HTTP 429)"
          : `Open-Meteo HTTP ${status}`
        : kind === "api"
          ? "Open-Meteo API error"
          : "Unexpected Open-Meteo response";
    super(`${prefix}: ${detail}`, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OpenMeteoError";
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

export interface TransportResponse {
  status: number;
  body: string;
}
export type Transport = (url: string) => Promise<TransportResponse>;

/** One model's response bodies, for a set of sites or one site's slice of them. */
export interface ModelRaw {
  /** The surface variables at each site's points (see `sitePoints`). */
  surface: string;
  /** The pressure-level variables at the same points. */
  levels: string;
  /** The neighbor ring winds. Absent when the model wasn't fetched with a ring (see `ringModel`). */
  neighbors?: string;
}

/**
 * One site's responses, per model: only the models fetched for it (see `siteModels`), less any that
 * had no data.
 */
export type ForecastRaw = Partial<Record<ModelName, ModelRaw>>;

/** What to fetch for one site. */
export interface SiteRequest {
  launches: readonly Launch[];
  /** The models to fetch it with. */
  models: readonly ModelName[];
  /** The model, among `models`, to fetch its neighbor ring with. Undefined fetches no ring. */
  ring: ModelName | undefined;
}

/** One site's answer: its slice of each model's responses, and the models that had no data. */
export interface FetchedSite {
  raw: ForecastRaw;
  /** The models Open-Meteo answered "No data is available" for (see `fetchForecasts`). */
  noData: ModelName[];
}

export const DEFAULT_BASE_URL = "https://api.open-meteo.com";
export const NEIGHBOR_DISTANCE_M = 8047;
export const NEIGHBOR_BEARINGS: readonly number[] = [0, 90, 180, 270];
/** Center point plus N, E, S, W. */
export const NEIGHBOR_POINTS_PER_SITE = 1 + NEIGHBOR_BEARINGS.length;

const SURFACE_VARIABLES = [
  "temperature_2m",
  "dew_point_2m",
  "precipitation",
  "wind_speed_10m",
  "wind_direction_10m",
  "wind_gusts_10m",
  "cape",
  "boundary_layer_height",
  "cloud_cover_low",
];
const LEVEL_VARIABLES = ["wind_speed", "wind_direction", "temperature", "geopotential_height"];

const LEVEL_HOURLY_VARIABLES = PRESSURE_LEVELS.flatMap((level) =>
  LEVEL_VARIABLES.map((v) => `${v}_${level}hPa`),
);

// Request URLs

/**
 * The first and last day to fetch, inclusive. Open-Meteo reads them in each location's own time zone
 * (`timezone=auto`), so every location gets the same calendar days in its own zone.
 */
export interface ForecastDates {
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
}

interface Point {
  coord: Coordinate;
  elevation: string;
}

/** Whether `model` covers every point the site sends: its forecast points and its neighbor ring. */
export function coversSite(model: ModelName, launches: readonly Launch[]): boolean {
  return coversPoints(FORECAST_MODELS[model], launches);
}

function coversPoints(model: ForecastModel, launches: readonly Launch[]): boolean {
  const points = [...sitePoints(launches).points.map((p) => p.coordinate), ...ringPoints(launches)];
  return points.every(model.covers);
}

/**
 * Whether `model` is predicted to cover the days through `lastDate`, asked on the device's `today`:
 * through today plus its range in whole days, less a day of slack for the run delay and a site's zone
 * being behind the device's.
 */
function inRange(model: ForecastModel, lastDate: Temporal.PlainDate, today: Temporal.PlainDate): boolean {
  const days = Math.floor(model.range.total({ unit: "days" })) - 1;
  return Temporal.PlainDate.compare(lastDate, today.add({ days })) <= 0;
}

/**
 * The models a site is fetched with when `chosen` is the pilot's choice and the fetch ends on
 * `lastDate`: the first two in `modelOrder(chosen)` that cover every point the site sends (its
 * forecast points and its neighbor ring, so a site never has a model for some launches and not
 * others) and are in range for `lastDate`. When neither has `daylight`, the first covering one that
 * has is added, so the site has a zone and daylight. When none is in range, the first covering model
 * alone.
 *
 * `models` stands in for `FORECAST_MODELS` in tests, to reach branches no real model reaches. Its
 * order is then `chosen` and the rest in the table's key order, as `modelOrder` orders `MODEL_NAMES`.
 */
export function siteModels(
  launches: readonly Launch[],
  chosen: ModelName,
  lastDate: Temporal.PlainDate,
  today: Temporal.PlainDate,
): ModelName[];
export function siteModels<M extends string>(
  launches: readonly Launch[],
  chosen: M,
  lastDate: Temporal.PlainDate,
  today: Temporal.PlainDate,
  models: Readonly<Record<M, ForecastModel>>,
): M[];
export function siteModels(
  launches: readonly Launch[],
  chosen: string,
  lastDate: Temporal.PlainDate,
  today: Temporal.PlainDate,
  models: Readonly<Record<string, ForecastModel>> = FORECAST_MODELS,
): string[] {
  const order: readonly string[] =
    models === FORECAST_MODELS
      ? modelOrder(chosen as ModelName)
      : [chosen, ...Object.keys(models).filter((name) => name !== chosen)];
  const meta = (name: string): ForecastModel => {
    const model = models[name];
    if (model === undefined) throw new Error(`unknown model ${name}`);
    return model;
  };
  const covering = order.filter((name) => coversPoints(meta(name), launches));
  const pair = covering.filter((name) => inRange(meta(name), lastDate, today)).slice(0, 2);
  if (pair.length === 0) return covering.slice(0, 1);
  if (pair.some((name) => meta(name).daylight)) return pair;
  const daylight = covering.find((name) => meta(name).daylight);
  return daylight === undefined ? pair : [...pair, daylight];
}

/**
 * One model's surface variables at each site's points (see `sitePoints`), site by site, each at its
 * own elevation. A `daylight` model's (ECMWF's) also has sunrise and sunset. `sites` holds each site's launches.
 */
export function surfaceRequestURL(
  model: ModelName,
  sites: readonly (readonly Launch[])[],
  dates: ForecastDates,
  baseURL = DEFAULT_BASE_URL,
): string {
  const config = FORECAST_MODELS[model];
  return makeURL(baseURL, forecastPoints(sites), SURFACE_VARIABLES, config.ids.surface, config.daylight, dates);
}

/** One model's pressure-level variables at the same points as `surfaceRequestURL`. */
export function levelsRequestURL(
  model: ModelName,
  sites: readonly (readonly Launch[])[],
  dates: ForecastDates,
  baseURL = DEFAULT_BASE_URL,
): string {
  const { levels } = FORECAST_MODELS[model].ids;
  return makeURL(baseURL, forecastPoints(sites), LEVEL_HOURLY_VARIABLES, levels, false, dates);
}

function forecastPoints(sites: readonly (readonly Launch[])[]): Point[] {
  return sites.flatMap((launches) =>
    sitePoints(launches).points.map((p) => ({
      coord: p.coordinate,
      elevation: elevationM(p).toFixed(1),
    })),
  );
}

/** The site's neighbor ring: its highest launch (the "center"), then N, E, S, W. */
export function ringPoints(launches: readonly Launch[]): Coordinate[] {
  const center = sitePoints(launches).points[0].coordinate;
  return [center, ...NEIGHBOR_BEARINGS.map((bearing) => offset(center, bearing, NEIGHBOR_DISTANCE_M))];
}

/**
 * One model's 10 m winds at five points per site, site-major: the site's highest launch (the
 * "center"), then N, E, S, W.
 *
 * Every point uses `elevation=nan`. With an explicit elevation Open-Meteo picks the grid cell whose
 * terrain best matches it (a request for Crested Butte's launch landed ~10 km north), whereas `nan` picks the
 * nearest cell. The neighbor check must compare like with like, so the center point is requested with
 * the same `nan` selection as the neighbors rather than reusing the (elevation-matched) site points.
 */
export function neighborRequestURL(
  model: ModelName,
  sites: readonly (readonly Launch[])[],
  dates: ForecastDates,
  baseURL = DEFAULT_BASE_URL,
): string {
  const points = sites.flatMap((launches) => ringPoints(launches).map((coord) => ({ coord, elevation: "nan" })));
  const { neighbors } = FORECAST_MODELS[model].ids;
  return makeURL(baseURL, points, ["wind_speed_10m", "wind_direction_10m"], neighbors, false, dates);
}

/** Each kind's URL builder, in the order a load sends them. */
export const REQUEST_URLS: readonly (readonly [RequestKind, typeof surfaceRequestURL])[] = [
  ["surface", surfaceRequestURL],
  ["levels", levelsRequestURL],
  ["neighbors", neighborRequestURL],
];

/**
 * Hand-joined: URLSearchParams would encode the commas and slashes. Asks for `dates`, each read in the
 * location's own zone. `daily` adds sunrise and sunset.
 */
function makeURL(
  baseURL: string,
  points: readonly Point[],
  hourly: readonly string[],
  model: string,
  daily: boolean,
  dates: ForecastDates,
): string {
  const items: [string, string][] = [
    ["latitude", points.map((p) => p.coord.latitude.toFixed(4)).join(",")],
    ["longitude", points.map((p) => p.coord.longitude.toFixed(4)).join(",")],
    ["elevation", points.map((p) => p.elevation).join(",")],
    ["hourly", hourly.join(",")],
    ...(daily ? [["daily", "sunrise,sunset"] as [string, string]] : []),
    ["models", model],
    ["wind_speed_unit", "mph"],
    ["timezone", "auto"],
    ["start_date", dates.start.toString()],
    ["end_date", dates.end.toString()],
    ["timeformat", "unixtime"],
  ];
  const query = items.map(([k, v]) => `${k}=${v}`).join("&");
  const base = baseURL.endsWith("/") ? baseURL.slice(0, -1) : baseURL;
  return `${base}/v1/forecast?${query}`;
}

// Fetch

export interface FetchOptions {
  transport: Transport;
  baseURL?: string | undefined;
  /** The days to fetch, each read in the location's own zone. */
  dates: ForecastDates;
}

/** One model's requests for its sites, as indexes into the load's sites, settled together. */
interface ModelUnit {
  model: ModelName;
  indexes: number[];
  sites: (readonly Launch[])[];
  /** Per site of `sites`, whether this model is its ring model, so the neighbor request has its ring. */
  rings: boolean[];
  /** `neighbors` is absent when none of the sites has this model as its ring model. */
  results: {
    surface: PromiseSettledResult<string>;
    levels: PromiseSettledResult<string>;
    neighbors?: PromiseSettledResult<string>;
  };
}

/**
 * Sends a surface and a levels request per model, each for the sites that ask for that model, and a
 * neighbor request for the sites whose `ring` it is, all at once, and cuts the responses into one
 * slice per site, in request order. A model that is no site's ring sends no neighbor request. The
 * slices are not parsed here (see `parseSiteForecasts`), beyond checking their location counts.
 *
 * A model's requests whose failures are all "No data is available", for a model that may lack data
 * (RRFS), are dropped: its sites get no slice of it and list it in `noData`, and a site whose ring it
 * was has no ring.
 *
 * Every request settles before this fails. If any got a 429 that's the error thrown, because the
 * 429 decides the hold, however the others failed. Otherwise the first failure in request order
 * (each model's surface, levels and neighbors, in `MODEL_NAMES` order) is thrown, a "no data" answer
 * last.
 */
export async function fetchForecasts(
  requests: readonly SiteRequest[],
  options: FetchOptions,
): Promise<FetchedSite[]> {
  const baseURL = options.baseURL ?? DEFAULT_BASE_URL;
  const units = await Promise.all(
    MODEL_NAMES.flatMap((model) => {
      const indexes = requests.flatMap((r, i) => (r.models.includes(model) ? [i] : []));
      if (indexes.length === 0) return [];
      return [
        fetchUnit(
          model,
          indexes,
          indexes.map((i) => requests[i]?.launches ?? []),
          indexes.map((i) => requests[i]?.ring === model),
          options.transport,
          options.dates,
          baseURL,
        ),
      ];
    }),
  );

  const dropped = units.filter((unit) => FORECAST_MODELS[unit.model].mayLackData && isDroppable(unit));
  const kept = units.filter((unit) => !dropped.includes(unit));
  const reasons = kept.flatMap(rejections);
  if (reasons.length > 0) {
    throw (
      reasons.find((reason) => reason instanceof OpenMeteoError && reason.status === 429) ??
      reasons.find((reason) => !isNoData(reason)) ??
      reasons[0]
    );
  }

  for (const unit of dropped) {
    console.warn(`Open-Meteo has no ${unit.model.toUpperCase()} data for ${unit.sites.length} site(s); using the other models`);
  }

  const slices = new Map<ModelName, Map<number, ModelLocations>>();
  for (const { model, indexes, sites: modelSites, rings: modelRings, results } of kept) {
    const bodies: ModelRaw = { surface: bodyOf(results.surface), levels: bodyOf(results.levels) };
    if (results.neighbors !== undefined) bodies.neighbors = bodyOf(results.neighbors);
    const split = splitModel(model, bodies, modelSites, modelRings);
    const bySite = new Map<number, ModelLocations>();
    indexes.forEach((siteIndex, k) => {
      const slice = split[k];
      if (slice === undefined) throw shape(`${model} has no slice for site ${siteIndex}`);
      bySite.set(siteIndex, slice);
    });
    slices.set(model, bySite);
  }
  return requests.map((_, i) => {
    const raw: ForecastRaw = {};
    for (const model of MODEL_NAMES) {
      const locations = slices.get(model)?.get(i);
      if (locations !== undefined) raw[model] = modelRaw(locations);
    }
    const noData = dropped.filter((unit) => unit.indexes.includes(i)).map((unit) => unit.model);
    return { raw, noData };
  });
}

/**
 * Sends one model's requests at once, in `REQUEST_URLS` order, and settles them as one: surface and
 * levels for `sites`, and neighbors for the sites `rings` marks, if any.
 */
async function fetchUnit(
  model: ModelName,
  indexes: number[],
  sites: (readonly Launch[])[],
  rings: boolean[],
  transport: Transport,
  dates: ForecastDates,
  baseURL: string,
): Promise<ModelUnit> {
  const ringSites = sites.filter((_, k) => rings[k] === true);
  const sent = REQUEST_URLS.flatMap(([kind, build]) => {
    const forSites = kind === "neighbors" ? ringSites : sites;
    return forSites.length === 0 ? [] : [{ kind, url: build(model, forSites, dates, baseURL) }];
  });
  const settled = await Promise.allSettled(sent.map(({ url }) => load(transport, url)));
  const results: Partial<Record<RequestKind, PromiseSettledResult<string>>> = {};
  sent.forEach(({ kind }, i) => {
    const result = settled[i];
    if (result !== undefined) results[kind] = result;
  });
  const { surface, levels, neighbors } = results;
  if (surface === undefined || levels === undefined) throw new Error("a request kind was not sent");
  return { model, indexes, sites, rings, results: neighbors === undefined ? { surface, levels } : { surface, levels, neighbors } };
}

/** The unit's failures, in request order. */
function rejections({ results }: ModelUnit): unknown[] {
  return [results.surface, results.levels, results.neighbors].flatMap((r) =>
    r?.status === "rejected" ? [r.reason as unknown] : [],
  );
}

/** Whether the unit failed, and only because Open-Meteo has no data for its locations. */
function isDroppable(unit: ModelUnit): boolean {
  const failures = rejections(unit);
  return failures.length > 0 && failures.every(isNoData);
}

/** A settled request's body. Only called once no failure remains. */
function bodyOf(result: PromiseSettledResult<string>): string {
  if (result.status === "rejected") throw result.reason as unknown;
  return result.value;
}

/** Open-Meteo's answer for a location outside a model's grid. */
function isNoData(reason: unknown): boolean {
  return reason instanceof OpenMeteoError && reason.kind === "api" && reason.detail.includes("No data is available");
}

/**
 * Open-Meteo reports a bad request as a 400 with a JSON body, so that reason is preferred over the
 * bare status. Every other non-200 status is `http`, even when its body is error JSON: a 429 must be
 * recognizable as a rate limit, and keeps the body's reason, which says which limit was hit.
 */
async function load(transport: Transport, url: string): Promise<string> {
  const { status, body } = await transport(url);
  if (status === 400 || status === 429) {
    const parsed = tryParseJSON(body);
    const reason = parsed.ok ? apiErrorReason(parsed.value) : undefined;
    if (status === 400 && reason !== undefined) throw new OpenMeteoError("api", reason);
    if (status === 429) throw new OpenMeteoError("http", reason ?? "request failed", { status });
  }
  if (status !== 200) throw new OpenMeteoError("http", "request failed", { status });
  return body;
}

// Parsing

type Series = (number | null)[];
type SeriesMap = Record<string, Series>;

interface Location {
  hourly: SeriesMap | undefined;
  daily: SeriesMap | undefined;
  /** The location's zone, as Open-Meteo resolved it for `timezone=auto`. Not checked here. */
  timeZone: unknown;
}

/**
 * One model's location objects, unchecked: a load's, or one site's (its points and its ring).
 * `neighbors` is absent when the model wasn't fetched with a ring.
 */
interface ModelLocations {
  surface: unknown[];
  levels: unknown[];
  neighbors?: unknown[];
}

/** One site's locations, per model present. */
type SiteLocations = Partial<Record<ModelName, ModelLocations>>;

function shape(detail: string, cause?: unknown): OpenMeteoError {
  return new OpenMeteoError("unexpectedShape", detail, cause === undefined ? undefined : { cause });
}

/** The reason from an Open-Meteo error body (`{ "error": true, "reason": ... }`), already parsed. */
function apiErrorReason(value: unknown): string | undefined {
  if (!isRecord(value) || value["error"] !== true) return undefined;
  const reason = value["reason"];
  return typeof reason === "string" ? reason : "Unknown API error";
}

function seriesMap(v: unknown, where: string): SeriesMap | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isRecord(v)) throw shape(`${where} is not an object`);
  const result: SeriesMap = {};
  for (const [key, series] of Object.entries(v)) {
    if (!Array.isArray(series)) throw shape(`${where}.${key} is not an array`);
    for (const x of series) {
      if (x !== null && typeof x !== "number") throw shape(`${where}.${key} has a non-numeric value`);
    }
    result[key] = series as Series;
  }
  return result;
}

function toLocation(v: unknown, where: string): Location {
  if (!isRecord(v)) throw shape(`${where} is not an object`);
  return {
    hourly: seriesMap(v["hourly"], `${where}.hourly`),
    daily: seriesMap(v["daily"], `${where}.daily`),
    timeZone: v["timezone"],
  };
}

/** The body's location objects, unchecked. A single-location request answers with a bare object. */
function rawLocations(body: string): unknown[] {
  const parsed = tryParseJSON(body);
  if (!parsed.ok) throw shape("body is not valid JSON", parsed.error);
  const value = parsed.value;
  const reason = apiErrorReason(value);
  if (reason !== undefined) throw new OpenMeteoError("api", reason);
  return Array.isArray(value) ? value : [value];
}

function modelLocations(raw: ModelRaw): ModelLocations {
  const locations: ModelLocations = { surface: rawLocations(raw.surface), levels: rawLocations(raw.levels) };
  if (raw.neighbors !== undefined) locations.neighbors = rawLocations(raw.neighbors);
  return locations;
}

/** The locations as the bodies of a response for exactly them. */
function modelRaw({ surface, levels, neighbors }: ModelLocations): ModelRaw {
  const raw: ModelRaw = { surface: JSON.stringify(surface), levels: JSON.stringify(levels) };
  if (neighbors !== undefined) raw.neighbors = JSON.stringify(neighbors);
  return raw;
}

/**
 * Throws unless `model`'s bodies have one surface and one levels location per point, and
 * `ringCount` rings, where `pointCounts` holds each site's number of points.
 */
function checkCounts(
  model: ModelName,
  pointCounts: readonly number[],
  ringCount: number,
  { surface, levels, neighbors = [] }: ModelLocations,
): void {
  const pointCount = pointCounts.reduce((sum, n) => sum + n, 0);
  const neighborCount = ringCount * NEIGHBOR_POINTS_PER_SITE;
  if (surface.length !== pointCount || levels.length !== pointCount || neighbors.length !== neighborCount) {
    throw shape(
      `expected ${pointCount} surface, ${pointCount} levels and ${neighborCount} neighbor locations from ${model}, got ${surface.length}, ${levels.length} and ${neighbors.length}`,
    );
  }
}

/**
 * Cuts one model's bodies for `sites` (each site's launches) into one slice per site, in order: each
 * site owns its next points (see `sitePoints`), and each site `rings` marks owns the next ring of the
 * neighbor body, which holds only those sites' rings. Each slice is a valid response for that site
 * alone, with no `neighbors` for a site without a ring.
 */
function splitModel(
  model: ModelName,
  raw: ModelRaw,
  sites: readonly (readonly Launch[])[],
  rings: readonly boolean[],
): ModelLocations[] {
  const { surface, levels, neighbors = [] } = modelLocations(raw);
  const pointCounts = sites.map((launches) => sitePoints(launches).points.length);
  checkCounts(model, pointCounts, rings.filter(Boolean).length, { surface, levels, neighbors });
  let start = 0;
  let ring = 0;
  return pointCounts.map((n, i) => {
    const end = start + n;
    const slice: ModelLocations = { surface: surface.slice(start, end), levels: levels.slice(start, end) };
    if (rings[i] === true) {
      slice.neighbors = neighbors.slice(ring, ring + NEIGHBOR_POINTS_PER_SITE);
      ring += NEIGHBOR_POINTS_PER_SITE;
    }
    start = end;
    return slice;
  });
}

/**
 * A run of hours as `ZonedDateTime`s in one zone, built once and shared by every series with the same
 * times, so a site's series hold the same instances.
 */
interface Axis {
  /** The unix seconds the times were built from. */
  unix: Series;
  zone: TimeZone;
  times: readonly Temporal.ZonedDateTime[];
}

/** `shared` when `unix` are its times in its zone, else a new axis for them. */
function axisFor(shared: Axis | undefined, unix: Series, zone: TimeZone): Axis {
  if (shared !== undefined && shared.zone === zone && sameTimes(shared.unix, unix)) return shared;
  return { unix, zone, times: unix.map((t) => zonedTime(t, zone)) };
}

function sameTimes(a: Series, b: Series): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

/** Unix seconds as a `ZonedDateTime` in `zone`. */
function zonedTime(unix: number | null | undefined, zone: TimeZone): Temporal.ZonedDateTime {
  if (unix === null || unix === undefined) throw shape("null timestamp");
  try {
    return Temporal.Instant.fromEpochMilliseconds(unix * 1000).toZonedDateTimeISO(zone);
  } catch (error) {
    throw shape(`invalid timestamp ${unix}`, error);
  }
}

/** One model's series at one forecast point, from its surface and levels locations. */
interface PointForecast {
  /** The point's hours. */
  axis: Axis;
  hours: ModelHour[];
  /** The surface location's daily series. */
  daily: SeriesMap | undefined;
}

/** `model`'s series at point `p` of a site, on `shared` when its hours are the same. */
function pointForecast(
  model: ModelName,
  locs: ModelLocations,
  p: number,
  shared: Axis | undefined,
  zoneOverride?: TimeZone,
): PointForecast {
  const where = `${model} point location ${p}`;
  const surfaceLoc = toLocation(locs.surface[p], `${model} surface location ${p}`);
  const levelLoc = toLocation(locs.levels[p], `${model} levels location ${p}`);
  const surface = surfaceLoc.hourly;
  const times = surface?.["time"];
  if (surface === undefined || times === undefined) throw shape(`${where} has no hourly time`);
  const levelSeries = levelLoc.hourly;
  const levelTimes = levelSeries?.["time"];
  if (levelSeries === undefined || levelTimes === undefined) {
    throw shape(`${where} has no hourly time in the levels response`);
  }
  if (!sameTimes(levelTimes, times)) {
    throw shape(`${where} has different times in the surface and levels responses`);
  }
  const timeZone = surfaceLoc.timeZone;
  if (typeof timeZone !== "string" || !isTimeZone(timeZone)) throw shape(`${where} has no valid timezone`);
  if (levelLoc.timeZone !== timeZone) {
    throw shape(`${where} has different time zones in the surface and levels responses`);
  }
  const axis = axisFor(shared, times, zoneOverride ?? timeZone);
  return {
    axis,
    hours: axis.times.map((time, i) => modelHour(time, i, surface, levelSeries)),
    daily: surfaceLoc.daily,
  };
}

/** `model`'s neighbor-request locations' 10 m winds, center first, on the site's hours when they match. */
function ringWinds(model: ModelName, neighbors: readonly unknown[], site: Axis): NeighborWind[][] {
  return neighbors.map((el, n) => {
    const where = `${model} neighbor location ${n}`;
    const hourly = toLocation(el, where).hourly;
    const times = hourly?.["time"];
    if (hourly === undefined || times === undefined) throw shape(`${where} has no hourly time`);
    return neighborWinds(axisFor(site, times, site.zone).times, hourly);
  });
}

/**
 * One forecast per launch of one site, in launch order, from the site's slice (see `fetchForecasts`),
 * whatever models it holds. `noData` lists the models fetched for the site that had no data. Each launch gets its point's series of each model (see `sitePoints`) and
 * the site's ring. Launches sharing a point share the arrays, as a site's launches share the ring.
 *
 * The site's times, zone and daylight come from its reference model: the first model in
 * `MODEL_NAMES` order with `daylight` among those present. Its first point's hours, in that point's
 * zone, are built once, and every series of the site with the same hours (its other points, the other
 * models' and the ring) shares those `ZonedDateTime`s. A series with other hours, as across a zone
 * line, gets its own, and is joined by time as before. Another model's point is read in the reference
 * model's point's zone, whatever zone its own cell reports: the unix times are instants, and two
 * models' cells can fall either side of a zone line.
 *
 * The ring is the ring model's (see `ringModel`) among the models present. When that model has no
 * neighbors in the slice, the site has no ring.
 */
export function parseSiteForecasts(
  raw: ForecastRaw,
  launches: readonly Launch[],
  noData: readonly ModelName[] = [],
): LaunchForecast[] {
  const locations: SiteLocations = {};
  for (const model of MODEL_NAMES) {
    const modelRawBodies = raw[model];
    if (modelRawBodies !== undefined) locations[model] = modelLocations(modelRawBodies);
  }
  return siteForecasts(locations, launches, noData);
}

/** The model a site's times, zone and daylight come from: the first present that has `daylight`. */
function referenceModel(present: readonly ModelName[]): ModelName | undefined {
  return present.find((model) => FORECAST_MODELS[model].daylight);
}

function siteForecasts(
  locations: SiteLocations,
  launches: readonly Launch[],
  noData: readonly ModelName[],
): LaunchForecast[] {
  const { points, pointOf } = sitePoints(launches);
  const present = MODEL_NAMES.filter((model) => locations[model] !== undefined);
  for (const model of present) {
    const modelLocs = locations[model];
    if (modelLocs !== undefined) checkCounts(model, [points.length], modelLocs.neighbors === undefined ? 0 : 1, modelLocs);
  }
  const reference = referenceModel(present);
  const referenceLocs = reference === undefined ? undefined : locations[reference];
  if (reference === undefined || referenceLocs === undefined) throw shape("a site has no model with daylight");

  const first = pointForecast(reference, referenceLocs, 0, undefined);
  const siteAxis = first.axis;
  const referencePoints = [
    first,
    ...points.slice(1).map((_, p) => pointForecast(reference, referenceLocs, p + 1, siteAxis)),
  ];
  const modelPoints: Partial<Record<ModelName, PointForecast[]>> = { [reference]: referencePoints };
  for (const model of present) {
    const modelLocs = locations[model];
    if (model === reference || modelLocs === undefined) continue;
    modelPoints[model] = referencePoints.map(({ axis }, p) => pointForecast(model, modelLocs, p, axis, axis.zone));
  }

  const ring = siteRing(locations, present, siteAxis);
  const days = referencePoints.map(({ axis, daily }) => daylightDays(daily, axis.zone));

  return launches.map((launch, i) => {
    const p = pointOf[i] ?? -1;
    const pointDays = days[p];
    const pointElevationFt = points[p]?.elevationFt;
    if (referencePoints[p] === undefined || pointDays === undefined || pointElevationFt === undefined) {
      throw new Error(`launch ${launch.id} has no forecast point`);
    }
    const series: Partial<Record<ModelName, ModelHour[]>> = {};
    for (const model of present) {
      const hours = modelPoints[model]?.[p]?.hours;
      if (hours !== undefined) series[model] = hours;
    }
    return { launchID: launch.id, pointElevationFt, series, ring, noData, days: pointDays };
  });
}

/** The site's ring from its ring model among `present`, or undefined when that model has no neighbors. */
function siteRing(locations: SiteLocations, present: readonly ModelName[], siteAxis: Axis): SiteRing | undefined {
  const model = ringModel(present);
  const neighbors = model === undefined ? undefined : locations[model]?.neighbors;
  if (model === undefined || neighbors === undefined) return undefined;
  const [center = [], ...ring] = ringWinds(model, neighbors, siteAxis);
  return {
    model,
    center,
    neighbors: NEIGHBOR_BEARINGS.map((bearingDeg, b) => ({ bearingDeg, winds: ring[b] ?? [] })),
  };
}

/** Sunrise and sunset, from the reference model's surface response (a model with `daylight` set). */
function daylightDays(daily: SeriesMap | undefined, zone: TimeZone): DaylightDay[] {
  const rise = daily?.["sunrise"];
  const set = daily?.["sunset"];
  return rise === undefined || set === undefined ? [] : zipDays(rise, set, zone);
}

/** Like Swift's `zip`, truncates to the shorter series. */
function zipDays(rise: Series, set: Series, zone: TimeZone): DaylightDay[] {
  const n = Math.min(rise.length, set.length);
  const days: DaylightDay[] = [];
  for (let i = 0; i < n; i++) {
    days.push({ sunrise: zonedTime(rise[i], zone), sunset: zonedTime(set[i], zone) });
  }
  return days;
}

/** Each response holds one model, so its series are keyed by the variable alone. */
function value(hourly: SeriesMap, variable: string, i: number): number | undefined {
  return hourly[variable]?.[i] ?? undefined;
}

/** One hour of a model, from its surface and levels series. */
function modelHour(time: Temporal.ZonedDateTime, i: number, surface: SeriesMap, levelSeries: SeriesMap): ModelHour {
  const v = (name: string): number | undefined => value(surface, name, i);
  return {
    time,
    tempC: v("temperature_2m"),
    dewpointC: v("dew_point_2m"),
    precipMm: v("precipitation"),
    windMph: v("wind_speed_10m"),
    windDir: v("wind_direction_10m"),
    gustMph: v("wind_gusts_10m"),
    capeJkg: v("cape"),
    blhM: v("boundary_layer_height"),
    lowCloudPct: v("cloud_cover_low"),
    levels: levels(i, levelSeries),
  };
}

function levels(i: number, hourly: SeriesMap): Partial<Record<PressureLevel, LevelData>> {
  const result: Partial<Record<PressureLevel, LevelData>> = {};
  for (const p of PRESSURE_LEVELS) {
    result[p] = {
      windMph: value(hourly, `wind_speed_${p}hPa`, i),
      windDir: value(hourly, `wind_direction_${p}hPa`, i),
      tempC: value(hourly, `temperature_${p}hPa`, i),
      heightM: value(hourly, `geopotential_height_${p}hPa`, i),
    };
  }
  return result;
}

function neighborWinds(times: readonly Temporal.ZonedDateTime[], hourly: SeriesMap): NeighborWind[] {
  return times.map((time, i) => ({
    time,
    windMph: value(hourly, "wind_speed_10m", i),
    windDir: value(hourly, "wind_direction_10m", i),
  }));
}
