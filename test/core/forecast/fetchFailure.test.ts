import { describe, expect, it } from "vitest";
import {
  fetchFailureKind,
  LoadAbortedError,
  RateLimitHoldError,
  rateLimitScope,
  reasonScope,
} from "../../../src/core/forecast/fetchFailure";
import { OpenMeteoError } from "../../../src/core/forecast/openMeteoClient";

describe("fetchFailureKind", () => {
  it("callsAn429RateLimited", () => {
    expect(fetchFailureKind(new OpenMeteoError("http", "slow down", { status: 429 }))).toBe("rateLimited");
  });

  it("callsA5xxServer", () => {
    expect(fetchFailureKind(new OpenMeteoError("http", "boom", { status: 500 }))).toBe("server");
    expect(fetchFailureKind(new OpenMeteoError("http", "down", { status: 503 }))).toBe("server");
  });

  it("callsOtherOpenMeteoErrorsOther", () => {
    expect(fetchFailureKind(new OpenMeteoError("http", "missing", { status: 404 }))).toBe("other");
    expect(fetchFailureKind(new OpenMeteoError("api", "bad param"))).toBe("other");
    expect(fetchFailureKind(new OpenMeteoError("unexpectedShape", "no hours"))).toBe("other");
  });

  it("callsTimeoutsAndFetchFailuresNetwork", () => {
    expect(fetchFailureKind(new DOMException("x", "AbortError"))).toBe("network");
    expect(fetchFailureKind(new DOMException("x", "TimeoutError"))).toBe("network");
    expect(fetchFailureKind(new TypeError("Load failed"))).toBe("network");
    expect(fetchFailureKind({ name: "AbortError" })).toBe("network");
  });

  it("callsAnythingElseOther", () => {
    expect(fetchFailureKind(new Error("x"))).toBe("other");
    expect(fetchFailureKind("boom")).toBe("other");
    expect(fetchFailureKind(undefined)).toBe("other");
  });
});

describe("reasonScope", () => {
  it("callsHourlyDailyAndMonthlyReasonsLong", () => {
    expect(reasonScope("Daily API request limit exceeded.")).toBe("long");
    expect(reasonScope("Hourly API request limit exceeded.")).toBe("long");
    expect(reasonScope("Monthly API request limit exceeded.")).toBe("long");
  });

  it("callsEverythingElseMinute", () => {
    expect(reasonScope("Minutely API request limit exceeded")).toBe("minute");
    expect(reasonScope("Too many concurrent requests")).toBe("minute");
    expect(reasonScope("request failed")).toBe("minute");
    expect(reasonScope(undefined)).toBe("minute");
  });
});

describe("rateLimitScope", () => {
  it("isUndefinedUnlessRateLimited", () => {
    expect(rateLimitScope(new OpenMeteoError("http", "boom", { status: 503 }))).toBeUndefined();
    expect(rateLimitScope(new Error("x"))).toBeUndefined();
    expect(rateLimitScope(new LoadAbortedError())).toBeUndefined();
  });

  it("readsTheScopeFromAnOpenMeteoErrorsReason", () => {
    const daily = new OpenMeteoError("http", "Daily API request limit exceeded.", { status: 429 });
    expect(rateLimitScope(daily)).toBe("long");
    expect(rateLimitScope(new OpenMeteoError("http", "slow down", { status: 429 }))).toBe("minute");
  });
});

describe("the hold and abort errors", () => {
  it("makesARateLimitHoldRateLimitedAndMinutely", () => {
    const error = new RateLimitHoldError();
    expect(error).toBeInstanceOf(Error);
    expect(fetchFailureKind(error)).toBe("rateLimited");
    expect(rateLimitScope(error)).toBe("minute");
  });

  it("makesALoadAbortedOther", () => {
    const error = new LoadAbortedError();
    expect(error).toBeInstanceOf(Error);
    expect(fetchFailureKind(error)).toBe("other");
  });
});
