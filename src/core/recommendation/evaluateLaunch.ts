import type { DaylightDay, LaunchForecast, ModelHour, NeighborWind } from "../forecast/models";
import { SCORING_DEFAULTS } from "../scoring/defaults";
import type { ScoringDefaults } from "../scoring/defaults";
import { CHECK_MODEL, applyStormLookahead, evaluateHour, hasCoreData } from "../scoring/hourEvaluator";
import type { HourContext, HourResult, ModelName } from "../scoring/hourEvaluator";
import { daylightDayFor, daylightHours, findBestWindow } from "../scoring/windowFinder";
import { elevationM } from "../sites/site";
import type { Launch, Site } from "../sites/site";
import { ONE_HOUR, byTime, hourKey } from "../time";
import type { DayKey } from "../time";
import type { DaylightRow, LaunchEvaluation } from "./types";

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
 * Evaluates every hour of both models for one launch. Every series is aligned by `time`, never by
 * index, so a gap in one model leaves the other's hour h paired with the hour that has the same
 * time (or none). Only the primary model sees the other model's hours. The storm look-ahead runs
 * per model, by time.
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
  /** Both models' input hours by `hourKey`, for the caller to reuse. */
  hours: Record<ModelName, Map<number, ModelHour>>;
}

/** `evaluateForecast` plus the by-time maps of both models' input hours. */
function evaluateForecastIndexed(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  primary: ModelName,
  defaults: ScoringDefaults,
): Evaluated {
  const hours: Record<ModelName, Map<number, ModelHour>> = {
    ecmwf: byTime(forecast.ecmwf),
    rrfs: byTime(forecast.rrfs),
  };
  const centers: Record<ModelName, Map<number, NeighborWind>> = {
    ecmwf: byTime(forecast.neighborCenter.ecmwf),
    rrfs: byTime(forecast.neighborCenter.rrfs),
  };
  const pointAboveLaunchM = elevationM({ elevationFt: forecast.pointElevationFt }) - elevationM(launch);
  const neighbors = forecast.neighbors.map((n) => ({
    bearingDeg: n.bearingDeg,
    ecmwf: byTime(n.ecmwf),
    rrfs: byTime(n.rrfs),
  }));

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
    const other = hours[CHECK_MODEL[model]];
    return {
      model,
      hour,
      next: hours[model].get(next),
      other: model === primary ? { hour: other.get(t), next: other.get(next) } : undefined,
      neighborCenter: { ecmwf: centers.ecmwf.get(t), rrfs: centers.rrfs.get(t) },
      neighbors: neighbors.map((n) => ({
        bearingDeg: n.bearingDeg,
        ecmwf: n.ecmwf.get(t),
        rrfs: n.rrfs.get(t),
      })),
      launch,
      pointAboveLaunchM,
      site,
    };
  }

  function run(model: ModelName, series: readonly ModelHour[]): HourResult[] {
    return evaluateSeries(series, (h) => evaluateHour(context(model, h), defaults), defaults);
  }

  return { results: { ecmwf: run("ecmwf", forecast.ecmwf), rrfs: run("rrfs", forecast.rrfs) }, hours };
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
  const windowHours = times([...forecast.ecmwf, ...forecast.rrfs]);
  if (windowHours.size === 0) return true;
  const covered = times(forecast.rrfs.filter((h) => hasCoreData(h, launch)));
  return covered.size / windowHours.size >= defaults.rrfsPrimaryMinDaylightShare;
}

/** The daylight rows and best window, with `primary` deciding and the other model as the check. */
function launchEvaluation(
  launch: Launch,
  primary: ModelName,
  fellBack: boolean,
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
    const hour = hours[primary].get(key);
    if (hour === undefined) return [];
    const checkResult = checkByTime.get(key);
    const checkHour = hours[check].get(key);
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
 * day's window hours uses ECMWF instead, and is marked `fellBack`.
 */
export function evaluateLaunch(
  site: Site,
  launch: Launch,
  forecast: LaunchForecast,
  day: DayKey,
  now: Temporal.Instant,
  model: ModelName,
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): LaunchEvaluation {
  const daylightDay = daylightDayFor(forecast.days, day);
  if (daylightDay === undefined) return { launch, model, fellBack: false, daylight: [], window: undefined };
  const fellBack = model === "rrfs" && !rrfsCoversDay(launch, forecast, daylightDay, now, defaults);
  const primary = fellBack ? "ecmwf" : model;
  const evaluated = evaluateForecastIndexed(site, launch, forecast, primary, defaults);
  return launchEvaluation(launch, primary, fellBack, evaluated, daylightDay, now, defaults);
}
