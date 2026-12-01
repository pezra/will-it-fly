import { isTimeZone } from "../core/time";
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
