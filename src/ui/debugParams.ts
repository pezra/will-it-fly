import type { Coordinate } from "../core/sites/site";
import { isTimeZone } from "../core/time";

/**
 * Verification aids, read from the query string. They are honored only in dev builds
 * (`import.meta.env.DEV`), so a production build ignores them (and the bundler drops this code).
 *
 *   ?now=<ISO 8601>       pretend it is this time (a fixed clock), with an offset or Z
 *   ?tz=<IANA zone>       pretend the device is in this time zone (e.g. Europe/Zurich)
 *   ?lang=<language tag>  pretend the device's language is this (e.g. de-CH), for the default units
 *   ?base=<URL>           Open-Meteo base URL (e.g. an unreachable host, to force a fetch failure)
 *   ?routeBase=<URL>      OSRM base URL (e.g. an unreachable host, to force estimated drive times)
 *   ?lat=..&lon=..        fake location
 *   ?nolocation           behave as if location were denied
 */
export interface DebugParams {
  now?: Temporal.Instant;
  tz?: string;
  lang?: string;
  baseURL?: string;
  routeBaseURL?: string;
  location?: Coordinate;
  noLocation?: boolean;
}

export function parseDebugParams(search: string): DebugParams {
  const params = new URLSearchParams(search);
  const debug: DebugParams = {};

  const nowText = params.get("now");
  if (nowText !== null) {
    try {
      debug.now = Temporal.Instant.from(nowText);
    } catch {
      console.warn(`Ignoring ?now=${nowText}: not an ISO 8601 time with an offset`);
    }
  }

  const tz = params.get("tz");
  if (tz !== null) {
    if (isTimeZone(tz)) debug.tz = tz;
    else console.warn(`Ignoring ?tz=${tz}: not a time zone`);
  }

  const lang = params.get("lang");
  if (lang !== null) {
    if (isLanguageTag(lang)) debug.lang = lang;
    else console.warn(`Ignoring ?lang=${lang}: not a language tag`);
  }

  const base = params.get("base");
  if (base !== null && base !== "") debug.baseURL = base;

  const routeBase = params.get("routeBase");
  if (routeBase !== null && routeBase !== "") debug.routeBaseURL = routeBase;

  const lat = params.get("lat");
  const lon = params.get("lon");
  if (lat !== null && lon !== null) {
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (lat !== "" && lon !== "" && Number.isFinite(latitude) && Number.isFinite(longitude)) {
      debug.location = { latitude, longitude };
    }
  }

  if (params.has("nolocation")) debug.noLocation = true;
  return debug;
}

/** The debug params for this page load: always empty outside `npm run dev`. */
export function currentDebugParams(): DebugParams {
  return import.meta.env.DEV ? parseDebugParams(window.location.search) : {};
}

/** True for a well-formed BCP 47 language tag, such as "de-CH". */
function isLanguageTag(text: string): boolean {
  try {
    new Intl.Locale(text);
    return true;
  } catch {
    return false;
  }
}
