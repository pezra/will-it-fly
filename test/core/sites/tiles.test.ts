import { describe, expect, it } from "vitest";
import { distanceM, offset } from "../../../src/core/sites/coordinate";
import type { Coordinate } from "../../../src/core/sites/site";
import { cellOf, cellsNear } from "../../../src/core/sites/tiles";
import { METERS_PER_MILE } from "../../../src/core/units";

const at = (latitude: number, longitude: number): Coordinate => ({ latitude, longitude });

/** A small seeded PRNG, so the property check is the same on every run. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("cellOf", () => {
  it("namesTheSouthWestCorner", () => {
    expect(cellOf(at(39.7, -105.2))).toBe("n38w106");
    expect(cellOf(at(-3.4, -76.5))).toBe("s04w078");
    expect(cellOf(at(0, 0))).toBe("n00e000");
  });

  it("putsLatitudeEdgesInTheCellAboveThem", () => {
    expect(cellOf(at(38.0, 10))).toBe("n38e010");
    expect(cellOf(at(37.9999, 10))).toBe("n36e010");
    expect(cellOf(at(-4.0, 10))).toBe("s04e010");
    expect(cellOf(at(-3.9, 10))).toBe("s04e010");
    expect(cellOf(at(-0.1, 10))).toBe("s02e010");
  });

  it("putsLongitudeEdgesInTheCellEastOfThem", () => {
    expect(cellOf(at(10, -106.0))).toBe("n10w106");
    expect(cellOf(at(10, -105.9999))).toBe("n10w106");
    expect(cellOf(at(10, -106.0001))).toBe("n10w108");
    expect(cellOf(at(10, 0.0))).toBe("n10e000");
    expect(cellOf(at(10, -0.1))).toBe("n10w002");
  });

  it("wrapsTheAntimeridianIntoTheWestmostCell", () => {
    expect(cellOf(at(10, 180))).toBe("n10w180");
    expect(cellOf(at(10, -180))).toBe("n10w180");
    expect(cellOf(at(10, 179.9999))).toBe("n10e178");
    expect(cellOf(at(10, 190))).toBe("n10w170");
    expect(cellOf(at(10, -190))).toBe("n10e170");
    expect(cellOf(at(10, 540))).toBe("n10w180");
  });

  it("putsThePolesInTheTopAndBottomCells", () => {
    expect(cellOf(at(90, 10))).toBe("n88e010");
    expect(cellOf(at(-90, 10))).toBe("s90e010");
  });
});

describe("cellsNear", () => {
  it("givesOneCellForASmallRadiusInsideACell", () => {
    expect(cellsNear(at(39.0, -105.0), 5)).toEqual(["n38w106"]);
  });

  it("givesFourCellsForAStartOnACorner", () => {
    expect(cellsNear(at(38, -106), 5)).toEqual(["n36w108", "n36w106", "n38w108", "n38w106"]);
  });

  it("listsSouthToNorthThenWestToEast", () => {
    const cells = cellsNear(at(39.7, -105.2), 120);
    const sorted = [...cells].sort((a, b) => {
      const lat = (k: string) => Number(`${k[0] === "s" ? "-" : ""}${k.slice(1, 3)}`);
      const lon = (k: string) => Number(`${k[3] === "w" ? "-" : ""}${k.slice(4, 7)}`);
      return lat(a) - lat(b) || lon(a) - lon(b);
    });
    expect(cells).toEqual(sorted);
    expect(new Set(cells).size).toBe(cells.length);
  });

  it("includesBothSidesOfTheAntimeridian", () => {
    expect(cellsNear(at(10, 179.9), 20)).toEqual(["n08w180", "n08e178", "n10w180", "n10e178"]);
    expect(cellsNear(at(10, -179.9), 20)).toEqual(["n08w180", "n08e178", "n10w180", "n10e178"]);
  });

  it("clampsAtThePolesAndSpansEveryLongitudeThere", () => {
    for (const lat of [90, -90]) {
      for (const miles of [1, 50, 300, 515]) {
        const cells = cellsNear(at(lat, 33), miles);
        const lonsInTopRow = cells.filter((k) => k.slice(0, 3) === (lat > 0 ? "n88" : "s90"));
        expect(lonsInTopRow).toHaveLength(180);
        expect(cells.every((k) => /^[ns]\d\d[ew]\d\d\d$/.test(k))).toBe(true);
      }
    }
  });

  it("spansEveryLongitudeWhenTheCircleHoldsAPole", () => {
    // 89 N with a 100 mile radius (1.45 degrees) reaches the pole.
    const cells = cellsNear(at(89, 0), 100);
    expect(cells.filter((k) => k.startsWith("n88"))).toHaveLength(180);
  });

  it("neverReturnsACellBeyondThePoles", () => {
    const cells = cellsNear(at(89.5, 10), 200);
    expect(cells.every((k) => k.startsWith("n8"))).toBe(true);
  });

  it("keepsEveryPointWithinTheRadiusInAReturnedCell", () => {
    const random = mulberry32(34);
    const between = (lo: number, hi: number) => lo + random() * (hi - lo);
    for (let i = 0; i < 1000; i++) {
      const third = i % 3;
      const start =
        third === 0
          ? at(between(-80, 80), (random() < 0.5 ? 1 : -1) * between(170, 180))
          : third === 1
            ? at((random() < 0.5 ? 1 : -1) * between(80, 90), between(-180, 180))
            : at(between(-90, 90), between(-180, 180));
      const miles = between(1, 515);
      const cells = new Set(cellsNear(start, miles));
      for (let j = 0; j < 20; j++) {
        const distance = miles * METERS_PER_MILE * Math.sqrt(random()) * 0.9999;
        const point = offset(start, between(0, 360), distance);
        expect(distanceM(start, point)).toBeLessThanOrEqual(miles * METERS_PER_MILE);
        expect(
          cells.has(cellOf(point)),
          `${JSON.stringify(start)} ${miles} mi, ${JSON.stringify(point)}`,
        ).toBe(true);
      }
      // The four due-compass extremes are where a box is tightest.
      for (const bearing of [0, 90, 180, 270]) {
        const point = offset(start, bearing, miles * METERS_PER_MILE * 0.9999);
        expect(cells.has(cellOf(point)), `${JSON.stringify(start)} ${miles} mi ${bearing}`).toBe(
          true,
        );
      }
    }
  });
});
