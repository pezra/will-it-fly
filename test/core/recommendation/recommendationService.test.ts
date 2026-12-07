import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  OpenMeteoError,
  REQUEST_URLS,
  levelsRequestURL,
  neighborRequestURL,
  parseSiteForecasts,
  surfaceRequestURL,
} from "../../../src/core/forecast/openMeteoClient";
import type {
  ForecastDates,
  ForecastRaw,
  ModelRaw,
  Transport,
  TransportResponse,
} from "../../../src/core/forecast/openMeteoClient";
import { LoadAbortedError, RateLimitHoldError } from "../../../src/core/forecast/fetchFailure";
import type { LaunchForecast } from "../../../src/core/forecast/models";
import {
  MAX_CACHED_SITES,
  createSiteForecastCache,
  dayKey,
  mainKey,
} from "../../../src/core/forecast/siteForecastCache";
import type { CachedModels, SiteForecastCache } from "../../../src/core/forecast/siteForecastCache";
import type { RemovableStore } from "../../../src/core/keyValueStore";
import { evaluateForecast } from "../../../src/core/recommendation/evaluateLaunch";
import { withDistances } from "../../../src/core/recommendation/ranker";
import {
  DayOutOfRangeError,
  FETCH_BATCH_SITES,
  MAX_DAYS_AHEAD,
  getRecommendations,
  resolveTargetDay,
} from "../../../src/core/recommendation/recommendationService";
import type {
  RecommendationDeps,
  RecommendationRequest,
} from "../../../src/core/recommendation/recommendationService";
import type { SiteRecommendation } from "../../../src/core/recommendation/types";
import { SCORING_DEFAULTS } from "../../../src/core/scoring/defaults";
import { FORECAST_MODELS, MODEL_NAMES } from "../../../src/core/forecast/forecastModels";
import type { ReasonKind } from "../../../src/core/scoring/hourEvaluator";
import type { ModelName, RequestKind } from "../../../src/core/forecast/forecastModels";
import { byTime, formatDate, hourKey, parseDate, todayIn } from "../../../src/core/time";
import { windowLabel } from "../../../src/core/scoring/windowFinder";
import type { Launch, Site } from "../../../src/core/sites/site";
import { FLYING_ONLY_KINDS, TEST_ZONE, kinds, mapStore, testSite } from "../../support/builders";
import {
  BOULDER,
  BUTTE,
  COPPER,
  GLENWOOD,
  LOS_TANQUES,
  RECORDED,
  RECORDED_DATES,
  RECORDED_NEED,
  RECORDED_OUTSIDE,
  RECORDED_OUTSIDE_GFS,
  fixtureResponse,
  fixtureSites,
  fixtureSlice,
  fixtureSliceWithRings,
  outsideSite,
  requestURLs,
  withoutDates,
} from "../../support/fixtureWeather";
import { catalogProvider } from "../../support/catalog";
import { date } from "../../support/time";

const MIN_MS = 60_000;

// The clock times below are epoch milliseconds, so a test can step them by minutes. `ms` makes the
// Instant the service gets, and the results are compared by `epochMilliseconds`.

/** The Instant `n` epoch milliseconds in. */
const ms = (n: number): Temporal.Instant => Temporal.Instant.fromEpochMilliseconds(n);

/**
 * The requests a batch of sites in RRFS's area sends: a surface and a levels request per model, and a
 * neighbor request for RRFS, their ring model.
 */
const BATCH_REQUESTS = 5;
/**
 * The requests a batch sends for a day past RRFS's range: ECMWF's surface, levels and neighbors (the
 * finer grid of the pair), and GFS's surface and levels.
 */
const PAST_RRFS_REQUESTS = 5;
const KINDS = REQUEST_URLS.map(([kind]) => kind);

function never(): never {
  throw new Error("expected a value");
}
/** 2026-11-07 11:00 MST. The fixture covers Nov 7 and Nov 8 (sunset Nov 7 17:01 MST). */
const NOW = Date.UTC(2026, 10, 7, 18, 0, 0);
/** 2026-11-07 18:00 MST, after sunset: the target is Nov 8. */
const NOW_EVENING = Date.UTC(2026, 10, 8, 1, 0, 0);
/** 2026-11-08 18:00 MST: tomorrow (Nov 9) is not in the fixture. */
const NOW_UNCOVERED = Date.UTC(2026, 10, 9, 1, 0, 0);
/** Boulder's Nov 7 sunset in the fixture, 16:52 MST. Glenwood's and Crested Butte's are ~9 min later. */
const BOULDER_SUNSET = 1794095532 * 1000;
/** 2026-11-05 11:00 MST: the fixture's Nov 7 is the day after tomorrow, so it is fetched on its own. */
const NOW_EARLIER = Date.UTC(2026, 10, 5, 18, 0, 0);

/** The three real sites the fixture was recorded for, trimmed to the recorded launch, and Copper (closed). */
let sites: Site[] = [];

beforeAll(async () => {
  sites = await fixtureSites();
});

const openSites = (): Site[] => sites.filter((s) => s.status.state === "open");
/** The open sites' launch lists, as a load requests them. */
const openSiteLaunches = (): Launch[][] => openSites().map((s) => s.launches);
const allIds = (): string[] => sites.map((s) => s.id);
/**
 * The recorded request URLs, in the order a load sends them: each of the US pair's surface and
 * levels, and RRFS's neighbors, the open sites' ring model.
 */
const recordedURLs = (): string[] =>
  (["rrfs", "ecmwf"] as const).flatMap((model) => {
    const { surface, levels, neighbors } = requestURLs(model, openSiteLaunches(), RECORDED_DATES);
    return model === "rrfs" ? [surface, levels, neighbors] : [surface, levels];
  });
/** The open sites' forecasts from the recorded bodies, as a load parses them. */
function recordedForecasts(): LaunchForecast[] {
  return openSites().flatMap(({ id, launches }) => parseSiteForecasts(fixtureSlice(id), launches));
}

function site(id: string): Site {
  return sites.find((s) => s.id === id) ?? never();
}

/** A request for every site, plus overrides. */
function request(overrides: Partial<RecommendationRequest> = {}): RecommendationRequest {
  return { forceRefresh: false, siteIds: allIds(), model: "ecmwf", ...overrides };
}

interface Stub {
  transport: Transport;
  urls: string[];
}

/** Each model's bodies to serve in place of the recorded ones. */
type Overrides = Partial<Record<ModelName, Partial<ModelRaw>>>;

/**
 * The recorded body for `url` among the open sites' requests for `dates`, with `overrides`. URLs are
 * compared after `same`.
 */
function recordedBody(
  url: string,
  dates: { start: Temporal.PlainDate; end: Temporal.PlainDate },
  overrides: Overrides = {},
  same: (url: string) => string = (u) => u,
): string | undefined {
  for (const model of MODEL_NAMES) {
    const urls = requestURLs(model, openSiteLaunches(), dates);
    const bodies = { ...RECORDED[model], ...overrides[model] };
    for (const kind of KINDS) if (same(url) === same(urls[kind])) return bodies[kind];
  }
  return undefined;
}

/**
 * Serves the recorded bodies (with any of them replaced by `overrides`) only for the recorded URLs,
 * whatever their dates, so a wrong request fails loudly. The bodies always cover the recorded days.
 */
function fixtureTransport(overrides: Overrides = {}): Stub {
  const urls: string[] = [];
  const transport: Transport = async (url) => {
    urls.push(url);
    const body = recordedBody(url, RECORDED_DATES, overrides, withoutDates);
    if (body === undefined) throw new Error(`unexpected request: ${url}`);
    return { status: 200, body };
  };
  return { transport, urls };
}

/** Serves the recorded bodies for the single-day URLs of `day`. */
function dayTransport(day: Temporal.PlainDate): Stub {
  const urls: string[] = [];
  const transport: Transport = async (url) => {
    urls.push(url);
    const body = recordedBody(url, { start: day, end: day });
    if (body === undefined) throw new Error(`unexpected request: ${url}`);
    return { status: 200, body };
  };
  return { transport, urls };
}

/**
 * Serves the recorded slices of exactly these sites (in this order), for any dates, and fails any other
 * request.
 */
function subsetTransport(ids: readonly string[]): Stub {
  const urls: string[] = [];
  const transport: Transport = async (url) => {
    urls.push(url);
    const body = fixtureResponse(sites, ids, url);
    if (body === undefined) throw new Error(`unexpected request: ${url}`);
    return { status: 200, body };
  };
  return { transport, urls };
}

/** The `latitude=` values a request asked for. The first request of a load is the surface one. */
function latitudes(url: string): string[] {
  return new URL(url).searchParams.get("latitude")?.split(",") ?? [];
}

function failingTransport(status = 500): Stub {
  const urls: string[] = [];
  const transport: Transport = async (url) => {
    urls.push(url);
    return { status, body: "{}" };
  };
  return { transport, urls };
}

function throwingTransport(): Stub {
  const urls: string[] = [];
  const transport: Transport = async (url) => {
    urls.push(url);
    throw new Error("offline");
  };
  return { transport, urls };
}

function newCache(): SiteForecastCache {
  return createSiteForecastCache(mapStore());
}

function deps(stub: Stub, cache: SiteForecastCache, now = NOW, timeZone = TEST_ZONE): RecommendationDeps {
  return {
    siteProvider: catalogProvider(sites),
    transport: stub.transport,
    cache,
    now: () => ms(now),
    timeZone,
  };
}

/**
 * The days a load at `at` asks for under `key`: a day entry's own day, or the main entry's today and
 * tomorrow in the test zone.
 */
function datesFor(key: string, at: Temporal.Instant): ForecastDates {
  const day = key.startsWith("day:") ? parseDate(key.split(":")[1] ?? "") : undefined;
  if (day !== undefined) return { start: day, end: day };
  const today = todayIn(at, TEST_ZONE);
  return { start: today, end: today.add({ days: 1 }) };
}

/** Each model of `raw` as fetched at `at` for `dates`. */
function modelsOf(raw: ForecastRaw, at: Temporal.Instant, dates: ForecastDates): CachedModels {
  const models: CachedModels = {};
  for (const model of MODEL_NAMES) {
    const bodies = raw[model];
    if (bodies !== undefined) models[model] = { fetchedAt: at, ...dates, raw: bodies };
  }
  return models;
}

/** Saves `models` for one site under `key`, with a commit at `at`. */
function seedModels(cache: SiteForecastCache, id: string, models: CachedModels, at: number, key = mainKey(id)): void {
  const saves = [{ key, launches: site(id).launches, models }];
  cache.open().commit({ saves, used: [], now: ms(at), maxAge: SCORING_DEFAULTS.cacheMaxAgeMs });
}

/**
 * Saves the recorded slices of these sites (every open one by default) under `key`, each model fetched
 * at `fetchedAt` for the days a load then asks for.
 */
function seed(
  cache: SiteForecastCache,
  fetchedAt: number,
  ids: readonly string[] = openSites().map((s) => s.id),
  key: (id: string) => string = mainKey,
  slice: (id: string) => ForecastRaw = fixtureSlice,
): void {
  const at = ms(fetchedAt);
  const saves = ids.map((id) => ({
    key: key(id),
    launches: site(id).launches,
    models: modelsOf(slice(id), at, datesFor(key(id), at)),
  }));
  cache.open().commit({ saves, used: [], now: at, maxAge: SCORING_DEFAULTS.cacheMaxAgeMs });
}

/** The cached entry's models, if any. */
function cachedModels(cache: SiteForecastCache, id: string, key: (id: string) => string = mainKey, launches = site(id).launches): CachedModels | undefined {
  return cache.open().get(key(id), launches)?.models;
}

/** The cached entry's bodies, per model with data. */
function cachedRaw(cache: SiteForecastCache, id: string, launches = site(id).launches): ForecastRaw {
  const raw: ForecastRaw = {};
  for (const [model, cached] of Object.entries(cachedModels(cache, id, mainKey, launches) ?? never())) {
    if ("raw" in cached) raw[model as ModelName] = cached.raw;
  }
  return raw;
}

/** The cached entry's fetch time: its oldest model's, if it has any. */
function cachedAt(cache: SiteForecastCache, id: string, key: (id: string) => string = mainKey): number | undefined {
  const times = Object.values(cachedModels(cache, id, key) ?? {}).map((m) => m.fetchedAt.epochMilliseconds);
  return times.length === 0 ? undefined : Math.min(...times);
}

afterEach(() => vi.restoreAllMocks());

describe("getRecommendations", () => {
  it("ranksTheFixtureSitesAndExcludesClosedOnesFromTheRequest", async () => {
    const stub = fixtureTransport();
    const cache = newCache();
    const result = await getRecommendations(request(), deps(stub, cache));

    expect(stub.urls.sort()).toEqual(recordedURLs().sort());
    // Today and tomorrow.
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-07&end_date=2026-11-08"))).toBe(true);
    expect(result.day.toString()).toBe("2026-11-07");
    expect(result.today.toString()).toBe("2026-11-07");
    expect(result.dayOver).toBe(false);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
    expect(result.fallback).toBeUndefined();
    expect(result.sites.map((r) => r.site.id).sort()).toEqual(sites.map((s) => s.id).sort());
    const last = result.sites[result.sites.length - 1];
    expect(last?.site.id).toBe("rmhpa/copper-mountain");
    expect(last?.launches).toEqual([]);
    expect(last?.best).toBeUndefined();
    for (const r of result.sites.slice(0, 3)) {
      expect(r.launches).toHaveLength(1);
      const daylight = r.launches[0]?.daylight ?? [];
      expect(daylight.length).toBeGreaterThan(0);
      // Both models are evaluated for every daylight hour.
      expect(daylight.every((row) => row.check !== undefined)).toBe(true);
      expect(r.best === undefined).toBe(r.mainReason !== undefined);
    }
    // Windows come first, ordered by score.
    const scores = result.sites.flatMap((r) => (r.best === undefined ? [] : [r.best.window.score]));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const firstWithout = result.sites.findIndex((r) => r.best === undefined);
    expect(result.sites.slice(firstWithout).every((r) => r.best === undefined)).toBe(true);
    // Gusts aren't scored: with the real limits, the recorded day's ECMWF gust factors (up to
    // 14 mph) no longer cap Boulder at flyable, so it gets its window.
    const boulder = result.sites.find((r) => r.site.id === "rmhpa/boulder-wonderland");
    expect(windowLabel(boulder?.best?.window ?? never())).toBe("11:00\u201317:00");

  });

  it("withPermissiveLimitsWindowsAreRankedAheadOfNoWindowAndClosedSites", async () => {
    // Loosen the limits and directions so wind speed and direction rule nothing out.
    const anyDirection = [{ from: 0, to: 360 }];
    const loose = sites.map((x) => ({
      ...x,
      limits: { minMph: 0, maxMph: 40, gustFactorMph: 40 },
      launches: x.launches.map((l) => ({ ...l, directions: { ok: anyDirection, ideal: anyDirection } })),
    }));
    const cache = newCache();
    const result = await getRecommendations(
      request(),
      { ...deps(fixtureTransport(), cache), siteProvider: catalogProvider(loose) },
    );
    expect(result.sites.map((r) => r.site.id)).toEqual([
      "rmhpa/boulder-wonderland",
      "rmhpa/crested-butte",
      "rmhpa/glenwood-lookout-mtn",
      "rmhpa/copper-mountain",
    ]);
    const [boulder, butte, glenwood] = result.sites;
    expect(boulder?.best?.launch.id).toBe("rmhpa/boulder-wonderland/upper");
    expect(boulder?.best?.window.confidence).toBe("high");
    expect(glenwood?.best?.window.confidence).toBe("medium");
    expect(windowLabel(boulder?.best?.window ?? never())).toBe("11:00\u201317:00");
    expect((boulder?.best?.window.score ?? 0) > (glenwood?.best?.window.score ?? 1)).toBe(true);
    expect(boulder?.mainReason).toBeUndefined();
    // A sledder all afternoon costs points but doesn't cap the call.
    expect(butte?.call).toBe("good");
    expect(butte?.best?.window.hours.every((h) => h.reasons.some((r) => r.kind === "sledder"))).toBe(true);
    expect(windowLabel(butte?.best?.window ?? never())).toBe("11:00\u201318:00");
    // The fixture has no ridge lift or strong thermals, so each window is a sledder; only Glenwood
    // has a caution.
    expect(boulder?.best?.window.conditions).toEqual(["sledder"]);
    expect(butte?.best?.window.conditions).toEqual(["sledder"]);
    expect(boulder?.best?.window.cautions).toEqual([]);
    expect(glenwood?.best?.window.cautions.map((c) => c.kind)).toEqual(["neighborWind"]);
    expect(butte?.mainReason).toBeUndefined();
  });

  it("scoresAKitingSiteByTheKitingRulesOnly", async () => {
    // Boulder with limits and directions that rule nothing out, as a kiting and as a flying site.
    const anyDirection = [{ from: 0, to: 360 }];
    const boulderAs = async (kind: Site["kind"]) => {
      const catalog = sites.map((x) =>
        x.id === BOULDER
          ? {
              ...x,
              kind,
              limits: { minMph: 0, idealMph: 8, idealMaxMph: 12, maxMph: 40 },
              launches: x.launches.map((l) => ({ ...l, directions: { ok: anyDirection, ideal: anyDirection } })),
            }
          : x,
      );
      const result = await getRecommendations(
        request(),
        { ...deps(fixtureTransport(), newCache()), siteProvider: catalogProvider(catalog) },
      );
      return result.sites.find((r) => r.site.id === BOULDER) ?? never();
    };
    /** Each daylight hour's flying-only reason kinds, from both models. */
    const flyingOnly = (r: SiteRecommendation): ReasonKind[][] =>
      (r.launches[0]?.daylight ?? never()).map((row) =>
        [row.primary, row.check]
          .flatMap((m) => kinds(m?.result ?? { reasons: [] }))
          .filter((k) => FLYING_ONLY_KINDS.includes(k)),
      );

    // The recorded day trips flying-only rules at Boulder as a flying site...
    expect(flyingOnly(await boulderAs("flying")).flat()).not.toEqual([]);
    // ...and none as a kiting site.
    const kiting = await boulderAs("kiting");
    expect(flyingOnly(kiting).length).toBeGreaterThan(0);
    expect(flyingOnly(kiting).flat()).toEqual([]);
    const window = kiting.best?.window ?? never();
    expect(window.conditions).toEqual(["kite"]);
    expect(window.hours.every((h) => h.conditions.join() === "kite")).toBe(true);
    expect(["high", "medium", "low", "primaryOnly"]).toContain(window.confidence);
  });

  it("savesTheFetchedResponsesToTheCache", async () => {
    const cache = newCache();
    await getRecommendations(request(), deps(fixtureTransport(), cache));
    for (const { id } of openSites()) {
      expect(cachedModels(cache, id)).toEqual(modelsOf(fixtureSlice(id), ms(NOW), RECORDED_DATES));
    }
    // The closed site is never cached.
    expect(cache.open().get(mainKey(COPPER), site(COPPER).launches)).toBeUndefined();
  });

  it("aBatchWithNoRRFSDataLoadsWithECMWFOnlyAndIsCached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fixture = fixtureTransport();
    const transport: Transport = (url) =>
      url.includes("models=ncep_rrfs_conus")
        ? Promise.resolve({ status: 400, body: '{"error":true,"reason":"No data is available for this location"}' })
        : fixture.transport(url);
    const cache = newCache();
    const result = await getRecommendations(request(), deps({ transport, urls: fixture.urls }, cache));
    expect(result.fallback).toBeUndefined();
    for (const { id, launches } of openSites()) {
      // RRFS's "no data" answer is cached too, so it isn't asked again until it is too old.
      expect(cachedModels(cache, id)?.rrfs).toEqual({ fetchedAt: ms(NOW), ...RECORDED_DATES, noData: true });
      const raw = cachedRaw(cache, id);
      expect(raw).not.toHaveProperty("rrfs");
      // RRFS was the ring model, so the site has no ring, and no ECMWF ring request follows.
      expect(raw.ecmwf).not.toHaveProperty("neighbors");
      const forecasts = parseSiteForecasts(raw, launches);
      expect(forecasts.every((f) => f.series.rrfs === undefined && f.ring === undefined)).toBe(true);
    }
    // ECMWF's surface and levels only (the stub sees just the non-RRFS requests).
    expect(fixture.urls).toHaveLength(2);
    expect(fixture.urls.some((u) => u.includes("elevation=nan"))).toBe(false);
    const rows = result.sites.flatMap((rec) => rec.launches.flatMap((l) => l.daylight));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => kinds(row.primary.result).includes("neighborUnavailable"))).toBe(true);
  });

  it("aFreshCacheMeansNoFetch", async () => {
    const cache = newCache();
    seed(cache, NOW - 59 * MIN_MS);
    const stub = fixtureTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toEqual([]);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 59 * MIN_MS);
    expect(result.fallback).toBeUndefined();
    expect(result.sites).toHaveLength(4);
  });

  it("aCacheExactlyAtTheMaximumAgeIsStale", async () => {
    const cache = newCache();
    seed(cache, NOW - SCORING_DEFAULTS.cacheMaxAgeMs);
    const stub = fixtureTransport();
    await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
  });

  it("aStaleCacheTriggersAFetchAndIsReplaced", async () => {
    const cache = newCache();
    seed(cache, NOW - 61 * MIN_MS);
    const stub = fixtureTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
    expect(openSites().map((s) => cachedAt(cache, s.id))).toEqual([NOW, NOW, NOW]);
  });

  it("aFetchFailingWithATypeErrorFallsBackWithNetworkCause", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS);
    const transport: Transport = async () => {
      throw new TypeError("Load failed");
    };
    const result = await getRecommendations(request(), deps({ transport, urls: [] }, cache));
    expect(result.fallback).toBe("network");
  });

  it("aFetchThatThrowsWithACachePresentIsOffline", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS);
    const stub = throwingTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls.length).toBeGreaterThan(0);
    expect(result.fallback).toBe("other");
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 3 * 60 * MIN_MS);
    expect(result.sites).toHaveLength(4);
    // The failed fetch must not clobber the cache.
    expect(cachedAt(cache, BOULDER)).toBe(NOW - 3 * 60 * MIN_MS);
  });

  it("aFetchThatThrowsWithNoCacheThrows", async () => {
    const cache = newCache();
    await expect(
      getRecommendations(request(), deps(throwingTransport(), cache)),
    ).rejects.toThrow("offline");
  });

  it("http429CountsAsAFetchFailureAndKeepsItsStatus", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const empty = newCache();
    const error = await getRecommendations(request(), deps(failingTransport(429), empty)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OpenMeteoError);
    expect((error as OpenMeteoError).status).toBe(429);
    expect((error as OpenMeteoError).message).toContain("rate limit");

    const cache = newCache();
    seed(cache, NOW - 2 * 60 * MIN_MS);
    const result = await getRecommendations(request(), deps(failingTransport(429), cache));
    expect(result.fallback).toBe("rateLimited");
  });

  it("forceRefreshFetchesEvenWhenTheCacheIsFresh", async () => {
    const cache = newCache();
    seed(cache, NOW - 30 * MIN_MS);
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ forceRefresh: true }), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
  });

  it("forceRefreshWithinFiveMinutesOfTheLastFetchUsesTheCache", async () => {
    const cache = newCache();
    seed(cache, NOW - 4 * MIN_MS);
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ forceRefresh: true }), deps(stub, cache));
    expect(stub.urls).toEqual([]);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 4 * MIN_MS);
    expect(result.fallback).toBeUndefined();
  });

  it("forceRefreshAtExactlyFiveMinutesFetches", async () => {
    const cache = newCache();
    seed(cache, NOW - SCORING_DEFAULTS.forcedRefreshMinIntervalMs);
    const stub = fixtureTransport();
    await getRecommendations(request({ forceRefresh: true }), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
  });

  it("aCacheForADifferentLaunchListIsNotUsed", async () => {
    const cache = newCache();
    // Each entry was saved for a launch at another elevation.
    const saves = openSites().map(({ id, launches }) => ({
      key: mainKey(id),
      launches: launches.map((l) => ({ ...l, elevationFt: l.elevationFt + 1 })),
      models: modelsOf(fixtureSlice(id), ms(NOW - MIN_MS), RECORDED_DATES),
    }));
    cache.open().commit({ saves, used: [], now: ms(NOW - MIN_MS), maxAge: SCORING_DEFAULTS.cacheMaxAgeMs });
    const stub = fixtureTransport();
    await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
  });

  it("aCorruptCachedBodyIsTreatedAsNoCache", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - MIN_MS, undefined, mainKey, () => ({ ecmwf: { surface: "not json", levels: "[]", neighbors: "[]" } }));
    const stub = fixtureTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
  });

  it("aCacheMissingTheTargetDayIsNotUsed", async () => {
    // Fresh by age, but at this time the target day (Nov 9) isn't in it. Offline, that means no data.
    const cache = newCache();
    seed(cache, NOW_UNCOVERED - MIN_MS);
    const stub = throwingTransport();
    await expect(
      getRecommendations(request(), deps(stub, cache, NOW_UNCOVERED)),
    ).rejects.toThrow("offline");
    expect(stub.urls.length).toBeGreaterThan(0);
  });

  it("aFetchThatDoesntCoverTheTargetDayIsAFailureAndIsNotCached", async () => {
    const cache = newCache();
    const stub = fixtureTransport();
    const error = await getRecommendations(
      request(),
      deps(stub, cache, NOW_UNCOVERED),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    // It asks for Nov 8 and 9, and gets the recorded Nov 7 and 8.
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-08&end_date=2026-11-09"))).toBe(true);
    expect(error).toBeInstanceOf(OpenMeteoError);
    expect((error as Error).message).toContain("doesn't cover the target day");
    expect(openSites().map((s) => cachedAt(cache, s.id))).toEqual([undefined, undefined, undefined]);
  });

  it("readsTheForecastsDaylightInItsOwnZone", async () => {
    // In Auckland the recorded sunrises fall a calendar day later than in Denver, so no forecast
    // has daylight on Denver's Nov 7, for the default day or for a day asked for by name.
    const inAuckland = (body: string) => body.split('"timezone":"America/Denver"').join('"timezone":"Pacific/Auckland"');
    const overrides = Object.fromEntries(
      MODEL_NAMES.map((model) => [
        model,
        { surface: inAuckland(RECORDED[model].surface), levels: inAuckland(RECORDED[model].levels) },
      ]),
    );
    for (const day of [undefined, date("2026-11-07")]) {
      await expect(
        getRecommendations(request({ day }), deps(fixtureTransport(overrides), newCache())),
      ).rejects.toThrow("doesn't cover the target day");
    }
  });

  it("targetsTomorrowAfterTodaysSunset", async () => {
    const cache = newCache();
    const result = await getRecommendations(request(), deps(fixtureTransport(), cache, NOW_EVENING));
    expect(result.day.toString()).toBe("2026-11-08");
    expect(result.today.toString()).toBe("2026-11-07");
    const open = result.sites.filter((r) => r.site.status.state === "open");
    expect(open).toHaveLength(3);
    for (const r of open) {
      const daylight = r.launches[0]?.daylight ?? [];
      expect(daylight.length).toBeGreaterThan(0);
      expect(daylight.every((h) => h.time.toPlainDate().toString() === "2026-11-08")).toBe(true);
    }
  });

  it("aRequestedTomorrowComesFromTheMainForecast", async () => {
    const stub = fixtureTransport();
    const cache = newCache();
    const result = await getRecommendations(request({ day: date("2026-11-08") }), deps(stub, cache));
    expect(stub.urls.sort()).toEqual(recordedURLs().sort());
    expect(result.day.toString()).toBe("2026-11-08");
    expect(result.dayOver).toBe(false);
    const daylight = result.sites[0]?.launches[0]?.daylight ?? [];
    expect(daylight.length).toBeGreaterThan(0);
    expect(daylight.every((h) => h.time.toPlainDate().toString() === "2026-11-08")).toBe(true);
    // Switching back to today reuses the cached main forecast.
    const today = await getRecommendations(request({ day: date("2026-11-07") }), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(today.day.toString()).toBe("2026-11-07");
  });

  it("aRequestedTodayAfterSunsetIsOver", async () => {
    const cache = newCache();
    const result = await getRecommendations(
      request({ day: date("2026-11-07") }),
      deps(fixtureTransport(), cache, NOW_EVENING),
    );
    expect(result.day.toString()).toBe("2026-11-07");
    expect(result.dayOver).toBe(true);
    expect(result.sites.every((r) => r.best === undefined)).toBe(true);
  });

  it("aLaterDayIsFetchedOnItsOwnIntoDayEntries", async () => {
    const stub = dayTransport(date("2026-11-07"));
    const cache = newCache();
    const later = request({ day: date("2026-11-07") });
    const result = await getRecommendations(later, deps(stub, cache, NOW_EARLIER));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-07&end_date=2026-11-07"))).toBe(true);
    expect(result.day.toString()).toBe("2026-11-07");
    expect(result.today.toString()).toBe("2026-11-05");
    expect(result.dayOver).toBe(false);
    const onDay = (id: string): string => dayKey(date("2026-11-07"), id);
    for (const { id } of openSites()) {
      expect(cachedAt(cache, id)).toBeUndefined();
      expect(cachedAt(cache, id, onDay)).toBe(NOW_EARLIER);
    }
    // Not today, so the morning counts too (at 11:00 on the day itself, the window started at 11:00).
    const boulder = result.sites.find((r) => r.site.id === "rmhpa/boulder-wonderland");
    expect(windowLabel(boulder?.best?.window ?? never())).toBe("09:00\u201317:00");

    // The same day again is served from the day entries.
    await getRecommendations(later, deps(stub, cache, NOW_EARLIER + MIN_MS));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
  });

  it("aDayEntryThatDoesntCoverItsDayIsNotUsed", async () => {
    const cache = newCache();
    // Fresh entries under the Nov 9 keys, but the cached responses cover Nov 7 and 8, not Nov 9.
    seed(cache, NOW_EARLIER - MIN_MS, undefined, (id) => dayKey(date("2026-11-09"), id));
    const stub = throwingTransport();
    await expect(
      getRecommendations(request({ day: date("2026-11-09") }), deps(stub, cache, NOW_EARLIER)),
    ).rejects.toThrow("offline");
    // Nov 9 is past RRFS's range on Nov 5, so ECMWF and GFS are asked, with ECMWF's ring.
    expect(stub.urls).toHaveLength(PAST_RRFS_REQUESTS);
  });

  it("aDayOutsideTheRangeIsRejectedWithoutFetching", async () => {
    const stub = fixtureTransport();
    const cache = newCache();
    for (const day of [date("2026-11-06"), date("2026-11-23")]) {
      await expect(
        getRecommendations(request({ day }), deps(stub, cache)),
      ).rejects.toBeInstanceOf(DayOutOfRangeError);
    }
    expect(stub.urls).toEqual([]);
    // 14 days out is still allowed: it is fetched, and the recorded days don't cover it.
    await expect(
      getRecommendations(request({ day: date("2026-11-21") }), deps(stub, cache)),
    ).rejects.toThrow("doesn't cover the target day");
    // Past RRFS's range, so ECMWF and GFS are asked, with ECMWF's ring.
    expect(stub.urls).toHaveLength(PAST_RRFS_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-21&end_date=2026-11-21"))).toBe(true);
  });

  it("theLastDayIsFetchedWithGFSAlone", async () => {
    // 15 days out is past ECMWF's range too, so only GFS is asked, and it is the ring model. There's
    // no recorded GFS ring, so the requests fail and only what is asked is checked.
    expect(MAX_DAYS_AHEAD).toBe(15);
    const day = date("2026-11-22");
    const stub = throwingTransport();
    await expect(getRecommendations(request({ day }), deps(stub, newCache()))).rejects.toThrow("offline");
    const gfs = requestURLs("gfs", openSiteLaunches(), { start: day, end: day });
    expect(stub.urls).toEqual([gfs.surface, gfs.levels, gfs.neighbors]);
  });

  it("withALocationAddsDistancesToTheFirstLaunch", async () => {
    const cache = newCache();
    const fetched = await getRecommendations(request(), deps(fixtureTransport(), cache));
    expect(fetched.sites.every((r) => r.distanceM === undefined)).toBe(true);
    const result = withDistances(fetched, { latitude: 39.5428, longitude: -107.3003 });
    const glenwood = result.sites.find((r) => r.site.id === "rmhpa/glenwood-lookout-mtn");
    expect(glenwood?.distanceM).toBeCloseTo(0, 0);
    expect(result.sites.every((r) => r.distanceM !== undefined)).toBe(true);
  });

  it("anOpenSiteCatalogWithoutOpenSitesNeverFetches", async () => {
    const stub = fixtureTransport();
    const cache = newCache();
    const onlyClosed = sites.filter((s) => s.status.state === "closed");
    const result = await getRecommendations(
      request(),
      { ...deps(stub, cache), siteProvider: catalogProvider(onlyClosed) },
    );
    expect(stub.urls).toEqual([]);
    expect(result.sites.map((r) => r.site.id)).toEqual(["rmhpa/copper-mountain"]);
  });

  it("gives equal results for the same ids in any order", async () => {
    const ids = allIds();
    const either: Transport = async (url) => {
      const body = [[GLENWOOD, BUTTE, BOULDER], [BOULDER, BUTTE, GLENWOOD]].map((order) => fixtureResponse(sites, order, url)).find((x) => x !== undefined);
      if (body === undefined) throw new Error(`unexpected request: ${url}`);
      return { status: 200, body };
    };
    const run = (siteIds: string[]) =>
      getRecommendations(request({ siteIds }), { ...deps(subsetTransport(ids), newCache()), transport: either });
    const forward = await run(ids);
    const backward = await run([...ids].reverse());
    expect(backward).toEqual(forward);
  });

  it("aSiteProviderFailurePropagates", async () => {
    const cache = newCache();
    await expect(
      getRecommendations(
        request(),
        { ...deps(fixtureTransport(), cache), siteProvider: { sites: () => Promise.reject(new Error("bad catalog")) } },
      ),
    ).rejects.toThrow("bad catalog");
  });
});

/** A map store that counts reads and writes. */
function countingStore(): RemovableStore & { gets: number; sets: number } {
  const inner = mapStore();
  const store = {
    gets: 0,
    sets: 0,
    get(k: string) {
      store.gets++;
      return inner.get(k);
    },
    set(k: string, v: string) {
      store.sets++;
      inner.set(k, v);
    },
    remove: inner.remove,
  };
  return store;
}

/** The site's recorded slice with its sunrise and sunset removed: it parses but covers no day. */
function noDaysSlice(id: string): ForecastRaw {
  const slice = fixtureSlice(id);
  const ecmwf = slice.ecmwf ?? never();
  const locs = JSON.parse(ecmwf.surface) as Record<string, unknown>[];
  return { ...slice, ecmwf: { ...ecmwf, surface: JSON.stringify(locs.map(({ daily: _, ...rest }) => rest)) } };
}

describe("getRecommendations per site", () => {
  it("fetchesOnlyTheSitesWithoutAFreshEntry", async () => {
    const cache = newCache();
    seed(cache, NOW - 20 * MIN_MS, [GLENWOOD, BOULDER]);
    const stub = subsetTransport([BUTTE]);
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    // Crested Butte's launch only (the neighbor request also has its four offset points).
    expect(stub.urls.map(latitudes)[0]).toEqual(["38.8897"]);
    for (const url of stub.urls) {
      expect(url).not.toContain("39.5428");
      expect(url).not.toContain("40.0562");
    }
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 20 * MIN_MS);
    expect(result.fallback).toBeUndefined();
    const open = result.sites.filter((r) => r.site.status.state === "open");
    expect(open.every((r) => (r.launches[0]?.daylight.length ?? 0) > 0)).toBe(true);
    // The fetched site is saved; the others are left as they were.
    expect([GLENWOOD, BUTTE, BOULDER].map((id) => cachedAt(cache, id))).toEqual([
      NOW - 20 * MIN_MS,
      NOW,
      NOW - 20 * MIN_MS,
    ]);
  });

  it("allFreshEntriesMakeNoRequestAndReportTheOldest", async () => {
    const cache = newCache();
    seed(cache, NOW - 50 * MIN_MS, [GLENWOOD]);
    seed(cache, NOW - 10 * MIN_MS, [BUTTE, BOULDER]);
    const stub = fixtureTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toEqual([]);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 50 * MIN_MS);
  });

  it("refreshRefetchesOnlyEntriesFiveMinutesOldOrMore", async () => {
    const cache = newCache();
    seed(cache, NOW - 2 * MIN_MS, [GLENWOOD]);
    seed(cache, NOW - 4 * MIN_MS, [BUTTE]);
    seed(cache, NOW - 30 * MIN_MS, [BOULDER]);
    const stub = subsetTransport([BOULDER]);
    const result = await getRecommendations(request({ forceRefresh: true }), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 4 * MIN_MS);

    // With every entry under five minutes old, Refresh makes no request.
    const again = fixtureTransport();
    await getRecommendations(request({ forceRefresh: true }), deps(again, cache, NOW + MIN_MS / 2));
    expect(again.urls).toEqual([]);
  });

  it("aFailedFetchUsesEachSitesStaleEntryAndIsOffline", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [GLENWOOD, BOULDER]);
    seed(cache, NOW - 3 * 60 * MIN_MS, [BUTTE]);
    const stub = throwingTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls.every((u) => latitudes(u).includes("38.8897"))).toBe(true);
    expect(result.fallback).toBe("other");
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 3 * 60 * MIN_MS);
    const butte = result.sites.find((r) => r.site.id === BUTTE);
    expect(butte?.launches[0]?.daylight.length ?? 0).toBeGreaterThan(0);
    expect(cachedAt(cache, BUTTE)).toBe(NOW - 3 * 60 * MIN_MS);
  });

  it("aFailedFetchLeavesASiteMissingFromTheCacheUnloaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [GLENWOOD]);
    seed(cache, NOW - 3 * 60 * MIN_MS, [BOULDER]);
    const result = await getRecommendations(request(), deps(throwingTransport(), cache));
    expect(result.sites.map((r) => r.site.id).sort()).toEqual([BOULDER, COPPER, GLENWOOD].sort());
    expect(result.fallback).toBe("other");
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "other" });
  });

  it("aFailedFetchWithNoSiteLoadedThrows", async () => {
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS, [BOULDER]);
    await expect(
      getRecommendations(request({ siteIds: [BUTTE] }), deps(throwingTransport(), cache)),
    ).rejects.toThrow("offline");
  });

  it("aFreshEntryThatDoesntCoverTheDayIsRefetched", async () => {
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [GLENWOOD, BOULDER]);
    seed(cache, NOW - MIN_MS, [BUTTE], mainKey, noDaysSlice);
    const stub = subsetTransport([BUTTE]);
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    const butte = result.sites.find((r) => r.site.id === BUTTE);
    expect(butte?.launches[0]?.daylight.length ?? 0).toBeGreaterThan(0);
    expect(cachedAt(cache, BUTTE)).toBe(NOW);
  });

  it("aFreshEntryWhoseSliceDoesntParseIsRefetched", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [GLENWOOD, BOULDER]);
    seed(cache, NOW - MIN_MS, [BUTTE], mainKey, () => ({ ecmwf: { surface: "[]", levels: "[]", neighbors: "[]" } }));
    const stub = subsetTransport([BUTTE]);
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 10 * MIN_MS);
    expect(cachedAt(cache, BUTTE)).toBe(NOW);
  });

  it("mixedAgesGiveTheSameDayAndAgeWhicheverSitesAreCached", async () => {
    // A minute after Boulder's sunset, before Glenwood's and Crested Butte's: Boulder's own default
    // day is Nov 8, the others' is Nov 7. The first site in the request decides: Glenwood in catalog
    // order, Boulder in reverse.
    const now = BOULDER_SUNSET + MIN_MS;
    const outcomes = [];
    for (const [cached, fetched] of [
      [GLENWOOD, [BUTTE, BOULDER]],
      [BOULDER, [GLENWOOD, BUTTE]],
    ] as const) {
      for (const reversed of [false, true]) {
        const siteIds = reversed ? [...allIds()].reverse() : allIds();
        const cache = newCache();
        seed(cache, now - 50 * MIN_MS, [cached]);
        // The fetch follows the request order.
        const result = await getRecommendations(
          request({ siteIds }),
          deps(subsetTransport(reversed ? [...fetched].reverse() : fetched), cache, now),
        );
        const { day, dayOver, fetchedAt } = result;
        outcomes.push({ day, dayOver, fetchedAt: fetchedAt.epochMilliseconds });
      }
    }
    const glenwoodFirst = { day: date("2026-11-07"), dayOver: false, fetchedAt: now - 50 * MIN_MS };
    const boulderFirst = { ...glenwoodFirst, day: date("2026-11-08") };
    expect(outcomes).toEqual([glenwoodFirst, boulderFirst, glenwoodFirst, boulderFirst]);
  });

  it("aFarOutDayUsesDayEntriesAndLeavesMainEntriesAlone", async () => {
    const cache = newCache();
    // Fresh main entries that even cover Nov 7, but a far-out day never reads them.
    seed(cache, NOW_EARLIER - MIN_MS);
    const onDay = (id: string): string => dayKey(date("2026-11-07"), id);
    seed(cache, NOW_EARLIER - 2 * MIN_MS, [GLENWOOD, BOULDER], onDay);
    const stub = subsetTransport([BUTTE]);
    const result = await getRecommendations(request({ day: date("2026-11-07") }), deps(stub, cache, NOW_EARLIER));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-07&end_date=2026-11-07"))).toBe(true);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW_EARLIER - 2 * MIN_MS);
    expect(cachedAt(cache, BUTTE, onDay)).toBe(NOW_EARLIER);
    for (const { id } of openSites()) expect(cachedAt(cache, id)).toBe(NOW_EARLIER - MIN_MS);
  });

  it("aClosedSiteIsReturnedButNeverFetched", async () => {
    const cache = newCache();
    const stub = subsetTransport([BOULDER]);
    const result = await getRecommendations(request({ siteIds: [COPPER, BOULDER] }), deps(stub, cache));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.sites.map((r) => r.site.id)).toEqual([BOULDER, COPPER]);
    expect(result.sites[1]?.launches).toEqual([]);
    expect(cachedAt(cache, COPPER)).toBeUndefined();
  });

  it("onlyTheRequestedSitesAreReturnedAndUnknownIdsAreIgnored", async () => {
    const stub = subsetTransport([BOULDER]);
    const result = await getRecommendations(
      request({ siteIds: ["nowhere/at-all", BOULDER, BOULDER] }),
      deps(stub, newCache()),
    );
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(result.sites.map((r) => r.site.id)).toEqual([BOULDER]);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
  });

  it("noSiteIdsMeansNoRequestAndNoStorage", async () => {
    const store = countingStore();
    const cache = createSiteForecastCache(store);
    const stub = fixtureTransport();
    for (const day of [undefined, date("2026-11-08")]) {
      const { fetchedAt, ...result } = await getRecommendations(request({ siteIds: [], day }), deps(stub, cache));
      expect(fetchedAt.epochMilliseconds).toBe(NOW);
      expect(result).toEqual({
        model: "ecmwf",
        day: day ?? date("2026-11-07"),
        today: date("2026-11-07"),
        dayOver: false,
        fallback: undefined,
        sites: [],
      });
    }
    expect(stub.urls).toEqual([]);
    expect(store.gets).toBe(0);
    expect(store.sets).toBe(0);
  });
});

/**
 * Saves each open site's recorded slice with each model fetched at its own time (epoch ms) for the
 * recorded days, or as a "no data" answer. A model left out isn't saved.
 */
function seedEach(
  cache: SiteForecastCache,
  fetchedAt: Partial<Record<ModelName, number | { noData: number }>>,
  slice: (id: string) => ForecastRaw = fixtureSlice,
): void {
  for (const { id } of openSites()) {
    const models: CachedModels = {};
    for (const model of MODEL_NAMES) {
      const at = fetchedAt[model];
      const bodies = slice(id)[model];
      if (typeof at === "object") models[model] = { fetchedAt: ms(at.noData), ...RECORDED_DATES, noData: true };
      else if (at !== undefined && bodies !== undefined) models[model] = { fetchedAt: ms(at), ...RECORDED_DATES, raw: bodies };
    }
    seedModels(cache, id, models, NOW - 3 * 60 * MIN_MS);
  }
}

/** The open sites' requests for one model's kinds, as a load sends them. */
function modelURLs(model: ModelName, kinds: readonly (keyof ModelRaw)[]): string[] {
  const urls = requestURLs(model, openSiteLaunches(), RECORDED_DATES);
  return kinds.map((kind) => urls[kind]);
}

/** Each open site's cached models' fetch times. */
function cachedTimes(cache: SiteForecastCache): Partial<Record<ModelName, number>>[] {
  return openSites().map(({ id }) =>
    Object.fromEntries(Object.entries(cachedModels(cache, id) ?? {}).map(([m, c]) => [m, c.fetchedAt.epochMilliseconds])),
  );
}

describe("getRecommendations per model", () => {
  it("aSiteWithECMWFStaleAndRRFSFreshFetchesECMWFOnly", async () => {
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 61 * MIN_MS, rrfs: NOW - 10 * MIN_MS });
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    // ECMWF is no site's ring model, so it has no neighbor request.
    expect(stub.urls).toEqual(modelURLs("ecmwf", ["surface", "levels"]));
    // The oldest model a site uses dates its forecast.
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 10 * MIN_MS);
    expect(result.fallback).toBeUndefined();
    const launches = result.sites.flatMap((rec) => rec.launches);
    expect(launches).toHaveLength(3);
    expect(launches.every((l) => l.model === "rrfs" && l.check === "ecmwf" && l.daylight.length > 0)).toBe(true);
    // The fetched model is merged into each entry beside the fresh one.
    expect(cachedTimes(cache)).toEqual(openSites().map(() => ({ ecmwf: NOW, rrfs: NOW - 10 * MIN_MS })));
  });

  it("aSiteWithRRFSStaleFetchesRRFSWithItsRing", async () => {
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 10 * MIN_MS, rrfs: NOW - 61 * MIN_MS });
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls).toEqual(modelURLs("rrfs", KINDS));
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 10 * MIN_MS);
    expect(cachedTimes(cache)).toEqual(openSites().map(() => ({ ecmwf: NOW - 10 * MIN_MS, rrfs: NOW })));
    for (const { id } of openSites()) expect(cachedRaw(cache, id)).toEqual(fixtureSlice(id));
  });

  it("aFreshRingModelWithoutItsRingIsFetchedAgain", async () => {
    const cache = newCache();
    const noRing = (id: string): ForecastRaw => {
      const { ecmwf, rrfs = never() } = fixtureSlice(id);
      return { ecmwf: ecmwf ?? never(), rrfs: { surface: rrfs.surface, levels: rrfs.levels } };
    };
    seedEach(cache, { ecmwf: NOW - 10 * MIN_MS, rrfs: NOW - 10 * MIN_MS }, noRing);
    const stub = fixtureTransport();
    await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls).toEqual(modelURLs("rrfs", KINDS));
  });

  it("refreshRefetchesOnlyTheModelsPastTheRefreshInterval", async () => {
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 2 * MIN_MS, rrfs: NOW - 10 * MIN_MS });
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ forceRefresh: true }), deps(stub, cache));
    expect(stub.urls).toEqual(modelURLs("rrfs", KINDS));
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 2 * MIN_MS);
  });

  it("aFreshEntryFetchedForOtherDaysIsRefetched", async () => {
    // Fetched ten minutes ago, before midnight: the same main key, but yesterday and today. Its
    // bodies even cover today, yet they are another fetch's days.
    const cache = newCache();
    const yesterday = { start: date("2026-11-06"), end: date("2026-11-07") };
    for (const { id } of openSites()) {
      seedModels(cache, id, modelsOf(fixtureSlice(id), ms(NOW - 10 * MIN_MS), yesterday), NOW - 10 * MIN_MS);
    }
    const stub = fixtureTransport();
    const result = await getRecommendations(request(), deps(stub, cache));
    expect(stub.urls.sort()).toEqual(recordedURLs().sort());
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
    for (const { id } of openSites()) {
      expect(cachedModels(cache, id)).toEqual(modelsOf(fixtureSlice(id), ms(NOW), RECORDED_DATES));
    }
  });

  it("aNoDataMarkerIsntAskedAgainWithinTheMaxAgeAndIsAfter", async () => {
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 10 * MIN_MS, rrfs: { noData: NOW - 50 * MIN_MS } });
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls).toEqual([]);
    const launches = result.sites.flatMap((rec) => rec.launches);
    expect(launches).toHaveLength(3);
    // RRFS had no data there, which counts as not covering the area.
    expect(launches.every((l) => l.model === "ecmwf" && l.check === undefined && l.fellBack === "area")).toBe(true);

    // Once the marker is too old, RRFS alone is asked again; ECMWF is still fresh.
    const later = NOW + 15 * MIN_MS;
    const again = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache, later));
    expect(stub.urls).toEqual(modelURLs("rrfs", KINDS));
    expect(again.sites.flatMap((rec) => rec.launches).every((l) => l.model === "rrfs" && l.fellBack === undefined)).toBe(true);
    expect(cachedTimes(cache)).toEqual(openSites().map(() => ({ ecmwf: NOW - 10 * MIN_MS, rrfs: later })));
  });

  it("aFailureUsesAStaleCopyOfTheMissingModel", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 10 * MIN_MS, rrfs: NOW - 3 * 60 * MIN_MS });
    const stub = throwingTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls.map((u) => new URL(u).searchParams.get("models"))).toEqual(KINDS.map(() => "ncep_rrfs_conus"));
    expect(result.fallback).toBe("other");
    expect(result.unloaded).toBeUndefined();
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 3 * 60 * MIN_MS);
    expect(result.sites.flatMap((rec) => rec.launches).every((l) => l.model === "rrfs")).toBe(true);
  });

  it("aFailureLeavesASiteWithNoCopyOfAMissingModelUnloaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 10 * MIN_MS });
    seed(cache, NOW - 10 * MIN_MS, [GLENWOOD]);
    const result = await getRecommendations(request(), deps(throwingTransport(), cache));
    // Glenwood has both models fresh; the others have no RRFS at all.
    expect(idsOf(result.sites)).toEqual([COPPER, GLENWOOD].sort());
    expect(result.unloaded).toEqual({ siteIds: [BUTTE, BOULDER], kind: "other" });
  });
});

const MINUTELY = "Minutely API request limit exceeded. Please try again in one minute.";
const RATE_LIMITED: TransportResponse = { status: 429, body: JSON.stringify({ error: true, reason: MINUTELY }) };

interface BatchStub extends Stub {
  /** Each batch sent, as the site ids of its ECMWF surface request, in the order they were sent. */
  sent: string[][];
}

/**
 * Serves the recorded slices for any of `batches` (each one batch's ids, in order), and fails any
 * other request. `answer(n)` can replace the responses to the n-th batch sent (from 1), counted by
 * its ECMWF surface request, which a load sends before the batch's other five.
 */
function batchTransport(
  batches: readonly (readonly string[])[],
  answer: (n: number) => TransportResponse | undefined = () => undefined,
): BatchStub {
  const urls: string[] = [];
  const sent: string[][] = [];
  const launchesOf = (ids: readonly string[]): Launch[][] => ids.map((id) => site(id).launches);
  const transport: Transport = async (url) => {
    urls.push(url);
    const surface = batches.find((ids) => url === surfaceRequestURL("ecmwf", launchesOf(ids), RECORDED_DATES));
    if (surface !== undefined) sent.push([...surface]);
    const replaced = answer(sent.length);
    if (replaced !== undefined) return replaced;
    for (const ids of batches) {
      const body = fixtureResponse(sites, ids, url);
      if (body !== undefined) return { status: 200, body };
    }
    throw new Error(`unexpected request: ${url}`);
  };
  return { transport, urls, sent };
}

/** One site per batch for each of these ids. */
const singles = (...ids: string[]): string[][] => ids.map((id) => [id]);
const idsOf = (sites: readonly SiteRecommendation[]): string[] => sites.map((r) => r.site.id).sort();

describe("getRecommendations in batches", () => {
  const nearestFirst = [BOULDER, GLENWOOD, BUTTE];

  it("fetchesInBatchesInRequestOrderAndReportsProgressAfterEachButTheLast", async () => {
    const stub = batchTransport(singles(...nearestFirst));
    const progress: { ids: string[]; loading: readonly string[]; unloaded: unknown; fallback: unknown }[] = [];
    const result = await getRecommendations(
      request({ siteIds: nearestFirst }),
      { ...deps(stub, newCache()), batchSize: 1 },
      (partial, loading) =>
        progress.push({ ids: idsOf(partial.sites), loading, unloaded: partial.unloaded, fallback: partial.fallback }),
    );
    expect(stub.sent).toEqual(singles(BOULDER, GLENWOOD, BUTTE));
    expect(stub.urls).toHaveLength(3 * BATCH_REQUESTS);
    expect(progress).toEqual([
      { ids: [BOULDER], loading: [GLENWOOD, BUTTE], unloaded: undefined, fallback: undefined },
      { ids: [BOULDER, GLENWOOD].sort(), loading: [BUTTE], unloaded: undefined, fallback: undefined },
    ]);
    expect(idsOf(result.sites)).toEqual([...nearestFirst].sort());
    expect(result.unloaded).toBeUndefined();
    expect(result.fallback).toBeUndefined();
  });

  it("aBatchHoldsUpToBatchSizeSitesInRequestOrderNotCatalogOrder", async () => {
    const stub = batchTransport([[BUTTE, BOULDER], [GLENWOOD]]);
    const result = await getRecommendations(
      request({ siteIds: [BUTTE, BOULDER, GLENWOOD] }),
      { ...deps(stub, newCache()), batchSize: 2 },
    );
    expect(stub.sent).toEqual([[BUTTE, BOULDER], [GLENWOOD]]);
    expect(idsOf(result.sites)).toEqual([BUTTE, BOULDER, GLENWOOD].sort());
    expect(FETCH_BATCH_SITES).toBe(10);
  });

  it("aFullyFreshCacheMakesNoRequestAndNoProgressCall", async () => {
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS);
    const stub = batchTransport(singles(...nearestFirst));
    const onProgress = vi.fn();
    const result = await getRecommendations(
      request({ siteIds: nearestFirst }),
      { ...deps(stub, cache), batchSize: 1 },
      onProgress,
    );
    expect(stub.urls).toEqual([]);
    expect(onProgress).not.toHaveBeenCalled();
    expect(result.sites).toHaveLength(3);
    expect(result.unloaded).toBeUndefined();
  });

  it("a429OnBatch2StopsTheLoadAndLeavesTheRestUnloaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // An open site with no launch is never fetched, and keeps its row as now.
    const launchless = testSite({ id: "test/launchless", launches: [] });
    const stub = batchTransport(singles(...nearestFirst), (n) => (n === 2 ? RATE_LIMITED : undefined));
    const onProgress = vi.fn();
    const result = await getRecommendations(
      request({ siteIds: [...nearestFirst, COPPER, launchless.id] }),
      { ...deps(stub, newCache()), siteProvider: catalogProvider([...sites, launchless]), batchSize: 1 },
      onProgress,
    );
    // Batch 3 is never sent.
    expect(stub.sent).toEqual(singles(BOULDER, GLENWOOD));
    expect(stub.urls).toHaveLength(2 * BATCH_REQUESTS);
    expect(idsOf(result.sites)).toEqual([BOULDER, COPPER, launchless.id].sort());
    expect(result.unloaded).toEqual({ siteIds: [GLENWOOD, BUTTE], kind: "rateLimited" });
    expect(result.rateLimitReason).toBe(MINUTELY);
    expect(result.fallback).toBeUndefined();
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW);
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it("a429OnBatch2UsesAStaleEntryForASiteThatHasOne", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS, [GLENWOOD]);
    const stub = batchTransport(singles(...nearestFirst), (n) => (n === 2 ? RATE_LIMITED : undefined));
    const result = await getRecommendations(request({ siteIds: nearestFirst }), {
      ...deps(stub, cache),
      batchSize: 1,
    });
    expect(stub.sent).toEqual(singles(BOULDER, GLENWOOD));
    expect(idsOf(result.sites)).toEqual([BOULDER, GLENWOOD].sort());
    const glenwood = result.sites.find((r) => r.site.id === GLENWOOD) ?? never();
    expect(glenwood.launches[0]?.daylight.length ?? 0).toBeGreaterThan(0);
    expect(result.fallback).toBe("rateLimited");
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 3 * 60 * MIN_MS);
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "rateLimited" });
    expect(result.rateLimitReason).toBe(MINUTELY);
    // The stale entry is left as it was.
    expect(cachedAt(cache, GLENWOOD)).toBe(NOW - 3 * 60 * MIN_MS);
  });

  it("a429WhoseSitesAllFallBackStillCarriesItsReason", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const daily = "Daily API request limit exceeded. Please try again tomorrow.";
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS, [GLENWOOD, BUTTE]);
    const stub = batchTransport(singles(...nearestFirst), (n) =>
      n === 2 ? { status: 429, body: JSON.stringify({ error: true, reason: daily }) } : undefined,
    );
    const result = await getRecommendations(request({ siteIds: nearestFirst }), {
      ...deps(stub, cache),
      batchSize: 1,
    });
    expect(idsOf(result.sites)).toEqual([BOULDER, BUTTE, GLENWOOD].sort());
    expect(result.fallback).toBe("rateLimited");
    expect(result.unloaded).toBeUndefined();
    // The hook reads the scope from it, so a daily limit isn't auto-retried.
    expect(result.rateLimitReason).toBe(daily);
  });

  /** The recorded slice, with Butte's RRFS surface body unreadable. */
  const butteRRFSCorrupt = (id: string): ForecastRaw => {
    const slice = fixtureSlice(id);
    const { rrfs = never() } = slice;
    return id === BUTTE ? { ...slice, rrfs: { ...rrfs, surface: "not json" } } : slice;
  };

  it("aSiteWhoseModelsDontParseTogetherIsUnloadedAndTheRestOfItsBatchLoads", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    // RRFS is fresh, so only ECMWF is fetched; Butte's fresh RRFS doesn't parse with it.
    seedEach(cache, { ecmwf: NOW - 61 * MIN_MS, rrfs: NOW - 10 * MIN_MS }, butteRRFSCorrupt);
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls).toEqual(modelURLs("ecmwf", ["surface", "levels"]));
    expect(idsOf(result.sites)).toEqual([BOULDER, COPPER, GLENWOOD].sort());
    expect(result.fallback).toBeUndefined();
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "other" });
    // The others' fetched ECMWF is saved; Butte's entry is left as it was.
    expect(cachedTimes(cache)).toEqual(
      openSites().map(({ id }) =>
        id === BUTTE ? { ecmwf: NOW - 61 * MIN_MS, rrfs: NOW - 10 * MIN_MS } : { ecmwf: NOW, rrfs: NOW - 10 * MIN_MS },
      ),
    );
  });

  it("aSiteWhoseModelsDontParseTogetherDoesntStopTheNextBatch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seedEach(cache, { ecmwf: NOW - 61 * MIN_MS, rrfs: NOW - 10 * MIN_MS }, butteRRFSCorrupt);
    const order = [BOULDER, BUTTE, GLENWOOD];
    const batches = [[BOULDER, BUTTE], [GLENWOOD]];
    const stub = batchTransport(batches);
    const result = await getRecommendations(request({ model: "rrfs", siteIds: order }), {
      ...deps(stub, cache),
      batchSize: 2,
    });
    expect(stub.sent).toEqual(batches);
    expect(idsOf(result.sites)).toEqual([BOULDER, GLENWOOD].sort());
    expect(result.fallback).toBeUndefined();
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "other" });
    expect(cachedModels(cache, GLENWOOD)?.ecmwf?.fetchedAt.epochMilliseconds).toBe(NOW);
  });

  it("a503OnBatch2IsAServerFailureWithNoReason", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 3 * 60 * MIN_MS, [GLENWOOD]);
    const stub = batchTransport(singles(...nearestFirst), (n) => (n === 2 ? { status: 503, body: "{}" } : undefined));
    const result = await getRecommendations(request({ siteIds: nearestFirst }), {
      ...deps(stub, cache),
      batchSize: 1,
    });
    expect(idsOf(result.sites)).toEqual([BOULDER, GLENWOOD].sort());
    expect(result.fallback).toBe("server");
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "server" });
    expect(result.rateLimitReason).toBeUndefined();
  });

  it("a429OnBatch1WithNothingLoadedRejectsWithThe429", async () => {
    const stub = batchTransport(singles(...nearestFirst), (n) => (n === 1 ? RATE_LIMITED : undefined));
    const error = await getRecommendations(request({ siteIds: nearestFirst }), {
      ...deps(stub, newCache()),
      batchSize: 1,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OpenMeteoError);
    expect((error as OpenMeteoError).status).toBe(429);
    expect(stub.sent).toEqual(singles(BOULDER));
  });

  it("a429OnBatch1WithAFreshSiteIsAPartialResult", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [BOULDER]);
    const stub = batchTransport(singles(GLENWOOD, BUTTE), (n) => (n === 1 ? RATE_LIMITED : undefined));
    const progress: [string[], readonly string[]][] = [];
    const result = await getRecommendations(
      request({ siteIds: nearestFirst }),
      { ...deps(stub, cache), batchSize: 1 },
      (partial, loading) => progress.push([idsOf(partial.sites), loading]),
    );
    expect(stub.sent).toEqual(singles(GLENWOOD));
    // The cached site shows before the first batch.
    expect(progress).toEqual([[[BOULDER], [GLENWOOD, BUTTE]]]);
    expect(idsOf(result.sites)).toEqual([BOULDER]);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 10 * MIN_MS);
    expect(result.unloaded).toEqual({ siteIds: [GLENWOOD, BUTTE], kind: "rateLimited" });
    expect(result.rateLimitReason).toBe(MINUTELY);
  });

  it("cacheOnlyFetchesNothingAndUsesFreshThenStaleEntries", async () => {
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [BOULDER]);
    seed(cache, NOW - 3 * 60 * MIN_MS, [GLENWOOD]);
    const stub = batchTransport(singles(...nearestFirst));
    const onProgress = vi.fn();
    const result = await getRecommendations(
      request({ siteIds: nearestFirst, cacheOnly: true }),
      { ...deps(stub, cache), batchSize: 1 },
      onProgress,
    );
    expect(stub.urls).toEqual([]);
    expect(onProgress).not.toHaveBeenCalled();
    expect(idsOf(result.sites)).toEqual([BOULDER, GLENWOOD].sort());
    expect(result.fallback).toBe("rateLimited");
    expect(result.unloaded).toEqual({ siteIds: [BUTTE], kind: "rateLimited" });
    expect(result.rateLimitReason).toBeUndefined();
  });

  it("cacheOnlyListsTheUnloadedSitesInRequestOrder", async () => {
    const cache = newCache();
    seed(cache, NOW - 10 * MIN_MS, [BOULDER]);
    const stub = batchTransport(singles(...nearestFirst));
    // Both orders, so one of them isn't the catalog's.
    for (const order of [
      [BUTTE, BOULDER, GLENWOOD],
      [GLENWOOD, BOULDER, BUTTE],
    ]) {
      const result = await getRecommendations(request({ siteIds: order, cacheOnly: true }), deps(stub, cache));
      expect(result.unloaded?.siteIds).toEqual(order.filter((id) => id !== BOULDER));
    }
    expect(stub.urls).toEqual([]);
  });

  it("cacheOnlyWithNothingCachedRejectsWithRateLimitHoldError", async () => {
    const stub = batchTransport(singles(...nearestFirst));
    await expect(
      getRecommendations(request({ siteIds: nearestFirst, cacheOnly: true }), deps(stub, newCache())),
    ).rejects.toBeInstanceOf(RateLimitHoldError);
    expect(stub.urls).toEqual([]);
  });

  it("forceRefreshRefetchesAnEntryPastTheRefreshIntervalInItsBatch", async () => {
    const cache = newCache();
    seed(cache, NOW - 30 * MIN_MS, [BOULDER]);
    seed(cache, NOW - 2 * MIN_MS, [GLENWOOD]);
    const stub = batchTransport(singles(...nearestFirst));
    const result = await getRecommendations(request({ siteIds: nearestFirst, forceRefresh: true }), {
      ...deps(stub, cache),
      batchSize: 1,
    });
    expect(stub.sent).toEqual(singles(BOULDER, BUTTE));
    expect(cachedAt(cache, BOULDER)).toBe(NOW);
    expect(result.fetchedAt.epochMilliseconds).toBe(NOW - 2 * MIN_MS);
  });

  it("anAbortStopsTheLoadBeforeTheNextBatch", async () => {
    const signal = { aborted: false };
    const cache = newCache();
    const stub = batchTransport(singles(...nearestFirst), (n) => {
      if (n === 1) signal.aborted = true;
      return undefined;
    });
    const onProgress = vi.fn();
    await expect(
      getRecommendations(request({ siteIds: nearestFirst }), { ...deps(stub, cache), batchSize: 1, signal }, onProgress),
    ).rejects.toBeInstanceOf(LoadAbortedError);
    expect(stub.sent).toEqual(singles(BOULDER));
    expect(onProgress).not.toHaveBeenCalled();
    // What was fetched before the abort is kept.
    expect(cachedAt(cache, BOULDER)).toBe(NOW);

    // Aborted before it starts, nothing is sent.
    const before = batchTransport(singles(...nearestFirst));
    await expect(
      getRecommendations(request({ siteIds: nearestFirst }), { ...deps(before, newCache()), signal }),
    ).rejects.toBeInstanceOf(LoadAbortedError);
    expect(before.urls).toEqual([]);
  });

  it("aFollowUpLoadAfterA429FetchesOnlyTheUnloadedSites", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = newCache();
    const failing = batchTransport(singles(...nearestFirst), (n) => (n === 2 ? RATE_LIMITED : undefined));
    await getRecommendations(request({ siteIds: nearestFirst }), { ...deps(failing, cache), batchSize: 1 });
    expect(cachedAt(cache, BOULDER)).toBe(NOW);

    const retry = batchTransport(singles(...nearestFirst));
    const result = await getRecommendations(request({ siteIds: nearestFirst }), {
      ...deps(retry, cache, NOW + MIN_MS),
      batchSize: 1,
    });
    expect(retry.sent).toEqual(singles(GLENWOOD, BUTTE));
    expect(idsOf(result.sites)).toEqual([...nearestFirst].sort());
    expect(result.unloaded).toBeUndefined();
  });

  it("everyCommitKeepsEarlierBatchesSavesSoAFullCacheDoesntEvictThem", async () => {
    // A full cache of other sites' entries, each used after this load's saves, so only a commit's
    // own saves are safe from eviction.
    const cache = newCache();
    const fillers = Array.from({ length: MAX_CACHED_SITES }, (_, i) => ({
      key: mainKey(`filler/${i}`),
      launches: site(BOULDER).launches,
      models: modelsOf(fixtureSlice(BOULDER), ms(NOW - MIN_MS), RECORDED_DATES),
    }));
    cache.open().commit({ saves: fillers, used: [], now: ms(NOW + MIN_MS), maxAge: SCORING_DEFAULTS.cacheMaxAgeMs });
    const stub = batchTransport(singles(...nearestFirst));
    await getRecommendations(request({ siteIds: nearestFirst }), { ...deps(stub, cache), batchSize: 1 });
    expect(nearestFirst.map((id) => cachedAt(cache, id))).toEqual([NOW, NOW, NOW]);
  });
});

describe("getRecommendations for a site with several launches", () => {
  it("launchesWithin1000FtShareOnePointAndTheSiteHasOneEntry", async () => {
    // Boulder's recorded slice stands in for a site whose 9,000 and 8,500 ft launches share a point.
    const boulder = site(BOULDER);
    const upper = { ...boulder.launches[0]!, id: `${BOULDER}/synthetic-upper`, elevationFt: 9000 };
    const lower = { ...upper, id: `${BOULDER}/synthetic-lower`, elevationFt: 8500 };
    const twoLaunch: Site = { ...boulder, launches: [upper, lower] };
    const slice = fixtureSlice(BOULDER);
    // The US pair on the recorded days.
    const pair = ["rrfs", "ecmwf"] as const;
    const urls: string[] = [];
    const transport: Transport = async (url) => {
      urls.push(url);
      for (const model of pair) {
        const modelURLs = requestURLs(model, [twoLaunch.launches], RECORDED_DATES);
        const bodies = slice[model] ?? never();
        for (const kind of KINDS) if (url === modelURLs[kind]) return { status: 200, body: bodies[kind] ?? never() };
      }
      throw new Error(`unexpected request: ${url}`);
    };
    const cache = newCache();
    const result = await getRecommendations(request({ siteIds: [BOULDER] }), {
      siteProvider: catalogProvider([twoLaunch]),
      transport,
      cache,
      now: () => ms(NOW),
      timeZone: TEST_ZONE,
    });

    expect(urls).toHaveLength(BATCH_REQUESTS);
    for (const model of pair) {
      const surface = surfaceRequestURL(model, [twoLaunch.launches], RECORDED_DATES);
      expect(latitudes(urls.find((u) => u === surface) ?? never())).toHaveLength(1);
    }
    const evaluated = result.sites[0]?.launches ?? [];
    expect(evaluated.map((l) => l.launch.id)).toEqual([upper.id, lower.id]);
    expect(evaluated.every((l) => l.daylight.length > 0)).toBe(true);

    const cached = cachedRaw(cache, BOULDER, twoLaunch.launches);
    for (const model of pair) {
      const bodies = cached[model] ?? never();
      expect(JSON.parse(bodies.surface)).toHaveLength(1);
      expect(JSON.parse(bodies.levels)).toHaveLength(1);
    }
    // Only RRFS, the ring model, has the ring.
    expect(JSON.parse(cached.rrfs?.neighbors ?? never())).toHaveLength(5);
    expect(cached.ecmwf).not.toHaveProperty("neighbors");
    const [a, b] = parseSiteForecasts(cached, twoLaunch.launches);
    expect(a?.series.ecmwf).toEqual(b?.series.ecmwf);
    expect(a?.series.rrfs).toEqual(b?.series.rrfs);
    expect(a?.ring).toBe(b?.ring);
    expect(a?.ring?.model).toBe("rrfs");
    expect(a?.series.ecmwf?.length).toBeGreaterThan(0);
    expect(a?.series.rrfs?.length).toBeGreaterThan(0);
  });
});

describe("getRecommendations with RRFS primary", () => {
  /** The recorded RRFS surface and levels responses with every field nulled from Nov 8 00:00 MST (index 24). */
  function noRRFSOnNov8(): Overrides {
    const withoutRRFS = (body: string): string => {
      const locations = JSON.parse(body) as { hourly: Record<string, unknown[]> }[];
      for (const { hourly } of locations) {
        for (const [key, values] of Object.entries(hourly)) {
          if (key === "time") continue;
          for (let i = 24; i < values.length; i++) values[i] = null;
        }
      }
      return JSON.stringify(locations);
    };
    return { rrfs: { surface: withoutRRFS(RECORDED.rrfs.surface), levels: withoutRRFS(RECORDED.rrfs.levels) } };
  }

  it("evaluatesEveryLaunchWithRRFSOnTheRecordedForecast", async () => {
    const forecasts = recordedForecasts();
    let windows = 0;
    let differsFromECMWF = false;
    for (const day of [date("2026-11-07"), date("2026-11-08")]) {
      const result = await getRecommendations(request({ day, model: "rrfs" }), deps(fixtureTransport(), newCache()));
      expect(result.model).toBe("rrfs");
      const launches = result.sites.flatMap((rec) => rec.launches.map((l) => ({ site: rec.site, l })));
      expect(launches).toHaveLength(3);
      for (const { site: s, l } of launches) {
        expect(l.model).toBe("rrfs");
        expect(l.fellBack).toBeUndefined();
        const f = forecasts.find((x) => x.launchID === l.launch.id) ?? never();
        const evaluated = evaluateForecast(s, l.launch, f, "rrfs");
        const rrfs = byTime(evaluated.rrfs ?? []);
        const ecmwf = byTime(evaluated.ecmwf ?? []);
        expect(l.daylight.length).toBeGreaterThan(0);
        expect(l.daylight.map((row) => row.primary.result)).toEqual(l.daylight.map((row) => rrfs.get(hourKey(row.time))));
        expect(l.daylight.map((row) => row.check?.result)).toEqual(l.daylight.map((row) => ecmwf.get(hourKey(row.time))));
        const hours = l.window?.hours ?? [];
        expect(hours).toEqual(hours.map((h) => rrfs.get(hourKey(h.time))));
        if (l.window !== undefined) windows += 1;
        if (hours.some((h) => h.score !== ecmwf.get(hourKey(h.time))?.score)) differsFromECMWF = true;
      }
    }
    // The test can tell the models apart.
    expect(windows).toBeGreaterThan(0);
    expect(differsFromECMWF).toBe(true);
  });

  it("aDayRRFSDoesNotCoverFallsBackToECMWF", async () => {
    const missing = noRRFSOnNov8();
    const day = date("2026-11-08");
    const rrfs = await getRecommendations(request({ day, model: "rrfs" }), deps(fixtureTransport(missing), newCache()));
    const ecmwf = await getRecommendations(request({ day, model: "ecmwf" }), deps(fixtureTransport(missing), newCache()));
    expect(rrfs.model).toBe("rrfs");
    const launches = rrfs.sites.flatMap((rec) => rec.launches);
    expect(launches).toHaveLength(3);
    expect(launches.every((l) => l.model === "ecmwf" && l.fellBack === "range")).toBe(true);
    // Apart from the flag, exactly the ECMWF choice.
    const unflagged = rrfs.sites.map((rec) => ({
      ...rec,
      launches: rec.launches.map((l) => ({ ...l, fellBack: undefined })),
    }));
    expect(unflagged).toEqual(ecmwf.sites);
    const windowTimes = (recs: readonly SiteRecommendation[]) =>
      recs.map((rec) => [rec.best?.window.start.toString(), rec.best?.window.end.toString()]);
    expect(windowTimes(unflagged)).toEqual(windowTimes(ecmwf.sites));

    // Nov 7 still has RRFS, so it stays primary there.
    const nov7 = await getRecommendations(
      request({ day: date("2026-11-07"), model: "rrfs" }),
      deps(fixtureTransport(missing), newCache()),
    );
    const nov7Launches = nov7.sites.flatMap((rec) => rec.launches);
    expect(nov7Launches).toHaveLength(3);
    expect(nov7Launches.every((l) => l.model === "rrfs" && l.fellBack === undefined)).toBe(true);
  });

  it("aFreshCacheMeansNoFetchAndTheResultEchoesTheModel", async () => {
    const cache = newCache();
    seed(cache, NOW - 59 * MIN_MS);
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ model: "rrfs" }), deps(stub, cache));
    expect(stub.urls).toEqual([]);
    expect(result.model).toBe("rrfs");
    expect(result.sites.flatMap((rec) => rec.launches).every((l) => l.model === "rrfs")).toBe(true);
  });

  it("echoesTheModelWithNoOpenSites", async () => {
    const stub = fixtureTransport();
    const result = await getRecommendations(request({ siteIds: [COPPER], model: "rrfs" }), deps(stub, newCache()));
    expect(stub.urls).toEqual([]);
    expect(result.model).toBe("rrfs");
  });
});

describe("getRecommendations outside RRFS's area", () => {
  // Los Tanques, Colombia: RRFS has no data there, which once left every hour "no data: wind, precipitation".
  it("aSiteOutsideRRFSsAreaGetsECMWFAndGFSWithAnyModel", async () => {
    const losTanques = outsideSite();
    for (const model of MODEL_NAMES) {
      // Served as recorded: the surface and levels bodies are single objects.
      const recorded = { ecmwf: RECORDED_OUTSIDE, gfs: RECORDED_OUTSIDE_GFS } as const;
      const urls: string[] = [];
      const transport: Transport = async (url) => {
        urls.push(url);
        for (const name of ["ecmwf", "gfs"] as const) {
          const modelURLs = requestURLs(name, [losTanques.launches], RECORDED_DATES);
          const kind = KINDS.find((k) => url === modelURLs[k]);
          if (kind !== undefined) return { status: 200, body: recorded[name][kind] ?? never() };
        }
        throw new Error(`unexpected request: ${url}`);
      };
      const cache = newCache();
      const result = await getRecommendations(request({ siteIds: [LOS_TANQUES], model }), {
        ...deps({ transport, urls }, cache),
        siteProvider: catalogProvider([losTanques]),
      });

      // ECMWF's three requests (its ring: the finer grid) and GFS's surface and levels.
      expect(urls.map((u) => new URL(u).searchParams.get("models"))).toEqual([
        "ecmwf_ifs",
        "ecmwf_ifs025",
        "ecmwf_ifs",
        "gfs_global",
        "gfs_global",
      ]);
      expect(result.model).toBe(model);
      const launch = result.sites[0]?.launches[0] ?? never();
      expect([launch.model, launch.check]).toEqual(model === "gfs" ? ["gfs", "ecmwf"] : ["ecmwf", "gfs"]);
      expect(launch.fellBack).toBe(model === "rrfs" ? "area" : undefined);
      expect(launch.daylight.length).toBeGreaterThan(0);
      for (const row of launch.daylight) {
        expect(row.primary.hour.windMph).toBeDefined();
        expect(row.primary.hour.precipMm).toBeDefined();
        expect(row.primary.result.call).not.toBe("noData");
        expect(kinds(row.primary.result)).not.toContain("noData");
        expect(row.check?.result.call).toBeDefined();
      }

      const cached = cachedRaw(cache, LOS_TANQUES, losTanques.launches);
      expect(Object.keys(cached).sort()).toEqual(["ecmwf", "gfs"]);
      const [forecast] = parseSiteForecasts(cached, losTanques.launches);
      expect(forecast?.series.rrfs).toBeUndefined();
      expect(forecast?.series.gfs?.length).toBe(forecast?.series.ecmwf?.length);
      expect(forecast?.ring?.model).toBe("ecmwf");
    }
  });

  it("aBatchInAndOutOfRRFSsAreaLoadsBothFromOneLoad", async () => {
    const losTanques = outsideSite();
    const catalog = [...sites, losTanques];
    const ids = [BOULDER, LOS_TANQUES, GLENWOOD];
    const urls: string[] = [];
    const transport: Transport = async (url) => {
      urls.push(url);
      const body = fixtureResponse(catalog, ids, url);
      if (body === undefined) throw new Error(`unexpected request: ${url}`);
      return { status: 200, body };
    };
    const cache = newCache();
    const result = await getRecommendations(request({ siteIds: ids, model: "rrfs" }), {
      ...deps({ transport, urls }, cache),
      siteProvider: catalogProvider(catalog),
    });
    // Each model's surface and levels, RRFS's ring for the US sites and ECMWF's for Los Tanques, and
    // GFS for Los Tanques alone.
    expect(urls).toHaveLength(8);
    const rrfsSurface = urls.find((u) => new URL(u).searchParams.get("models") === "ncep_rrfs_conus") ?? never();
    expect(latitudes(rrfsSurface)).toEqual(["40.0562", "39.5428"]);
    const launchesOf = (id: string) => catalog.find((s) => s.id === id)?.launches ?? never();
    const neighborURL = (model: ModelName, siteIds: string[]) =>
      withoutDates(neighborRequestURL(model, siteIds.map(launchesOf), RECORDED_DATES));
    const sent = urls.map(withoutDates);
    expect(sent).toContain(neighborURL("ecmwf", [LOS_TANQUES]));
    expect(sent).toContain(neighborURL("rrfs", [BOULDER, GLENWOOD]));
    // Each site's ring is its ring model's, sliced by its place among that model's ring sites.
    for (const [id, model] of [[BOULDER, "rrfs"], [LOS_TANQUES, "ecmwf"], [GLENWOOD, "rrfs"]] as const) {
      const [forecast] = parseSiteForecasts(cachedRaw(cache, id, launchesOf(id)), launchesOf(id));
      const [recorded] = parseSiteForecasts(fixtureSlice(id), launchesOf(id));
      expect(forecast?.ring?.model).toBe(model);
      expect(forecast?.ring).toEqual(recorded?.ring);
    }
    const launchOf = (id: string) => result.sites.find((r) => r.site.id === id)?.launches[0] ?? never();
    for (const id of [BOULDER, GLENWOOD]) {
      expect(launchOf(id).model).toBe("rrfs");
      expect(launchOf(id).daylight.some((row) => row.check !== undefined)).toBe(true);
    }
    expect(launchOf(LOS_TANQUES).model).toBe("ecmwf");
    expect(launchOf(LOS_TANQUES).check).toBe("gfs");
    expect(launchOf(LOS_TANQUES).daylight.some((row) => row.check !== undefined)).toBe(true);
  });
});

describe("getRecommendations fetches only each site's models", () => {
  /** One request a load sent: its model, its kind and how many locations it asked for. */
  interface Sent {
    model: ModelName;
    kind: RequestKind;
    locations: number;
  }

  /** The model and kind of a request URL: levels ask for pressure levels, a ring has no elevations. */
  function sentOf(url: string): Sent {
    const params = new URL(url).searchParams;
    const lats = params.get("latitude")?.split(",") ?? [];
    const kind: RequestKind = (params.get("hourly") ?? "").includes("hPa")
      ? "levels"
      : (params.get("elevation") ?? "").split(",").every((e) => e === "nan")
        ? "neighbors"
        : "surface";
    const model = MODEL_NAMES.find((m) => FORECAST_MODELS[m].ids[kind] === params.get("models")) ?? never();
    return { model, kind, locations: lats.length };
  }

  /** Serves `body(url)`, failing a request it has no body for, and pushes each request into `sent`. */
  function countingTransport(body: (url: string) => string | undefined): { transport: Transport; sent: Sent[] } {
    const sent: Sent[] = [];
    const transport: Transport = async (url) => {
      sent.push(sentOf(url));
      const served = body(url);
      if (served === undefined) throw new Error(`unexpected request: ${url}`);
      return { status: 200, body: served };
    };
    return { transport, sent };
  }

  /** `sent` as "model kind locations" lines, in a fixed order. */
  const summary = (sent: readonly Sent[]): string[] =>
    sent.map(({ model, kind, locations }) => `${model} ${kind} ${locations}`).sort();

  async function load(
    catalog: readonly Site[],
    ids: readonly string[],
    model: ModelName,
    cache: SiteForecastCache,
    body: (url: string) => string | undefined = (url) => fixtureResponse(catalog, ids, url),
    overrides: Partial<RecommendationRequest> = {},
    now = NOW,
  ): Promise<Sent[]> {
    const { transport, sent } = countingTransport(body);
    await getRecommendations(request({ siteIds: [...ids], model, ...overrides }), {
      ...deps({ transport, urls: [] }, cache, now, TEST_ZONE),
      siteProvider: catalogProvider(catalog),
    });
    return sent;
  }

  it("aUSLoadSendsRRFSWithItsRingAndECMWFAndASwitchSendsNothing", async () => {
    const ids = openIds();
    const cache = newCache();
    expect(summary(await load(sites, ids, "rrfs", cache))).toEqual([
      "ecmwf levels 3",
      "ecmwf surface 3",
      "rrfs levels 3",
      "rrfs neighbors 15",
      "rrfs surface 3",
    ]);
    expect(await load(sites, ids, "ecmwf", cache)).toEqual([]);
    expect(await load(sites, ids, "rrfs", cache)).toEqual([]);
  });

  it("aDayTwoDaysOutKeepsRRFSAndThreeDaysOutSendsECMWFAndGFS", async () => {
    // NOW_EARLIER is Nov 5 in the test zone, so Nov 7 is today + 2 and Nov 8 today + 3.
    const ids = openIds();
    const onDay = (day: string) => (url: string) =>
      recordedBody(url, { start: date(day), end: date(day) });
    const plusTwo = await load(sites, ids, "rrfs", newCache(), onDay("2026-11-07"), { day: date("2026-11-07") }, NOW_EARLIER);
    expect(summary(plusTwo)).toEqual([
      "ecmwf levels 3",
      "ecmwf surface 3",
      "rrfs levels 3",
      "rrfs neighbors 15",
      "rrfs surface 3",
    ]);
    const plusThree = await load(sites, ids, "rrfs", newCache(), onDay("2026-11-08"), { day: date("2026-11-08") }, NOW_EARLIER);
    // ECMWF and GFS, with ECMWF's ring: the finer grid of the two.
    expect(summary(plusThree)).toEqual([
      "ecmwf levels 3",
      "ecmwf neighbors 15",
      "ecmwf surface 3",
      "gfs levels 3",
      "gfs surface 3",
    ]);
  });

  it("aSwitchToGFSOnAUSLoadSendsGFSAlone", async () => {
    const ids = openIds();
    const cache = newCache();
    await load(sites, ids, "rrfs", cache);
    // GFS's pair is GFS and RRFS; RRFS, with its ring, is cached.
    const gfsNeed = { ...RECORDED_NEED, chosen: "gfs" } as const;
    const switched = await load(sites, ids, "gfs", cache, (url) => fixtureResponse(sites, ids, url, gfsNeed));
    expect(summary(switched)).toEqual(["gfs levels 3", "gfs surface 3"]);
    expect(await load(sites, ids, "rrfs", cache)).toEqual([]);
  });

  it("aSwitchToGFSDuringARateLimitHoldUnloadsTheSitesWithoutIt", async () => {
    // Los Tanques has GFS from the first load, so the switch has a site to show.
    const catalog = [...sites, outsideSite()];
    const ids = [...openIds(), LOS_TANQUES];
    const cache = newCache();
    await load(catalog, ids, "rrfs", cache);
    const { transport, sent } = countingTransport(() => undefined);
    const result = await getRecommendations(request({ siteIds: ids, model: "gfs", cacheOnly: true }), {
      ...deps({ transport, urls: [] }, cache),
      siteProvider: catalogProvider(catalog),
    });
    expect(sent).toEqual([]);
    expect(result.sites.map((r) => r.site.id)).toEqual([LOS_TANQUES]);
    expect(result.unloaded).toEqual({ siteIds: openIds(), kind: "rateLimited" });
    const launch = result.sites[0]?.launches[0] ?? never();
    expect([launch.model, launch.check]).toEqual(["gfs", "ecmwf"]);
  });

  it("aSiteOutsideRRFSsAreaNeverAsksRRFSAndASwitchSendsNothing", async () => {
    const catalog = [outsideSite()];
    const cache = newCache();
    const first = await load(catalog, [LOS_TANQUES], "rrfs", cache);
    expect(summary(first)).toEqual([
      "ecmwf levels 1",
      "ecmwf neighbors 5",
      "ecmwf surface 1",
      "gfs levels 1",
      "gfs surface 1",
    ]);
    expect(await load(catalog, [LOS_TANQUES], "ecmwf", cache)).toEqual([]);
    expect(await load(catalog, [LOS_TANQUES], "gfs", cache)).toEqual([]);
    const fresh = await load(catalog, [LOS_TANQUES], "ecmwf", newCache());
    expect(summary(fresh)).toEqual(summary(first));
  });

  it("aBorderBatchAsksEachModelForTheSitesThatNeedIt", async () => {
    const catalog = [...sites, outsideSite()];
    const ids = [BOULDER, LOS_TANQUES, GLENWOOD];
    const sent = await load(catalog, ids, "rrfs", newCache());
    // Per model, the sum of each site's needs: the US sites RRFS (with its ring) and ECMWF, Los
    // Tanques ECMWF (with its ring) and GFS.
    expect(summary(sent)).toEqual([
      "ecmwf levels 3",
      "ecmwf neighbors 5",
      "ecmwf surface 3",
      "gfs levels 1",
      "gfs surface 1",
      "rrfs levels 2",
      "rrfs neighbors 10",
      "rrfs surface 2",
    ]);
  });
});

describe("resolveTargetDay", () => {
  it("uses the first forecast that has daylight days", async () => {
    const [a, b] = recordedForecasts();
    if (a === undefined || b === undefined) never();
    expect(resolveTargetDay([{ ...a, days: [] }, b], ms(NOW), date("2026-11-07"))?.toString()).toBe("2026-11-07");
    expect(resolveTargetDay([{ ...a, days: [] }, { ...b, days: [] }], ms(NOW), date("2026-11-07"))).toBeUndefined();
  });

  it("reads each forecast's sunrise in that forecast's zone", async () => {
    const [a, b] = recordedForecasts();
    if (a === undefined || b === undefined) never();
    // The recorded sunrises are in the morning in Denver. In Auckland they fall a calendar day later,
    // so no forecast has a sunrise on Denver's today.
    const auckland = (f: LaunchForecast): LaunchForecast => ({
      ...f,
      days: f.days.map((d) => ({
        sunrise: d.sunrise.withTimeZone("Pacific/Auckland"),
        sunset: d.sunset.withTimeZone("Pacific/Auckland"),
      })),
    });
    expect(resolveTargetDay([auckland(a), auckland(b)], ms(NOW), date("2026-11-07"))).toBeUndefined();
    expect(resolveTargetDay([auckland(a), b], ms(NOW), date("2026-11-07"))?.toString()).toBe("2026-11-07");
    // After sunset the target is Nov 8, whose Auckland-zone key the shifted sunrises also have, so
    // only the lookup of today keeps this one out.
    expect(resolveTargetDay([auckland(a)], ms(NOW_EVENING), date("2026-11-07"))).toBeUndefined();
    expect(resolveTargetDay([auckland(a), b], ms(NOW_EVENING), date("2026-11-07"))?.toString()).toBe("2026-11-08");
  });
});

/** Glenwood's Nov 7 sunset in the fixture, 17:01 MST. */
const GLENWOOD_SUNSET = 1794096063 * 1000;
const DAY_S = 86_400;
const DAY_MS = DAY_S * 1000;

type Location = Record<string, unknown>;
type Series = Record<string, (number | null)[]>;

/** The slice with `edit` applied to every location of each model's three responses. */
function editLocations(raw: ForecastRaw, edit: (loc: Location) => Location): ForecastRaw {
  const each = (body: string): string => JSON.stringify((JSON.parse(body) as Location[]).map(edit));
  const model = ({ surface, levels, neighbors }: ModelRaw): ModelRaw => ({
    surface: each(surface),
    levels: each(levels),
    ...(neighbors === undefined ? {} : { neighbors: each(neighbors) }),
  });
  const result: ForecastRaw = {};
  for (const name of MODEL_NAMES) {
    const bodies = raw[name];
    if (bodies !== undefined) result[name] = model(bodies);
  }
  return result;
}

/** The series with the times of each one `moved` picks moved by `seconds`. */
function moveTimes(series: unknown, seconds: number, moved: (name: string) => boolean): Series {
  return Object.fromEntries(
    Object.entries(series as Series).map(([name, values]) => [
      name,
      moved(name) ? values.map((t) => (t === null ? null : t + seconds)) : values,
    ]),
  );
}

/** The slice with every time moved by `seconds`, and every location in `zone` when it's given. */
function shifted(raw: ForecastRaw, seconds: number, zone?: string): ForecastRaw {
  const daily = (name: string): boolean => name === "time" || name.startsWith("sunrise") || name.startsWith("sunset");
  return editLocations(raw, (loc) => ({
    ...loc,
    ...(zone === undefined ? {} : { timezone: zone }),
    hourly: moveTimes(loc["hourly"], seconds, (name) => name === "time"),
    ...(loc["daily"] === undefined ? {} : { daily: moveTimes(loc["daily"], seconds, daily) }),
  }));
}

/** The slice with its first day's sunset at `at`. */
function withFirstSunset(raw: ForecastRaw, at: number): ForecastRaw {
  return editLocations(raw, (loc) => {
    if (loc["daily"] === undefined) return loc;
    const daily = Object.fromEntries(
      Object.entries(loc["daily"] as Series).map(([name, values]) => [
        name,
        name.startsWith("sunset") ? [at / 1000, ...values.slice(1)] : values,
      ]),
    );
    return { ...loc, daily };
  });
}

/**
 * The recorded slice, with every model's ring, moved by whole days so that its first day is `start`
 * (the recording starts on Nov 7).
 */
function onDays(id: string, start: string): ForecastRaw {
  const { days } = date("2026-11-07").until(date(start));
  return shifted(fixtureSliceWithRings(id), days * DAY_S);
}

/**
 * Serves `slice(id, start_date)` for each of exactly these sites (in this order), for any dates, and
 * fails any other request. Every one of these sites is in RRFS's area.
 */
function slicesTransport(ids: readonly string[], slice: (id: string, start: string) => ForecastRaw): Stub {
  const urls: string[] = [];
  const launches = ids.map((id) => site(id).launches);
  const transport: Transport = async (url) => {
    urls.push(url);
    const start = new URL(url).searchParams.get("start_date") ?? never();
    for (const model of MODEL_NAMES) {
      for (const [kind, build] of REQUEST_URLS) {
        if (withoutDates(url) !== withoutDates(build(model, launches, RECORDED_DATES))) continue;
        const body = JSON.stringify(
          ids.flatMap((id) => JSON.parse((slice(id, start)[model] ?? never())[kind] ?? never()) as unknown[]),
        );
        return { status: 200, body };
      }
    }
    throw new Error(`unexpected request: ${url}`);
  };
  return { transport, urls };
}

const openIds = (): string[] => openSites().map((s) => s.id);

describe("getRecommendations in the device's zone", () => {
  it("todayIsTheDevicesDate", async () => {
    // NOW is 2026-11-07 11:00 in Denver and 2026-11-08 03:00 in Tokyo.
    const denver = await getRecommendations(request(), deps(fixtureTransport(), newCache(), NOW, "America/Denver"));
    expect(denver.today.toString()).toBe("2026-11-07");
    const stub = slicesTransport(openIds(), onDays);
    const tokyo = await getRecommendations(request(), deps(stub, newCache(), NOW, "Asia/Tokyo"));
    expect(tokyo.today.toString()).toBe("2026-11-08");
    expect(tokyo.day.toString()).toBe("2026-11-08");
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-08&end_date=2026-11-09"))).toBe(true);
  });

  it("theFirstSiteInTheRequestDecidesTheDefaultDayAndWhetherTodayIsOver", async () => {
    // Both sites get Glenwood's forecast, but Crested Butte's Nov 7 sunset is 20 minutes earlier, so
    // at `now` it has passed and Glenwood's hasn't. Glenwood is first in the catalog.
    const now = GLENWOOD_SUNSET - 10 * MIN_MS;
    const slice = (id: string): ForecastRaw =>
      id === BUTTE ? withFirstSunset(fixtureSlice(GLENWOOD), GLENWOOD_SUNSET - 20 * MIN_MS) : fixtureSlice(GLENWOOD);
    // The requested day is parsed on its own, as the route does, never the result's `today`.
    const load = async (siteIds: string[], day?: string) => {
      const { day: shown, today, dayOver } = await getRecommendations(
        request({ siteIds, day: day === undefined ? undefined : date(day) }),
        deps(slicesTransport(siteIds, slice), newCache(), now),
      );
      return { day: shown.toString(), today: today.toString(), dayOver };
    };
    const today = "2026-11-07";
    const tomorrow = "2026-11-08";
    expect(await load([BUTTE, GLENWOOD])).toEqual({ day: tomorrow, today, dayOver: false });
    expect(await load([BUTTE, GLENWOOD], today)).toEqual({ day: today, today, dayOver: true });
    expect(await load([GLENWOOD, BUTTE])).toEqual({ day: today, today, dayOver: false });
    expect(await load([GLENWOOD, BUTTE], today)).toEqual({ day: today, today, dayOver: false });
  });

  it("aDeviceAheadOfTheSiteAsksForTheDevicesTodayAndTomorrow", async () => {
    // 2026-11-08 01:30 in Zurich, 2026-11-07 17:30 in Denver (after Boulder's sunset).
    const now = Date.UTC(2026, 10, 8, 0, 30);
    const stub = slicesTransport([BOULDER], onDays);
    const result = await getRecommendations(
      request({ siteIds: [BOULDER] }),
      deps(stub, newCache(), now, "Europe/Zurich"),
    );
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-08&end_date=2026-11-09"))).toBe(true);
    expect(result.today.toString()).toBe("2026-11-08");
    expect(result.day.toString()).toBe("2026-11-08");
    expect(result.dayOver).toBe(false);
    const boulder = result.sites.find((r) => r.site.id === BOULDER) ?? never();
    const daylight = boulder.launches[0]?.daylight ?? [];
    expect(daylight.length).toBeGreaterThan(0);
    expect(daylight.every((h) => h.time.toPlainDate().toString() === "2026-11-08")).toBe(true);
    expect(boulder.best).toBeDefined();
  });

  it("aDeviceBehindTheSiteKeepsItsOwnDateAndTheSitesDayIsOver", async () => {
    // 2026-11-07 22:30 in Denver, 2026-11-08 06:30 in Zurich (before the site's Nov 8 sunrise).
    const now = Date.UTC(2026, 10, 8, 5, 30);
    // Boulder's recording moved to Zurich at the same local hours (Zurich is 8 hours ahead in November).
    const inZurich = (id: string): ForecastRaw => shifted(fixtureSlice(id), -8 * 3600, "Europe/Zurich");
    const stub = slicesTransport([BOULDER], inZurich);
    const load = (day?: string) =>
      getRecommendations(
        request({ siteIds: [BOULDER], day: day === undefined ? undefined : date(day) }),
        deps(stub, newCache(), now, "America/Denver"),
      );

    const byDefault = await load();
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-07&end_date=2026-11-08"))).toBe(true);
    expect(byDefault.today.toString()).toBe("2026-11-07");
    expect(byDefault.day.toString()).toBe("2026-11-08");
    expect(byDefault.dayOver).toBe(false);

    const today = await load("2026-11-07");
    expect(today.day.toString()).toBe("2026-11-07");
    expect(today.dayOver).toBe(true);
    expect(today.sites.find((r) => r.site.id === BOULDER)?.best).toBeUndefined();
  });

  it("theDayRangeFollowsTheDevicesDate", async () => {
    // NOW is 2026-11-08 03:00 in Tokyo, so the days are Nov 8 to Nov 23.
    const stub = slicesTransport(openIds(), onDays);
    for (const day of [date("2026-11-07"), date("2026-11-24")]) {
      const error = await getRecommendations(request({ day }), deps(stub, newCache(), NOW, "Asia/Tokyo")).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(DayOutOfRangeError);
      expect((error as Error).message).toContain(`from ${formatDate(date("2026-11-08"))} to ${formatDate(date("2026-11-23"))}`);
    }
    expect(stub.urls).toEqual([]);
    for (const day of [date("2026-11-08"), date("2026-11-22")]) {
      const result = await getRecommendations(request({ day }), deps(stub, newCache(), NOW, "Asia/Tokyo"));
      expect(result.day.toString()).toBe(day.toString());
      expect(result.today.toString()).toBe("2026-11-08");
    }
    // Nov 23 is asked for too (GFS alone, whose ring isn't recorded, so the fetch fails).
    const last = await getRecommendations(
      request({ day: date("2026-11-23") }),
      deps(throwingTransport(), newCache(), NOW, "Asia/Tokyo"),
    ).catch((e: unknown) => e);
    expect(last).not.toBeInstanceOf(DayOutOfRangeError);
    expect((last as Error).message).toBe("offline");
  });

  it("aMainEntryIsReusedUntilTheDevicesDateLeavesIt", async () => {
    // Entries never get too old here, so only the days they cover decide.
    const defaults = { ...SCORING_DEFAULTS, cacheMaxAgeMs: 30 * DAY_MS };
    const cache = newCache();
    const stub = slicesTransport(openIds(), onDays);
    const load = (now: number) =>
      getRecommendations(request(), { ...deps(stub, cache, now, "Asia/Tokyo"), defaults });

    // 2026-11-08 03:00 in Tokyo: the entry has Nov 8 and 9.
    await load(NOW);
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(stub.urls.every((u) => u.includes("start_date=2026-11-08&end_date=2026-11-09"))).toBe(true);
    // 2026-11-08 19:00 in Tokyo, the same date: the entry is reused.
    const sameDay = await load(Date.UTC(2026, 10, 8, 10));
    expect(stub.urls).toHaveLength(BATCH_REQUESTS);
    expect(sameDay.today.toString()).toBe("2026-11-08");
    // 2026-11-10 03:00 in Tokyo, only Nov 9 11:00 in Denver: the entry doesn't have the device's today.
    const later = await load(Date.UTC(2026, 10, 9, 18));
    expect(stub.urls).toHaveLength(2 * BATCH_REQUESTS);
    expect(stub.urls.slice(BATCH_REQUESTS).every((u) => u.includes("start_date=2026-11-10&end_date=2026-11-11"))).toBe(true);
    expect(later.today.toString()).toBe("2026-11-10");
    expect(later.day.toString()).toBe("2026-11-10");
  });

  it("progressShowsTheCachedFarSiteAndTheResultFollowsTheNearSite", async () => {
    // A minute after Boulder's sunset, before Glenwood's: Boulder's own default day is Nov 8,
    // Glenwood's Nov 7. Glenwood, the far site, is cached and first in the catalog.
    const now = BOULDER_SUNSET + MIN_MS;
    const cache = newCache();
    seed(cache, now - 10 * MIN_MS, [GLENWOOD]);
    const progress: string[] = [];
    const result = await getRecommendations(
      request({ siteIds: [BOULDER, GLENWOOD] }),
      deps(subsetTransport([BOULDER]), cache, now),
      (partial) => progress.push(partial.day.toString()),
    );
    expect(progress).toEqual(["2026-11-07"]);
    expect(result.day.toString()).toBe("2026-11-08");
    expect(result.dayOver).toBe(false);
  });
});
