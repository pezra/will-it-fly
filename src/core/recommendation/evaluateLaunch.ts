import type { DaylightDay, LaunchForecast, ModelHour, NeighborWind, SiteRing } from "../forecast/models";
import { SCORING_DEFAULTS } from "../scoring/defaults";
import type { ScoringDefaults } from "../scoring/defaults";
import { applyStormLookahead, evaluateHour, hasCoreData } from "../scoring/hourEvaluator";
import type { HourContext, HourResult } from "../scoring/hourEvaluator";
import { MODEL_NAMES, modelOrder, presentModels } from "../forecast/forecastModels";
import type { ModelName } from "../forecast/forecastModels";
import { coversSite } from "../forecast/openMeteoClient";
import { daylightDayFor, daylightHours, findBestWindow } from "../scoring/windowFinder";
import { elevationM } from "../sites/site";
import type { Launch, Site } from "../sites/site";
import { ONE_HOUR, byTime, hourKey } from "../time";
import type { DaylightRow, Fallback, LaunchEvaluation } from "./types";

/** Evaluates the hours in time order, then runs the storm look-ahead (which matches by time). */
function evaluateSeries(
  hours: readonly ModelHour[],
  evaluate: (hour: ModelHour) => HourResult,
  defaults: ScoringDefaults,
): HourResult[] {
  const sorted = [...byTime(hours).values()].sort((a, b) => Temporal.ZonedDateTime.compare(a.time, b.time));
  return applyStormLookahead(sorted.map(evaluate), sorted, defaults);
}

/** The models that decide a launch's day: the primary model, and the check model if any. */
export interface Roles {
  primary: ModelName;
  check: ModelName | undefined;
}

/** The first model in `order`, other than `primary`, that the forecast has a series for. */
function checkFor(order: readonly ModelName[], primary: ModelName, forecast: LaunchForecast): ModelName | undefined {
  return order.find((model) => model !== primary && forecast.series[model] !== undefined);
}

/**
 * Evaluates every hour of the primary and check models for one launch (a model the forecast has no
 * series for gets no results). The check model defaults to the first other model in
 * `modelOrder(primary)` with a series. Every series is aligned by `time`, never by index, so a gap
 * in one model leaves the other's hour h paired with the hour that has the same time (or none). Only
 * the primary model sees its check model's hours. Both read the site's one ring. The storm
 * look-ahead runs per model, by time.
 */
export function evaluateForecast(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  primary: ModelName,
  check: ModelName | undefined = checkFor(modelOrder(primary), primary, forecast),
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): Partial<Record<ModelName, HourResult[]>> {
  return evaluateForecastIndexed(site, launch, forecast, { primary, check }, defaults).results;
}

interface Evaluated {
  results: Partial<Record<ModelName, HourResult[]>>;
  /** The input hours by `hourKey` of each model the forecast has, for the caller to reuse. */
  hours: Partial<Record<ModelName, Map<number, ModelHour>>>;
}

/** `evaluateForecast` plus the by-time maps of the models' input hours. */
function evaluateForecastIndexed(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  { primary, check: checkModel }: Roles,
  defaults: ScoringDefaults,
): Evaluated {
  const hours: Partial<Record<ModelName, Map<number, ModelHour>>> = {};
  for (const [model, series] of presentModels(forecast.series)) hours[model] = byTime(series);
  const ring = ringByTime(forecast.ring);
  const pointAboveLaunchM = elevationM({ elevationFt: forecast.pointElevationFt }) - elevationM(launch);
  const checkSource = checkModel === undefined ? undefined : { model: checkModel, hours: hours[checkModel] };

  // The models' hours share their times, so each next hour is stepped to once.
  const nextKeys = new Map<number, number>();
  function nextKey(time: Temporal.ZonedDateTime, key: number): number {
    let next = nextKeys.get(key);
    if (next === undefined) {
      next = hourKey(time.add(ONE_HOUR));
      nextKeys.set(key, next);
    }
    return next;
  }

  function context(model: ModelName, hour: ModelHour): HourContext {
    const t = hourKey(hour.time);
    const next = nextKey(hour.time, t);
    return {
      model,
      hour,
      next: hours[model]?.get(next),
      check:
        model === primary && checkSource?.hours !== undefined
          ? { model: checkSource.model, hour: checkSource.hours.get(t), next: checkSource.hours.get(next) }
          : undefined,
      ring:
        ring === undefined
          ? undefined
          : {
              model: ring.model,
              center: ring.center.get(t),
              neighbors: ring.neighbors.map((n) => ({ bearingDeg: n.bearingDeg, wind: n.winds.get(t) })),
            },
      launch,
      pointAboveLaunchM,
      site,
    };
  }

  function run(model: ModelName, series: readonly ModelHour[]): HourResult[] {
    return evaluateSeries(series, (h) => evaluateHour(context(model, h), defaults), defaults);
  }

  const results: Partial<Record<ModelName, HourResult[]>> = {};
  for (const model of checkModel === undefined ? [primary] : [primary, checkModel]) {
    results[model] = run(model, forecast.series[model] ?? []);
  }
  return { results, hours };
}

/** A site's ring with each point's winds by `hourKey`. */
interface RingByTime {
  model: ModelName;
  center: Map<number, NeighborWind>;
  neighbors: { bearingDeg: number; winds: Map<number, NeighborWind> }[];
}

/** The ring's winds by `hourKey`. */
function ringByTime(ring: SiteRing | undefined): RingByTime | undefined {
  if (ring === undefined) return undefined;
  return {
    model: ring.model,
    center: byTime(ring.center),
    neighbors: ring.neighbors.map((n) => ({ bearingDeg: n.bearingDeg, winds: byTime(n.winds) })),
  };
}

/**
 * True when `model` covers enough of the day's window hours to be the primary model. The window
 * hours are the times any model's series has inside `daylightHours`. The model covers one when its
 * hour there has the core fields, so it wouldn't be no data. A model with no series covers nothing;
 * with no window hours left, any model with a series covers the day.
 */
export function coversDay(
  model: ModelName,
  launch: Launch,
  forecast: LaunchForecast,
  day: DaylightDay,
  now: Temporal.Instant,
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): boolean {
  const series = forecast.series[model];
  if (series === undefined) return false;
  const times = (hours: readonly ModelHour[]) =>
    new Set(daylightHours(hours, day, now).map((h) => hourKey(h.time)));
  const windowHours = times(MODEL_NAMES.flatMap((m) => forecast.series[m] ?? []));
  if (windowHours.size === 0) return true;
  const covered = times(series.filter((h) => hasCoreData(h, launch)));
  return covered.size / windowHours.size >= defaults.primaryMinDaylightShare;
}

/**
 * The launch's roles for the day, from the priority `order`. The primary model is the first that
 * covers the day (`coversDay`), else the first with a series; with no daylight day (`day`
 * undefined), the first with a series. The check model is the first other model in the order with a
 * series, whatever its coverage: `checkMinCoverageShare` decides per window whether it counts.
 */
export function chooseRoles(
  order: readonly ModelName[],
  launch: Launch,
  forecast: LaunchForecast,
  day: DaylightDay | undefined,
  now: Temporal.Instant,
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): Roles {
  const withSeries = order.filter((model) => forecast.series[model] !== undefined);
  const covering =
    day === undefined ? undefined : withSeries.find((model) => coversDay(model, launch, forecast, day, now, defaults));
  const primary = covering ?? withSeries[0];
  // A forecast always has a daylight model's series.
  if (primary === undefined) throw new Error("a launch's forecast has no series");
  return { primary, check: checkFor(order, primary, forecast) };
}

/**
 * Why a launch asked for `chosen` uses another primary model, if it does: `"area"` when `chosen`
 * doesn't cover the site or had no data for it, else `"range"`.
 */
function fallbackFor(site: Site, forecast: LaunchForecast, chosen: ModelName, primary: ModelName): Fallback | undefined {
  if (primary === chosen) return undefined;
  return coversSite(chosen, site.launches) && !forecast.noData.includes(chosen) ? "range" : "area";
}

/** The daylight rows and best window, with `primary` deciding and `check` checking. */
function launchEvaluation(
  launch: Launch,
  { primary, check }: Roles,
  fellBack: Fallback | undefined,
  { results, hours }: Evaluated,
  day: DaylightDay,
  now: Temporal.Instant,
  defaults: ScoringDefaults,
): LaunchEvaluation {
  const checkResults = check === undefined ? [] : (results[check] ?? []);
  const primaryResults = daylightHours(results[primary] ?? [], day, now);
  const checkByTime = byTime(checkResults);
  const checkHours = check === undefined ? undefined : hours[check];
  const daylight = primaryResults.flatMap((result): DaylightRow[] => {
    const key = hourKey(result.time);
    const hour = hours[primary]?.get(key);
    if (hour === undefined) return [];
    const checkResult = checkByTime.get(key);
    const checkHour = checkHours?.get(key);
    return [
      {
        time: result.time,
        primary: { result, hour },
        check:
          checkResult === undefined || checkHour === undefined
            ? undefined
            : { result: checkResult, hour: checkHour },
      },
    ];
  });
  return {
    launch,
    model: primary,
    check,
    fellBack,
    daylight,
    window: findBestWindow(primaryResults, checkByTime, defaults),
  };
}

/**
 * Evaluates one launch for the day, with the roles `chooseRoles` picks from `modelOrder(model)`, and
 * finds its best window. When the primary model isn't `model`, `fellBack` says why: `"area"` when
 * `model` doesn't cover the site or had no data for it, else `"range"` (it covers less than
 * `primaryMinDaylightShare` of the day's window hours).
 */
export function evaluateLaunch(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  day: Temporal.PlainDate,
  now: Temporal.Instant,
  model: ModelName,
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): LaunchEvaluation {
  const daylightDay = daylightDayFor(forecast.days, day);
  const roles = chooseRoles(modelOrder(model), launch, forecast, daylightDay, now, defaults);
  const fellBack = fallbackFor(site, forecast, model, roles.primary);
  if (daylightDay === undefined) {
    return { launch, model: roles.primary, check: roles.check, fellBack, daylight: [], window: undefined };
  }
  const evaluated = evaluateForecastIndexed(site, launch, forecast, roles, defaults);
  return launchEvaluation(launch, roles, fellBack, evaluated, daylightDay, now, defaults);
}
