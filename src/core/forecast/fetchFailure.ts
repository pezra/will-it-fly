import { OpenMeteoError } from "./openMeteoClient";

/** Why a forecast fetch failed, as far as what the user can do about it. */
export type FetchFailureKind = "network" | "rateLimited" | "server" | "other";

/** Thrown when a load asks only the cache while a rate-limit hold is on, and the cache has nothing. */
export class RateLimitHoldError extends Error {
  constructor() {
    super("Held after a rate limit; nothing cached");
    this.name = "RateLimitHoldError";
  }
}

/** Thrown when a load is dropped (its inputs changed) before it finished. */
export class LoadAbortedError extends Error {
  constructor() {
    super("Load aborted");
    this.name = "LoadAbortedError";
  }
}

const NETWORK_ERROR_NAMES = new Set(["AbortError", "TimeoutError", "TypeError"]);

/**
 * Sorts a fetch error into a kind. A 429 (or a `RateLimitHoldError`) is `rateLimited`, a 5xx is
 * `server`, a timeout or fetch failure is `network`; every other error, including a malformed
 * response, is `other`.
 */
export function fetchFailureKind(error: unknown): FetchFailureKind {
  if (error instanceof RateLimitHoldError) return "rateLimited";
  if (error instanceof OpenMeteoError) {
    if (error.kind === "http" && error.status !== undefined) {
      if (error.status === 429) return "rateLimited";
      if (error.status >= 500) return "server";
    }
    return "other";
  }
  // Read the name off any object: DOMException is not always an Error.
  const name = (error as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && NETWORK_ERROR_NAMES.has(name) ? "network" : "other";
}

/**
 * Which rate limit was hit: `"long"` for an hourly, daily or monthly one, which a retry a minute
 * later won't clear, else `"minute"`.
 */
export type RateLimitScope = "minute" | "long";

/** `long` for an hourly, daily or monthly limit, which a retry a minute later won't clear. */
export function reasonScope(reason: string | undefined): RateLimitScope {
  return reason !== undefined && /\b(hourly|daily|monthly)\b/i.test(reason) ? "long" : "minute";
}

/** Undefined unless `error` is rate-limited. A rate limit with no reason to read counts as minutely. */
export function rateLimitScope(error: unknown): RateLimitScope | undefined {
  if (fetchFailureKind(error) !== "rateLimited") return undefined;
  return error instanceof OpenMeteoError ? reasonScope(error.detail) : "minute";
}
