import { describe, expect, it } from "vitest";
import { inRrfsArea } from "../../../src/core/forecast/rrfsArea";

const at = (latitude: number, longitude: number) => ({ latitude, longitude });

describe("inRrfsArea", () => {
  // Probed against Open-Meteo's ncep_rrfs_conus on 2026-12-05.
  it.each([
    ["Glenwood", 39.55, -107.32],
    ["Vancouver", 49.3, -123.1],
    ["Calgary", 51.05, -114.07],
    ["Montreal", 45.5, -73.6],
    ["Halifax", 44.65, -63.6],
    ["Hermosillo", 29.1, -110.95],
    ["Monterrey", 25.7, -100.3],
  ])("includes %s", (_name, lat, lon) => {
    expect(inRrfsArea(at(lat, lon))).toBe(true);
  });

  it.each([
    ["Jasper", 52.9, -118.1],
    ["Edmonton", 53.5, -113.5],
    ["St. John's", 47.56, -52.7],
    ["Mexico City", 19.4, -99.1],
    ["Cancun", 21.2, -86.8],
    ["San Juan", 18.4, -66.1],
    ["Honolulu", 21.3, -157.9],
    ["Bogota", 4.6, -74.1],
    ["Los Tanques", 4.4763, -76.1535],
  ])("excludes %s", (_name, lat, lon) => {
    expect(inRrfsArea(at(lat, lon))).toBe(false);
  });

  // Edge points are computed by .plan/per-model-forecast-requests/scripts/rrfs-edges.py, half a
  // cell either side of the 5-cell inset.
  it.each([
    ["the top, inside", 51.55, -114.0, true],
    ["the top, within the inset", 51.65, -114.0, false],
    ["the west edge, inside", 33.8322, -126.9295, true],
    ["the west edge, within the inset", 33.8237, -126.9602, false],
    ["the east edge, inside", 33.8351, -68.0812, true],
    ["the east edge, within the inset", 33.8267, -68.0504, false],
    ["the south edge, inside", 24.5088, -97.4762, true],
    ["the south edge, within the inset", 24.4825, -97.4762, false],
  ])("at %s", (_name, lat, lon, expected) => {
    expect(inRrfsArea(at(lat, lon))).toBe(expected);
  });

  it("excludes the first grid cell itself", () => {
    expect(inRrfsArea(at(21.138123, -122.719528))).toBe(false);
  });
});
