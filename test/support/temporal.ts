import { expect } from "vitest";

// Node 24 has no unflagged Temporal. Install the polyfill only where it's missing, so the suite
// runs natively once Node ships it.
if (typeof Temporal === "undefined") await import("temporal-polyfill/global");

/** The Temporal classes whose values `equals` compares. `Duration` has only `compare`. */
const COMPARABLE = [
  Temporal.Instant,
  Temporal.ZonedDateTime,
  Temporal.PlainDate,
  Temporal.PlainTime,
  Temporal.PlainDateTime,
  Temporal.PlainYearMonth,
  Temporal.PlainMonthDay,
] as const;

function isTemporal(value: unknown): boolean {
  return value instanceof Temporal.Duration || COMPARABLE.some((kind) => value instanceof kind);
}

/**
 * A Temporal value has no enumerable fields, so without this `toEqual`, `toMatchObject` and the
 * like pass for any two of them, even nested in a larger value. Two values of the same kind are
 * equal when that kind says so (a `ZonedDateTime` also needs the same zone); a Temporal value never
 * equals anything else. Other pairs are left to the default comparison.
 */
function temporalEquality(a: unknown, b: unknown): boolean | undefined {
  const aTemporal = isTemporal(a);
  const bTemporal = isTemporal(b);
  if (!aTemporal && !bTemporal) return undefined;
  if (!aTemporal || !bTemporal) return false;
  if (a instanceof Temporal.Duration) {
    return b instanceof Temporal.Duration && Temporal.Duration.compare(a, b) === 0;
  }
  for (const kind of COMPARABLE) {
    if (a instanceof kind) return b instanceof kind && (a as { equals(other: unknown): boolean }).equals(b);
  }
  return false;
}

expect.addEqualityTesters([temporalEquality]);

export {};
