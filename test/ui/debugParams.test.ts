import { describe, expect, it } from "vitest";
import { parseDebugParams } from "../../src/ui/debugParams";

describe("parseDebugParams", () => {
  it("is empty with no params", () => {
    expect(parseDebugParams("")).toEqual({});
  });
  it("reads routeBase", () => {
    expect(parseDebugParams("?routeBase=http://127.0.0.1:9")).toEqual({
      routeBaseURL: "http://127.0.0.1:9",
    });
  });
  it("ignores an empty routeBase or base", () => {
    expect(parseDebugParams("?routeBase=&base=")).toEqual({});
  });
  it("keeps base and routeBase separate", () => {
    expect(parseDebugParams("?base=http://a.test&routeBase=http://b.test")).toEqual({
      baseURL: "http://a.test",
      routeBaseURL: "http://b.test",
    });
  });
  it("reads now as an ISO time and ignores a bad one", () => {
    const { now, ...rest } = parseDebugParams("?now=2026-11-08T15:00:00Z");
    expect(rest).toEqual({});
    expect(now?.toString()).toBe("2026-11-08T15:00:00Z");
    expect(parseDebugParams("?now=yesterday")).toEqual({});
  });
  it("reads now with an offset as the instant it names", () => {
    // 18:30 at -07:00 is 01:30Z the next day.
    expect(parseDebugParams("?now=2026-11-08T18:30:00-07:00").now?.toString()).toBe("2026-11-09T01:30:00Z");
    expect(parseDebugParams("?now=2026-11-08T18:30:00-07:00").now?.epochMilliseconds).toBe(1_794_187_800_000);
  });
  it("ignores a now with no offset, which names no instant", () => {
    expect(parseDebugParams("?now=2026-11-08T18:30:00")).toEqual({});
  });
  it("reads a fake location only when both parts are numbers", () => {
    expect(parseDebugParams("?lat=40.015&lon=-105.27")).toEqual({
      location: { latitude: 40.015, longitude: -105.27 },
    });
    expect(parseDebugParams("?lat=40.015")).toEqual({});
    expect(parseDebugParams("?lat=&lon=-105.27")).toEqual({});
    expect(parseDebugParams("?lat=north&lon=-105.27")).toEqual({});
  });
  it("reads tz as a time zone and ignores an invalid one", () => {
    expect(parseDebugParams("?tz=Europe/Zurich")).toEqual({ tz: "Europe/Zurich" });
    expect(parseDebugParams("?tz=Mars/Base")).toEqual({});
    expect(parseDebugParams("?tz=")).toEqual({});
  });
  it("reads lang as a language tag and ignores an invalid one", () => {
    expect(parseDebugParams("?lang=de-CH")).toEqual({ lang: "de-CH" });
    expect(parseDebugParams("?lang=not a tag")).toEqual({});
    expect(parseDebugParams("?lang=")).toEqual({});
  });
  it("reads nolocation", () => {
    expect(parseDebugParams("?nolocation")).toEqual({ noLocation: true });
  });
});
