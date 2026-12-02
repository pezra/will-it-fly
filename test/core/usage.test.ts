import { describe, expect, it, vi } from "vitest";
import type { KeyValueStore } from "../../src/core/keyValueStore";
import { USAGE_KEY, countURL, newPeriods, periodKeys } from "../../src/core/usage";
import { mapStore } from "../support/builders";
import { instant } from "../support/time";

const at = instant;
const BASE = "https://example.goatcounter.com/count";

describe("countURL", () => {
  it("builds a page view with a referrer and a screen", () => {
    const url = new URL(
      countURL(BASE, { kind: "pageview", path: "/site/abc", referrer: "https://x.test/a", screen: "390,844,3" }, "42"),
    );
    expect(url.origin + url.pathname).toBe(BASE);
    expect(url.searchParams.get("p")).toBe("/site/abc");
    expect(url.searchParams.get("r")).toBe("https://x.test/a");
    expect(url.searchParams.get("s")).toBe("390,844,3");
    expect(url.searchParams.get("rnd")).toBe("42");
    expect(url.searchParams.has("e")).toBe(false);
  });

  it("omits r and s from a page view that has none", () => {
    const url = new URL(countURL(BASE, { kind: "pageview", path: "/", referrer: "", screen: undefined }, "1"));
    expect(url.searchParams.has("r")).toBe(false);
    expect(url.searchParams.has("s")).toBe(false);
    expect(url.searchParams.get("p")).toBe("/");
  });

  it("marks an event and keeps its name unprefixed", () => {
    const url = new URL(countURL(BASE, { kind: "event", name: "mode/kite" }, "7"));
    expect(url.searchParams.get("p")).toBe("mode/kite");
    expect(url.searchParams.get("e")).toBe("true");
    expect(url.searchParams.has("r")).toBe(false);
  });

  it("round-trips a path that needs encoding", () => {
    const path = "/site/a b&c=d?e#f%20é";
    const url = new URL(countURL(BASE, { kind: "pageview", path }, "1"));
    expect(url.searchParams.get("p")).toBe(path);
  });
});

const memoryStore = (initial?: string) =>
  mapStore(new Map(initial === undefined ? [] : [[USAGE_KEY, initial]]));

const stored = (store: KeyValueStore): unknown => JSON.parse(store.get(USAGE_KEY) ?? "null");

describe("newPeriods", () => {
  const tue = at("2026-11-17T19:00:00Z"); // Tue 12:00 MST

  it("reports every period on an empty store and stores the keys", () => {
    const store = memoryStore();
    expect(newPeriods(store, tue)).toEqual(["day", "week", "month"]);
    expect(stored(store)).toEqual({ day: "2026-11-17", week: "2026-11-16", month: "2026-11" });
  });

  it("reports nothing the second time and doesn't write", () => {
    const store = memoryStore();
    newPeriods(store, tue);
    const set = vi.spyOn(store, "set");
    expect(newPeriods(store, tue)).toEqual([]);
    expect(set).not.toHaveBeenCalled();
  });

  it("reports only the day on the next day of the same week and month", () => {
    const store = memoryStore();
    newPeriods(store, tue);
    expect(newPeriods(store, at("2026-11-18T19:00:00Z"))).toEqual(["day"]);
  });

  it("reports the day and week on the next Monday", () => {
    const store = memoryStore();
    newPeriods(store, tue);
    expect(newPeriods(store, at("2026-11-23T19:00:00Z"))).toEqual(["day", "week"]); // Mon
  });

  it("reports the day and month when a month starts mid-week", () => {
    const store = memoryStore();
    newPeriods(store, at("2026-11-30T19:00:00Z")); // Mon
    expect(newPeriods(store, at("2026-12-01T19:00:00Z"))).toEqual(["day", "month"]); // Tue
  });

  it("reports all three when a month starts on a Monday", () => {
    const store = memoryStore();
    newPeriods(store, at("2026-05-31T18:00:00Z")); // Sun
    expect(newPeriods(store, at("2026-06-01T18:00:00Z"))).toEqual(["day", "week", "month"]); // Mon
  });

  it("treats corrupt JSON as empty", () => {
    expect(newPeriods(memoryStore("{nope"), tue)).toEqual(["day", "week", "month"]);
  });

  it("treats a non-object value as empty", () => {
    expect(newPeriods(memoryStore("[1]"), tue)).toEqual(["day", "week", "month"]);
  });

  it("treats a missing or non-string field as not stored", () => {
    expect(newPeriods(memoryStore(JSON.stringify({ day: "2026-11-17" })), tue)).toEqual(["week", "month"]);
    const store = memoryStore(JSON.stringify({ day: "2026-11-17", week: 5, month: "2026-11" }));
    expect(newPeriods(store, tue)).toEqual(["week"]);
  });

  it("still reports the periods when the store can't be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store: KeyValueStore = {
      get: () => undefined,
      set: () => {
        throw new Error("quota");
      },
    };
    expect(newPeriods(store, tue)).toEqual(["day", "week", "month"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("the stored usage markers", () => {
  // 2026-12-01 12:00 MST, a Tuesday.
  const dec1 = at("2026-12-01T19:00:00Z");

  it("stores exactly the day, the Monday of its week and the month, as strings", () => {
    const store = memoryStore();
    newPeriods(store, dec1);
    expect(store.get(USAGE_KEY)).toBe('{"day":"2026-12-01","week":"2026-11-30","month":"2026-12"}');
  });

  it("counts a value stored before dates were Temporal as the same periods", () => {
    const store = memoryStore('{"day":"2026-12-01","week":"2026-11-30","month":"2026-12"}');
    const set = vi.spyOn(store, "set");
    expect(newPeriods(store, dec1)).toEqual([]);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("periodKeys", () => {
  it("starts the week on a Monday just after local midnight", () => {
    // Mon 2027-01-04 00:30 MST: the week starts that day.
    expect(periodKeys(at("2027-01-04T07:30:00Z"))).toEqual({ day: "2027-01-04", week: "2027-01-04", month: "2027-01" });
  });

  it("keeps the fall-back Sunday in its week, late in the day", () => {
    // Sun 2026-11-01 23:30 MST, after the DST change; UTC is already Monday.
    const t = at("2026-11-02T06:30:00Z");
    expect(t.toZonedDateTimeISO("UTC").dayOfWeek).toBe(1);
    expect(periodKeys(t)).toEqual({ day: "2026-11-01", week: "2026-10-26", month: "2026-11" });
    expect(periodKeys(at("2026-11-02T07:30:00Z")).week).toBe("2026-11-02"); // Mon 00:30 MST
  });

  it("keeps Denver's year and month at a year boundary when UTC has moved on", () => {
    // 2026-12-31 23:30 MST is 2027-01-01 06:30 UTC.
    expect(periodKeys(at("2027-01-01T06:30:00Z"))).toEqual({ day: "2026-12-31", week: "2026-12-28", month: "2026-12" });
  });

  it("is the Denver month, not UTC's, on the evening of the last day", () => {
    expect(periodKeys(at("2026-12-01T05:30:00Z")).month).toBe("2026-11"); // Nov 30 22:30 MST
    expect(periodKeys(at("2026-12-01T07:30:00Z")).month).toBe("2026-12"); // Dec 1 00:30 MST
  });

  it("gives the Monday of a midweek day", () => {
    expect(periodKeys(at("2026-10-28T18:00:00Z")).week).toBe("2026-10-26"); // Wed
  });

  it("gives the previous Monday late on a Sunday, even when UTC is already Monday", () => {
    const t = at("2026-11-16T06:30:00Z"); // Sun 2026-11-15 23:30 MST
    expect(t.toZonedDateTimeISO("UTC").dayOfWeek).toBe(1);
    expect(periodKeys(t).week).toBe("2026-11-09");
  });

  it("crosses a year boundary to the previous year's Monday", () => {
    expect(periodKeys(at("2026-01-01T19:00:00Z")).week).toBe("2025-12-29"); // Thu
  });

  it("handles the spring-forward Sunday", () => {
    expect(periodKeys(at("2026-03-08T18:00:00Z")).week).toBe("2026-03-02"); // Sun 12:00 MDT
  });
});
