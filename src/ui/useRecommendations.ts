import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  fetchFailureKind,
  LoadAbortedError,
  RateLimitHoldError,
  rateLimitScope,
  reasonScope,
} from "../core/forecast/fetchFailure";
import type { FetchFailureKind, RateLimitScope } from "../core/forecast/fetchFailure";
import { OpenMeteoError } from "../core/forecast/openMeteoClient";
import { createSiteForecastCache } from "../core/forecast/siteForecastCache";
import { DayOutOfRangeError, getRecommendations } from "../core/recommendation/recommendationService";
import type { RecommendationResult } from "../core/recommendation/types";
import type { ModelName } from "../core/scoring/hourEvaluator";
import type { SiteKind } from "../core/sites/site";
import { bundledSiteProvider } from "../core/sites/siteProvider";
import { containsSites, weatherLoadKey } from "../core/travel/inRange";
import { sameDay } from "../core/time";
import type { TimeZone } from "../core/time";
import type { DebugParams } from "./debugParams";
import { createVisibilityTracker, once } from "./errorReporting";
import { isHeld, loadFailureMessage, unloadedMessage } from "./format";
import type { LocationResult, LocationStatus } from "./location";
import { reportError } from "./sentry";
import { localStorageStore } from "./storage";
import { deviceTimeZone, nextZone } from "./timeZone";
import { fetchTransport } from "./transport";

/**
 * The first failed load of a page load is reported; retries during an outage would only repeat it,
 * and the transport has already reported the API failure underneath.
 */
const reportLoadFailure = once(reportError);

export type RecommendationsState =
  | { status: "loading" }
  | {
      status: "loaded";
      /** The day that was asked for (undefined for the default day). */
      requested: Temporal.PlainDate | undefined;
      /** The list's mode that was asked for, undefined for a site page's own load. */
      mode: SiteKind | undefined;
      result: RecommendationResult;
      /** True while a Refresh is in flight, or while a load's later batches are. */
      refreshing: boolean;
      /** Set when a Refresh failed and the previous result is still shown: why, and its kind. */
      refreshError?: { message: string; kind: FetchFailureKind };
      /**
       * The open sites still to fetch, set while `result` is a load's progress (the sites that have
       * landed so far). The final result, and any state after a drop or a failure, has none.
       */
      loading?: readonly string[];
    }
  | { status: "failed"; message: string; kind: FetchFailureKind };

/** What `useRecommendations` returns: the weather load, before travel adds the location. */
export interface ForecastLoad {
  state: RecommendationsState;
  /** The clock the UI should use for ages (the debug `now` when set). */
  now: () => Temporal.Instant;
  /** The device's time zone (the debug `tz` when set). Today is the device's date in it. */
  timeZone: TimeZone;
  /** A forced reload of the same sites. */
  refresh: () => void;
  retry: () => void;
  /**
   * Until when Retry and Refresh are held after a rate limit, on the `performance.now()` clock: it
   * runs under a debug `now` and doesn't jump when the device's clock is set. While `autoRetry` is
   * set, it is also when the load re-runs by itself.
   */
  retryAt: number | undefined;
  /**
   * True while a rate limit's retry is scheduled: the load re-runs by itself at `retryAt`, or once
   * the page is visible again after it. The screens then say they're waiting, not that it failed.
   */
  autoRetry: boolean;
  /** Open-Meteo's reason for the rate limit behind the hold, if it gave one. */
  rateLimitReason: string | undefined;
}

/** The load with the location from `useTravel`, as the pages use it. */
export interface Recommendations extends ForecastLoad {
  location: LocationStatus;
  /** The geolocation answer, undefined while pending. */
  locationResult: LocationResult | undefined;
  /**
   * Replaces the location after the user asks for it again. A load-time answer that arrives
   * later is ignored.
   */
  relocate: (result: LocationResult) => void;
}

/** How often the forecast age re-renders while the page is visible. */
const TICK_MS = 60_000;

/** How often the device's time zone is re-read while the app stays open. */
const ZONE_CHECK_MS = 3_600_000;

/** The latest load, while it is in flight. */
export interface PendingLoad {
  day: Temporal.PlainDate | undefined;
  model: ModelName;
  /** The list's mode, undefined for a site page's own load. */
  mode: SiteKind | undefined;
  ids: readonly string[];
}

/**
 * True when a load for the mode `loadedMode` will do for `mode`. A list takes only its own mode's
 * load. A site page (undefined `mode`) takes any, so going from a list to one of its sites doesn't
 * reload; whether the result has the site is up to the caller.
 */
function modeServes(loadedMode: SiteKind | undefined, mode: SiteKind | undefined): boolean {
  return mode === undefined || loadedMode === mode;
}

/** `state` when it is a result loaded for `day` with `model` as the primary model, for `mode`. */
function loadedFor(
  state: RecommendationsState,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
): Extract<RecommendationsState, { status: "loaded" }> | undefined {
  if (state.status !== "loaded") return undefined;
  return sameDay(state.requested, day) && state.result.model === model && modeServes(state.mode, mode)
    ? state
    : undefined;
}

/**
 * What the reload effect does for `ids` on `day` with `model` and `mode` (the list's, undefined on
 * a site page), given the state `prev` and the load in flight `pending`:
 * - `"load"` when there are ids and `prev` has no result for this day, model and mode, or one
 *   without some of the ids.
 * - `"keep"` when nothing needs loading and the load in flight is for this day, model and mode and
 *   covers the ids, so it may still land.
 * - `"drop"` otherwise (undefined ids included): any load in flight is dropped, so it can't
 *   replace what is on screen later (a site page's single site over the list, say).
 */
export function loadDecision(
  prev: RecommendationsState,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
  ids: readonly string[] | undefined,
  pending: PendingLoad | undefined,
): "load" | "keep" | "drop" {
  if (ids === undefined) return "drop";
  const loaded = loadedFor(prev, day, model, mode);
  if (loaded === undefined || !containsSites(loaded.result, ids)) return "load";
  const covering =
    pending !== undefined &&
    sameDay(pending.day, day) &&
    pending.model === model &&
    modeServes(pending.mode, mode) &&
    ids.every((id) => pending.ids.includes(id));
  return covering ? "keep" : "drop";
}

/**
 * The state after a load is dropped. A failure from the dropped load must not sit over the next
 * stage, and a result for another day, model or mode must not stay on screen (as during
 * `routing`, when the ids are undefined), so both give loading. The result for this day, model and
 * mode stays, with no refresh in flight.
 */
export function droppedState(
  prev: RecommendationsState,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
): RecommendationsState {
  if (prev.status === "failed") return { status: "loading" };
  if (prev.status !== "loaded") return prev;
  const loaded = loadedFor(prev, day, model, mode);
  if (loaded === undefined) return { status: "loading" };
  // The dropped load sends no more batches, so none of its sites are still loading.
  const { refreshError: _dropped, loading: _gone, ...rest } = loaded;
  return { ...rest, refreshing: false };
}

/**
 * The state after the latest load failed with `message`, a failure of `kind`: a result already on
 * screen stays, with the error and nothing still loading (the failure stopped the batches);
 * otherwise the failure.
 */
export function failedState(prev: RecommendationsState, message: string, kind: FetchFailureKind): RecommendationsState {
  if (prev.status !== "loaded") return { status: "failed", message, kind };
  const { loading: _stopped, ...rest } = prev;
  return { ...rest, refreshing: false, refreshError: { message, kind } };
}

/**
 * Whether a load's `progress` (the sites that have landed so far, for `day` with `model` and
 * `mode`) should replace `prev` on screen. It shouldn't when `prev` is a result for this day, model
 * and mode with a site the progress lacks: a load never shrinks the list. So a Refresh, or a load
 * after the cache expired (whose first batches are the ones being refetched), keeps the old list
 * until the final result, while a first load, or a widened radius whose cached sites come first,
 * fills in batch by batch.
 */
export function progressApplies(
  prev: RecommendationsState,
  progress: RecommendationResult,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
): boolean {
  const shown = loadedFor(prev, day, model, mode);
  if (shown === undefined) return true;
  const landed = new Set(progress.sites.map((rec) => rec.site.id));
  return shown.result.sites.every((rec) => landed.has(rec.site.id));
}

/**
 * The state shown while a load for `day` with `model` and `mode` is in flight: the result for this
 * day, model and mode, refreshing (it keeps the mode it was loaded for), or loading. Another day's,
 * model's or mode's result is never shown as this one's.
 */
export function pendingState(
  prev: RecommendationsState,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
): RecommendationsState {
  const loaded = loadedFor(prev, day, model, mode);
  return loaded === undefined
    ? { status: "loading" }
    : { status: "loaded", requested: day, mode: loaded.mode, result: loaded.result, refreshing: true };
}

/**
 * The state to show for `day`, `model` and `mode`: `state`, except that a result loaded for
 * another day, model or mode reads as loading. The reload effect runs after the render that
 * switches, so without this that render would show the old result under the new day, model or
 * mode.
 */
export function visibleState(
  state: RecommendationsState,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
): RecommendationsState {
  return state.status === "loaded" && loadedFor(state, day, model, mode) === undefined
    ? { status: "loading" }
    : state;
}

/**
 * How a load settled. A result says why it fell back to the cache, if it did, and why some sites
 * are unloaded, if any are. A failure has its kind. Either has, for a rate limit, its scope
 * (`reasonScope` of Open-Meteo's reason, or `rateLimitScope`) and Open-Meteo's reason, if it gave
 * one. `cacheOnly` is set for a load that asked only the cache, as during a hold.
 */
export type LoadOutcome =
  | {
      ok: true;
      fallback: FetchFailureKind | undefined;
      unloaded: { kind: FetchFailureKind } | undefined;
      scope: RateLimitScope | undefined;
      reason: string | undefined;
      cacheOnly: boolean;
    }
  | {
      ok: false;
      kind: FetchFailureKind;
      scope: RateLimitScope | undefined;
      reason: string | undefined;
      cacheOnly: boolean;
    };

/**
 * How long Retry and Refresh stay held after a rate limit, and how long until the auto-retry.
 * Open-Meteo's minutely limit is per minute, so a little over a minute lets it clear.
 */
export const RATE_LIMIT_HOLD_MS = 70_000;

/**
 * How many rate limits in a row are retried by themselves. Any more is probably not the minutely
 * limit, whatever the reason said, and the user decides when to try again.
 */
export const MAX_AUTO_RETRIES = 3;

/**
 * The hold after a rate limit, on the `performance.now()` clock. Until `until`, every load asks
 * only the cache, and Retry and Refresh are held. `attempts` counts the rate-limited loads in a
 * row, and `scope` and `reason` are the latest one's. It outlives `until`: it's replaced or ended
 * only when the next load that isn't cache-only settles, so its count carries to that load.
 *
 * `spent` is set when a load that isn't cache-only starts: that load is the hold's retry, whatever
 * started it (the timer, coming back to the page, a key change, Retry). So a late timer or a
 * resume racing it can't send the first batch twice, and the screens stop saying they're waiting
 * once it runs.
 */
export interface Hold {
  until: number;
  attempts: number;
  scope: RateLimitScope;
  spent: boolean;
  reason?: string | undefined;
}

/**
 * True when `hold` re-runs the load by itself once it ends: a minutely limit, at most
 * `MAX_AUTO_RETRIES` times in a row, whose retry hasn't started yet. An hourly, daily or monthly
 * limit won't clear in a minute, so it waits for the user.
 */
export function autoRetries(hold: Hold | undefined): boolean {
  return hold !== undefined && !hold.spent && hold.scope === "minute" && hold.attempts <= MAX_AUTO_RETRIES;
}

/** True when `hold` auto-retries and has ended by `now`, so its retry should run (once). */
export function autoRetryDue(hold: Hold | undefined, now: number): boolean {
  return hold !== undefined && autoRetries(hold) && now >= hold.until;
}

/** True when `outcome` met a rate limit: as its failure, as why sites are unloaded, or as a fallback's cause. */
function rateLimited(outcome: LoadOutcome): boolean {
  if (!outcome.ok) return outcome.kind === "rateLimited";
  return outcome.fallback === "rateLimited" || outcome.unloaded?.kind === "rateLimited";
}

/**
 * The hold after a load that settled as `outcome` at `now`, given the hold `prev`.
 * - A cache-only load leaves `prev` exactly as it was. It ran during the hold and sent nothing, so
 *   its unloaded sites are the hold itself, not a new rate limit: counting them would push the
 *   retry back, use up attempts, and could turn a daily limit's hold into a minutely one that
 *   auto-retries. And its success (a model switch served from the cache) mustn't end the hold.
 * - Any other load that met a rate limit starts a new hold of `RATE_LIMIT_HOLD_MS`, one more in a
 *   row than `prev` (spent or not), with this one's scope (minutely when Open-Meteo gave no reason)
 *   and reason. Its retry is still to run.
 * - Any other outcome ends the hold, a clean success included, which resets the count; a server
 *   error enables Retry at once. Only a load after the hold ended gets here.
 */
export function nextHold(outcome: LoadOutcome, now: number, prev: Hold | undefined): Hold | undefined {
  if (outcome.cacheOnly) return prev;
  if (!rateLimited(outcome)) return undefined;
  const scope = outcome.scope ?? "minute";
  return {
    until: now + RATE_LIMIT_HOLD_MS,
    attempts: (prev?.attempts ?? 0) + 1,
    scope,
    spent: false,
    reason: outcome.reason,
  };
}

/**
 * What to do with a finished load: show it, retry now, or retry when the page is next visible.
 * A network failure is retried once, since a request frozen with the page or a dropped connection
 * usually works the second time. So is a partial result whose unloaded sites failed that way (a
 * batch timed out), as the cache makes the re-run fetch only those. A network fallback is retried
 * only if the page was hidden during the load, as the freeze is then the likely cause; one seen
 * while visible is a real outage, and the cached result is the best there is. A retry's outcome
 * is always shown, so there is never a second one. A rate limit is never retried here: the hold's
 * timer does that. Nor is a cache-only load, which sent nothing to retry.
 */
export function afterLoad(o: {
  outcome: LoadOutcome;
  isRetry: boolean;
  /** Whether the page was hidden at any time during the load. */
  hiddenDuring: boolean;
  hiddenNow: boolean;
}): "show" | "retry" | "retryWhenVisible" {
  if (o.isRetry || o.outcome.cacheOnly) return "show";
  const { outcome } = o;
  const retriable = outcome.ok
    ? outcome.unloaded?.kind === "network" || (outcome.fallback === "network" && o.hiddenDuring)
    : outcome.kind === "network";
  if (!retriable) return "show";
  return o.hiddenNow ? "retryWhenVisible" : "retry";
}

/**
 * A load to run when the page is next visible: a network failure's retry (`isRetry`, so its outcome
 * is shown), or a rate limit's auto-retry that came due while hidden (not `isRetry`, so it still
 * gets the one network retry, as a visible auto-retry does).
 */
export interface RetryOnVisible {
  forceRefresh: boolean;
  isRetry: boolean;
}

/**
 * What coming back to the page loads, given the retry remembered for when it is visible, the loads
 * in flight, and whether a rate limit's auto-retry is due and not yet spent (`autoRetryDue`):
 * - the remembered retry if there is one (its load has settled, though a newer one may be in flight);
 * - else the due auto-retry, even with a load in flight: that can only be a cache-only load, since
 *   any other would have spent the hold;
 * - else a plain load if none is in flight, else nothing.
 */
export function resumeAction(
  retryOnVisible: RetryOnVisible | undefined,
  inFlight: number,
  due: boolean,
): { load: true; forceRefresh: boolean; isRetry: boolean } | { load: false } {
  if (retryOnVisible !== undefined) return { load: true, ...retryOnVisible };
  return due || inFlight === 0 ? { load: true, forceRefresh: false, isRetry: false } : { load: false };
}

/**
 * Loads the forecast for `siteIds` on `day` (undefined for the default day), with `model` as the
 * primary model, for the list's `mode` (undefined on a site page, which takes a result loaded for
 * any mode). `state` is the unfiltered result with no distances: `useTravelView` adds those from
 * the start point. Undefined `siteIds` means "not yet": nothing loads and the state stays as it is
 * (loading until something has loaded for this day, model and mode). A new set of ids reloads with
 * the previous result still shown (`refreshing`), unless that result already has every one of them
 * for this day, model and mode. Another day, model or mode shows loading until it arrives (from the
 * cache, for a model switch: both models are in every cached response).
 *
 * `mode` is the route's, never the one a site page gets from the site's kind: that one changes
 * when the catalog arrives, which would restart the page's load.
 *
 * A load fetches in batches, and each batch's sites show as it lands (`loading` lists the rest),
 * unless that would shrink the list on screen. A rate limit starts a hold (`Hold`, `nextHold`):
 * until it ends, every load asks only the cache, and a minutely limit re-runs the load by itself
 * when it ends (`autoRetry`), or once the page is visible again after that. Dropping a load aborts
 * it, so it sends no further batch.
 */
export function useRecommendations(
  debug: DebugParams,
  day: Temporal.PlainDate | undefined,
  model: ModelName,
  mode: SiteKind | undefined,
  siteIds: readonly string[] | undefined,
): ForecastLoad {
  const [base, setBase] = useState<RecommendationsState>({ status: "loading" });
  // The hold after a rate limit. The ref is what loads read, so one started in the same render as
  // a settle sees it; `setHoldBoth` sets both together, and nothing sets them during render.
  const [hold, setHold] = useState<Hold | undefined>(undefined);
  const holdRef = useRef<Hold | undefined>(undefined);
  const setHoldBoth = (updated: Hold | undefined) => {
    holdRef.current = updated;
    setHold(updated);
  };
  // Read by the reload effect to decide whether the loaded result already covers the ids.
  const current = useRef(base);
  current.current = base;

  // Keyed on the string, so a new array with the same ids (every render of `App`) changes nothing.
  // Refresh, retry and resume load these same ids.
  const key = siteIds === undefined ? undefined : weatherLoadKey(day, model, siteIds);
  const ids = useMemo(() => siteIds, [key]);
  // The latest order of the ids: the key sorts them, so a new nearest-first order of the same set
  // doesn't change `ids`, but a load fetches in this order.
  const latestIds = useRef({ key, siteIds });
  latestIds.current = { key, siteIds };

  // Keyed on the strings: a Temporal value is never a hook dependency. Two equal days are different
  // objects (each hash change parses a new one), so a dependency on `day` itself would restart the
  // load for the same day.
  const dayText = day?.toString();
  const debugNow = debug.now?.toString();
  const now = useCallback(() => debug.now ?? Temporal.Now.instant(), [debugNow]);
  // State, not a memo: the device can change zone while the app is open (see `checkZone` below).
  const [timeZone, setTimeZone] = useState(() => deviceTimeZone(debug));
  // What `checkZone` compares against, so it reads the latest zone without being re-created.
  const zoneRef = useRef(timeZone);
  zoneRef.current = timeZone;
  const debugTzRef = useRef(debug.tz);
  debugTzRef.current = debug.tz;
  // Re-reads the device's zone. Returns whether it changed. Loads read the zone from `zoneRef` when
  // they start, so a change doesn't re-create `load`; the caller loads when it should.
  const checkZone = useCallback((): boolean => {
    const next = nextZone(zoneRef.current, debugTzRef.current, Temporal.Now.timeZoneId());
    if (next === zoneRef.current) return false;
    zoneRef.current = next;
    setTimeZone(next);
    return true;
  }, []);
  const deps = useMemo(
    () => ({
      siteProvider: bundledSiteProvider(),
      transport: fetchTransport,
      baseURL: debug.baseURL,
      // Built once here: creating it also removes the old one-blob cache.
      cache: createSiteForecastCache(localStorageStore()),
      now,
    }),
    [debug.baseURL, now],
  );

  // The latest request wins; an older response that lands late is ignored.
  const requestId = useRef(0);
  const pending = useRef<PendingLoad | undefined>(undefined);
  // Loads in flight, so coming back to the page doesn't start a second one while one is running.
  const inFlight = useRef(0);
  // The retry of a load that settled while the page was hidden, run when it is next visible.
  const retryOnVisible = useRef<RetryOnVisible | undefined>(undefined);
  // The latest load's, aborted when it is replaced or dropped so it sends no further batch.
  const controller = useRef<AbortController | undefined>(undefined);
  // Created once. A page that starts hidden (opened in a background tab) has no `visibilitychange`
  // for that, so it is recorded here.
  const [tracker] = useState(() => {
    const created = createVisibilityTracker();
    if (document.visibilityState === "hidden") created.hidden(performance.now());
    return created;
  });

  const load = useCallback(
    (forceRefresh: boolean, isRetry = false) => {
      retryOnVisible.current = undefined;
      if (ids === undefined) return;
      const id = ++requestId.current;
      controller.current?.abort();
      const abort = new AbortController();
      controller.current = abort;
      // During a hold every load asks only the cache. Any other load is the hold's retry, or comes
      // after it, so the hold is spent. A cache-only load is never forced: the service would
      // refetch nothing anyway, and Refresh is held.
      const cacheOnly = isHeld(holdRef.current?.until, performance.now());
      const held = holdRef.current;
      if (!cacheOnly && held !== undefined && !held.spent) setHoldBoth({ ...held, spent: true });
      const order = latestIds.current.key === key ? (latestIds.current.siteIds ?? ids) : ids;
      pending.current = { day, model, mode, ids };
      inFlight.current++;
      setBase((prev) => pendingState(prev, day, model, mode));
      const startedAt = performance.now();
      // Called only while this load is the latest. A retry leaves `pending` and the state as they
      // are, so the failure or fallback never shows in between.
      const next = (outcome: LoadOutcome): "show" | "retry" | "retryWhenVisible" => {
        const hiddenNow = document.visibilityState === "hidden";
        // Also read now: on a thaw the rejection can land before `visibilitychange` is delivered.
        const hiddenDuring = tracker.hiddenBetween(startedAt) || hiddenNow;
        const action = afterLoad({ outcome, isRetry, hiddenDuring, hiddenNow });
        // This render's `load` on purpose: the retry repeats the same day, model, mode and ids.
        if (action === "retry") load(forceRefresh, true);
        else if (action === "retryWhenVisible") retryOnVisible.current = { forceRefresh, isRetry: true };
        if (action === "show") {
          const prev = holdRef.current;
          const updated = nextHold(outcome, performance.now(), prev);
          if (updated !== prev) setHoldBoth(updated);
        }
        return action;
      };
      // A batch landed: show what has loaded so far, unless that would shrink the list on screen.
      const onProgress = (result: RecommendationResult, loading: readonly string[]) => {
        if (id !== requestId.current) return;
        setBase((prev) =>
          progressApplies(prev, result, day, model, mode)
            ? { status: "loaded", requested: day, mode, result, refreshing: true, loading }
            : prev,
        );
      };
      getRecommendations(
        { forceRefresh: forceRefresh && !cacheOnly, day, siteIds: order, model, cacheOnly },
        { ...deps, timeZone: zoneRef.current, signal: abort.signal },
        onProgress,
      ).then(
        (result) => {
          inFlight.current--;
          if (id !== requestId.current) return;
          const { fallback, unloaded, rateLimitReason } = result;
          const outcome: LoadOutcome = {
            ok: true,
            fallback,
            unloaded: unloaded && { kind: unloaded.kind },
            scope: rateLimitReason === undefined ? undefined : reasonScope(rateLimitReason),
            reason: rateLimitReason,
            cacheOnly,
          };
          // A partial result isn't reported: the transport reported the batch's failed request.
          if (next(outcome) !== "show") return;
          pending.current = undefined;
          setBase({ status: "loaded", requested: day, mode, result, refreshing: false });
        },
        (error: unknown) => {
          inFlight.current--;
          // An aborted load was dropped or replaced, so it is never the latest; checked anyway.
          if (id !== requestId.current || error instanceof LoadAbortedError) return;
          const kind = fetchFailureKind(error);
          const reason = kind === "rateLimited" && error instanceof OpenMeteoError ? error.detail : undefined;
          const outcome: LoadOutcome = { ok: false, kind, scope: rateLimitScope(error), reason, cacheOnly };
          if (next(outcome) !== "show") {
            console.warn("Could not load recommendations, retrying", error);
            return;
          }
          pending.current = undefined;
          console.error("Could not load recommendations", error);
          // A day out of range comes from an old link, not a bug, and the page already says so. A
          // held load with nothing cached sent nothing; the rate limit behind it was reported.
          if (!(error instanceof DayOutOfRangeError) && !(error instanceof RateLimitHoldError)) {
            reportLoadFailure(error);
          }
          // A held load's message is the hold's: a daily limit's reason, not "about a minute".
          const message =
            error instanceof RateLimitHoldError
              ? unloadedMessage({ kind: "rateLimited", reason: holdRef.current?.reason })
              : loadFailureMessage(error);
          setBase((prev) => failedState(prev, message, kind));
        },
      );
    },
    // `model` is here for the switch while the ids are undefined (the list during `routing`): the
    // `ids` memo key doesn't change then, so this dep is what re-runs the effect below, which
    // drops the other model's result. With ids, the key has the model and changes `ids` too.
    // `mode` is here for the same reason, and the key has no mode, so it also covers a switch to
    // a mode that wants the same ids (none in range in either, say).
    // `key` changes only with `ids`; it's here for the latest order's check.
    [deps, dayText, model, mode, ids, key],
  );

  // `load` changes exactly when the day, the model, the mode, the ids or the deps do, so this runs
  // once per new key.
  useEffect(() => {
    const decision = loadDecision(current.current, day, model, mode, ids, pending.current);
    if (decision === "load") {
      load(false);
      return;
    }
    if (decision === "keep") return;
    ++requestId.current;
    // Its later batches would only be ignored, and would spend the rate limit.
    controller.current?.abort();
    controller.current = undefined;
    pending.current = undefined;
    // The dropped load's retry, if it was waiting for the page to be visible, goes with it.
    retryOnVisible.current = undefined;
    setBase((p) => droppedState(p, day, model, mode));
  }, [load]);

  // Coming back to the page runs the retry waiting for it, or else re-runs a non-forced load (the
  // core cache rules decide whether to fetch), and re-renders the forecast age. While visible, the
  // age also re-renders every minute. `tick` only forces a render: `now` reads the clock itself,
  // and `load` does not depend on it.
  const [, setTick] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stopTimer = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const startTimer = () => {
      stopTimer();
      timer = setInterval(() => setTick((t) => t + 1), TICK_MS);
    };
    const resume = () => {
      setTick((t) => t + 1);
      startTimer();
      // Before the load below, which reads the zone, so a zone change while away is loaded for.
      const zoneChanged = checkZone();
      // Decided before loading, since `load` clears the remembered retry. A due auto-retry runs
      // here even if the timer's retry wasn't remembered (a drop while hidden clears it); the load
      // spends the hold, so the timer's late fire does nothing.
      const due = autoRetryDue(holdRef.current, performance.now());
      const action = resumeAction(retryOnVisible.current, inFlight.current, due);
      if (action.load) load(action.forceRefresh, action.isRetry);
      // A load in flight was started in the old zone; the latest load wins.
      else if (zoneChanged) load(false);
    };
    // The tracker hears each change before `resume` runs, so a retry started here doesn't count
    // the page as hidden after its own start.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        tracker.visible(performance.now());
        resume();
      } else {
        tracker.hidden(performance.now());
        stopTimer();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      tracker.visible(performance.now());
      resume();
    };
    if (document.visibilityState === "visible") startTimer();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [load]);

  // A device in motion changes zone with the app open; most changes are seen on resume, and this
  // catches the rest (a page that stays visible). A read is trivial, so it runs hidden too, and a
  // change reloads, since today, the default day and `dayOver` are the device's.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const timer = setInterval(() => {
      if (checkZone()) loadRef.current(false);
    }, ZONE_CHECK_MS);
    return () => clearInterval(timer);
  }, [checkZone]);

  // The auto-retry: when a hold that auto-retries ends, the load re-runs, or, if the page is hidden
  // then, it runs when the page is next visible (through the resume path above, as a fresh load).
  // `load` is a dep so the retry is for the current day, model, mode and ids: a switch during the
  // hold retries the switched one. A timer that fires early (they can) reschedules, and one that
  // fires after another load spent the hold does nothing.
  useEffect(() => {
    if (hold === undefined || !autoRetries(hold)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = () => {
      const current = holdRef.current;
      if (current === undefined || !autoRetries(current)) return;
      const left = current.until - performance.now();
      if (left > 0) {
        timer = setTimeout(fire, left);
        return;
      }
      if (document.visibilityState === "hidden") retryOnVisible.current = { forceRefresh: false, isRetry: false };
      else load(false);
    };
    timer = setTimeout(fire, Math.max(0, hold.until - performance.now()));
    return () => clearTimeout(timer);
  }, [hold, load]);

  // Held after a rate limit, so a button clicked in the last render before the hold ends does nothing.
  const retryAt = hold?.until;
  const refresh = useCallback(() => {
    if (!isHeld(retryAt, performance.now())) load(true);
  }, [load, retryAt]);
  const retry = useCallback(() => {
    if (!isHeld(retryAt, performance.now())) load(false);
  }, [load, retryAt]);
  const state = useMemo(() => visibleState(base, day, model, mode), [base, dayText, model, mode]);
  return { state, now, timeZone, refresh, retry, retryAt, autoRetry: autoRetries(hold), rateLimitReason: hold?.reason };
}
