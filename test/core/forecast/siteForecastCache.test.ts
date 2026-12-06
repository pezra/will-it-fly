import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSiteForecastCache,
  dayKey,
  entryLaunchesKey,
  mainKey,
  MAX_CACHED_SITES,
  SITE_CACHE_KEY,
} from "../../../src/core/forecast/siteForecastCache";
import type {
  CachedModel,
  CachedModels,
  SiteForecastSave,
} from "../../../src/core/forecast/siteForecastCache";
import type { ModelRaw } from "../../../src/core/forecast/openMeteoClient";
import { sitePoints } from "../../../src/core/forecast/sitePoints";
import type { RemovableStore } from "../../../src/core/keyValueStore";
import type { Launch } from "../../../src/core/sites/site";
import { mapStore, testLaunch } from "../../support/builders";
import { date } from "../../support/time";

const HOUR_MS = 3_600_000;

/** An instant `n` epoch milliseconds in, as the cache stores times. */
const ms = (n: number): Temporal.Instant => Temporal.Instant.fromEpochMilliseconds(n);

function launch(id: string, latitude: number, longitude: number, elevationFt = 7000): Launch {
  return testLaunch({ id, name: id, coordinate: { latitude, longitude }, elevationFt });
}

const launches = [launch("a/1", 39.5, -107.3), launch("a/2", 38.9, -106.9)];

/** The days every model below was fetched for. */
const DATES = { start: date("2026-11-07"), end: date("2026-11-08") };
/** The days as stored. */
const STORED_DATES = { start: "2026-11-07", end: "2026-11-08" };
/** The commits' `maxAge`: models a save doesn't carry are dropped at this age. */
const MAX_AGE = HOUR_MS;

/** The cache never parses the slices, so any string stands in for them. */
function rawFor(key: string, model: string): ModelRaw {
  return { surface: `${model} S ${key}`, levels: `${model} L ${key}`, neighbors: `${model} N ${key}` };
}

/** A model's bodies for `key`, fetched at `fetchedAt` for `DATES`. */
function modelFor(key: string, model: string, fetchedAt = 1_000): CachedModel {
  return { fetchedAt: ms(fetchedAt), ...DATES, raw: rawFor(key, model) };
}

/** Both models' bodies for `key`. */
function modelsFor(key: string, fetchedAt = 1_000): CachedModels {
  return { ecmwf: modelFor(key, "ecmwf", fetchedAt), rrfs: modelFor(key, "rrfs", fetchedAt) };
}

/** `modelFor` as stored. */
function storedModel(key: string, model: string, fetchedAt = 1_000) {
  return { fetchedAt, ...STORED_DATES, raw: rawFor(key, model) };
}

function save(key: string, fetchedAt = 1_000, own: readonly Launch[] = launches): SiteForecastSave {
  return { key, launches: own, models: modelsFor(key, fetchedAt) };
}

/** The stored blob's entries by key. */
function stored(map: Map<string, string>): Record<string, unknown> {
  return JSON.parse(map.get(SITE_CACHE_KEY) ?? "{}") as Record<string, unknown>;
}

/** A map store that counts `set` calls. */
function countingStore(map = new Map<string, string>()): RemovableStore & { sets: number } {
  const inner = mapStore(map);
  const store = {
    sets: 0,
    get: inner.get,
    remove: inner.remove,
    set(k: string, v: string) {
      store.sets++;
      inner.set(k, v);
    },
  };
  return store;
}

function storedKeys(map: Map<string, string>): string[] {
  const text = map.get(SITE_CACHE_KEY);
  return text === undefined ? [] : Object.keys(JSON.parse(text) as object).sort();
}

/** Saves `keys` one commit each, a minute apart, so the first is the least recently used. */
function fill(map: Map<string, string>, keys: readonly string[]): void {
  const cache = createSiteForecastCache(mapStore(map));
  keys.forEach((key, i) => cache.open().commit({ saves: [save(key)], used: [], now: ms(i * 60_000), maxAge: MAX_AGE }));
}

afterEach(() => vi.restoreAllMocks());

describe("SiteForecastCache", () => {
  it("keysNameTheSiteAndDay", () => {
    expect(mainKey("rmhpa/x")).toBe("main:rmhpa/x");
    expect(dayKey(date("2026-11-12"), "rmhpa/x")).toBe("day:2026-11-12:rmhpa/x");
  });

  it("aSavedEntryIsAHitInTheNextSnapshot", () => {
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(5_000), maxAge: MAX_AGE });
    expect([...map.keys()]).toEqual([SITE_CACHE_KEY]);
    const hit = cache.open().get("main:a", launches);
    expect(hit?.models).toEqual(modelsFor("main:a"));
    expect(hit?.models.ecmwf?.fetchedAt.epochMilliseconds).toBe(1_000);
    expect(hit?.models.ecmwf?.start.toString()).toBe("2026-11-07");
    expect(hit?.models.ecmwf?.end.toString()).toBe("2026-11-08");
    expect(stored(map)["main:a"]).toEqual({
      usedAt: 5_000,
      launchesKey: expect.any(String),
      models: { ecmwf: storedModel("main:a", "ecmwf"), rrfs: storedModel("main:a", "rrfs") },
    });
  });

  it("anEntryWithoutRRFSRoundTripsWithoutIt", () => {
    // A site outside RRFS's area has only ECMWF's bodies.
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    const ecmwf = modelFor("main:a", "ecmwf");
    cache.open().commit({ saves: [{ ...save("main:a"), models: { ecmwf } }], used: [], now: ms(5_000), maxAge: MAX_AGE });
    const hit = cache.open().get("main:a", launches);
    expect(hit?.models).toEqual({ ecmwf });
    expect(hit?.models).not.toHaveProperty("rrfs");
    expect((stored(map)["main:a"] as { models: unknown }).models).toEqual({ ecmwf: storedModel("main:a", "ecmwf") });
  });

  it("anEntryStoredAsEpochMillisecondsAndDateTextReadsBackAsTheSameValuesAndRoundTripsUnchanged", () => {
    // Times as epoch milliseconds, dates as their text, with a model's "no data" answer.
    const old = {
      usedAt: 1_794_078_000_000,
      launchesKey: entryLaunchesKey(launches, sitePoints(launches)),
      models: {
        ecmwf: { fetchedAt: 1_794_074_400_000, ...STORED_DATES, raw: { surface: "s", levels: "l" } },
        rrfs: { fetchedAt: 1_794_074_000_000, start: "2026-11-07", end: "2026-11-07", noData: true },
      },
    };
    const map = new Map([[SITE_CACHE_KEY, JSON.stringify({ "main:old": old })]]);
    const cache = createSiteForecastCache(mapStore(map));
    const snapshot = cache.open();
    const hit = snapshot.get("main:old", launches);
    expect(hit?.models.ecmwf?.fetchedAt.toString()).toBe("2026-11-07T18:00:00Z");
    expect(hit?.models).toEqual({
      ecmwf: { fetchedAt: ms(1_794_074_400_000), ...DATES, raw: { surface: "s", levels: "l" } },
      rrfs: { fetchedAt: ms(1_794_074_000_000), start: date("2026-11-07"), end: date("2026-11-07"), noData: true },
    });

    // A write for another entry stores the old one exactly as it was.
    const at = 1_794_081_600_000;
    snapshot.commit({ saves: [save("main:new", at)], used: [], now: ms(at), maxAge: MAX_AGE });
    expect(stored(map)["main:old"]).toEqual(old);
    expect(stored(map)["main:new"]).toEqual({
      usedAt: at,
      launchesKey: expect.any(String),
      models: { ecmwf: storedModel("main:new", "ecmwf", at), rrfs: storedModel("main:new", "rrfs", at) },
    });

    // A use more than an hour after `usedAt` moves it, still as epoch milliseconds.
    cache.open().commit({ saves: [], used: ["main:old"], now: ms(old.usedAt + HOUR_MS + 1), maxAge: MAX_AGE });
    expect(stored(map)["main:old"]).toEqual({ ...old, usedAt: old.usedAt + HOUR_MS + 1 });
  });

  it("aNoDataMarkerRoundTrips", () => {
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    const models: CachedModels = {
      ecmwf: modelFor("main:a", "ecmwf"),
      rrfs: { fetchedAt: ms(1_000), ...DATES, noData: true },
    };
    cache.open().commit({ saves: [{ key: "main:a", launches, models }], used: [], now: ms(5_000), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", launches)?.models).toEqual(models);
    expect((stored(map)["main:a"] as { models: unknown }).models).toEqual({
      ecmwf: storedModel("main:a", "ecmwf"),
      rrfs: { fetchedAt: 1_000, ...STORED_DATES, noData: true },
    });
  });

  it("aSaveMergesItsModelsIntoTheEntryForTheSameLaunches", () => {
    const cache = createSiteForecastCache(mapStore());
    cache.open().commit({ saves: [save("main:a", 0)], used: [], now: ms(0), maxAge: MAX_AGE });
    // Half an hour later, RRFS alone is fetched again.
    const later = 30 * 60_000;
    const rrfs = modelFor("main:a again", "rrfs", later);
    cache.open().commit({ saves: [{ key: "main:a", launches, models: { rrfs } }], used: [], now: ms(later), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", launches)?.models).toEqual({ ecmwf: modelFor("main:a", "ecmwf", 0), rrfs });
  });

  it("aSaveForOtherLaunchesReplacesTheWholeEntry", () => {
    const cache = createSiteForecastCache(mapStore());
    cache.open().commit({ saves: [save("main:a", 0)], used: [], now: ms(0), maxAge: MAX_AGE });
    const moved = [launch("a/1", 39.5, -107.3), launch("a/2", 38.9, -106.8)];
    const rrfs = modelFor("main:a moved", "rrfs", 60_000);
    cache.open().commit({ saves: [{ key: "main:a", launches: moved, models: { rrfs } }], used: [], now: ms(60_000), maxAge: MAX_AGE });
    // ECMWF's bodies were laid out for the old launches, so they go.
    expect(cache.open().get("main:a", moved)?.models).toEqual({ rrfs });
    expect(cache.open().get("main:a", launches)).toBeUndefined();
  });

  it("aSaveDropsTheEntrysOtherModelsOnceTheyReachTheMaxAge", () => {
    const cache = createSiteForecastCache(mapStore());
    cache.open().commit({ saves: [save("main:a", 0)], used: [], now: ms(0), maxAge: MAX_AGE });
    // RRFS is exactly the max age old when ECMWF alone is saved again.
    const ecmwf = modelFor("main:a again", "ecmwf", MAX_AGE);
    cache.open().commit({ saves: [{ key: "main:a", launches, models: { ecmwf } }], used: [], now: ms(MAX_AGE), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", launches)?.models).toEqual({ ecmwf });

    // A minute short of the max age, it stays.
    cache.open().commit({ saves: [save("main:b", 0)], used: [], now: ms(0), maxAge: MAX_AGE });
    const at = MAX_AGE - 60_000;
    const rrfs = modelFor("main:b again", "rrfs", at);
    cache.open().commit({ saves: [{ key: "main:b", launches, models: { rrfs } }], used: [], now: ms(at), maxAge: MAX_AGE });
    expect(cache.open().get("main:b", launches)?.models).toEqual({ ecmwf: modelFor("main:b", "ecmwf", 0), rrfs });
  });

  it("anUnknownKeyIsAMiss", () => {
    const cache = createSiteForecastCache(mapStore());
    expect(cache.open().get("main:a", launches)).toBeUndefined();
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(cache.open().get("main:b", launches)).toBeUndefined();
    expect(cache.open().get(dayKey(date("2026-11-12"), "a"), launches)).toBeUndefined();
  });

  it.each([
    ["a different id", [launch("a/1", 39.5, -107.3), launch("a/3", 38.9, -106.9)]],
    ["a different coordinate", [launch("a/1", 39.5, -107.3), launch("a/2", 38.9, -106.8)]],
    ["a different elevation", [launch("a/1", 39.5, -107.3), launch("a/2", 38.9, -106.9, 7001)]],
    ["a different order", [launch("a/2", 38.9, -106.9), launch("a/1", 39.5, -107.3)]],
    ["a missing launch", [launch("a/1", 39.5, -107.3)]],
  ])("aChangedLaunchListIsAMiss: %s", (_name, other) => {
    const cache = createSiteForecastCache(mapStore());
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", other)).toBeUndefined();
  });

  it("theLaunchesKeyRecordsTheSitesPoints", () => {
    // 9,000 and 8,500 ft share one point.
    const own = [launch("b/1", 39.5, -107.3, 9000), launch("b/2", 39.51, -107.31, 8500)];
    const points = sitePoints(own);
    expect(points.pointOf).toEqual([0, 0]);
    const key = entryLaunchesKey(own, points);
    expect(entryLaunchesKey(own.map((l) => ({ ...l })), sitePoints(own))).toBe(key);
    expect(entryLaunchesKey(own, { ...points, pointOf: [0, 1] })).not.toBe(key);
    const lower = { coordinate: { latitude: 39.51, longitude: -107.31 }, elevationFt: 8500 };
    expect(entryLaunchesKey(own, { ...points, points: [...points.points, lower] })).not.toBe(key);

    const cache = createSiteForecastCache(mapStore());
    cache.open().commit({ saves: [save("main:b", 1_000, own)], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(cache.open().get("main:b", own.map((l) => ({ ...l })))?.models.ecmwf?.fetchedAt.epochMilliseconds).toBe(1_000);
  });

  it.each(["not json {", "42", "[]", "null", '"text"'])("aCorruptBlobReadsAsEmpty: %s", (text) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const map = new Map([[SITE_CACHE_KEY, text]]);
    const cache = createSiteForecastCache(mapStore(map));
    const snapshot = cache.open();
    expect(snapshot.get("main:a", launches)).toBeUndefined();
    snapshot.commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(storedKeys(map)).toEqual(["main:a"]);
  });

  const bodies = { surface: "s", levels: "l", neighbors: "n" };
  const goodModel = { fetchedAt: 1, ...STORED_DATES, raw: bodies };
  const goodModels = { ecmwf: goodModel, rrfs: goodModel };
  const entryWith = (models: unknown): unknown => ({ usedAt: 1, launchesKey: "k", models });
  /** An entry whose ECMWF model has `fields` in place of the good ones. */
  const ecmwfWith = (fields: Record<string, unknown>): unknown => entryWith({ ecmwf: { ...goodModel, ...fields } });
  /** An entry whose ECMWF bodies are `raw`. */
  const rawWith = (raw: unknown): unknown => ecmwfWith({ raw });

  it.each([
    ["not an object", 5],
    ["no usedAt", { launchesKey: "k", models: goodModels }],
    ["a string usedAt", { usedAt: "1", launchesKey: "k", models: goodModels }],
    ["an ISO usedAt", { usedAt: "1970-01-01T00:00:00.001Z", launchesKey: "k", models: goodModels }],
    ["a fractional usedAt", { usedAt: 1.5, launchesKey: "k", models: goodModels }],
    ["no launchesKey", { usedAt: 1, models: goodModels }],
    ["no models", { usedAt: 1, launchesKey: "k" }],
    ["the v5 shape, one fetch time for every model", { fetchedAt: 1, usedAt: 1, launchesKey: "k", raw: { ecmwf: bodies } }],
    ["a string models", entryWith("s")],
    ["an array models", entryWith([])],
    ["a string ecmwf", entryWith({ ecmwf: "s" })],
    ["the v5 model shape, bodies alone", entryWith({ ecmwf: bodies })],
    ["no fetchedAt", ecmwfWith({ fetchedAt: undefined })],
    ["a string fetchedAt", ecmwfWith({ fetchedAt: "1" })],
    ["an ISO fetchedAt", ecmwfWith({ fetchedAt: "1970-01-01T00:00:00.001Z" })],
    ["an out-of-range fetchedAt", ecmwfWith({ fetchedAt: 1e20 })],
    ["no start", ecmwfWith({ start: undefined })],
    ["a numeric start", ecmwfWith({ start: 20261107 })],
    ["a short end", ecmwfWith({ end: "2026-11-8" })],
    ["an end with a time", ecmwfWith({ end: "2026-11-08T00:00" })],
    ["neither raw nor noData", ecmwfWith({ raw: undefined })],
    ["a noData that isn't true", ecmwfWith({ raw: undefined, noData: "yes" })],
    ["a string raw", rawWith("s")],
    ["no surface", rawWith({ levels: "l", neighbors: "n" })],
    ["no levels", rawWith({ surface: "s", neighbors: "n" })],
    ["a non-string surface", rawWith({ ...bodies, surface: 1 })],
    ["an array levels", rawWith({ ...bodies, levels: [] })],
    ["a null neighbors", rawWith({ ...bodies, neighbors: null })],
    ["a null rrfs", entryWith({ ecmwf: goodModel, rrfs: null })],
    ["an rrfs with no levels", entryWith({ ecmwf: goodModel, rrfs: { ...goodModel, raw: { surface: "s", neighbors: "n" } } })],
    ["an rrfs with a numeric neighbors", entryWith({ ecmwf: goodModel, rrfs: { ...goodModel, raw: { ...bodies, neighbors: 1 } } })],
  ])("anEntryOfTheWrongShapeIsAMissAndOthersSurvive: %s", (_name, bad) => {
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save("main:good")], used: [], now: ms(0), maxAge: MAX_AGE });
    const blob = JSON.parse(map.get(SITE_CACHE_KEY)!) as Record<string, unknown>;
    map.set(SITE_CACHE_KEY, JSON.stringify({ ...blob, "main:bad": bad }));

    const snapshot = cache.open();
    expect(snapshot.get("main:bad", launches)).toBeUndefined();
    expect(snapshot.get("main:good", launches)).toBeDefined();
    // The bad entry is dropped at the next write; it never breaks eviction.
    snapshot.commit({ saves: [save("main:new")], used: [], now: ms(1), maxAge: MAX_AGE });
    expect(storedKeys(map)).toEqual(["main:good", "main:new"]);
  });

  it("aModelStoredWithoutARingRoundTrips", () => {
    // Only a site's ring model is fetched with neighbors, so the others have none.
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    const models: CachedModels = {
      ecmwf: { fetchedAt: ms(0), ...DATES, raw: { surface: "S", levels: "L" } },
      rrfs: modelFor("main:a", "rrfs", 0),
    };
    cache.open().commit({ saves: [{ ...save("main:a"), models }], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", launches)?.models).toEqual(models);
    expect((stored(map)["main:a"] as { models: { ecmwf: { raw: unknown } } }).models.ecmwf.raw).not.toHaveProperty("neighbors");
  });

  it("aStoreWhoseGetThrowsReadsAsEmpty", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store: RemovableStore = {
      get: () => {
        throw new Error("blocked");
      },
      set: () => undefined,
      remove: () => undefined,
    };
    expect(createSiteForecastCache(store).open().get("main:a", launches)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it("aCommitWritesOnce", () => {
    const store = countingStore();
    const cache = createSiteForecastCache(store);
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    const sets = store.sets;
    const snapshot = cache.open();
    snapshot.get("main:a", launches);
    snapshot.commit({
      saves: [save("main:b"), save("main:c"), save(dayKey(date("2026-11-12"), "d"))],
      used: ["main:a"],
      now: ms(2 * HOUR_MS),
      maxAge: MAX_AGE,
    });
    expect(store.sets - sets).toBe(1);
  });

  it("aNoOpCommitMakesNoWrite", () => {
    const store = countingStore();
    const cache = createSiteForecastCache(store);
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    const sets = store.sets;

    cache.open().commit({ saves: [], used: [], now: ms(10 * HOUR_MS), maxAge: MAX_AGE });
    cache.open().commit({ saves: [], used: ["main:a"], now: ms(HOUR_MS), maxAge: MAX_AGE });
    cache.open().commit({ saves: [], used: ["main:missing"], now: ms(10 * HOUR_MS), maxAge: MAX_AGE });
    expect(store.sets).toBe(sets);
  });

  it("aUseOverAnHourAfterTheLastWritesUsedAt", () => {
    const map = new Map<string, string>();
    const store = countingStore(map);
    const cache = createSiteForecastCache(store);
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    const sets = store.sets;

    cache.open().commit({ saves: [], used: ["main:a"], now: ms(HOUR_MS + 1), maxAge: MAX_AGE });
    expect(store.sets).toBe(sets + 1);
    const entry = (JSON.parse(map.get(SITE_CACHE_KEY)!) as Record<string, { usedAt: number }>)["main:a"];
    expect(entry?.usedAt).toBe(HOUR_MS + 1);
  });

  it("twoSnapshotsOpenedTogetherDontDropEachOthersSaves", () => {
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    const first = cache.open();
    const second = cache.open();
    first.commit({ saves: [save("main:a")], used: [], now: ms(1_000), maxAge: MAX_AGE });
    second.commit({ saves: [save("main:b")], used: [], now: ms(2_000), maxAge: MAX_AGE });
    expect(storedKeys(map)).toEqual(["main:a", "main:b"]);
  });

  it("aSaveLeavesOtherSitesEntriesUntouched", () => {
    const map = new Map<string, string>();
    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save("main:a", 1_000), save("main:b", 2_000)], used: [], now: ms(0), maxAge: MAX_AGE });
    const before = stored(map);

    cache.open().commit({ saves: [save("main:a", 9_000)], used: [], now: ms(60_000), maxAge: MAX_AGE });
    expect(stored(map)["main:b"]).toEqual(before["main:b"]);
    expect(cache.open().get("main:a", launches)?.models).toEqual(modelsFor("main:a", 9_000));
  });

  it("theLeastRecentlyUsedGoFirstAtTheCap", () => {
    const map = new Map<string, string>();
    const keys = Array.from({ length: MAX_CACHED_SITES }, (_, i) => mainKey(`s${i}`));
    fill(map, keys);
    expect(storedKeys(map)).toHaveLength(MAX_CACHED_SITES);

    // Using s0 makes s1 the least recently used.
    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save(mainKey("new"))], used: [mainKey("s0")], now: ms(100 * HOUR_MS), maxAge: MAX_AGE });
    const stored = storedKeys(map);
    expect(stored).toHaveLength(MAX_CACHED_SITES);
    expect(stored).toContain(mainKey("s0"));
    expect(stored).toContain(mainKey("new"));
    expect(stored).not.toContain(mainKey("s1"));
  });

  it("dayEntriesAreEvictedBeforeMainEntries", () => {
    const map = new Map<string, string>();
    const mains = Array.from({ length: MAX_CACHED_SITES - 2 }, (_, i) => mainKey(`s${i}`));
    // The day entries are the most recently used, yet still go first.
    fill(map, [...mains, dayKey(date("2026-11-12"), "d0"), dayKey(date("2026-11-13"), "d1")]);

    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save(mainKey("x")), save(mainKey("y"))], used: [], now: ms(100 * HOUR_MS), maxAge: MAX_AGE });
    const stored = storedKeys(map);
    expect(stored).toHaveLength(MAX_CACHED_SITES);
    expect(stored.filter((k) => k.startsWith("day:"))).toEqual([]);
    expect(stored).toEqual([...mains, mainKey("x"), mainKey("y")].sort());
  });

  it("moreEntriesThanTheCapInOneCommitKeepsAllOfThem", () => {
    const map = new Map<string, string>();
    fill(map, [mainKey("old"), mainKey("used")]);
    const many = Array.from({ length: MAX_CACHED_SITES + 5 }, (_, i) => save(dayKey(date("2026-11-12"), `s${i}`)));

    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: many, used: [mainKey("used")], now: ms(100 * HOUR_MS), maxAge: MAX_AGE });
    const stored = storedKeys(map);
    expect(stored).toHaveLength(MAX_CACHED_SITES + 6);
    expect(stored).toContain(mainKey("used"));
    expect(stored).not.toContain(mainKey("old"));
  });

  it("aKeyBothSavedAndUsedCountsOnceAgainstTheCap", () => {
    const map = new Map<string, string>();
    const keys = Array.from({ length: MAX_CACHED_SITES }, (_, i) => mainKey(`s${i}`));
    fill(map, keys);

    const cache = createSiteForecastCache(mapStore(map));
    cache.open().commit({ saves: [save(mainKey("s0"))], used: [mainKey("s0")], now: ms(100 * HOUR_MS), maxAge: MAX_AGE });
    expect(storedKeys(map)).toHaveLength(MAX_CACHED_SITES);
  });

  it("aQuotaFailureDropsTheOlderHalfAndRetriesOnce", () => {
    const map = new Map<string, string>();
    fill(map, ["main:e0", "main:e1", "main:e2", "main:e3", "main:kept"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const inner = mapStore(map);
    let calls = 0;
    const store: RemovableStore = {
      ...inner,
      set(k, v) {
        calls++;
        if (calls === 1) throw new Error("QuotaExceededError");
        inner.set(k, v);
      },
    };

    const cache = createSiteForecastCache(store);
    cache.open().commit({ saves: [save("main:new")], used: ["main:kept"], now: ms(100 * HOUR_MS), maxAge: MAX_AGE });
    expect(calls).toBe(2);
    expect(storedKeys(map)).toEqual(["main:e2", "main:e3", "main:kept", "main:new"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("aSecondFailureIsLoggedAndIgnored", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let calls = 0;
    const store: RemovableStore = {
      get: () => undefined,
      set: () => {
        calls++;
        throw new Error("QuotaExceededError");
      },
      remove: () => undefined,
    };
    const cache = createSiteForecastCache(store);
    expect(() =>
      cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE }),
    ).not.toThrow();
    expect(calls).toBe(2);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("constructingTheCacheRemovesTheLegacyKeys", () => {
    const map = new Map([
      ["will-it-fly/forecast-v1", "old"],
      ["will-it-fly/forecast-v1/day", "old day"],
      ["will-it-fly/forecast-v2", "old sites"],
      ["will-it-fly/forecast-v3", "sites without zones"],
      ["will-it-fly/forecast-v4", "both models in each request"],
      ["will-it-fly/forecast-v5", "one fetch time for every model"],
      ["willItFly.travel.v1", "settings"],
    ]);
    createSiteForecastCache(mapStore(map));
    expect([...map.keys()]).toEqual(["willItFly.travel.v1"]);
    expect(SITE_CACHE_KEY).toBe("will-it-fly/forecast-v6");
  });

  it("aStoreWhoseRemoveThrowsStillGivesACache", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store: RemovableStore = {
      ...mapStore(),
      remove: () => {
        throw new Error("blocked");
      },
    };
    const cache = createSiteForecastCache(store);
    cache.open().commit({ saves: [save("main:a")], used: [], now: ms(0), maxAge: MAX_AGE });
    expect(cache.open().get("main:a", launches)).toBeDefined();
  });
});
