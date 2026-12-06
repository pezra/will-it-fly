import type { DaylightDay, LaunchForecast, ModelHour, NeighborWind, SiteRing } from "../forecast/models";
import { SCORING_DEFAULTS } from "../scoring/defaults";
import type { ScoringDefaults } from "../scoring/defaults";
import { CHECK_MODEL, applyStormLookahead, evaluateHour, hasCoreData } from "../scoring/hourEvaluator";
import type { HourContext, HourResult } from "../scoring/hourEvaluator";
import { MODEL_NAMES } from "../forecast/forecastModels";
import type { ModelName } from "../forecast/forecastModels";
import { daylightDayFor, daylightHours, findBestWindow } from "../scoring/windowFinder";
import { elevationM } from "../sites/site";
import type { Launch, Site } from "../sites/site";
import { ONE_HOUR, byTime, hourKey } from "../time";
import type { DaylightRow, LaunchEvaluation, RrfsFallback } from "./types";

/** Evaluates the hours in time order, then runs the storm look-ahead (which matches by time). */
function evaluateSeries(
  hours: readonly ModelHour[],
  evaluate: (hour: ModelHour) => HourResult,
  defaults: ScoringDefaults,
): HourResult[] {
  const sorted = [...byTime(hours).values()].sort((a, b) => Temporal.ZonedDateTime.compare(a.time, b.time));
  return applyStormLookahead(sorted.map(evaluate), sorted, defaults);
}

/**
 * Evaluates every hour of both models for one launch (a model the forecast has no series for gets no
 * results). Every series is aligned by `time`, never by index, so a gap in one model leaves the
 * other's hour h paired with the hour that has the same time (or none). Only the primary model sees
 * its check model's hours. Both read the site's one ring. The storm look-ahead runs per model, by time.
 */
export function evaluateForecast(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  primary: ModelName,
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): Record<ModelName, HourResult[]> {
  return evaluateForecastIndexed(site, launch, forecast, primary, defaults).results;
}

interface Evaluated {
  results: Record<ModelName, HourResult[]>;
  /** The input hours by `hourKey` of each model the forecast has, for the caller to reuse. */
  hours: Partial<Record<ModelName, Map<number, ModelHour>>>;
}

/** `evaluateForecast` plus the by-time maps of both models' input hours. */
function evaluateForecastIndexed(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  primary: ModelName,
  defaults: ScoringDefaults,
): Evaluated {
  const hours: Partial<Record<ModelName, Map<number, ModelHour>>> = {};
  for (const model of MODEL_NAMES) {
    const series = forecast.series[model];
    if (series !== undefined) hours[model] = byTime(series);
  }
  const ring = ringByTime(forecast.ring);
  const pointAboveLaunchM = elevationM({ elevationFt: forecast.pointElevationFt }) - elevationM(launch);
  const checkModel = CHECK_MODEL[primary];
  const checkHours = hours[checkModel];

  // Both models' hours share their times, so each next hour is stepped to once.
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
        model === primary && checkHours !== undefined
          ? { model: checkModel, hour: checkHours.get(t), next: checkHours.get(next) }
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

  return {
    results: { ecmwf: run("ecmwf", forecast.series.ecmwf ?? []), rrfs: run("rrfs", forecast.series.rrfs ?? []) },
    hours,
  };
}

/** The ring's winds by `hourKey`. */
function ringByTime(ring: SiteRing | undefined):
  | {
      model: ModelName;
      center: Map<number, NeighborWind>;
      neighbors: { bearingDeg: number; winds: Map<number, NeighborWind> }[];
    }
  | undefined {
  if (ring === undefined) return undefined;
  return {
    model: ring.model,
    center: byTime(ring.center),
    neighbors: ring.neighbors.map((n) => ({ bearingDeg: n.bearingDeg, winds: byTime(n.winds) })),
  };
}

/**
 * True when RRFS covers enough of the day's window hours to be the primary model. The window hours
 * are the times either model has inside `daylightHours`. RRFS covers one when its hour there has the
 * core fields, so it wouldn't be no data. With no window hours left, RRFS stands.
 */
function rrfsCoversDay(
  launch: Launch,
  forecast: LaunchForecast,
  day: DaylightDay,
  now: Temporal.Instant,
  defaults: ScoringDefaults,
): boolean {
  const times = (hours: readonly ModelHour[]) =>
    new Set(daylightHours(hours, day, now).map((h) => hourKey(h.time)));
  const rrfs = forecast.series.rrfs ?? [];
  const windowHours = times([...(forecast.series.ecmwf ?? []), ...rrfs]);
  if (windowHours.size === 0) return true;
  const covered = times(rrfs.filter((h) => hasCoreData(h, launch)));
  return covered.size / windowHours.size >= defaults.rrfsPrimaryMinDaylightShare;
}

/** Why a launch asked for `model` uses ECMWF instead, if it does. */
function rrfsFallback(
  launch: Launch,
  forecast: LaunchForecast,
  day: DaylightDay,
  now: Temporal.Instant,
  model: ModelName,
  defaults: ScoringDefaults,
): RrfsFallback | undefined {
  if (model !== "rrfs") return undefined;
  if (forecast.series.rrfs === undefined) return "area";
  return rrfsCoversDay(launch, forecast, day, now, defaults) ? undefined : "range";
}

/** The daylight rows and best window, with `primary` deciding and the other model as the check. */
function launchEvaluation(
  launch: Launch,
  primary: ModelName,
  fellBack: RrfsFallback | undefined,
  { results, hours }: Evaluated,
  day: DaylightDay,
  now: Temporal.Instant,
  defaults: ScoringDefaults,
): LaunchEvaluation {
  const check = CHECK_MODEL[primary];
  const primaryResults = daylightHours(results[primary], day, now);
  const checkByTime = byTime(results[check]);
  const daylight = primaryResults.flatMap((result): DaylightRow[] => {
    const key = hourKey(result.time);
    const hour = hours[primary]?.get(key);
    if (hour === undefined) return [];
    const checkResult = checkByTime.get(key);
    const checkHour = hours[check]?.get(key);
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
    fellBack,
    daylight,
    window: findBestWindow(primaryResults, checkByTime, defaults),
  };
}

/**
 * Evaluates one launch with `model` as the primary model and finds its best window for the day.
 * With RRFS asked for, a launch whose RRFS covers less than `rrfsPrimaryMinDaylightShare` of the
 * day's window hours, or whose site is outside RRFS's area, uses ECMWF instead, and `fellBack` says
 * why.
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
  if (daylightDay === undefined) {
    const outOfArea = model === "rrfs" && forecast.series.rrfs === undefined;
    return {
      launch,
      model: outOfArea ? "ecmwf" : model,
      fellBack: outOfArea ? "area" : undefined,
      daylight: [],
      window: undefined,
    };
  }
  const fellBack = rrfsFallback(launch, forecast, daylightDay, now, model, defaults);
  const primary = fellBack === undefined ? model : "ecmwf";
  const evaluated = evaluateForecastIndexed(site, launch, forecast, primary, defaults);
  return launchEvaluation(launch, primary, fellBack, evaluated, daylightDay, now, defaults);
}
