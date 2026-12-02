import { describe, expect, it } from "vitest";
import { nextZone, resolveDeviceZone, windowText, zoneSuffix } from "../../src/ui/timeZone";
import { zdt } from "../support/time";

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
  const jan = (zone: string) => zdt("2026-01-15T18:00:00Z", zone);
  const jul = (zone: string) => zdt("2026-07-15T18:00:00Z", zone);
  it("is empty in the device's zone", () => {
    expect(zoneSuffix(jan("America/Denver"), "America/Denver", "en-US")).toBe("");
  });
  it("is empty when the device names the same zone another way", () => {
    // Open-Meteo gives current names; a device may report an older one, or ?tz another case.
    expect(zoneSuffix(jan("Asia/Kolkata"), "Asia/Calcutta", "en-US")).toBe("");
    expect(zoneSuffix(jan("America/Indiana/Indianapolis"), "America/Indianapolis", "en-US")).toBe("");
    expect(zoneSuffix(jan("America/Denver"), "america/denver", "en-US")).toBe("");
  });
  it("names the time's zone when another zone has the same offset", () => {
    expect(zoneSuffix(jan("America/Phoenix"), "America/Denver", "en-US")).toBe(" MST");
  });
  it("names the time's zone when it differs", () => {
    expect(zoneSuffix(jan("America/Los_Angeles"), "America/Denver", "en-US")).toBe(" PST");
    expect(zoneSuffix(jul("America/Los_Angeles"), "America/Denver", "en-US")).toBe(" PDT");
  });
});

describe("windowText", () => {
  /** 09:00Z to 14:00Z on 2026-03-08, in `zone`. */
  const windowIn = (zone: string) => ({ start: zdt("2026-03-08T09:00:00Z", zone), end: zdt("2026-03-08T14:00:00Z", zone) });
  it("names the zone from the window's start, not its end", () => {
    // DST begins in Los Angeles at 10:00Z: the start is 01:00 PST, the end 07:00 PDT.
    expect(windowText(windowIn("America/Los_Angeles"), "America/Denver", "en-US")).toBe("01:00\u201307:00 PST");
  });
  it("is just the label in the device's zone", () => {
    expect(windowText(windowIn("America/Denver"), "America/Denver", "en-US")).toBe("03:00\u201308:00");
  });
  it("takes the zone from the window", () => {
    // The same instants read in Denver, and labeled, for a device in Los Angeles.
    expect(windowText(windowIn("America/Denver"), "America/Los_Angeles", "en-US")).toBe("03:00\u201308:00 MDT");
  });
});

describe("nextZone", () => {
  it("returns the new zone when the device's zone changed", () => {
    expect(nextZone("America/Denver", undefined, "America/Los_Angeles")).toBe("America/Los_Angeles");
  });
  it("returns the current zone itself for the same zone under another name", () => {
    const current = "Asia/Kolkata";
    expect(nextZone(current, undefined, "Asia/Calcutta")).toBe(current);
    expect(nextZone("America/Denver", undefined, "america/denver")).toBe("America/Denver");
  });
  it("is pinned by a valid debug zone, whatever the device resolved", () => {
    expect(nextZone("Europe/Zurich", "Europe/Zurich", "America/Denver")).toBe("Europe/Zurich");
  });
  it("falls back to UTC for an invalid resolved zone", () => {
    expect(nextZone("America/Denver", undefined, "Mars/Base")).toBe("UTC");
    expect(nextZone("America/Denver", undefined, undefined)).toBe("UTC");
  });
});
