import { describe, expect, it } from "vitest";
import { resolveDeviceZone } from "../../src/ui/timeZone";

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
