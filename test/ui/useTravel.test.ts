import { describe, expect, it } from "vitest";
import type { SiteRecommendation } from "../../src/core/recommendation/types";
import type { Site, SiteKind } from "../../src/core/sites/site";
import { appSites } from "../support/catalog";
import { startKey, withinReach } from "../../src/core/travel/driveTime";
import type { KiteMinutes, MaxHours, TravelSettings } from "../../src/ui/travelSettings";
import { EXAMPLE_PLACE, listView, offersExample, placeStart, reachMiles, resolveStart, travelCandidates } from "../../src/ui/useTravel";
import { firstLaunchCoordinate } from "../../src/core/recommendation/ranker";
import { cellOf, cellsNear } from "../../src/core/sites/tiles";
import { testLaunch, testSite } from "../support/builders";

const boulder = { latitude: 40.015, longitude: -105.27 };
const aspen = { latitude: 39.19, longitude: -106.82 };

const geolocation: TravelSettings = { start: { kind: "geolocation" }, maxHours: 2, kiteMinutes: 30 };
const place: TravelSettings = {
  start: { kind: "place", name: "Aspen", coordinate: aspen },
  maxHours: 2,
  kiteMinutes: 30,
};

describe("resolveStart", () => {
  it("prefers a chosen place over geolocation", () => {
    expect(resolveStart(place, { status: "found", coordinate: boulder })).toEqual(aspen);
  });
  it("uses a chosen place while geolocation is pending, denied or unavailable", () => {
    expect(resolveStart(place, undefined)).toEqual(aspen);
    expect(resolveStart(place, { status: "denied" })).toEqual(aspen);
    expect(resolveStart(place, { status: "unavailable" })).toEqual(aspen);
  });
  it("uses the found location when no place is chosen", () => {
    expect(resolveStart(geolocation, { status: "found", coordinate: boulder })).toEqual(boulder);
  });
  it("has no start while geolocation is pending, denied or unavailable", () => {
    expect(resolveStart(geolocation, undefined)).toBeUndefined();
    expect(resolveStart(geolocation, { status: "denied" })).toBeUndefined();
    expect(resolveStart(geolocation, { status: "unavailable" })).toBeUndefined();
  });
});

describe("placeStart", () => {
  it("stores the short name", () => {
    expect(
      placeStart({ name: "Boulder, Boulder County, Colorado, United States", coordinate: boulder }),
    ).toEqual({ kind: "place", name: "Boulder", coordinate: boulder });
  });
  it("falls back to the full name, capped, when the short name is empty", () => {
    const name = `, ${"x".repeat(200)}`;
    const start = placeStart({ name, coordinate: boulder });
    expect(start.kind === "place" && start.name).toBe(name.slice(0, 120));
  });
  it("uses a generic name when the name is blank", () => {
    const start = placeStart({ name: "  ", coordinate: boulder });
    expect(start.kind === "place" && start.name).toBe("Chosen place");
  });
  it("caps a long short name", () => {
    const start = placeStart({ name: "y".repeat(200), coordinate: boulder });
    expect(start.kind === "place" && start.name.length).toBe(120);
  });
});

describe("EXAMPLE_PLACE", () => {
  it("is stored as Boulder", () => {
    expect(placeStart(EXAMPLE_PLACE)).toEqual({
      kind: "place",
      name: "Boulder",
      coordinate: EXAMPLE_PLACE.coordinate,
    });
  });
  it("has a catalog site with a launch within an hour's straight-line reach", async () => {
    const sites = appSites().filter((s) => s.launches.length > 0);
    expect(withinReach(sites, EXAMPLE_PLACE.coordinate, 1).length).toBeGreaterThan(0);
  });
});

describe("offersExample", () => {
  it("offers the example with no start", () => {
    expect(offersExample({ stage: "needsStart", loaded: false, missing: 0, shownCount: 0, failedCells: 0 })).toBe(true);
  });
  it("offers the example when routing is done and nothing is in range", () => {
    expect(offersExample({ stage: "ready", loaded: true, missing: 0, shownCount: 0, failedCells: 0 })).toBe(true);
  });
  it("waits while the forecast loads", () => {
    expect(offersExample({ stage: "ready", loaded: false, missing: 0, shownCount: 0, failedCells: 0 })).toBe(false);
  });
  it("waits while locating or routing", () => {
    expect(offersExample({ stage: "locating", loaded: true, missing: 0, shownCount: 0, failedCells: 0 })).toBe(false);
    expect(offersExample({ stage: "routing", loaded: true, missing: 0, shownCount: 0, failedCells: 0 })).toBe(false);
  });
  it("doesn't offer it while in-range sites are still loading", () => {
    expect(offersExample({ stage: "ready", loaded: true, missing: 2, shownCount: 0, failedCells: 0 })).toBe(false);
  });
  it("waits while sites load", () => {
    expect(offersExample({ stage: "loadingSites", loaded: true, missing: 0, shownCount: 0, failedCells: 0 })).toBe(false);
  });
  it("doesn't offer it when some cells failed, since no site in range isn't known", () => {
    expect(offersExample({ stage: "ready", loaded: true, missing: 0, shownCount: 0, failedCells: 1 })).toBe(false);
    expect(offersExample({ stage: "ready", loaded: true, missing: 0, shownCount: 0, failedCells: 3 })).toBe(false);
  });
  it("still offers it with no start when cells failed", () => {
    expect(offersExample({ stage: "needsStart", loaded: false, missing: 0, shownCount: 0, failedCells: 2 })).toBe(true);
  });
  it("doesn't offer it when sites are shown", () => {
    expect(offersExample({ stage: "ready", loaded: true, missing: 0, shownCount: 3, failedCells: 0 })).toBe(false);
  });
});

describe("startKey", () => {
  it("is stable under float noise", () => {
    expect(startKey({ latitude: 40.0123, longitude: -105.2712 })).toBe(
      startKey({ latitude: 40.0123000001, longitude: -105.2711999999 }),
    );
    expect(startKey({ latitude: 40.0123, longitude: -105.2712 })).toBe("40.01,-105.27");
  });
  it("changes when the start moves more than the rounding step", () => {
    expect(startKey({ latitude: 40.0123, longitude: -105.2712 })).not.toBe(
      startKey({ latitude: 40.0323, longitude: -105.2712 }),
    );
  });
});

/** A site of `kind` whose launch is `northDeg` degrees of latitude north of Boulder (about 69 mi each). */
function siteNorth(id: string, kind: SiteKind, northDeg: number): Site {
  const coordinate = { latitude: boulder.latitude + northDeg, longitude: boulder.longitude };
  return testSite({ id, kind, launches: [testLaunch({ id: `${id}/launch`, coordinate })] });
}

/**
 * Straight-line miles from Boulder: fly-near 14, kite-near 7, fly-far 138, kite-mid 28, kite-far
 * 69. The prefilter allows 80 mph, so 15 min reaches 20 mi, 30 min 40 mi, 1 h 80 mi and 2 h 160 mi.
 */
const CATALOG: readonly Site[] = [
  siteNorth("fly-near", "flying", 0.2),
  siteNorth("kite-near", "kiting", 0.1),
  siteNorth("fly-far", "flying", 2),
  siteNorth("kite-mid", "kiting", 0.4),
  siteNorth("kite-far", "kiting", 1),
];

function radii(maxHours: MaxHours, kiteMinutes: KiteMinutes): TravelSettings {
  return { start: { kind: "geolocation" }, maxHours, kiteMinutes };
}

function ids(sites: readonly { id: string }[]): string[] {
  return sites.map((s) => s.id);
}

describe("travelCandidates", () => {
  it("keeps only the mode's kind, in catalog order", () => {
    expect(ids(travelCandidates(CATALOG, "flying", boulder, radii(2, 60)))).toEqual(["fly-near", "fly-far"]);
    expect(ids(travelCandidates(CATALOG, "kiting", boulder, radii(2, 60)))).toEqual([
      "kite-near",
      "kite-mid",
      "kite-far",
    ]);
  });
  it("uses the mode's own radius", () => {
    expect(ids(travelCandidates(CATALOG, "flying", boulder, radii(1, 60)))).toEqual(["fly-near"]);
    expect(ids(travelCandidates(CATALOG, "kiting", boulder, radii(4, 30)))).toEqual(["kite-near", "kite-mid"]);
    expect(ids(travelCandidates(CATALOG, "kiting", boulder, radii(4, 15)))).toEqual(["kite-near"]);
  });
  it("gives nothing when no site of the kind is within reach", () => {
    expect(travelCandidates(CATALOG, "kiting", aspen, radii(4, 60))).toEqual([]);
    expect(travelCandidates([], "flying", boulder, radii(4, 60))).toEqual([]);
  });
});

describe("listView", () => {
  const byId = (id: string): Site => CATALOG.find((s) => s.id === id) ?? testSite();
  const rec = (id: string): SiteRecommendation => ({ site: byId(id), call: "noGo", launches: [] });
  // In rank order, as `applyTravel` gives them.
  const shown = [rec("kite-mid"), rec("fly-far"), rec("kite-near")];

  it("shows only the mode's kind, in rank order", () => {
    expect(ids(listView(shown, "kiting").map((r) => r.site))).toEqual(["kite-mid", "kite-near"]);
    expect(ids(listView(shown, "flying").map((r) => r.site))).toEqual(["fly-far"]);
  });
  it("is empty when nothing is shown", () => {
    expect(listView([], "kiting")).toEqual([]);
  });
});

describe("reachMiles", () => {
  it("is 80 mph for the drive's minutes", () => {
    expect(reachMiles(15)).toBe(20);
    expect(reachMiles(60)).toBe(80);
    expect(reachMiles(240)).toBe(320);
  });
  it("gives cells that hold every candidate at every radius, from Denver and Reno", () => {
    const starts = [
      { latitude: 39.74, longitude: -104.99 },
      { latitude: 39.53, longitude: -119.81 },
    ];
    for (const start of starts) {
      for (const [mode, minutes] of [["flying", 60], ["flying", 240], ["kiting", 15], ["kiting", 60]] as const) {
        const settings = mode === "flying" ? radii((minutes / 60) as MaxHours, 30) : radii(2, minutes as KiteMinutes);
        const cells = new Set(cellsNear(start, reachMiles(minutes)));
        for (const site of travelCandidates(appSites(), mode, start, settings)) {
          const first = firstLaunchCoordinate(site);
          if (first !== undefined) expect(cells.has(cellOf(first)), site.id).toBe(true);
        }
      }
    }
  });
});
