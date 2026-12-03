import {
  METERS_PER_FOOT,
  METERS_PER_KILOMETER,
  METERS_PER_MILE,
  MINUTES_PER_HOUR,
  SECONDS_PER_MINUTE,
  compass,
} from "../core/units";
import { fetchFailureKind, reasonScope } from "../core/forecast/fetchFailure";
import type { FetchFailureKind } from "../core/forecast/fetchFailure";
import { OpenMeteoError } from "../core/forecast/openMeteoClient";
import type { DriveTime } from "../core/travel/driveTime";
import type { TravelStage } from "../core/travel/inRange";
import type { Confidence } from "../core/scoring/modelAgreement";
import type { MainReason, SiteRecommendation } from "../core/recommendation/types";
import type { HourCall, HourCondition, ModelName, NeighborReasonData, Reason } from "../core/scoring/hourEvaluator";
import type { Wind } from "../core/scoring/derived";
import { SCORING_DEFAULTS } from "../core/scoring/defaults";
import { CHECK_MODEL, MODEL_LABEL, effectiveIdealArcs } from "../core/scoring/hourEvaluator";
import type { Coordinate, DegreeArc, Launch, Site, SiteKind, SiteSource } from "../core/sites/site";
import { effectiveLimits } from "../core/sites/site";
import { formatDate, formatHour, sameDay } from "../core/time";
import type { SiteLookup } from "./siteLookup";
import type { UnitSystem } from "./unitSettings";
import { radiusLabel } from "./travelSettings";
import type { TravelStart } from "./travelSettings";

/**
 * What a failed load says: what went wrong and what to do, for a rate limit, a server error or a
 * network failure. Any other error keeps its own message.
 */
export function loadFailureMessage(error: unknown): string {
  const kind = fetchFailureKind(error);
  if (kind === "server") {
    const status = error instanceof OpenMeteoError ? error.status : undefined;
    return `Open-Meteo, the weather service, is having trouble (HTTP ${status}). Try again shortly.`;
  }
  if (kind === "other") return describeError(error);
  return unloadedMessage({ kind, reason: error instanceof OpenMeteoError ? error.detail : undefined });
}

/**
 * What it says when sites couldn't be loaded, for a failure of `kind`. `reason` is Open-Meteo's
 * 429 reason: a daily, hourly or monthly limit is quoted, since waiting a minute won't clear it.
 */
export function unloadedMessage({ kind, reason }: { kind: FetchFailureKind; reason: string | undefined }): string {
  switch (kind) {
    case "rateLimited":
      return reasonScope(reason) === "long"
        ? `Open-Meteo, the weather service, says: ${reason}`
        : "Open-Meteo, the weather service, is limiting how often the app can ask for forecasts. Try again in about a minute.";
    case "server":
      return "Open-Meteo, the weather service, is having trouble. Try again shortly.";
    case "network":
      return "Couldn't reach Open-Meteo. Check your connection and try again.";
    case "other":
      return "Something went wrong loading the forecast. Try again.";
  }
}

/** "A", "A and B" or "A, B and C". */
function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * What to show for sites that didn't load, or a page that failed:
 * - `loading` while a retry of them is running (`refreshing`);
 * - `waiting` for a rate limit whose retry is scheduled (`autoRetry`);
 * - otherwise `failed`, with `message` if given, else what `unloadedMessage` says for `kind`.
 * Any other failure fails even while a retry is scheduled: the retry is for the rate limit, and
 * waiting on Open-Meteo wouldn't explain it.
 */
export function retryNotice(o: {
  refreshing: boolean;
  autoRetry: boolean;
  kind: FetchFailureKind;
  /** Open-Meteo's reason for a 429. */
  reason: string | undefined;
  message?: string;
}): { form: "loading" } | { form: "waiting" } | { form: "failed"; message: string } {
  if (o.refreshing) return { form: "loading" };
  if (o.kind === "rateLimited" && o.autoRetry) return { form: "waiting" };
  return { form: "failed", message: o.message ?? unloadedMessage({ kind: o.kind, reason: o.reason }) };
}

/** The waiting section under the list: the sites that will load when the retry runs. */
export function waitingLine(names: readonly string[], retryAt: number | undefined, now: number): string {
  return `Waiting for Open-Meteo, which is limiting requests: ${joinNames(names)}. ${heldLabel("Retrying", retryAt, now)}.`;
}

/** The note after the list when sites couldn't be loaded and nothing retries by itself. */
export function unloadedLine(count: number, message: string): string {
  return `Couldn't load ${count} ${count === 1 ? "site" : "sites"}: ${message}`;
}

/** The whole-page status while nothing has loaded and a retry is scheduled. */
export function waitingStatus(retryAt: number | undefined, now: number): string {
  return `Waiting for Open-Meteo… ${heldLabel("Retrying", retryAt, now)}.`;
}

/** The banner over a forecast that came from the cache, by why the fetch failed. */
export function fallbackBanner(kind: FetchFailureKind): string {
  switch (kind) {
    case "network":
      return "Offline: showing the last saved forecast.";
    case "rateLimited":
      return "Open-Meteo is limiting requests: showing the last saved forecast.";
    case "server":
      return "Open-Meteo is having trouble: showing the last saved forecast.";
    case "other":
      return "Couldn't get a new forecast: showing the last saved one.";
  }
}

/** The unit a speed is shown in: "mph" or "km/h". */
export function speedUnit(units: UnitSystem): string {
  return units === "metric" ? "km/h" : "mph";
}

/** A speed in mph as a whole number in `units`, with no unit: 12 mph is 12, or 19 in km/h. */
export function speedValue(speedMph: number, units: UnitSystem): number {
  return Math.round(units === "metric" ? (speedMph * METERS_PER_MILE) / METERS_PER_KILOMETER : speedMph);
}

/** A speed in mph, in `units`: "12 mph" or "19 km/h". */
export function speed(speedMph: number, units: UnitSystem): string {
  return `${speedValue(speedMph, units)} ${speedUnit(units)}`;
}

/** "W 12 mph": a wind's compass direction and speed. */
function windText(wind: Wind, units: UnitSystem): string {
  return `${compass(wind.dirDeg)} ${speed(wind.speedMph, units)}`;
}

/**
 * A height from meters, rounded to the nearest 100 ft or 50 m: "≈ 9,200 ft" or "≈ 2,800 m". "n/a"
 * when missing.
 */
export function approxHeight(meters: number | undefined, units: UnitSystem): string {
  if (meters === undefined) return "n/a";
  if (units === "metric") return `≈ ${(Math.round(meters / 50) * 50).toLocaleString("en-US")} m`;
  const ft = Math.round(meters / METERS_PER_FOOT / 100) * 100;
  return `≈ ${ft.toLocaleString("en-US")} ft`;
}

/** An elevation in feet, whole, with a thousands separator: "9,200 ft" or "2,804 m". */
export function elevation(ft: number, units: UnitSystem): string {
  if (units === "metric") return `${Math.round(ft * METERS_PER_FOOT).toLocaleString("en-US")} m`;
  return `${Math.round(ft).toLocaleString("en-US")} ft`;
}

/** A distance from meters: "12 mi" or "19 km", with one decimal under 10. */
export function distance(meters: number | undefined, units: UnitSystem): string | undefined {
  if (meters === undefined) return undefined;
  const value = meters / (units === "metric" ? METERS_PER_KILOMETER : METERS_PER_MILE);
  const unit = units === "metric" ? "km" : "mi";
  return value < 10 ? `${value.toFixed(1)} ${unit}` : `${Math.round(value)} ${unit}`;
}

/** A distance from meters in whole miles or kilometers: "5 mi" or "8 km". */
function wholeDistance(meters: number, units: UnitSystem): string {
  return units === "metric"
    ? `${Math.round(meters / METERS_PER_KILOMETER)} km`
    : `${Math.round(meters / METERS_PER_MILE)} mi`;
}

/** "5 mi S: N 12 mph": the neighbor point a nearby-wind reason names, and its wind. */
function neighborText(n: NeighborReasonData, units: UnitSystem): string {
  return `${wholeDistance(n.distanceM, units)} ${compass(n.bearingDeg)}: ${windText(n.wind, units)}`;
}

/** The low-cloud caution's parts: "base ≈1200 ft above launch", "70% low cloud". */
function lowCloudText(cloudBaseM: number | undefined, lowCloudPct: number | undefined, units: UnitSystem): string {
  const parts: string[] = [];
  if (cloudBaseM !== undefined) {
    const base = units === "metric" ? `${Math.round(cloudBaseM)} m` : `${Math.round(cloudBaseM / METERS_PER_FOOT)} ft`;
    parts.push(`base ≈${base} above launch`);
  }
  if (lowCloudPct !== undefined) parts.push(`${Math.round(lowCloudPct)}% low cloud`);
  return `low cloud: ${parts.join(", ")}`;
}

/**
 * A reason as the pilot reads it, in `units`: "wind 22 mph over max 18 mph", "rain 1.2 mm".
 * Rain, CAPE, thermal index and boundary layer height are shown in mm, J/kg, °C and m in either system.
 */
export function reasonText(r: MainReason, units: UnitSystem): string {
  switch (r.kind) {
    case "noFlyableHour":
      return "no flyable hour";
    case "noData":
      return `no data: ${r.missing.join(", ")}`;
    case "precipitation":
      return `rain ${r.precipMm.toFixed(1)} mm`;
    case "windTooStrong":
      return `wind ${speed(r.windMph, units)} over max ${speed(r.maxMph, units)}`;
    case "nearMaxWind":
      return `wind ${speed(r.windMph, units)} near max ${speed(r.maxMph, units)}`;
    case "windTooWeak":
      return `wind ${speed(r.windMph, units)} under min ${speed(r.minMph, units)}`;
    case "gustTooStrong":
      return `gusts ${speed(r.gustMph, units)} over ${speed(r.maxGustMph, units)}`;
    case "wrongDirection":
      return `wind from ${compass(r.dirDeg)}, outside launch directions`;
    case "overTheBack":
      return `over the back aloft: ${windText(r.aloft, units)}`;
    case "strongAloft":
    case "aloftWind":
      return `wind aloft ${windText(r.aloft, units)}`;
    case "neighborWindStrong":
    case "neighborWind":
      return `inconsistent wind nearby: ${neighborText(r, units)} (${MODEL_LABEL[r.model]})`;
    case "neighborOffDirectionStrong":
    case "neighborOffDirection":
      return `off-direction wind ${neighborText(r, units)}`;
    case "stormsComing":
      return `storms forecast by ${formatHour(r.by)}`;
    case "rrfsSeesStorms":
      return `${MODEL_LABEL.rrfs} sees storms`;
    case "ecmwfSeesStorms":
      return `${MODEL_LABEL.ecmwf} sees storms`;
    case "overdevelopment":
      return `overdevelopment risk (CAPE ${Math.round(r.capeJkg)} J/kg)`;
    case "kitingGusts":
    case "highGusts":
      return `high gusts possible (gust factor ${speed(r.gustFactorMph, units)})`;
    case "lowCloud":
      return lowCloudText(r.cloudBaseM, r.lowCloudPct, units);
    case "directionNotIdeal":
      return "wind direction only OK";
    case "notCurated":
      return "launch direction not curated";
    case "sledder":
      return "sledder";
    case "ridgeLift":
      return `ridge lift: ${windText(r.wind, units)} on the ridge`;
    case "xcPotential":
      return `XC potential (thermal index ${r.thermalIndexC.toFixed(1)} °C, BLH ${Math.round(r.blhM)} m)`;
    case "capeUnavailable":
      return "CAPE: n/a";
    case "gustUnavailable":
      return "gusts: n/a";
    case "aloftWindUnavailable":
      return "wind aloft: n/a";
    case "cloudBaseUnavailable":
      return "cloud base: n/a";
    case "lowCloudCoverUnavailable":
      return "low cloud cover: n/a";
    case "blhUnavailable":
      return "BLH: n/a";
    case "thermalIndexUnavailable":
      return "thermal index: n/a";
    case "neighborUnavailable":
      return "wind nearby: n/a";
  }
}

/** The link text for a site's source: its host without "www.", e.g. "rmhpa.org". */
export function sourceLabel(sourceURL: string): string {
  return new URL(sourceURL).hostname.replace(/^www\./, "");
}

/** "Forecast from 3 h ago", "12 min ago", "just now". Negative ages count as just now. */
export function forecastAge(fetchedAt: Temporal.Instant, now: Temporal.Instant): string {
  const minutes = Math.floor(Math.max(0, now.since(fetchedAt).total("minutes")));
  if (minutes < 1) return "Forecast from just now";
  if (minutes < 60) return `Forecast from ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Forecast from ${hours} h ago`;
  return `Forecast from ${Math.floor(hours / 24)} days ago`;
}

/** "270–310°" (with compass names), for a launch direction arc. */
export function arcLabel(arc: DegreeArc): string {
  const from = Math.round(arc.from);
  const to = Math.round(arc.to);
  return `${from}–${to}° (${compass(from)}–${compass(to)})`;
}

export function arcsLabel(arcs: readonly DegreeArc[]): string {
  return arcs.length === 0 ? "none" : arcs.map(arcLabel).join(", ");
}

/**
 * A launch's wind limits as the site page words them: "5–18 mph, ideal 10 mph, gust factor 6 mph",
 * or in km/h. An ideal range reads "ideal 8–12 mph". Kiting sites leave out the gust factor.
 */
export function limitsLine(site: Site, launch: Launch, units: UnitSystem): string {
  const l = effectiveLimits(site, launch);
  const v = (mph: number): number => speedValue(mph, units);
  const unit = speedUnit(units);
  const parts = [`${v(l.minMph)}–${v(l.maxMph)} ${unit}`];
  if (l.idealMph !== undefined) {
    parts.push(
      l.idealMaxMph === undefined
        ? `ideal ${v(l.idealMph)} ${unit}`
        : `ideal ${v(l.idealMph)}–${v(l.idealMaxMph)} ${unit}`,
    );
  }
  if (site.kind !== "kiting") parts.push(`gust factor ${v(l.gustFactorMph)} ${unit}`);
  return parts.join(", ");
}

const wrap360 = (deg: number): number => (deg < 0 ? deg + 360 : deg > 360 ? deg - 360 : deg);

/**
 * The directions scoring treats as ideal: the ideal arcs (a zero-width one widened to heading
 * plus or minus the half-width, wrapped to 0-359), or "anywhere in the OK range" when none.
 */
export function idealLabel(launch: Launch): string {
  if (launch.directions.ideal.length === 0) return "anywhere in the OK range";
  return arcsLabel(
    effectiveIdealArcs(launch, SCORING_DEFAULTS).map((a) => ({ from: wrap360(a.from), to: wrap360(a.to) })),
  );
}

/** "Today", "Tomorrow" or "Tue, Nov 10". */
export function dayLabel(day: Temporal.PlainDate, today: Temporal.PlainDate): string {
  if (sameDay(day, today)) return "Today";
  if (sameDay(day, today.add({ days: 1 }))) return "Tomorrow";
  return formatDate(day);
}

export function callLabel(call: "noGo" | "noData"): string {
  switch (call) {
    case "noGo":
      return "No-go";
    case "noData":
      return "No data";
  }
}

/** A glyph that backs up the color, so a call never relies on color alone. */
export function callGlyph(call: "noGo" | "noData"): string {
  switch (call) {
    case "noGo":
      return "✕";
    case "noData":
      return "–";
  }
}

export const CONDITION_LABEL: Readonly<Record<HourCondition, string>> = {
  soar: "Soar",
  xc: "XC",
  sledder: "Sledder",
  kite: "Kite",
};

/**
 * How a good or flyable hour shows its call: condition pills, with Sledder when there are none so
 * a pill is never blank. No-go, no-data and closed show a badge instead.
 */
export function callDisplay(
  call: HourCall | "closed",
  conditions: readonly HourCondition[] | undefined,
):
  | { kind: "pills"; conditions: readonly HourCondition[] }
  | { kind: "badge"; call: "noGo" | "noData" | "closed" } {
  if (call === "good" || call === "flyable") {
    const hasConditions = conditions !== undefined && conditions.length > 0;
    return { kind: "pills", conditions: hasConditions ? conditions : ["sledder"] };
  }
  return { kind: "badge", call };
}

/** "⚠ wind 28 mph, low cloud +1 more": the first `max` cautions, then a count of the rest. */
export function cautionLine(cautions: readonly Reason[], units: UnitSystem, max = 2): string | undefined {
  if (cautions.length === 0) return undefined;
  const shown = cautions.slice(0, max).map((c) => reasonText(c, units)).join(", ");
  const more = cautions.length - max;
  return more > 0 ? `⚠ ${shown} +${more} more` : `⚠ ${shown}`;
}

/** How sure a window is. `model` is the launch's primary model, named when it had no cross-check. */
export function confidenceLabel(confidence: Confidence, model: ModelName): string {
  switch (confidence) {
    case "high":
      return "high confidence";
    case "medium":
      return "medium confidence";
    case "low":
      return "low confidence";
    case "primaryOnly":
      return `${MODEL_LABEL[model]} only`;
  }
}

/** "1,400" or "n/a". */
export function whole(value: number | undefined): string {
  return value === undefined ? "n/a" : Math.round(value).toLocaleString("en-US");
}

/** "-2.1" with a real minus sign, or "n/a". */
export function oneDecimal(value: number | undefined): string {
  return value === undefined ? "n/a" : value.toFixed(1).replace("-", "−");
}

/**
 * "1h 20m", "45m" or "2h": whole minutes, rounded up, so a site labelled "2h" is never hidden by a
 * 2 h limit. Estimates get a leading "≈ ".
 */
export function driveLabel(driveTime: DriveTime): string {
  const minutes = Math.ceil(driveTime.seconds / SECONDS_PER_MINUTE);
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  const text =
    hours === 0 ? `${rest}m` : rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  return driveTime.source === "estimate" ? `≈ ${text}` : text;
}

/**
 * The list's note when RRFS was asked for and some of the shown sites used ECMWF instead. A site
 * counts when any of its launches fell back; sites with no launch evaluations (closed ones) aren't
 * counted at all. Undefined for ECMWF and when nothing fell back.
 */
export function fallbackLine(
  model: ModelName,
  shown: readonly SiteRecommendation[],
): string | undefined {
  if (model !== "rrfs") return undefined;
  const evaluated = shown.filter((rec) => rec.launches.length > 0);
  const fellBack = evaluated.filter((rec) => rec.launches.some((l) => l.fellBack)).length;
  if (fellBack === 0) return undefined;
  if (fellBack === evaluated.length) return "RRFS doesn't cover this day, so it uses ECMWF.";
  return `${fellBack} ${fellBack === 1 ? "site uses" : "sites use"} ECMWF (RRFS doesn't cover this day).`;
}

/**
 * The model behind a site's call: its best launch's, else the one model every launch used (all of
 * them fell back, say), else the requested one.
 */
export function siteModel(rec: SiteRecommendation, requested: ModelName): ModelName {
  if (rec.best !== undefined) return rec.best.model;
  const models = new Set(rec.launches.map((l) => l.model));
  const [only] = models;
  return models.size === 1 && only !== undefined ? only : requested;
}

/** The site page's note on a launch that fell back from RRFS to ECMWF. */
export const launchFallbackNote = "RRFS doesn't cover this day here, so this launch uses ECMWF.";

/** One column of the hourly table: what it shows, and which model's data it reads. */
export interface HourlyColumn {
  header: string;
  value: "time" | "call" | "wind" | "cape" | "cloudBase" | "thermalIndex";
  /** Whose hour the column reads. Undefined for the time column. */
  side?: "primary" | "check";
  /** True for the wind column that also shows the hour's gust. */
  withGust?: boolean;
}

/**
 * The hourly table's columns, in order, for a launch whose primary model is `model`: the primary
 * model first, then the check model. CAPE, cloud base and TI come from the primary model. A kiting
 * site has no cloud base or TI column. The wind headers name the speed unit.
 */
export function hourlyColumns(model: ModelName, kind: SiteKind, units: UnitSystem): readonly HourlyColumn[] {
  const primary = MODEL_LABEL[model];
  const check = MODEL_LABEL[CHECK_MODEL[model]];
  const unit = speedUnit(units);
  const columns: HourlyColumn[] = [
    { header: "Time", value: "time" },
    { header: primary, value: "call", side: "primary" },
    { header: `Wind / gust / dir (${unit})`, value: "wind", side: "primary", withGust: true },
    { header: check, value: "call", side: "check" },
    { header: `${check} wind / dir (${unit})`, value: "wind", side: "check" },
    { header: "CAPE J/kg", value: "cape", side: "primary" },
  ];
  if (kind === "flying") {
    columns.push(
      { header: "Cloud base", value: "cloudBase", side: "primary" },
      { header: "TI °C", value: "thermalIndex", side: "primary" },
    );
  }
  return columns;
}

/** The note under a list when some of the area's site data couldn't be loaded. */
export const partialAreaLine = "Couldn't load sites for part of this area.";

/** What a failed load says when the server no longer has the file: this tab is from an older version. */
export const appUpdatedLine = "The app has been updated. Reload to load sites.";

/** What a site page says when its site couldn't be looked up. */
export const couldNotLoadSite = "Couldn't load this site.";

/**
 * What the list says when `failedCells` of the cells around the start couldn't load, undefined when
 * none failed. After a 404 (`notFound`) the app was updated and the files it names are gone, so it
 * asks for a reload and offers no Retry.
 */
export function partialAreaNote(failedCells: number, notFound: boolean): { message: string; retry: boolean } | undefined {
  if (failedCells === 0) return undefined;
  return loadFailure(notFound, partialAreaLine);
}

/**
 * What to say about a failed load: after a 404 the app was updated, so it asks for a reload with no
 * Retry; otherwise `message`, with a Retry.
 */
export function loadFailure(notFound: boolean, message: string): { message: string; retry: boolean } {
  return notFound ? { message: appUpdatedLine, retry: false } : { message, retry: true };
}

/**
 * The `sources` that some site in `siteIds` came from, in `sources` order. A site's source is the
 * id prefix before its first `/`; an id with no `/`, or a prefix no source has, credits nobody.
 */
export function footerSources(sources: readonly SiteSource[], siteIds: readonly string[]): SiteSource[] {
  const prefixes = new Set(siteIds.flatMap((id) => (id.includes("/") ? [id.slice(0, id.indexOf("/"))] : [])));
  return sources.filter((source) => prefixes.has(source.id));
}

/**
 * The ids of the sites on screen, whose sources the footer credits: on a site page (`lookup` is
 * defined) its site once found, else none; on a list the `listed` sites.
 */
export function siteIdsOnScreen(lookup: SiteLookup | undefined, listed: readonly SiteRecommendation[]): string[] {
  if (lookup === undefined) return listed.map((rec) => rec.site.id);
  return lookup.status === "found" ? [lookup.site.id] : [];
}

/** What the list says while it waits on the start or the drive times. Nothing once ready. */
export function stageMessage(stage: TravelStage): string | undefined {
  switch (stage) {
    case "locating":
      return "Finding your location…";
    case "loadingSites":
      return "Loading sites…";
    case "routing":
      return "Finding sites in range…";
    case "needsStart":
      return "Set a starting point";
    case "ready":
      return undefined;
  }
}

/** "Loading 4 more sites…", for in-range sites whose weather is still coming. */
export function loadingMoreLine(count: number): string {
  return `Loading ${count} more ${count === 1 ? "site" : "sites"}…`;
}

/** The message of an Error, else String(error). */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A drive-time option that says where it measures from: "2 h from Boulder", "2 h from you", or
 * just "2 h" while there is no start yet (`effectiveStart` undefined).
 */
export function radiusOptionLabel(
  minutes: number,
  start: TravelStart,
  effectiveStart: Coordinate | undefined,
): string {
  const label = radiusLabel(minutes);
  if (effectiveStart === undefined) return label;
  return start.kind === "place" ? `${label} from ${start.name}` : `${label} from you`;
}

/** Identifies a start: "geolocation", or "place|<lat>|<lon>". Differs when the start changes. */
export function startIdentity(start: TravelStart): string {
  return start.kind === "geolocation"
    ? "geolocation"
    : `place|${start.coordinate.latitude}|${start.coordinate.longitude}`;
}

/** `ms` as `m:ss`, in whole seconds rounded up; zero or less is `0:00`. */
export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** True while `now` is before `retryAt`, the end of a hold after a rate limit. */
export function isHeld(retryAt: number | undefined, now: number): boolean {
  return retryAt !== undefined && now < retryAt;
}

/** `label` with the time left in the hold ("Retry in 1:30"), or just `label` when not held. */
export function heldLabel(label: string, retryAt: number | undefined, now: number): string {
  if (retryAt === undefined || now >= retryAt) return label;
  return `${label} in ${countdown(retryAt - now)}`;
}

/** "Foot" or "Tow" for a launch of a flying site; undefined for a kiting site's launch. */
export function launchKindLabel(site: Site, launch: Launch): "Foot" | "Tow" | undefined {
  if (site.kind === "kiting") return undefined;
  return launch.kind === "tow" ? "Tow" : "Foot";
}

/** How a flying site's launches leave the ground. Undefined for a kiting site or one with no launches. */
function launchMix(site: Site): "foot" | "tow" | "both" | undefined {
  if (site.kind === "kiting" || site.launches.length === 0) return undefined;
  const tow = site.launches.some((l) => l.kind === "tow");
  const foot = site.launches.some((l) => l.kind !== "tow");
  return tow && foot ? "both" : tow ? "tow" : "foot";
}

const LAUNCH_MIX_LABEL = { foot: "Foot", tow: "Tow", both: "Foot & tow" } as const;

/**
 * What a flying site's launches are: "Foot", "Tow" or "Foot & tow". Undefined for a kiting site or
 * one with no launches.
 */
export function launchKindsLabel(site: Site): string | undefined {
  const mix = launchMix(site);
  return mix === undefined ? undefined : LAUNCH_MIX_LABEL[mix];
}

/** The list's launch label: `launchKindsLabel` except that an all-foot site shows nothing. */
export function listLaunchKindsLabel(site: Site): string | undefined {
  const mix = launchMix(site);
  return mix === undefined || mix === "foot" ? undefined : LAUNCH_MIX_LABEL[mix];
}
