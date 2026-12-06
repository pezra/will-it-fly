import { isRecord } from "../isRecord";
import type { RemovableStore } from "../keyValueStore";
import { parseDate } from "../time";
import { MODEL_NAMES } from "./forecastModels";
import type { ModelName } from "./forecastModels";
import type { ModelRaw } from "./openMeteoClient";
import { sitePoints } from "./sitePoints";
import type { SitePoints } from "./sitePoints";
import type { Launch } from "../sites/site";

export const SITE_CACHE_KEY = "will-it-fly/forecast-v6";
/** Entries kept across main and day keys, about 25 KB each for a site with one forecast point. */
export const MAX_CACHED_SITES = 30;
/**
 * The one-blob caches this replaces, the per-site cache before the surface and levels split, the
 * one from before forecasts carried their time zone, the one from before each model had its own
 * requests, and the one from before each model had its own fetch time.
 */
const LEGACY_KEYS = [
  "will-it-fly/forecast-v1",
  "will-it-fly/forecast-v1/day",
  "will-it-fly/forecast-v2",
  "will-it-fly/forecast-v3",
  "will-it-fly/forecast-v4",
  "will-it-fly/forecast-v5",
];
/** A read alone rewrites the blob only when it would move `usedAt` by more than this. */
const USED_AT_RESOLUTION_MS = 60 * 60 * 1000;

/**
 * One model's answer for one site: its slices of a load's responses (see `fetchForecasts`), or the
 * fact that Open-Meteo had no data for the site.
 */
export type CachedModel =
  | (CachedModelFetch & { raw: ModelRaw })
  | (CachedModelFetch & { noData: true });

/** When and for which days a model was fetched. */
interface CachedModelFetch {
  /** Stored as epoch ms. */
  fetchedAt: Temporal.Instant;
  /** The first and last day asked for. Stored as their `toString()`. */
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
}

/** Each cached model of a site, with its own fetch time and days. */
export type CachedModels = Partial<Record<ModelName, CachedModel>>;

export interface CachedSiteForecast {
  models: CachedModels;
}

/** The models one load fetched for one site. */
export interface SiteForecastSave extends CachedSiteForecast {
  key: string;
  launches: readonly Launch[];
}

export interface SiteForecastCommit {
  saves: readonly SiteForecastSave[];
  /** Keys read from this snapshot whose entries were used. */
  used: readonly string[];
  now: Temporal.Instant;
  /**
   * In milliseconds: a saved entry's models that the save doesn't carry are dropped once they are
   * this old, so models a site no longer uses don't pile up.
   */
  maxAge: number;
}

/** The cache as read once. Storage errors never escape. */
export interface SiteForecastSnapshot {
  /** The entry, if it was fetched for exactly these launches. The slices are not checked here. */
  get(key: string, launches: readonly Launch[]): CachedSiteForecast | undefined;
  /**
   * Applies the saves, marks the used entries and evicts, in at most one write. A save merges its
   * models into the stored entry for the same launches, replacing the ones it carries; an entry for
   * other launches is replaced whole.
   */
  commit(commit: SiteForecastCommit): void;
}

export interface SiteForecastCache {
  open(): SiteForecastSnapshot;
}

export function mainKey(siteId: string): string {
  return `main:${siteId}`;
}

export function dayKey(day: Temporal.PlainDate, siteId: string): string {
  return `day:${day.toString()}:${siteId}`;
}

interface Entry extends CachedSiteForecast {
  /** When a load last used the entry, for least-recently-used eviction. Stored as epoch ms. */
  usedAt: Temporal.Instant;
  launchesKey: string;
}

/** A stored epoch-ms time as an Instant, or undefined when it isn't one. */
function storedInstant(value: unknown): Temporal.Instant | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  try {
    return Temporal.Instant.fromEpochMilliseconds(value);
  } catch {
    return undefined;
  }
}

/** A stored date as a PlainDate, or undefined when it isn't one. */
function storedDate(value: unknown): Temporal.PlainDate | undefined {
  return typeof value === "string" ? parseDate(value) : undefined;
}

/** An entry as stored, with times as epoch milliseconds and dates as text, as `parseEntry` reads it. */
function storedEntry({ usedAt, launchesKey, models }: Entry) {
  const stored: Record<string, unknown> = {};
  for (const model of MODEL_NAMES) {
    const cached = models[model];
    if (cached === undefined) continue;
    const { fetchedAt, start, end } = cached;
    const fetch = { fetchedAt: fetchedAt.epochMilliseconds, start: start.toString(), end: end.toString() };
    stored[model] = "noData" in cached ? { ...fetch, noData: true } : { ...fetch, raw: cached.raw };
  }
  return { usedAt: usedAt.epochMilliseconds, launchesKey, models: stored };
}

/**
 * The responses are arrays matched by position to the site's forecast points, and the points to
 * launches by `pointOf`, so an entry is only valid for the same ordered list of the site's launches
 * (ids, coordinates and elevations) laid out the same way. Recording the points and `pointOf` too
 * makes a change to the sharing rule miss instead of reading an entry with the wrong layout. They are
 * compared as one JSON string.
 */
export function entryLaunchesKey(launches: readonly Launch[], { points, pointOf }: SitePoints): string {
  return JSON.stringify({
    launches: launches.map((l) => [l.id, l.coordinate.latitude, l.coordinate.longitude, l.elevationFt]),
    points: points.map((p) => [p.coordinate.latitude, p.coordinate.longitude, p.elevationFt]),
    pointOf,
  });
}

function launchesKey(launches: readonly Launch[]): string {
  return entryLaunchesKey(launches, sitePoints(launches));
}

function parseEntry(value: unknown): Entry | undefined {
  if (!isRecord(value)) return undefined;
  const { launchesKey, models } = value;
  const usedAt = storedInstant(value["usedAt"]);
  if (usedAt === undefined || typeof launchesKey !== "string" || !isRecord(models)) return undefined;
  const parsed: CachedModels = {};
  for (const model of MODEL_NAMES) {
    if (models[model] === undefined) continue;
    const cached = parseCachedModel(models[model]);
    if (cached === undefined) return undefined;
    parsed[model] = cached;
  }
  return { usedAt, launchesKey, models: parsed };
}

/** One stored model, or undefined when it is malformed. */
function parseCachedModel(value: unknown): CachedModel | undefined {
  if (!isRecord(value)) return undefined;
  const fetchedAt = storedInstant(value["fetchedAt"]);
  const start = storedDate(value["start"]);
  const end = storedDate(value["end"]);
  if (fetchedAt === undefined || start === undefined || end === undefined) return undefined;
  if (value["noData"] === true) return { fetchedAt, start, end, noData: true };
  const raw = parseModelRaw(value["raw"]);
  return raw === undefined ? undefined : { fetchedAt, start, end, raw };
}

/** One model's bodies, or undefined unless each is a string (`neighbors` may be absent). */
function parseModelRaw(value: unknown): ModelRaw | undefined {
  if (!isRecord(value)) return undefined;
  const { surface, levels, neighbors } = value;
  if (typeof surface !== "string" || typeof levels !== "string") return undefined;
  if (neighbors === undefined) return { surface, levels };
  return typeof neighbors === "string" ? { surface, levels, neighbors } : undefined;
}

/** Whether `cached` is under `maxAge` milliseconds old at `now`. */
function youngerThan(cached: CachedModel, now: Temporal.Instant, maxAge: number): boolean {
  const age = now.since(cached.fetchedAt).total("milliseconds");
  return age >= 0 && age < maxAge;
}

/**
 * The models an entry holds after `saved` is saved into it: `saved`, and those of `old`'s that it
 * doesn't carry and that are under `maxAge` old. Undefined `old` (an entry for other launches, or
 * none) keeps nothing.
 */
function mergedModels(
  old: CachedModels | undefined,
  saved: CachedModels,
  now: Temporal.Instant,
  maxAge: number,
): CachedModels {
  const models: CachedModels = {};
  for (const model of MODEL_NAMES) {
    const kept = old?.[model];
    const cached = saved[model] ?? (kept !== undefined && youngerThan(kept, now, maxAge) ? kept : undefined);
    if (cached !== undefined) models[model] = cached;
  }
  return models;
}

/** The stored entries. A corrupt blob reads as empty and a malformed entry is left out. */
function readEntries(store: RemovableStore): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  try {
    const text = store.get(SITE_CACHE_KEY);
    if (text === undefined) return entries;
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) return entries;
    for (const [key, raw] of Object.entries(value)) {
      const entry = parseEntry(raw);
      if (entry !== undefined) entries.set(key, entry);
    }
  } catch (error) {
    console.warn("Could not read the forecast cache", error);
  }
  return entries;
}

/** Eviction order: day entries before main ones, then least recently used first. */
function evictionOrder([aKey, a]: [string, Entry], [bKey, b]: [string, Entry]): number {
  const aDay = aKey.startsWith("day:") ? 0 : 1;
  const bDay = bKey.startsWith("day:") ? 0 : 1;
  return aDay - bDay || Temporal.Instant.compare(a.usedAt, b.usedAt) || (aKey < bKey ? -1 : aKey > bKey ? 1 : 0);
}

/**
 * Keeps each site's raw responses, per model, under one `localStorage` key, as a map from `mainKey`
 * or `dayKey` to entry. Least recently used entries beyond `MAX_CACHED_SITES` are dropped, but never
 * one this commit saved or used. Removes the legacy cache keys when created.
 */
export function createSiteForecastCache(store: RemovableStore): SiteForecastCache {
  for (const key of LEGACY_KEYS) {
    try {
      store.remove(key);
    } catch (error) {
      console.warn("Could not remove the old forecast cache", error);
    }
  }

  return {
    open() {
      const snapshotEntries = readEntries(store);
      return {
        get(key, launches) {
          const entry = snapshotEntries.get(key);
          if (entry === undefined || entry.launchesKey !== launchesKey(launches)) return undefined;
          return { models: entry.models };
        },
        commit({ saves, used, now, maxAge }) {
          const stale = used.some((key) => {
            const entry = snapshotEntries.get(key);
            return entry !== undefined && now.since(entry.usedAt).total("milliseconds") > USED_AT_RESOLUTION_MS;
          });
          if (saves.length === 0 && !stale) return;

          // Another load (or tab) may have written since `open()`, so apply this commit to what is
          // stored now, not to the snapshot: otherwise the last writer drops the other's saves.
          const entries = readEntries(store);
          for (const key of used) {
            const entry = entries.get(key);
            if (entry !== undefined) entry.usedAt = now;
          }
          for (const { key, launches, models } of saves) {
            const own = launchesKey(launches);
            const old = entries.get(key);
            const kept = old?.launchesKey === own ? old.models : undefined;
            entries.set(key, { usedAt: now, launchesKey: own, models: mergedModels(kept, models, now, maxAge) });
          }

          const kept = new Set([...saves.map((s) => s.key), ...used.filter((k) => entries.has(k))]);
          const evictable = [...entries].filter(([key]) => !kept.has(key)).sort(evictionOrder);
          const cap = Math.max(MAX_CACHED_SITES, kept.size);
          while (entries.size > cap) {
            const [key] = evictable.shift() ?? [];
            if (key === undefined) break;
            entries.delete(key);
          }

          const write = (): void => {
            const stored = [...entries].map(([key, entry]) => [key, storedEntry(entry)] as const);
            store.set(SITE_CACHE_KEY, JSON.stringify(Object.fromEntries(stored)));
          };
          try {
            write();
          } catch {
            for (const [key] of evictable.splice(0, Math.ceil(evictable.length / 2))) {
              entries.delete(key);
            }
            try {
              write();
            } catch (error) {
              console.warn("Could not save the forecast cache", error);
            }
          }
        },
      };
    },
  };
}
