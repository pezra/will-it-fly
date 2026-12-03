import { METERS_PER_FOOT } from "../units";

/** Orders anything with an id by id, for `sort`. */
export const compareById = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface Coordinate {
  latitude: number;
  longitude: number;
}

/** A clockwise arc of compass degrees from `from` to `to`, inclusive. May wrap past 360. */
export interface DegreeArc {
  from: number;
  to: number;
}

export interface DirectionRanges {
  ok: DegreeArc[];
  ideal: DegreeArc[];
}

export interface WindLimits {
  minMph: number;
  idealMph?: number;
  /** With `idealMph`, the ideal is the range `idealMph`–`idealMaxMph`. */
  idealMaxMph?: number;
  maxMph: number;
  gustFactorMph?: number;
}

export type SiteStatus = { state: "open" } | { state: "closed"; reason: string };

export const LAUNCH_KINDS = ["foot", "tow", "kite"] as const;
export type LaunchKind = (typeof LAUNCH_KINDS)[number];

export function isLaunchKind(value: unknown): value is LaunchKind {
  return (LAUNCH_KINDS as readonly unknown[]).includes(value);
}

export interface Launch {
  id: string; // "rmhpa/glenwood-lookout/north"
  name: string;
  /** How the launch is flown: on foot, by tow, or by kiting (ground handling in a park). */
  kind: LaunchKind;
  coordinate: Coordinate;
  elevationFt: number;
  directions: DirectionRanges;
  /** Per-launch override of the site limits. Rarely used. */
  limits?: WindLimits;
}

/** The source says the site offers ridge soaring. Its notes quote or summarize what it says. */
export interface SiteSoaring {
  notes: string;
  /** Overrides `ridgeLiftMinMph` for this site. */
  minMph?: number;
  /** Only these launches soar. Absent means every launch. */
  launchIds?: string[];
}

/** The source says the site has cross-country potential. */
export interface SiteXC {
  notes: string;
}

/** A guide the sites are curated from. Its id is the first part of its sites' ids. */
export interface SiteSource {
  id: string; // "rmhpa"
  name: string;
  url: string;
}

export const SITE_KINDS = ["flying", "kiting"] as const;
export type SiteKind = (typeof SITE_KINDS)[number];

export function isSiteKind(value: unknown): value is SiteKind {
  return (SITE_KINDS as readonly unknown[]).includes(value);
}

export interface Site {
  id: string; // "rmhpa/crested-butte"
  name: string;
  /**
   * Derived from the launches: kiting when every launch is a kite launch, else flying. Kiting sites
   * are scored with the kiting rules and listed only in Kite mode.
   */
  kind: SiteKind;
  /** A training hill is kept in the data and left out of the app's catalog. */
  trainingHill?: true;
  sourceURL: string;
  notes?: string;
  /** How the curator derived the data from the source. Not pilot information, so never briefed. */
  curationNotes?: string;
  soaring?: SiteSoaring;
  xc?: SiteXC;
  rating?: string; // "P4"; kiting sites have none
  status: SiteStatus;
  launches: Launch[];
  limits: WindLimits;
  /** The source lists no PG limits, so `limits` are the curator's placeholder defaults. */
  limitsDefaulted?: true;
}

/** Limits with every default filled in. */
export type EffectiveLimits = WindLimits & { gustFactorMph: number };

/** Used when a site's source lists no PG limits. */
export const DEFAULT_WIND_LIMITS: Readonly<EffectiveLimits> = Object.freeze({
  minMph: 0,
  maxMph: 15,
  gustFactorMph: 5,
});

/**
 * The limits that apply at a launch: launch limits override the site limits as a whole, and a
 * missing gust factor falls back to `DEFAULT_WIND_LIMITS`.
 */
export function effectiveLimits(site: Site, launch: Launch): EffectiveLimits {
  const limits = launch.limits ?? site.limits;
  return { ...limits, gustFactorMph: limits.gustFactorMph ?? DEFAULT_WIND_LIMITS.gustFactorMph };
}

/** A launch's, or any place's, elevation in meters. */
export function elevationM(place: { elevationFt: number }): number {
  return place.elevationFt * METERS_PER_FOOT;
}
