import { isTimeZone, zoneAbbreviation } from "../core/time";
import { windowLabel } from "../core/scoring/windowFinder";
import type { FlyingWindow } from "../core/scoring/windowFinder";
import type { TimeZone } from "../core/time";
import type { DebugParams } from "./debugParams";

/**
 * The device's time zone: the debug `tz` when it's a valid zone, else the zone the browser resolved,
 * else UTC (an old or odd browser), so the app still works with UTC dates.
 */
export function resolveDeviceZone(debugTz: string | undefined, resolved: string | undefined): TimeZone {
  if (debugTz !== undefined && isTimeZone(debugTz)) return debugTz;
  if (resolved !== undefined && isTimeZone(resolved)) return resolved;
  return "UTC";
}

/** The device's time zone for this page load. Today is the device's date in it. */
export function deviceTimeZone(debug: Pick<DebugParams, "tz">): TimeZone {
  return resolveDeviceZone(debug.tz, Temporal.Now.timeZoneId());
}

/**
 * `""` when `time` is in the device's zone, else " " and the abbreviation of its zone at that time
 * ("PST"). Zones are compared by Temporal, not by name: a device may name the site's zone another way
 * ("Asia/Calcutta" for Open-Meteo's "Asia/Kolkata").
 */
export function zoneSuffix(time: Temporal.ZonedDateTime, deviceZone: TimeZone, locale?: string): string {
  return time.withTimeZone(deviceZone).equals(time) ? "" : ` ${zoneAbbreviation(time, locale)}`;
}

/**
 * A window's label in its own zone, plus the zone's abbreviation when that differs from the device's. The
 * abbreviation is taken at the window's start, so a window crossing a DST change is named by its first hour.
 */
export function windowText(
  w: Pick<FlyingWindow, "start" | "end">,
  deviceZone: TimeZone,
  locale?: string,
): string {
  return windowLabel(w) + zoneSuffix(w.start, deviceZone, locale);
}
