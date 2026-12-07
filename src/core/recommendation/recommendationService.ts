import type { LaunchForecast } from "../forecast/models";
import { fetchFailureKind, LoadAbortedError, RateLimitHoldError } from "../forecast/fetchFailure";
import type { FetchFailureKind } from "../forecast/fetchFailure";
import { fetchForecasts, OpenMeteoError, parseSiteForecasts, siteModels } from "../forecast/openMeteoClient";
import type { ForecastDates, ForecastRaw, Transport } from "../forecast/openMeteoClient";
import { dayKey, mainKey, youngerThan } from "../forecast/siteForecastCache";
import type {
  CachedModel,
  CachedModels,
  SiteForecastCache,
  SiteForecastSave,
} from "../forecast/siteForecastCache";
import { SCORING_DEFAULTS } from "../scoring/defaults";
import type { ScoringDefaults } from "../scoring/defaults";
import { FORECAST_MODELS, MAX_DAYS_AHEAD, ringModel } from "../forecast/forecastModels";
import type { ModelName } from "../forecast/forecastModels";
import { daylightDayFor, targetDay } from "../scoring/windowFinder";
import type { SiteProvider } from "../sites/siteProvider";
import type { Site } from "../sites/site";
import { formatDate, sameDay, todayIn } from "../time";
import type { TimeZone } from "../time";
import { evaluateLaunch } from "./evaluateLaunch";
import { rankSites, recommendSite } from "./ranker";
import type { RecommendationResult, Unloaded } from "./types";

export interface RecommendationRequest {
  forceRefresh: boolean;
  /**
   * The sites to evaluate. Only these are fetched and returned; unknown ids are ignored. The order is
   * nearest first: earlier sites go in earlier batches, and the first loaded one that covers today
   * decides the default day.
   */
  siteIds: readonly string[];
  /**
   * The day to evaluate, a date on the device. Undefined means the default: today, or tomorrow after
   * today's sunset. Today and tomorrow come from the main forecast; a later day is fetched on its own.
   */
  day?: Temporal.PlainDate | undefined;
  /**
   * The chosen model, first in the priority order (`modelOrder`). A launch uses the next model in the
   * order where it doesn't cover the site or the day.
   */
  model: ModelName;
  /**
   * Fetch nothing, as during a rate-limit hold: a site whose cached models aren't all fresh uses
   * stale copies, or is unloaded as `rateLimited`.
   */
  cacheOnly?: boolean | undefined;
}

export interface RecommendationDeps {
  siteProvider: SiteProvider;
  transport: Transport;
  baseURL?: string | undefined;
  /** Holds each site's forecast: the main one (today and tomorrow) and single days after tomorrow. */
  cache: SiteForecastCache;
  now: () => Temporal.Instant;
  /** The device's time zone. Today is the device's date in it. */
  timeZone: TimeZone;
  defaults?: ScoringDefaults | undefined;
  /** Checked before each batch. Once it is aborted, the load stops with a `LoadAbortedError`. */
  signal?: { readonly aborted: boolean } | undefined;
  /** Sites per batch. `FETCH_BATCH_SITES` unless set. */
  batchSize?: number | undefined;
}

/**
 * Sites fetched in one batch. A batch sends a surface and a levels request for each model its sites
 * need, and a neighbor request for each model that is some site's ring model.
 */
export const FETCH_BATCH_SITES = 10;

/**
 * How many days after today can be asked for: the farthest any model reaches. On the days past the
 * other models' ranges, sites get only the longest-running one.
 */
export { MAX_DAYS_AHEAD };

/** Thrown for a requested day before today or more than `MAX_DAYS_AHEAD` days after it. */
export class DayOutOfRangeError extends Error {
  constructor(day: Temporal.PlainDate, today: Temporal.PlainDate) {
    super(
      `There's no forecast for ${formatDate(day)}. Pick a day from ${formatDate(today)} to ${formatDate(today.add({ days: MAX_DAYS_AHEAD }))}.`,
    );
    this.name = "DayOutOfRangeError";
  }
}

/**
 * The default day, from the sunset of the first forecast that covers today (it decides for every
 * site). `todayDate` is the device's date.
 */
function defaultDay(
  forecasts: readonly LaunchForecast[],
  now: Temporal.Instant,
  todayDate: Temporal.PlainDate,
): Temporal.PlainDate | undefined {
  for (const { days } of forecasts) {
    const today = daylightDayFor(days, todayDate);
    if (today !== undefined) return targetDay(now, today.sunset, todayDate);
  }
  return undefined;
}

/**
 * The default day (see `defaultDay`), when some forecast also covers it. Undefined when no forecast
 * covers both today and the default day.
 */
export function resolveTargetDay(
  forecasts: readonly LaunchForecast[],
  now: Temporal.Instant,
  todayDate: Temporal.PlainDate,
): Temporal.PlainDate | undefined {
  for (const { days } of forecasts) {
    const today = daylightDayFor(days, todayDate);
    if (today === undefined) continue;
    const which = targetDay(now, today.sunset, todayDate);
    if (daylightDayFor(days, which) !== undefined) return which;
  }
  return undefined;
}

/** True when some forecast has daylight for the day. */
function covers(forecasts: readonly LaunchForecast[], day: Temporal.PlainDate): boolean {
  return forecasts.some((f) => daylightDayFor(f.days, day) !== undefined);
}

interface Loaded {
  forecasts: LaunchForecast[];
  day: Temporal.PlainDate;
  /** The oldest fetch time among the loaded sites. */
  fetchedAt: Temporal.Instant;
  fallback: FetchFailureKind | undefined;
  /** The sites with a forecast. */
  siteIds: ReadonlySet<string>;
  unloaded: Unloaded | undefined;
  rateLimitReason: string | undefined;
}

/** Which forecast to load: the main one or a single day, and the day it must cover. */
interface Source {
  /** The site's cache entry key. */
  keyFor: (siteId: string) => string;
  /** The days to fetch. */
  dates: ForecastDates;
  /** The day to evaluate, from the parsed forecasts. Undefined when they don't cover it. */
  dayFor: (forecasts: readonly LaunchForecast[]) => Temporal.PlainDate | undefined;
}

interface Usable {
  forecasts: LaunchForecast[];
  /** The oldest fetch time of the models with data. */
  fetchedAt: Temporal.Instant;
}

/** One open site to load: its cache key, the models it needs, and what the cache holds for it. */
interface SiteLoad {
  site: Site;
  key: string;
  /** The models the site is evaluated with (see `siteModels`). */
  needed: ModelName[];
  /** The site's cached models, whatever their age and days. */
  cached: CachedModels;
}

/** A site that can't load from the cache as is. */
interface ToFetch extends SiteLoad {
  /** The needed models to fetch: the ones not fresh in the cache, or all when the fresh ones didn't do. */
  missing: ModelName[];
  /** Whether a failed fetch may fall back on `cached`: not when it was all fresh and already unusable. */
  fallBack: boolean;
}

/**
 * Whether a cached model can be used without a fetch: younger than `maxAge` milliseconds, fetched
 * for exactly `dates`, and, as the site's ring model, with its ring (or its "no data" answer).
 */
function isFresh(
  cached: CachedModel | undefined,
  isRing: boolean,
  now: Temporal.Instant,
  maxAge: number,
  dates: ForecastDates,
): boolean {
  if (cached === undefined) return false;
  return (
    youngerThan(cached, now, maxAge) &&
    cached.start.equals(dates.start) &&
    cached.end.equals(dates.end) &&
    (!isRing || "noData" in cached || cached.raw.neighbors !== undefined)
  );
}

/**
 * The site's forecasts from `models`, the copy each needed model has there. Undefined when a needed
 * model has none, or none has data. Throws when they don't parse.
 */
function parseModels(models: CachedModels, { site, needed }: SiteLoad): Usable | undefined {
  const raw: ForecastRaw = {};
  const noData: ModelName[] = [];
  let fetchedAt: Temporal.Instant | undefined;
  for (const model of needed) {
    const cached = models[model];
    if (cached === undefined) return undefined;
    if ("noData" in cached) {
      noData.push(model);
      continue;
    }
    raw[model] = cached.raw;
    if (fetchedAt === undefined || Temporal.Instant.compare(cached.fetchedAt, fetchedAt) < 0) fetchedAt = cached.fetchedAt;
  }
  if (fetchedAt === undefined) return undefined;
  return { forecasts: parseSiteForecasts(raw, site.launches, noData), fetchedAt };
}

/**
 * Whether the site's fresh models, the needed ones not in `missing`, parse on their own, so they can
 * be used with the missing ones once fetched. Only a set with a `daylight` model can be parsed alone;
 * any other set passes unchecked.
 */
function freshParses(load: SiteLoad, missing: readonly ModelName[]): boolean {
  const fresh = load.needed.filter((model) => !missing.includes(model));
  if (!fresh.some((model) => FORECAST_MODELS[model].daylight)) return true;
  try {
    parseModels(load.cached, { ...load, needed: fresh });
    return true;
  } catch (error) {
    console.warn("Ignoring an unreadable forecast cache entry", error);
    return false;
  }
}

/**
 * Cached models are usable when each needed model has a copy, they parse and they cover the day.
 * Otherwise they count as no entry.
 */
function usableModels(models: CachedModels, load: SiteLoad, source: Source): Usable | undefined {
  try {
    const usable = parseModels(models, load);
    return usable === undefined || source.dayFor(usable.forecasts) === undefined ? undefined : usable;
  } catch (error) {
    console.warn("Ignoring an unreadable forecast cache entry", error);
    return undefined;
  }
}

/**
 * The loaded sites' forecasts, the day they decide and the oldest fetch time. `sites` is in request
 * order (nearest first), however they loaded, so the first covering forecast decides the day.
 * Undefined when they don't cover the day.
 */
function assemble(
  sites: readonly Site[],
  loaded: ReadonlyMap<string, Usable>,
  source: Source,
): Omit<Loaded, "fallback" | "unloaded" | "rateLimitReason"> | undefined {
  const parts = sites.flatMap((site) => loaded.get(site.id) ?? []);
  const forecasts = parts.flatMap((p) => p.forecasts);
  const day = source.dayFor(forecasts);
  const [first, ...rest] = parts;
  if (day === undefined || first === undefined) return undefined;
  const fetchedAt = rest.reduce(
    (oldest, p) => (Temporal.Instant.compare(p.fetchedAt, oldest) < 0 ? p.fetchedAt : oldest),
    first.fetchedAt,
  );
  return { forecasts, day, fetchedAt, siteIds: new Set(loaded.keys()) };
}

/** A site in a fetched batch whose models didn't parse together, and why. */
interface SiteFailure {
  load: ToFetch;
  error: unknown;
}

/**
 * Fetches each site's missing models for one batch, and loads the site from them and its fresh cached
 * ones into `loaded`, and the fetched models into `saves`. A site whose models don't parse together,
 * or have no data, is neither loaded nor saved, and is returned. Throws if the fetch fails, if no
 * site parses, or if the parsed sites' forecasts don't cover the day.
 */
async function fetchBatch(
  batch: readonly ToFetch[],
  deps: RecommendationDeps,
  now: Temporal.Instant,
  source: Source,
  loaded: Map<string, Usable>,
  saves: SiteForecastSave[],
): Promise<SiteFailure[]> {
  // The ring shares its model's fetch time, so it is asked for only with that model.
  const requests = batch.map(({ site, missing, needed }) => {
    const ring = ringModel(needed);
    return { launches: site.launches, models: missing, ring: ring !== undefined && missing.includes(ring) ? ring : undefined };
  });
  const fetched = await fetchForecasts(requests, {
    transport: deps.transport,
    baseURL: deps.baseURL,
    dates: source.dates,
  });
  const failures: SiteFailure[] = [];
  const parts = batch.flatMap((load, i) => {
    const { raw, noData } = fetched[i] ?? { raw: {}, noData: [] };
    const models: CachedModels = {};
    for (const model of load.missing) {
      const fetch = { fetchedAt: now, start: source.dates.start, end: source.dates.end };
      const bodies = raw[model];
      if (bodies !== undefined) models[model] = { ...fetch, raw: bodies };
      else if (noData.includes(model)) models[model] = { ...fetch, noData: true };
    }
    try {
      // Every needed model not fetched is fresh in the cache.
      const usable = parseModels({ ...load.cached, ...models }, load);
      if (usable === undefined) throw new OpenMeteoError("unexpectedShape", "a site has no model with data");
      return [{ load, models, usable }];
    } catch (error) {
      failures.push({ load, error });
      return [];
    }
  });
  const [first] = failures;
  if (parts.length === 0 && first !== undefined) throw first.error;
  if (source.dayFor(parts.flatMap(({ usable }) => usable.forecasts)) === undefined) {
    throw new OpenMeteoError("unexpectedShape", "the forecast doesn't cover the target day");
  }
  for (const { load, models, usable } of parts) {
    loaded.set(load.site.id, usable);
    saves.push({ key: load.key, launches: load.site.launches, models });
  }
  return failures;
}

/**
 * Loads each site's forecast from the cache when every model it needs is fresh there, and otherwise
 * fetches the site's missing or stale models (all of them, when the fresh ones don't cover the day),
 * in batches of `batchSize`, one after another, in `request.siteIds` order. Before each batch,
 * `onProgress` gets what has loaded so far, if anything has, and the ids still to fetch.
 *
 * A failed batch stops the load. Each site in it or a later batch falls back to a cached copy of
 * each model it needs, however old, or else is unloaded. A site in a fetched batch whose models don't
 * parse together is treated the same way, and the load goes on. With `cacheOnly`, every site to fetch is
 * treated that way and nothing is fetched. When no site loads at all, the batch's error is rethrown,
 * or a `RateLimitHoldError` in cache-only mode.
 */
async function loadForecasts(
  request: RecommendationRequest,
  deps: RecommendationDeps,
  sites: readonly Site[],
  now: Temporal.Instant,
  today: Temporal.PlainDate,
  defaults: ScoringDefaults,
  source: Source,
  onProgress: ((partial: Loaded, loading: readonly string[]) => void) | undefined,
): Promise<Loaded> {
  const snapshot = deps.cache.open();
  const maxAge = request.forceRefresh ? defaults.forcedRefreshMinIntervalMs : defaults.cacheMaxAgeMs;
  const rank = new Map(request.siteIds.map((id, i) => [id, i]));
  const priority = (site: Site): number => rank.get(site.id) ?? Infinity;
  const ordered = [...sites].sort((a, b) => priority(a) - priority(b));
  const loaded = new Map<string, Usable>();
  const used: string[] = [];
  const toFetch: ToFetch[] = [];
  for (const site of sites) {
    const key = source.keyFor(site.id);
    const needed = siteModels(site.launches, request.model, source.dates.end, today);
    const ring = ringModel(needed);
    const load: SiteLoad = { site, key, needed, cached: snapshot.get(key, site.launches)?.models ?? {} };
    const missing = needed.filter(
      (model) => !isFresh(load.cached[model], model === ring, now, maxAge, source.dates),
    );
    // Only fresh models are parsed up front. Stale ones are parsed only if the fetch fails.
    const usable = missing.length === 0 ? usableModels(load.cached, load, source) : undefined;
    if (usable !== undefined) {
      loaded.set(site.id, usable);
      used.push(key);
    } else if (missing.length === 0) {
      toFetch.push({ ...load, missing: needed, fallBack: false });
    } else {
      // Fresh models that don't parse are fetched again with the rest.
      toFetch.push({ ...load, missing: freshParses(load, missing) ? missing : needed, fallBack: true });
    }
  }

  // Every commit carries all the saves and used keys so far, since a commit keeps only its own
  // entries from eviction.
  const saves: SiteForecastSave[] = [];
  // In request order, so the batches and the unloaded sites are nearest first.
  const queue = toFetch.sort((a, b) => priority(a.site) - priority(b.site));
  let failure: { error: unknown; rest: readonly ToFetch[] } | undefined;
  let fallback: FetchFailureKind | undefined;
  let unloadedKind: FetchFailureKind | undefined;
  const unloadedIds: string[] = [];
  // Loads the site from its cached models, however old, if it may fall back, or else unloads it.
  const recover = (load: ToFetch, kind: FetchFailureKind): void => {
    const usable = load.fallBack ? usableModels(load.cached, load, source) : undefined;
    if (usable === undefined) {
      unloadedIds.push(load.site.id);
      unloadedKind = kind;
    } else {
      loaded.set(load.site.id, usable);
      used.push(load.key);
      fallback = kind;
    }
  };
  if (request.cacheOnly === true) {
    if (queue.length > 0) failure = { error: new RateLimitHoldError(), rest: queue };
  } else {
    const size = deps.batchSize ?? FETCH_BATCH_SITES;
    for (let start = 0; start < queue.length; start += size) {
      if (deps.signal?.aborted === true) throw new LoadAbortedError();
      const rest = queue.slice(start);
      if (onProgress !== undefined && loaded.size > 0) {
        const partial = assemble(ordered, loaded, source);
        if (partial !== undefined) {
          const loading = rest.map(({ site }) => site.id);
          onProgress({ ...partial, fallback: undefined, unloaded: undefined, rateLimitReason: undefined }, loading);
        }
      }
      let failures: SiteFailure[];
      try {
        failures = await fetchBatch(rest.slice(0, size), deps, now, source, loaded, saves);
      } catch (error) {
        failure = { error, rest };
        break;
      }
      for (const { load, error } of failures) {
        console.warn("A site's forecast didn't parse", error);
        recover(load, fetchFailureKind(error));
      }
      if (start + size < queue.length) snapshot.commit({ saves, used, now, maxAge: defaults.cacheMaxAgeMs });
    }
  }

  let rateLimitReason: string | undefined;
  if (failure !== undefined) {
    const { error, rest } = failure;
    const kind = fetchFailureKind(error);
    for (const load of rest) recover(load, kind);
    if (loaded.size === 0) throw error;
    if (!(error instanceof RateLimitHoldError)) {
      console.warn("Forecast fetch failed, using what loaded", error);
    }
    if (kind === "rateLimited" && error instanceof OpenMeteoError) rateLimitReason = error.detail;
  }
  // The kind is the last failure's: a failed batch's, when one stopped the load.
  const unloaded: Unloaded | undefined =
    unloadedIds.length > 0 && unloadedKind !== undefined ? { siteIds: unloadedIds, kind: unloadedKind } : undefined;
  snapshot.commit({ saves, used, now, maxAge: defaults.cacheMaxAgeMs });

  const assembled = assemble(ordered, loaded, source);
  if (assembled === undefined) {
    throw new OpenMeteoError("unexpectedShape", "the forecast doesn't cover the target day");
  }
  return { ...assembled, fallback, unloaded, rateLimitReason };
}

/**
 * Where the requested day comes from, given the device's `today`. Throws `DayOutOfRangeError` for a
 * day that can't be asked for.
 */
function sourceFor(request: RecommendationRequest, now: Temporal.Instant, today: Temporal.PlainDate): Source {
  const { day } = request;
  const tomorrow = today.add({ days: 1 });
  const main = { start: today, end: tomorrow };
  if (day === undefined) return { keyFor: mainKey, dates: main, dayFor: (f) => resolveTargetDay(f, now, today) };
  const compare = (a: Temporal.PlainDate, b: Temporal.PlainDate): number => Temporal.PlainDate.compare(a, b);
  if (compare(day, today) < 0 || compare(day, today.add({ days: MAX_DAYS_AHEAD })) > 0) {
    throw new DayOutOfRangeError(day, today);
  }
  const dayFor = (f: readonly LaunchForecast[]) => (covers(f, day) ? day : undefined);
  return compare(day, tomorrow) <= 0
    ? { keyFor: mainKey, dates: main, dayFor }
    : { keyFor: (siteId) => dayKey(day, siteId), dates: { start: day, end: day }, dayFor };
}

/**
 * Loads the forecast (cache or network) for the requested sites, evaluates the open ones for the day
 * and ranks them. Unknown ids are ignored. An open site left without a forecast has no row, and is
 * listed in `unloaded`.
 *
 * `onProgress` gets a result, built the same way, for the sites loaded before each batch after the
 * first (and before the first, when some were cached), with the ids still to fetch.
 */
export async function getRecommendations(
  request: RecommendationRequest,
  deps: RecommendationDeps,
  onProgress?: (result: RecommendationResult, loading: readonly string[]) => void,
): Promise<RecommendationResult> {
  const now = deps.now();
  const today = todayIn(now, deps.timeZone);
  const defaults = deps.defaults ?? SCORING_DEFAULTS;
  const { model } = request;
  const source = sourceFor(request, now, today);
  // Sites arrive sorted by id, so the ranking doesn't depend on how ids were listed. The request
  // order decides which sites are fetched first and which forecast decides the day.
  const sites = await deps.siteProvider.sites(request.siteIds);
  // Only open sites are fetched. `recommendSite` drops any evaluations of a closed one.
  const open = sites.filter((s) => s.status.state === "open" && s.launches.length > 0);

  if (open.length === 0) {
    const recs = sites.map((site) => recommendSite(site, []));
    const day = request.day ?? today;
    return { model, day, today, dayOver: false, fetchedAt: now, fallback: undefined, sites: rankSites(recs) };
  }

  const openIds = new Set(open.map((s) => s.id));
  const resultFor = ({ forecasts, day, fetchedAt, fallback, siteIds, unloaded, rateLimitReason }: Loaded): RecommendationResult => {
    const byLaunch = new Map(forecasts.map((f) => [f.launchID, f] as const));
    // An open site without a forecast, unloaded or still to fetch, has no row.
    const recs = sites
      .filter((site) => !openIds.has(site.id) || siteIds.has(site.id))
      .map((site) => {
        // Closed sites' launches weren't fetched, so they have no forecast here.
        const evaluations = site.launches.flatMap((launch) => {
          const forecast = byLaunch.get(launch.id);
          return forecast === undefined ? [] : [evaluateLaunch(site, launch, forecast, day, now, model, defaults)];
        });
        return recommendSite(site, evaluations);
      });
    const dayOver = sameDay(day, today) && !sameDay(defaultDay(forecasts, now, today), today);
    return { model, day, today, dayOver, fetchedAt, fallback, unloaded, rateLimitReason, sites: rankSites(recs) };
  };

  const progress =
    onProgress === undefined
      ? undefined
      : (partial: Loaded, loading: readonly string[]) => onProgress(resultFor(partial), loading);
  return resultFor(await loadForecasts(request, deps, open, now, today, defaults, source, progress));
}
