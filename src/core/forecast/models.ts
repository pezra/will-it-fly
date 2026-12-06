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
 * 10 m wind series for the neighbor request's center point (the site's highest launch, snapped to
 * the nearest grid cell). Compare neighbors against this, not against the surface request's wind.
 */
export interface NeighborCenter {
  ecmwf: NeighborWind[];
  rrfs: NeighborWind[];
}

export interface NeighborForecast extends NeighborCenter {
  bearingDeg: number;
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
  ecmwf: ModelHour[];
  /** Empty when `inRrfsArea` is false. */
  rrfs: ModelHour[];
  neighborCenter: NeighborCenter;
  neighbors: NeighborForecast[];
  days: DaylightDay[];
  /**
   * Whether Open-Meteo's RRFS covers the site: the area check put it in (see `siteModels`), so RRFS
   * was fetched for it. When false, every RRFS series is empty.
   */
  inRrfsArea: boolean;
}
