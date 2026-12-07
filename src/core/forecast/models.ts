import type { ModelName } from "./forecastModels";

export type PressureLevel = 700 | 600 | 500;

export const PRESSURE_LEVELS: readonly PressureLevel[] = [700, 600, 500];

export interface LevelData {
  windMph?: number | undefined;
  windDir?: number | undefined;
  tempC?: number | undefined;
  heightM?: number | undefined;
}

/**
 * One model's forecast for one launch for the hour starting at `time`, in the forecast point's zone.
 * Every series of a site shares its `ZonedDateTime` instances (see `parseSiteForecasts`).
 */
export interface ModelHour {
  time: Temporal.ZonedDateTime;
  tempC?: number | undefined;
  dewpointC?: number | undefined;
  precipMm?: number | undefined;
  windMph?: number | undefined;
  windDir?: number | undefined;
  gustMph?: number | undefined;
  capeJkg?: number | undefined;
  blhM?: number | undefined;
  lowCloudPct?: number | undefined;
  levels: Partial<Record<PressureLevel, LevelData>>;
}

export interface NeighborWind {
  time: Temporal.ZonedDateTime;
  windMph?: number | undefined;
  windDir?: number | undefined;
}

/**
 * A site's neighbor ring from one model: the 10 m winds at the neighbor request's center point (the
 * site's highest launch, snapped to the nearest grid cell) and at each neighbor. Compare neighbors
 * against `center`, not against the surface request's wind.
 */
export interface SiteRing {
  /** The model the ring is from: the finest-grid model fetched for the site (see `ringModel`). */
  model: ModelName;
  center: NeighborWind[];
  neighbors: { bearingDeg: number; winds: NeighborWind[] }[];
}

/** One day's sunrise and sunset, in the forecast point's zone. */
export interface DaylightDay {
  sunrise: Temporal.ZonedDateTime;
  sunset: Temporal.ZonedDateTime;
}

export interface LaunchForecast {
  launchID: string;
  /** The elevation of the point these series are for: the launch's, or the higher launch's it shares. */
  pointElevationFt: number;
  /** Each fetched model's series. A model not fetched for the site, or that had no data, is absent. */
  series: Partial<Record<ModelName, ModelHour[]>>;
  /** The site's ring, shared by its launches. Undefined when its ring model wasn't fetched with a ring. */
  ring: SiteRing | undefined;
  /** The models fetched for the site that Open-Meteo had no data for, so they have no series. */
  noData: readonly ModelName[];
  days: DaylightDay[];
}
