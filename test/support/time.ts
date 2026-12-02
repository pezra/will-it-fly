import { DENVER } from "../../src/core/time";
import type { TimeZone } from "../../src/core/time";

/** The zone of every hand-built forecast: the fixture sites' zone. */
export const TEST_ZONE: TimeZone = DENVER;

/** An exact time with an offset or Z ("2026-07-15T18:00Z"). */
export function instant(iso: string): Temporal.Instant {
  return Temporal.Instant.from(iso);
}

/** An exact time with an offset or Z, as a `ZonedDateTime` in `zone`. */
export function zdt(iso: string, zone: TimeZone = TEST_ZONE): Temporal.ZonedDateTime {
  return instant(iso).toZonedDateTimeISO(zone);
}

/** A calendar date, from "YYYY-MM-DD". */
export function date(iso: string): Temporal.PlainDate {
  return Temporal.PlainDate.from(iso);
}
