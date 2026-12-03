import { afterEach, describe, expect, it, vi } from "vitest";
import { UNIT_SETTINGS_KEY, loadUnits, localeUnits, saveUnits } from "../../src/ui/unitSettings";
import { mapStore } from "../support/builders";

afterEach(() => vi.restoreAllMocks());

describe("localeUnits", () => {
  it.each(["en-US", "es-US", "en-LR", "my-MM"])("is imperial for %s", (tag) => {
    expect(localeUnits(tag)).toBe("imperial");
  });

  it.each(["en-GB", "de-CH", "fr-FR", "en-IN"])("is metric for %s", (tag) => {
    expect(localeUnits(tag)).toBe("metric");
  });

  it("takes a language's likely region when the tag names none", () => {
    expect(localeUnits("en")).toBe("imperial");
    expect(localeUnits("de")).toBe("metric");
  });

  it("is imperial for a missing or invalid tag", () => {
    expect(localeUnits(undefined)).toBe("imperial");
    expect(localeUnits("not a tag!")).toBe("imperial");
  });
});

describe("loadUnits and saveUnits", () => {
  it("follows the locale when nothing is saved", () => {
    expect(loadUnits(mapStore(), "de-CH")).toBe("metric");
    expect(loadUnits(mapStore(), "en-US")).toBe("imperial");
  });

  it("round-trips each system, whatever the locale", () => {
    for (const units of ["imperial", "metric"] as const) {
      const store = mapStore();
      saveUnits(store, units);
      expect(loadUnits(store, "en-US")).toBe(units);
      expect(loadUnits(store, "de-CH")).toBe(units);
    }
  });

  it("writes JSON under the literal versioned key", () => {
    const map = new Map<string, string>();
    saveUnits(mapStore(map), "metric");
    expect(UNIT_SETTINGS_KEY).toBe("willItFly.units.v1");
    expect(map.get("willItFly.units.v1")).toBe('"metric"');
  });

  it.each([
    ["unquoted", "metric"],
    ["upper case", '"METRIC"'],
    ["an unknown system", '"furlongs"'],
    ["null", "null"],
    ["a number", "42"],
    ["an object", '{"units":"metric"}'],
    ["empty text", ""],
  ])("reads %s as the locale's units", (_name, text) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = mapStore(new Map([[UNIT_SETTINGS_KEY, text]]));
    expect(loadUnits(store, "en-US")).toBe("imperial");
    expect(loadUnits(store, "de-CH")).toBe("metric");
  });

  it("logs a failed write instead of throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = { ...mapStore(), set: () => { throw new Error("full"); } };
    expect(() => saveUnits(store, "metric")).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
  });
});
