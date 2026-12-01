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
  return resolveDeviceZone(debug.tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** `""` in the device's zone, else " " and the abbreviation of the site's zone at `atMs` ("PST"). */
export function zoneSuffix(zone: TimeZone, deviceZone: TimeZone, atMs: number, locale?: string): string {
  return zone === deviceZone ? "" : ` ${zoneAbbreviation(atMs, zone, locale)}`;
}

/**
 * A window's label in its own zone, plus the zone's abbreviation when that differs from the device's. The
 * abbreviation is taken at the window's start, so a window crossing a DST change is named by its first hour.
 */
export function windowText(
  x: { timeZone: TimeZone; window: Pick<FlyingWindow, "start" | "end"> },
  deviceZone: TimeZone,
  locale?: string,
): string {
  return windowLabel(x.window, x.timeZone) + zoneSuffix(x.timeZone, deviceZone, x.window.start, locale);
}
