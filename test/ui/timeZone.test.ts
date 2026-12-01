import { describe, expect, it } from "vitest";
import { resolveDeviceZone, windowText, zoneSuffix } from "../../src/ui/timeZone";

describe("resolveDeviceZone", () => {
  it("prefers a valid debug zone", () => {
    expect(resolveDeviceZone("Europe/Zurich", "America/Denver")).toBe("Europe/Zurich");
  });
  it("falls back to the resolved zone when the debug one is invalid or missing", () => {
    expect(resolveDeviceZone("Mars/Base", "America/Denver")).toBe("America/Denver");
    expect(resolveDeviceZone("", "America/Denver")).toBe("America/Denver");
    expect(resolveDeviceZone(undefined, "America/Denver")).toBe("America/Denver");
  });
  it("is UTC when the resolved zone is invalid or missing", () => {
    expect(resolveDeviceZone(undefined, "Mars/Base")).toBe("UTC");
    expect(resolveDeviceZone(undefined, undefined)).toBe("UTC");
    expect(resolveDeviceZone("Mars/Base", "")).toBe("UTC");
  });
});

describe("zoneSuffix", () => {
  const jan = Date.parse("2026-01-15T18:00:00Z");
  const jul = Date.parse("2026-07-15T18:00:00Z");
  it("is empty in the device's zone", () => {
    expect(zoneSuffix("America/Denver", "America/Denver", jan, "en-US")).toBe("");
  });
  it("names the site's zone when it differs", () => {
    expect(zoneSuffix("America/Los_Angeles", "America/Denver", jan, "en-US")).toBe(" PST");
    expect(zoneSuffix("America/Los_Angeles", "America/Denver", jul, "en-US")).toBe(" PDT");
  });
});

describe("windowText", () => {
  it("names the zone from the window's start, not its end", () => {
    // DST begins in Los Angeles at 10:00Z: the start is 01:00 PST, the end 07:00 PDT.
    const best = {
      timeZone: "America/Los_Angeles",
      window: { start: Date.parse("2026-03-08T09:00:00Z"), end: Date.parse("2026-03-08T14:00:00Z") },
    };
    expect(windowText(best, "America/Denver", "en-US")).toBe("01:00\u201307:00 PST");
  });
  it("is just the label in the device's zone", () => {
    const best = {
      timeZone: "America/Denver",
      window: { start: Date.parse("2026-03-08T09:00:00Z"), end: Date.parse("2026-03-08T14:00:00Z") },
    };
    expect(windowText(best, "America/Denver", "en-US")).toBe("03:00\u201308:00");
  });
});
