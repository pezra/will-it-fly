import type { ModelHour, NeighborWind } from "../forecast/models";
import { NEIGHBOR_DISTANCE_M } from "../forecast/openMeteoClient";
import { angularDifference, arcsContain, degreesOutsideArcs } from "../sites/degreeArc";
import type { DegreeArc, Launch, Site, WindLimits } from "../sites/site";
import { effectiveLimits, elevationM } from "../sites/site";
import { ONE_HOUR, byTime, hourKey } from "../time";
import { definedMax } from "../units";
import { SCORING_DEFAULTS, cloudBaseBonusM, lowCloudBaseCautionM } from "./defaults";
import type { ScoringDefaults } from "./defaults";
import {
  aloftWind,
  cloudBaseAboveLaunchM,
  hasDirection,
  launchWind,
  thermalIndex,
  topOfLiftM,
} from "./derived";
import type { Wind } from "./derived";

/** The forecast models, the single definition: the route, the saved default and the UI read it. */
export const MODEL_NAMES = ["ecmwf", "rrfs"] as const;
export type ModelName = (typeof MODEL_NAMES)[number];

export function isModelName(value: unknown): value is ModelName {
  return (MODEL_NAMES as readonly unknown[]).includes(value);
}

export type HourCall = "good" | "flyable" | "noGo" | "noData";

/**
 * A `"bonus"` is a favorable condition that adds points but never changes an hour's call.
 * A `"penalty"` costs points but never changes an hour's call. A `"warning"` is shown to the pilot
 * but never changes an hour's call or score.
 */
export type Severity = "info" | "bonus" | "warning" | "penalty" | "caution" | "noGo";

/**
 * Every reason kind, declared roughly most-severe first: no-go kinds, then caution, then penalty,
 * then bonus, then warning, then info ("n/a"). Ties in reason counts are broken by this order.
 */
export const REASON_KIND_ORDER = [
  // No-go
  "noData",
  "precipitation",
  "windTooStrong",
  "gustTooStrong",
  "windTooWeak",
  "wrongDirection",
  "overTheBack",
  "strongAloft",
  "neighborWindStrong",
  "neighborOffDirectionStrong",
  // Caution
  "stormsComing",
  "rrfsSeesStorms",
  "ecmwfSeesStorms",
  "overdevelopment",
  "aloftWind",
  "nearMaxWind",
  "kitingGusts",
  "lowCloud",
  "neighborWind",
  "neighborOffDirection",
  "directionNotIdeal",
  "notCurated",
  // Penalty: scored, never changes the call
  "sledder",
  // Bonus: scored, never changes the call
  "ridgeLift",
  "xcPotential",
  // Warning: shown, never scored
  "highGusts",
  // Info: a rule or score factor skipped for missing data
  "capeUnavailable",
  "gustUnavailable",
  "aloftWindUnavailable",
  "cloudBaseUnavailable",
  "lowCloudCoverUnavailable",
  "blhUnavailable",
  "thermalIndexUnavailable",
  "neighborUnavailable",
] as const;

export type ReasonKind = (typeof REASON_KIND_ORDER)[number];

const REASON_RANK: ReadonlyMap<ReasonKind, number> = new Map(
  REASON_KIND_ORDER.map((kind, i) => [kind, i] as const),
);

/** A kind's position in `REASON_KIND_ORDER` (lower is more severe). */
export function reasonRank(kind: ReasonKind): number {
  return REASON_RANK.get(kind) ?? REASON_KIND_ORDER.length;
}

/** Each kind has exactly one severity. */
export const REASON_SEVERITY: Readonly<Record<ReasonKind, Severity>> = Object.freeze({
  noData: "noGo",
  precipitation: "noGo",
  windTooStrong: "noGo",
  gustTooStrong: "noGo",
  windTooWeak: "noGo",
  wrongDirection: "noGo",
  overTheBack: "noGo",
  strongAloft: "noGo",
  neighborWindStrong: "noGo",
  neighborOffDirectionStrong: "noGo",
  stormsComing: "caution",
  rrfsSeesStorms: "caution",
  ecmwfSeesStorms: "caution",
  overdevelopment: "caution",
  aloftWind: "caution",
  nearMaxWind: "caution",
  kitingGusts: "caution",
  lowCloud: "caution",
  neighborWind: "caution",
  neighborOffDirection: "caution",
  directionNotIdeal: "caution",
  notCurated: "caution",
  sledder: "penalty",
  ridgeLift: "bonus",
  xcPotential: "bonus",
  highGusts: "warning",
  capeUnavailable: "info",
  gustUnavailable: "info",
  aloftWindUnavailable: "info",
  cloudBaseUnavailable: "info",
  lowCloudCoverUnavailable: "info",
  blhUnavailable: "info",
  thermalIndexUnavailable: "info",
  neighborUnavailable: "info",
});

/**
 * What each reason kind carries: the values its text is written from, in the units the scorer
 * works in (mph, m, mm, °C, J/kg). The scorer writes no text; the UI words a reason in the
 * pilot's units. A kind with nothing to show has no fields.
 */
export interface ReasonData {
  noData: { missing: readonly ("wind" | "precipitation")[] };
  precipitation: { precipMm: number };
  windTooStrong: { windMph: number; maxMph: number };
  gustTooStrong: { gustMph: number; maxGustMph: number };
  windTooWeak: { windMph: number; minMph: number };
  wrongDirection: { dirDeg: number };
  overTheBack: { aloft: Wind };
  strongAloft: { aloft: Wind };
  neighborWindStrong: NeighborReasonData & { model: ModelName };
  neighborOffDirectionStrong: NeighborReasonData;
  stormsComing: { by: Temporal.ZonedDateTime };
  rrfsSeesStorms: NoData;
  ecmwfSeesStorms: NoData;
  overdevelopment: { capeJkg: number };
  aloftWind: { aloft: Wind };
  nearMaxWind: { windMph: number; maxMph: number };
  kitingGusts: { gustFactorMph: number };
  /** Either or both: a cloud base under the caution height, low cloud cover over the caution share. */
  lowCloud: { cloudBaseM?: number | undefined; lowCloudPct?: number | undefined };
  neighborWind: NeighborReasonData & { model: ModelName };
  neighborOffDirection: NeighborReasonData;
  directionNotIdeal: NoData;
  notCurated: NoData;
  sledder: NoData;
  ridgeLift: { wind: Wind };
  xcPotential: { thermalIndexC: number; blhM: number };
  highGusts: { gustFactorMph: number };
  capeUnavailable: NoData;
  gustUnavailable: NoData;
  aloftWindUnavailable: NoData;
  cloudBaseUnavailable: NoData;
  lowCloudCoverUnavailable: NoData;
  blhUnavailable: NoData;
  thermalIndexUnavailable: NoData;
  neighborUnavailable: NoData;
}

/** The values of a kind that shows none. */
type NoData = Record<never, never>;

/** The neighbor point a nearby-wind reason names: how far and which way from the launch, and its wind. */
export interface NeighborReasonData {
  distanceM: number;
  bearingDeg: number;
  wind: Wind;
}

/** One reason for an hour's call or score: its kind, the kind's severity and the kind's values. */
export type Reason = {
  [K in ReasonKind]: { kind: K; severity: Severity } & ReasonData[K];
}[ReasonKind];

/** The reason of kind `K`. */
export type ReasonOf<K extends ReasonKind> = Extract<Reason, { kind: K }>;

/** What kind of flying an hour offers, or kiting at a kiting site. */
export type HourCondition = "soar" | "xc" | "sledder" | "kite";

export interface HourResult {
  /** Start of the flying hour, the evaluated `ModelHour`'s own `time`. */
  time: Temporal.ZonedDateTime;
  call: HourCall;
  /** 0 to 100. No-go and no-data hours score `minScore`. */
  score: number;
  /** At most one reason per kind, in `REASON_KIND_ORDER`. */
  reasons: Reason[];
  /** The launch wind used for the speed and direction checks. Undefined when it's missing. */
  launchWind?: Wind | undefined;
  /**
   * Base score plus bonuses, before caution penalties and clamping. Kept so the storm look-ahead
   * can add a reason and recompute the score exactly.
   */
  unpenalizedScore: number;
  /** Cloud base above launch (m), as evaluated. Undefined when it can't be computed. */
  cloudBaseM?: number | undefined;
  /** Thermal index (°C), as evaluated. Undefined when it can't be computed. */
  thermalIndexC?: number | undefined;
  /**
   * Soar and/or XC, in that order, or just sledder when neither applies; just kite at a kiting site.
   * Empty for no-go and no-data hours.
   */
  conditions: HourCondition[];
}

/** The fields of a result that don't depend on its reasons. */
type HourFields = Pick<
  HourResult,
  "time" | "launchWind" | "unpenalizedScore" | "cloudBaseM" | "thermalIndexC" | "conditions"
>;

/** One point's 10 m wind at the evaluated hour, for each model. */
export interface NeighborSample {
  ecmwf?: NeighborWind | undefined;
  rrfs?: NeighborWind | undefined;
}

export interface NeighborPointSample extends NeighborSample {
  bearingDeg: number;
}

/**
 * Everything needed to evaluate one launch for one hour with one model. The caller aligns every
 * series to the evaluated hour.
 */
export interface HourContext {
  model: ModelName;
  hour: ModelHour;
  /** The following hour of the same model. Undefined at the last hour: hour h is used alone. */
  next?: ModelHour | undefined;
  /** The other model's hour and its next hour, for the primary model's evaluation only. */
  other?: { hour: ModelHour | undefined; next: ModelHour | undefined } | undefined;
  /** The neighbor request's center 10 m wind at h, per model (not the surface request's wind). */
  neighborCenter: NeighborSample;
  /** Each neighbor's 10 m wind at h, per model. */
  neighbors: readonly NeighborPointSample[];
  launch: Launch;
  /**
   * How far the forecast point is above the launch, in m: 0 for a launch at its own point. Cloud
   * base and the thermal parcel are measured from the point, whose 2 m values the hour holds.
   */
  pointAboveLaunchM: number;
  site: Site;
}

/** The model's name as shown to the pilot. */
export const MODEL_LABEL: Readonly<Record<ModelName, string>> = { ecmwf: "ECMWF", rrfs: "RRFS" };
/** The model that cross-checks each primary model. */
export const CHECK_MODEL: Readonly<Record<ModelName, ModelName>> = { ecmwf: "rrfs", rrfs: "ecmwf" };
/** The reason a primary model's hour gets when its check model has a precipitation no-go. */
const SEES_STORMS: Readonly<Record<ModelName, "rrfsSeesStorms" | "ecmwfSeesStorms">> = {
  ecmwf: "rrfsSeesStorms",
  rrfs: "ecmwfSeesStorms",
};

/** The reason of `kind`, with `data` as its values. */
function reason<K extends ReasonKind>(kind: K, ...[data]: ReasonArgs<K>): ReasonOf<K> {
  return { kind, severity: REASON_SEVERITY[kind], ...data } as ReasonOf<K>;
}

/** A kind with no fields takes no data; any other takes its `ReasonData`. */
type ReasonArgs<K extends ReasonKind> = keyof ReasonData[K] extends never ? [] : [data: ReasonData[K]];

export function sortedReasons(reasons: Reason[]): Reason[] {
  return [...reasons].sort((a, b) => reasonRank(a.kind) - reasonRank(b.kind));
}

/** The call and score from a reason list and the unpenalized score. */
function finish(fields: HourFields, reasons: Reason[], defaults: ScoringDefaults): HourResult {
  const { unpenalizedScore } = fields;
  const sorted = sortedReasons(reasons);
  const has = (s: Severity) => sorted.some((r) => r.severity === s);
  let call: HourCall;
  if (sorted.some((r) => r.kind === "noData")) call = "noData";
  else if (has("noGo")) call = "noGo";
  else if (has("caution")) call = "flyable";
  else call = "good";

  let score = defaults.minScore;
  if (call === "good" || call === "flyable") {
    // Warnings and info reasons cost nothing.
    const penalized = sorted.filter((r) => r.severity === "caution" || r.severity === "penalty");
    let count = penalized.length;
    // The two nearby-wind cautions cost one penalty together.
    if (penalized.some((r) => r.kind === "neighborWind") && penalized.some((r) => r.kind === "neighborOffDirection")) {
      count -= 1;
    }
    const penalties = count * defaults.cautionReasonPenalty;
    score = Math.min(defaults.maxScore, Math.max(defaults.minScore, unpenalizedScore - penalties));
  }
  return {
    time: fields.time,
    call,
    score,
    reasons: sorted,
    launchWind: fields.launchWind,
    unpenalizedScore,
    cloudBaseM: fields.cloudBaseM,
    thermalIndexC: fields.thermalIndexC,
    conditions: call === "noGo" || call === "noData" ? [] : fields.conditions,
  };
}

/**
 * The ideal arcs with the fallback applied: an empty list means anywhere in `ok`, and a
 * zero-width arc (from === to) means that heading plus or minus the half-width.
 */
export function effectiveIdealArcs(launch: Launch, defaults: ScoringDefaults): DegreeArc[] {
  const { ok, ideal } = launch.directions;
  if (ideal.length === 0) return ok;
  const half = defaults.zeroWidthIdealHalfWidthDeg;
  return ideal.map((arc) => (arc.from === arc.to ? { from: arc.from - half, to: arc.from + half } : arc));
}

/**
 * +max bonus at the ideal speed, falling linearly to 0 at min and max. With `idealMaxMph`, the ideal
 * is the range from `idealMph` to `idealMaxMph`, and the whole range earns the full bonus.
 */
function windBonus(speed: number, limits: WindLimits, defaults: ScoringDefaults): number {
  const { minMph: min, maxMph: max } = limits;
  const clamped = (mph: number): number => Math.min(max, Math.max(min, mph));
  const low = clamped(limits.idealMph ?? (min + max) / 2);
  const high = limits.idealMaxMph === undefined ? low : Math.max(low, clamped(limits.idealMaxMph));
  let fraction: number;
  if (speed <= low) fraction = low > min ? (speed - min) / (low - min) : 1;
  else if (speed <= high) fraction = 1;
  else fraction = max > high ? (max - speed) / (max - high) : 0;
  return defaults.windSpeedMaxBonus * Math.min(1, Math.max(0, fraction));
}

function toWind(w: NeighborWind | undefined): Wind | undefined {
  if (w?.windMph === undefined || w.windDir === undefined) return undefined;
  return { speedMph: w.windMph, dirDeg: w.windDir };
}

/** The model both neighbor checks read, with its center wind and the neighbors that have wind. */
interface NeighborModelWinds {
  model: ModelName;
  center: Wind;
  points: { bearingDeg: number; wind: Wind }[];
}

/**
 * The model both neighbor checks read: RRFS when its center and at least one neighbor have wind,
 * else ECMWF on the same test, else undefined. Its center and the neighbors that have wind.
 */
function neighborModelWinds(ctx: HourContext): NeighborModelWinds | undefined {
  for (const model of ["rrfs", "ecmwf"] as const) {
    const center = toWind(ctx.neighborCenter[model]);
    if (center === undefined) continue;
    const points = ctx.neighbors.flatMap((p) => {
      const wind = toWind(p[model]);
      return wind === undefined ? [] : [{ bearingDeg: p.bearingDeg, wind }];
    });
    if (points.length > 0) return { model, center, points };
  }
  return undefined;
}

/**
 * The neighbor check: one model on both sides (center 10 m vs neighbor 10 m), from
 * `neighborModelWinds`, else "n/a". Returns at most one reason, naming the worst neighbor.
 */
function neighborReason(winds: NeighborModelWinds | undefined, defaults: ScoringDefaults): Reason | undefined {
  if (winds === undefined) return reason("neighborUnavailable");
  const { model, center, points } = winds;

  let worst: { kind: "neighborWind" | "neighborWindStrong"; diff: number; bearingDeg: number; wind: Wind } | undefined;
  for (const { bearingDeg, wind } of points) {
    if (center.speedMph < defaults.neighborMinWindMph || wind.speedMph < defaults.neighborMinWindMph) {
      continue;
    }
    const diff = angularDifference(center.dirDeg, wind.dirDeg);
    if (diff <= defaults.neighborCautionDiffDeg) continue;
    const noGo =
      diff > defaults.neighborNoGoDiffDeg || wind.speedMph >= defaults.neighborNoGoMinNeighborMph;
    const kind = noGo ? "neighborWindStrong" : "neighborWind";
    const better =
      worst === undefined ||
      (noGo && worst.kind !== "neighborWindStrong") ||
      (noGo === (worst.kind === "neighborWindStrong") && diff > worst.diff);
    if (better) worst = { kind, diff, bearingDeg, wind };
  }
  if (worst === undefined) return undefined;
  const data = { distanceM: NEIGHBOR_DISTANCE_M, bearingDeg: worst.bearingDeg, wind: worst.wind, model };
  return worst.kind === "neighborWindStrong" ? reason("neighborWindStrong", data) : reason("neighborWind", data);
}

/**
 * The off-direction check: a neighbor 10 m wind from outside every `ok` arc, from the same model
 * as the neighbor check (`winds`). Only the neighbor's own wind counts, not the center's or the
 * launch's. `ok` must be non-empty (a curated launch). Returns at most one reason, naming the worst
 * neighbor: any no-go first, then the farthest outside.
 */
function offDirectionNeighborReason(
  ok: readonly DegreeArc[],
  winds: NeighborModelWinds,
  defaults: ScoringDefaults,
): Reason | undefined {
  let worst: { noGo: boolean; out: number; bearingDeg: number; wind: Wind } | undefined;
  for (const { bearingDeg, wind } of winds.points) {
    if (wind.speedMph < defaults.neighborOffDirectionMinMph) continue;
    const out = degreesOutsideArcs(ok, wind.dirDeg);
    if (out === 0) continue;
    const noGo =
      out > defaults.neighborOffDirectionNoGoMarginDeg && wind.speedMph >= defaults.neighborOffDirectionNoGoMinMph;
    if (worst === undefined || (noGo && !worst.noGo) || (noGo === worst.noGo && out > worst.out)) {
      worst = { noGo, out, bearingDeg, wind };
    }
  }
  if (worst === undefined) return undefined;
  const data = { distanceM: NEIGHBOR_DISTANCE_M, bearingDeg: worst.bearingDeg, wind: worst.wind };
  return worst.noGo ? reason("neighborOffDirectionStrong", data) : reason("neighborOffDirection", data);
}

/** Precipitation for the flying hour: the preceding-hour values, so max(h, h+1). */
function precipMaxMm(hour: ModelHour, next: ModelHour | undefined): number | undefined {
  return definedMax(hour.precipMm, next?.precipMm);
}

/** The flying hour's precipitation (mm) when it is a no-go by max(h, h+1), else undefined. */
function precipNoGoMm(hour: ModelHour, next: ModelHour | undefined, defaults: ScoringDefaults): number | undefined {
  const precip = precipMaxMm(hour, next);
  return precip !== undefined && precip >= defaults.precipNoGoMm ? precip : undefined;
}

/**
 * The gust factor for the flying hour: the larger of each hour's gust minus its own 10 m wind (same
 * model), at least 0. Undefined when neither hour has both values.
 */
function gustFactorMph(hour: ModelHour, next: ModelHour | undefined): number | undefined {
  const terms = [hour, next].flatMap((h) =>
    h?.gustMph === undefined || h.windMph === undefined ? [] : [h.gustMph - h.windMph],
  );
  return terms.length === 0 ? undefined : Math.max(0, ...terms);
}

/** The core fields an hour lacks: the launch wind (10 m speed and direction) and precipitation at h. */
function missingCoreFields(hour: ModelHour, wind: Wind | undefined): ("wind" | "precipitation")[] {
  const missing: ("wind" | "precipitation")[] = [];
  if (wind === undefined) missing.push("wind");
  if (hour.precipMm === undefined) missing.push("precipitation");
  return missing;
}

/** True when the hour has the core fields, so `evaluateHour` won't call it no data. */
export function hasCoreData(hour: ModelHour, launch: Launch): boolean {
  return missingCoreFields(hour, launchWind(hour, elevationM(launch))).length === 0;
}

/**
 * The rules on the launch's own wind and on storms, with nothing aloft, no cloud and no wind
 * nearby: precipitation, launch wind speed and direction, CAPE, and the other model seeing storms.
 * `inIdeal` is true when the launch is curated and the wind is from an ideal arc. `curated` is
 * whether the launch has any `ok` directions.
 */
function surfaceReasons(
  ctx: HourContext,
  wind: Wind,
  limits: WindLimits,
  defaults: ScoringDefaults,
): { reasons: Reason[]; inIdeal: boolean; curated: boolean } {
  const { hour, next, launch } = ctx;
  const reasons: Reason[] = [];
  const { ok } = launch.directions;
  const curated = ok.length > 0;

  // Precipitation: the preceding-hour values, so max(h, h+1).
  const precip = precipNoGoMm(hour, next, defaults);
  if (precip !== undefined) {
    reasons.push(reason("precipitation", { precipMm: precip }));
  }

  // Launch wind speed.
  if (wind.speedMph > limits.maxMph) {
    reasons.push(reason("windTooStrong", { windMph: wind.speedMph, maxMph: limits.maxMph }));
  } else if (wind.speedMph >= limits.maxMph - defaults.nearMaxMarginMph) {
    reasons.push(reason("nearMaxWind", { windMph: wind.speedMph, maxMph: limits.maxMph }));
  }
  if (limits.minMph > 0 && wind.speedMph < limits.minMph) {
    reasons.push(reason("windTooWeak", { windMph: wind.speedMph, minMph: limits.minMph }));
  }

  // Launch wind direction, unless the wind rounds to 0 mph.
  let inIdeal = false;
  if (!curated) {
    reasons.push(reason("notCurated"));
  } else if (hasDirection(wind)) {
    if (!arcsContain(ok, wind.dirDeg)) {
      reasons.push(reason("wrongDirection", { dirDeg: wind.dirDeg }));
    } else if (arcsContain(effectiveIdealArcs(launch, defaults), wind.dirDeg)) {
      inIdeal = true;
    } else {
      reasons.push(reason("directionNotIdeal"));
    }
  }

  // CAPE (instantaneous, hour h).
  if (hour.capeJkg === undefined) {
    reasons.push(reason("capeUnavailable"));
  } else if (hour.capeJkg >= defaults.capeCautionJkg) {
    reasons.push(reason("overdevelopment", { capeJkg: hour.capeJkg }));
  }

  // The other model sees storms (primary model evaluation only).
  if (ctx.other?.hour !== undefined) {
    if (precipNoGoMm(ctx.other.hour, ctx.other.next, defaults) !== undefined) {
      reasons.push(reason(SEES_STORMS[ctx.model]));
    }
  }

  return { reasons, inIdeal, curated };
}

/**
 * The kiting gust rules, from h and h+1: a gust over `kitingGustNoGoMph` is no-go, and a gust factor
 * over `kitingGustFactorCautionMph` is a caution. No gust in either hour is "n/a".
 */
function kitingGustReasons(hour: ModelHour, next: ModelHour | undefined, defaults: ScoringDefaults): Reason[] {
  const gust = definedMax(hour.gustMph, next?.gustMph);
  if (gust === undefined) return [reason("gustUnavailable")];
  const reasons: Reason[] = [];
  if (gust > defaults.kitingGustNoGoMph) {
    reasons.push(reason("gustTooStrong", { gustMph: gust, maxGustMph: defaults.kitingGustNoGoMph }));
  }
  const factor = gustFactorMph(hour, next);
  if (factor !== undefined && factor > defaults.kitingGustFactorCautionMph) {
    reasons.push(reason("kitingGusts", { gustFactorMph: factor }));
  }
  return reasons;
}

/** The per-hour call, score and reasons for one launch and one model. */
export function evaluateHour(ctx: HourContext, defaults: ScoringDefaults = SCORING_DEFAULTS): HourResult {
  const { hour, next, launch, pointAboveLaunchM } = ctx;
  const elev = elevationM(launch);
  const wind = launchWind(hour, elev);
  // Shown for every hour, no-data ones included.
  const cloudBase = cloudBaseAboveLaunchM(hour, pointAboveLaunchM, defaults);
  const ti = thermalIndex(hour, elev, pointAboveLaunchM, defaults);
  const fields = (unpenalizedScore: number, conditions: HourCondition[] = []): HourFields => ({
    time: hour.time,
    launchWind: wind,
    unpenalizedScore,
    cloudBaseM: cloudBase,
    thermalIndexC: ti,
    conditions,
  });

  const missing = missingCoreFields(hour, wind);
  if (wind === undefined || missing.length > 0) {
    return finish(fields(0), [reason("noData", { missing })], defaults);
  }

  const limits = effectiveLimits(ctx.site, launch);
  const { reasons, inIdeal, curated } = surfaceReasons(ctx, wind, limits, defaults);

  // A kiting site: the surface rules and gusts only. Nothing aloft, no cloud, thermals or wind nearby.
  if (ctx.site.kind === "kiting") {
    reasons.push(...kitingGustReasons(hour, next, defaults));
    let unpenalized = defaults.baseScore + windBonus(wind.speedMph, limits, defaults);
    if (inIdeal) unpenalized += defaults.idealDirectionBonus;
    return finish(fields(unpenalized, ["kite"]), reasons, defaults);
  }

  const { ok } = launch.directions;

  // Gusts, from h and h+1: not scored, only warned about. A missing gust gives no reason at all.
  const factor = gustFactorMph(hour, next);
  if (factor !== undefined && factor >= defaults.highGustWarningFactorMultiple * limits.gustFactorMph) {
    reasons.push(reason("highGusts", { gustFactorMph: factor }));
  }

  // Aloft.
  const aloft = aloftWind(hour, elev, topOfLiftM(hour, elev, pointAboveLaunchM, defaults), defaults);
  if (aloft === undefined) {
    reasons.push(reason("aloftWindUnavailable"));
  } else {
    const strong = aloft.speedMph >= defaults.strongAloftNoGoMph;
    const overTheBack =
      curated && aloft.speedMph >= defaults.overTheBackAloftNoGoMph && !arcsContain(ok, aloft.dirDeg);
    if (strong) reasons.push(reason("strongAloft", { aloft }));
    if (overTheBack) reasons.push(reason("overTheBack", { aloft }));
    if (!strong && !overTheBack && aloft.speedMph >= defaults.aloftCautionMph) {
      reasons.push(reason("aloftWind", { aloft }));
    }
  }

  // Low cloud.
  let lowBaseM: number | undefined;
  let lowCoverPct: number | undefined;
  if (cloudBase === undefined) {
    reasons.push(reason("cloudBaseUnavailable"));
  } else if (cloudBase < lowCloudBaseCautionM(defaults)) {
    lowBaseM = cloudBase;
  }
  if (hour.lowCloudPct === undefined) {
    reasons.push(reason("lowCloudCoverUnavailable"));
  } else if (hour.lowCloudPct >= defaults.lowCloudCoverCautionPct) {
    lowCoverPct = hour.lowCloudPct;
  }
  if (lowBaseM !== undefined || lowCoverPct !== undefined) {
    reasons.push(reason("lowCloud", { cloudBaseM: lowBaseM, lowCloudPct: lowCoverPct }));
  }

  // Wind nearby.
  const neighborWinds = neighborModelWinds(ctx);
  const neighbor = neighborReason(neighborWinds, defaults);
  if (neighbor !== undefined) reasons.push(neighbor);
  const offDirection =
    curated && neighborWinds !== undefined
      ? offDirectionNeighborReason(ok, neighborWinds, defaults)
      : undefined;
  if (offDirection !== undefined) reasons.push(offDirection);

  // Ridge lift: the wind is on the ridge, in an ideal arc and fast enough to soar.
  const soaring = ctx.site.soaring;
  const ridgeLift =
    soaring !== undefined &&
    (soaring.launchIds === undefined || soaring.launchIds.includes(launch.id)) &&
    curated &&
    wind.speedMph >= (soaring.minMph ?? defaults.ridgeLiftMinMph) &&
    arcsContain(effectiveIdealArcs(launch, defaults), wind.dirDeg);
  if (ridgeLift) reasons.push(reason("ridgeLift", { wind }));

  // Sledder: BLH low and TI positive. With one missing, the other decides. Ridge lift waives it.
  const blh = hour.blhM;
  if (blh === undefined) reasons.push(reason("blhUnavailable"));
  if (ti === undefined) reasons.push(reason("thermalIndexUnavailable"));
  if (blh !== undefined || ti !== undefined) {
    const lowBLH = blh === undefined || blh < defaults.sledderBLHBelowM;
    const stableTI = ti === undefined || ti > defaults.sledderTIAboveC;
    if (lowBLH && stableTI && !ridgeLift) reasons.push(reason("sledder"));
  }

  // XC: strong thermals that top out high, with the wind aloft not already a caution. The bonus
  // and reason need a curated xc site; the condition label doesn't.
  const thermalXC =
    ti !== undefined &&
    ti <= defaults.thermalIndexStrongMaxC &&
    blh !== undefined &&
    blh >= defaults.xcBlhMinM &&
    aloft !== undefined &&
    aloft.speedMph < defaults.aloftCautionMph;
  const xcPotential = thermalXC && ctx.site.xc !== undefined;
  if (xcPotential && ti !== undefined && blh !== undefined) {
    reasons.push(reason("xcPotential", { thermalIndexC: ti, blhM: blh }));
  }

  // Score bonuses.
  let unpenalized = defaults.baseScore + windBonus(wind.speedMph, limits, defaults);
  if (ridgeLift) unpenalized += defaults.ridgeLiftBonus;
  if (xcPotential) unpenalized += defaults.xcBonus;
  if (inIdeal) unpenalized += defaults.idealDirectionBonus;
  if (ti !== undefined) {
    if (ti <= defaults.thermalIndexStrongMaxC) unpenalized += defaults.thermalIndexStrongBonus;
    else if (ti <= defaults.thermalIndexModerateMaxC) unpenalized += defaults.thermalIndexModerateBonus;
  }
  if (blh !== undefined && blh >= defaults.blhBonusMinM) unpenalized += defaults.blhBonus;
  if (cloudBase !== undefined && cloudBase >= cloudBaseBonusM(defaults)) {
    unpenalized += defaults.cloudBaseBonus;
  }

  const conditions: HourCondition[] = [];
  if (ridgeLift) conditions.push("soar");
  if (thermalXC) conditions.push("xc");
  if (conditions.length === 0) conditions.push("sledder");

  return finish(fields(unpenalized, conditions), reasons, defaults);
}

/**
 * Second pass over one model's hours for one launch: caps the hours within
 * `stormLookaheadHours` before a convective no-go at flyable ("storms forecast by HH:00").
 * A convective no-go has a precipitation no-go and max(CAPE h, CAPE h+1) at or above
 * `stormCapeJkg`. `results` are the evaluations of `hours`, matched by time; hour h+k is the result
 * k real hours after h, so a gap in the series is simply a missing hour, and a DST change still steps
 * one hour at a time. The reason names the hour in the result's own zone, the launch's. No-go and
 * no-data hours are left unchanged. Returns a new array in the input order; the input is not mutated.
 */
export function applyStormLookahead(
  results: readonly HourResult[],
  hours: readonly ModelHour[],
  defaults: ScoringDefaults = SCORING_DEFAULTS,
): HourResult[] {
  const hourAt = byTime(hours);
  // The convective hours, by `hourKey`. Most series have none, and then nothing is stepped through.
  const convective = new Set<number>();
  for (const [key, r] of byTime(results)) {
    if (!r.reasons.some((x) => x.kind === "precipitation")) continue;
    const next = hourAt.get(hourKey(r.time.add(ONE_HOUR)));
    const cape = definedMax(hourAt.get(key)?.capeJkg, next?.capeJkg);
    if (cape !== undefined && cape >= defaults.stormCapeJkg) convective.add(key);
  }
  if (convective.size === 0) return [...results];

  return results.map((r) => {
    if (r.call === "noGo" || r.call === "noData") return r;
    if (r.reasons.some((x) => x.kind === "stormsComing")) return r;
    let t = r.time;
    for (let k = 1; k <= defaults.stormLookaheadHours; k++) {
      t = t.add(ONE_HOUR);
      if (!convective.has(hourKey(t))) continue;
      const added = reason("stormsComing", { by: t });
      return finish(r, [...r.reasons, added], defaults);
    }
    return r;
  });
}
