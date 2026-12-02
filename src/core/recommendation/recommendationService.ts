import type { LaunchForecast } from "../forecast/models";
import { fetchFailureKind, LoadAbortedError, RateLimitHoldError } from "../forecast/fetchFailure";
import type { FetchFailureKind } from "../forecast/fetchFailure";
import { fetchForecasts, OpenMeteoError, parseForecasts, splitRaw } from "../forecast/openMeteoClient";
import type { ForecastDates, Transport } from "../forecast/openMeteoClient";
import { dayKey, mainKey } from "../forecast/siteForecastCache";
import type {
  CachedSiteForecast,
  SiteForecastCache,
  SiteForecastSave,
} from "../forecast/siteForecastCache";
import { SCORING_DEFAULTS } from "../scoring/defaults";
import type { ScoringDefaults } from "../scoring/defaults";
import type { ModelName } from "../scoring/hourEvaluator";
import { daylightDayFor, targetDay } from "../scoring/windowFinder";
import type { SiteProvider } from "../sites/siteProvider";
import type { Launch, Site } from "../sites/site";
import { formatDate, sameDay } from "../time";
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
  /** The primary model. With RRFS, a launch falls back to ECMWF where RRFS doesn't cover the day. */
  model: ModelName;
  /**
   * Fetch nothing, as during a rate-limit hold: a site with no fresh entry uses its stale one, or is
   * unloaded as `rateLimited`.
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

/** Sites fetched in one batch of three requests. */
export const FETCH_BATCH_SITES = 10;

/** How many days after today can be asked for. ECMWF runs about 15 days out. */
export const MAX_DAYS_AHEAD = 14;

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
  fetchedAt: Temporal.Instant;
}

/** A cache entry is usable when it parses and covers the day. Otherwise it counts as no entry. */
function usableEntry(
  cached: CachedSiteForecast,
  launches: readonly Launch[],
  source: Source,
): Usable | undefined {
  try {
    const forecasts = parseForecasts(cached.raw, [launches]);
    return source.dayFor(forecasts) === undefined ? undefined : { forecasts, fetchedAt: cached.fetchedAt };
  } catch (error) {
    console.warn("Ignoring an unreadable forecast cache entry", error);
    return undefined;
  }
}

/** A site whose cached entry can't be used as is. */
interface ToFetch {
  site: Site;
  key: string;
  /** The entry, only when it is too old: a fresh one was already found unusable. */
  stale: CachedSiteForecast | undefined;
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

/** Fetches one batch into `loaded`, and its slices into `saves`. Throws if the fetch fails. */
async function fetchBatch(
  batch: readonly ToFetch[],
  deps: RecommendationDeps,
  now: Temporal.Instant,
  source: Source,
  loaded: Map<string, Usable>,
  saves: SiteForecastSave[],
): Promise<void> {
  const siteLaunches = batch.map(({ site }) => site.launches);
  const { forecasts, raw } = await fetchForecasts(siteLaunches, {
    transport: deps.transport,
    baseURL: deps.baseURL,
    dates: source.dates,
  });
  if (source.dayFor(forecasts) === undefined) {
    throw new OpenMeteoError("unexpectedShape", "the forecast doesn't cover the target day");
  }
  // One slice per site. `forecasts` is in site and launch order, so each site takes its next
  // launch count. Splitting only feeds the cache: if it fails the fetched weather is still good,
  // just unsaved.
  let slices: ReturnType<typeof splitRaw> = [];
  try {
    slices = splitRaw(raw, siteLaunches);
  } catch (splitError) {
    console.warn("Could not split the forecast for the cache", splitError);
  }
  let start = 0;
  batch.forEach(({ site, key }, i) => {
    const end = start + site.launches.length;
    loaded.set(site.id, { forecasts: forecasts.slice(start, end), fetchedAt: now });
    start = end;
    const slice = slices[i];
    if (slice !== undefined) saves.push({ key, launches: site.launches, fetchedAt: now, raw: slice });
  });
}

/**
 * Loads each site's forecast from its fresh cache entry, and fetches the rest in batches of
 * `batchSize`, one after another, in `request.siteIds` order. Before each batch, `onProgress` gets
 * what has loaded so far, if anything has, and the ids still to fetch.
 *
 * A failed batch stops the load. Each site in it or a later batch falls back to its stale entry,
 * or else is unloaded. With `cacheOnly`, every site to fetch is treated that way and nothing is
 * fetched. When no site loads at all, the batch's error is rethrown, or a `RateLimitHoldError` in
 * cache-only mode.
 */
async function loadForecasts(
  request: RecommendationRequest,
  deps: RecommendationDeps,
  sites: readonly Site[],
  now: Temporal.Instant,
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
    // Only a fresh entry is parsed up front. A stale one is parsed only if the fetch fails.
    const cached = snapshot.get(key, site.launches);
    const age = cached === undefined ? undefined : now.since(cached.fetchedAt).total("milliseconds");
    const fresh = age !== undefined && age >= 0 && age < maxAge;
    const usable = fresh && cached !== undefined ? usableEntry(cached, site.launches, source) : undefined;
    if (usable !== undefined) {
      loaded.set(site.id, usable);
      used.push(key);
    } else {
      toFetch.push({ site, key, stale: fresh ? undefined : cached });
    }
  }

  // Every commit carries all the saves and used keys so far, since a commit keeps only its own
  // entries from eviction.
  const saves: SiteForecastSave[] = [];
  // In request order, so the batches and the unloaded sites are nearest first.
  const queue = toFetch.sort((a, b) => priority(a.site) - priority(b.site));
  let failure: { error: unknown; rest: readonly ToFetch[] } | undefined;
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
      try {
        await fetchBatch(rest.slice(0, size), deps, now, source, loaded, saves);
      } catch (error) {
        failure = { error, rest };
        break;
      }
      if (start + size < queue.length) snapshot.commit({ saves, used, now });
    }
  }

  let fallback: FetchFailureKind | undefined;
  let unloaded: Unloaded | undefined;
  let rateLimitReason: string | undefined;
  if (failure !== undefined) {
    const { error, rest } = failure;
    const kind = fetchFailureKind(error);
    const unloadedIds: string[] = [];
    for (const { site, key, stale } of rest) {
      const usable = stale === undefined ? undefined : usableEntry(stale, site.launches, source);
      if (usable === undefined) {
        unloadedIds.push(site.id);
      } else {
        loaded.set(site.id, usable);
        used.push(key);
        fallback = kind;
      }
    }
    if (loaded.size === 0) throw error;
    if (!(error instanceof RateLimitHoldError)) {
      console.warn("Forecast fetch failed, using what loaded", error);
    }
    if (kind === "rateLimited" && error instanceof OpenMeteoError) rateLimitReason = error.detail;
    if (unloadedIds.length > 0) unloaded = { siteIds: unloadedIds, kind };
  }
  snapshot.commit({ saves, used, now });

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
  const today = now.toZonedDateTimeISO(deps.timeZone).toPlainDate();
  const defaults = deps.defaults ?? SCORING_DEFAULTS;
  const { model } = request;
  const source = sourceFor(request, now, today);
  const wanted = new Set(request.siteIds);
  // Catalog order, so the ranking doesn't depend on how ids were listed. The request order decides
  // which sites are fetched first and which forecast decides the day.
  const sites = (await deps.siteProvider.sites()).filter((s) => wanted.has(s.id));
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
  return resultFor(await loadForecasts(request, deps, open, now, defaults, source, progress));
}
