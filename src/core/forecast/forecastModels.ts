import type { Coordinate } from "../sites/site";
import { inRrfsArea } from "./rrfsArea";

/**
 * The forecast models, the single definition: the route, the saved default and the UI read it. In
 * the order a load sends their requests and their failures rank, which is also the default priority
 * order (see `modelOrder`).
 */
export const MODEL_NAMES = ["rrfs", "ecmwf", "gfs"] as const;
export type ModelName = (typeof MODEL_NAMES)[number];

export function isModelName(value: unknown): value is ModelName {
  return (MODEL_NAMES as readonly unknown[]).includes(value);
}

/** The three requests a model is asked for. */
export type RequestKind = "surface" | "levels" | "neighbors";

/** Everything the app knows about one forecast model. */
export interface ForecastModel {
  /** The model's name as shown to the pilot. */
  label: string;
  /** The Open-Meteo model id each request asks for. */
  ids: Readonly<Record<RequestKind, string>>;
  /** Grid spacing in kilometers: the finest grid gets the neighbor ring. */
  gridKm: number;
  /** Nominal forecast length. */
  range: Temporal.Duration;
  /** Whether the model has data at the coordinate. */
  covers(coordinate: Coordinate): boolean;
  /** Whether its surface request also asks for sunrise and sunset, so it can supply a site's daylight and zone. */
  daylight: boolean;
  /** Whether Open-Meteo may answer "No data is available" for a location outside its grid. */
  mayLackData: boolean;
}

/**
 * Per-model facts. ECMWF's surface values come from `ecmwf_ifs` and its pressure levels from
 * `ecmwf_ifs025`.
 */
export const FORECAST_MODELS: Readonly<Record<ModelName, ForecastModel>> = {
  ecmwf: {
    label: "ECMWF",
    ids: { surface: "ecmwf_ifs", levels: "ecmwf_ifs025", neighbors: "ecmwf_ifs" },
    gridKm: 9,
    range: Temporal.Duration.from({ hours: 360 }),
    covers: () => true,
    daylight: true,
    mayLackData: false,
  },
  rrfs: {
    label: "RRFS",
    ids: { surface: "ncep_rrfs_conus", levels: "ncep_rrfs_conus", neighbors: "ncep_rrfs_conus" },
    gridKm: 3,
    range: Temporal.Duration.from({ hours: 84 }),
    covers: inRrfsArea,
    daylight: false,
    mayLackData: true,
  },
  gfs: {
    label: "GFS",
    ids: { surface: "gfs_global", levels: "gfs_global", neighbors: "gfs_global" },
    gridKm: 13,
    range: Temporal.Duration.from({ hours: 384 }),
    covers: () => true,
    daylight: true,
    mayLackData: false,
  },
};

/**
 * The last day after today `model` is predicted to cover: its range in whole days, less a day of
 * slack for the run delay and a site's zone being behind the device's.
 */
export function lastDayAhead(model: ForecastModel): number {
  return Math.floor(model.range.total({ unit: "days" })) - 1;
}

/** How many days after today can be asked for: the farthest any model reaches (`lastDayAhead`). */
export const MAX_DAYS_AHEAD = Math.max(...MODEL_NAMES.map((name) => lastDayAhead(FORECAST_MODELS[name])));

/** The entries `map` has, as `[model, value]` pairs in `MODEL_NAMES` order. */
export function presentModels<T>(map: Partial<Record<ModelName, T>>): [ModelName, T][] {
  return MODEL_NAMES.flatMap((model): [ModelName, T][] => {
    const value = map[model];
    return value === undefined ? [] : [[model, value]];
  });
}

/** The models in priority order when `chosen` is the pilot's choice: it first, the rest in `MODEL_NAMES` order. */
export function modelOrder(chosen: ModelName): ModelName[] {
  return [chosen, ...MODEL_NAMES.filter((name) => name !== chosen)];
}

/**
 * The model whose neighbor ring a site with `models` uses: the one with the finest grid, since the
 * ring resolves winds 5 miles out. The first of equals wins. Undefined for no models.
 */
export function ringModel(models: readonly ModelName[]): ModelName | undefined {
  let finest: ModelName | undefined;
  for (const model of models) {
    if (finest === undefined || FORECAST_MODELS[model].gridKm < FORECAST_MODELS[finest].gridKm) finest = model;
  }
  return finest;
}
