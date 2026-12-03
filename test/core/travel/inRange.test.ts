import { describe, expect, it } from "vitest";
import type { RecommendationResult } from "../../../src/core/recommendation/types";
import type { Coordinate, Site } from "../../../src/core/sites/site";
import type { TravelTimes } from "../../../src/core/travel/applyTravel";
import { startKey, withinReach } from "../../../src/core/travel/driveTime";
import type { DriveTime } from "../../../src/core/travel/driveTime";
import {
  containsSites,
  missingSiteIds,
  inRangeIds,
  mergeTimes,
  missingDestinations,
  routeDestinations,
  travelStage,
  wantedSiteIds,
  weatherLoadKey,
} from "../../../src/core/travel/inRange";
import type { TravelStage } from "../../../src/core/travel/inRange";
import { SECONDS_PER_HOUR } from "../../../src/core/units";
import { testLaunch, testSite } from "../../support/builders";
import { date, instant } from "../../support/time";

const START: Coordinate = { latitude: 40.015, longitude: -105.27 };
const OTHER_START: Coordinate = { latitude: 39.19, longitude: -106.82 };
const HOUR = SECONDS_PER_HOUR;

function siteAt(id: string, coordinate: Coordinate): Site {
  return testSite({ id, launches: [testLaunch({ id: `${id}/main`, coordinate })] });
}

/** Straight-line miles north of START, roughly. */
function north(miles: number): Coordinate {
  return { latitude: START.latitude + miles / 69, longitude: START.longitude };
}

const near = siteAt("near", north(20));
const mid = siteAt("mid", north(120));
const far = siteAt("far", north(300));
const noLaunch = testSite({ id: "none", launches: [] });

function routed(entries: Record<string, number>): Map<string, DriveTime> {
  return new Map(Object.entries(entries).map(([id, h]) => [id, { seconds: h * HOUR, source: "route" }]));
}

function timesAt(start: Coordinate, entries: Record<string, number>): TravelTimes {
  return { startKey: startKey(start), times: routed(entries) };
}

const ids = (sites: readonly { id: string }[]): string[] => sites.map((s) => s.id);

describe("inRangeIds", () => {
  it("keepsCandidatesWithinTheLimitInCandidateOrder", () => {
    const t = routed({ near: 0.5, mid: 1.5, far: 3 });
    expect(inRangeIds([far, near, mid], t, 2 * HOUR)).toEqual(["near", "mid"]);
  });

  it("includesATimeExactlyAtTheLimitAndExcludesOneSecondOver", () => {
    const t = new Map<string, DriveTime>([
      ["near", { seconds: 2 * HOUR, source: "route" }],
      ["mid", { seconds: 2 * HOUR + 1, source: "estimate" }],
    ]);
    expect(inRangeIds([near, mid], t, 2 * HOUR)).toEqual(["near"]);
  });

  it("leavesOutACandidateWithNoTime", () => {
    expect(inRangeIds([near, mid], routed({ near: 0.5 }), 4 * HOUR)).toEqual(["near"]);
  });

  it("alwaysIncludesASiteWithNoLaunch", () => {
    expect(inRangeIds([noLaunch], new Map(), HOUR)).toEqual(["none"]);
  });

  it("comesBackNearestFirstWhenCandidatesAreOutOfCatalogOrder", () => {
    const t = routed({ near: 0.5, mid: 1.5, far: 3 });
    expect(inRangeIds([far, near, mid], t, 4 * HOUR)).toEqual(["near", "mid", "far"]);
  });

  it("keepsCatalogOrderForATie", () => {
    const a = siteAt("a", north(30));
    const b = siteAt("b", north(31));
    const t = routed({ a: 1, b: 1 });
    expect(inRangeIds([b, a], t, 2 * HOUR)).toEqual(["b", "a"]);
    expect(inRangeIds([a, b], t, 2 * HOUR)).toEqual(["a", "b"]);
  });

  it("putsASiteWithNoLaunchLast", () => {
    const t = routed({ near: 1, mid: 0.5 });
    expect(inRangeIds([noLaunch, near, mid], t, 2 * HOUR)).toEqual(["mid", "near", "none"]);
  });

  it("gives the same weatherLoadKey for the reordered ids", () => {
    const t = routed({ near: 0.5, mid: 1.5, far: 3 });
    const reordered = inRangeIds([far, near, mid], t, 4 * HOUR);
    expect(weatherLoadKey(undefined, "ecmwf", reordered)).toBe(
      weatherLoadKey(undefined, "ecmwf", ["far", "near", "mid"]),
    );
  });
});

describe("travelStage", () => {
  const stage = (o: Partial<Parameters<typeof travelStage>[0]>): TravelStage =>
    travelStage({
      start: START,
      locationPending: false,
      sitesSettled: true,
      candidates: [near],
      times: undefined,
      ...o,
    });

  it("needsAStartWhenThereIsNoneAndNoLocationIsComing", () => {
    expect(stage({ start: undefined })).toBe("needsStart");
  });

  it("isLocatingWhileTheLocationIsPendingAndThereIsNoStart", () => {
    expect(stage({ start: undefined, locationPending: true })).toBe("locating");
  });

  it("aStartWinsOverAPendingLocation", () => {
    expect(stage({ locationPending: true, times: timesAt(START, { near: 1 }) })).toBe("ready");
  });

  it("isLoadingSitesWhileTheSitesNearTheStartAreOnTheirWay", () => {
    expect(stage({ sitesSettled: false, candidates: undefined })).toBe("loadingSites");
    expect(stage({ sitesSettled: false, locationPending: true })).toBe("loadingSites");
  });

  it("isLoadingSitesEvenWithTimesForTheStart", () => {
    expect(stage({ sitesSettled: false, times: timesAt(START, { near: 1 }) })).toBe("loadingSites");
  });

  it("aMissingStartComesBeforeLoadingSites", () => {
    expect(stage({ start: undefined, sitesSettled: false })).toBe("needsStart");
    expect(stage({ start: undefined, sitesSettled: false, locationPending: true })).toBe("locating");
  });

  it("isRoutingWithSettledSitesButNoCandidatesYet", () => {
    expect(stage({ candidates: undefined, times: timesAt(START, { near: 1 }) })).toBe("routing");
  });

  it("isRoutingWithNoTimesOrTimesForAnotherStart", () => {
    expect(stage({ times: undefined })).toBe("routing");
    expect(stage({ times: timesAt(OTHER_START, { near: 1 }) })).toBe("routing");
  });

  it("isRoutingWhileACandidateHasNoTime", () => {
    expect(stage({ candidates: [near, mid], times: timesAt(START, { near: 1 }) })).toBe("routing");
  });

  it("isReadyWhenEveryCandidateHasATime", () => {
    expect(stage({ candidates: [near, mid], times: timesAt(START, { near: 1, mid: 2 }) })).toBe("ready");
  });

  it("aSiteWithNoLaunchNeedsNoTime", () => {
    expect(stage({ candidates: [noLaunch], times: timesAt(START, {}) })).toBe("ready");
  });

  it("noCandidatesIsReadyOnceTheStartHasItsMap", () => {
    expect(stage({ candidates: [], times: undefined })).toBe("routing");
    expect(stage({ candidates: [], times: timesAt(START, {}) })).toBe("ready");
  });

  it("narrowingStaysReadyWithASubsetOfTheIds", () => {
    const sites = [near, mid, far];
    const t = timesAt(START, { near: 0.5, mid: 2.5 });
    const wide = withinReach(sites, START, 3);
    const narrow = withinReach(sites, START, 2);
    expect(ids(wide)).toEqual(["near", "mid"]);
    expect(stage({ candidates: wide, times: t })).toBe("ready");
    expect(stage({ candidates: narrow, times: t })).toBe("ready");
    expect(inRangeIds(narrow, t.times, 2 * HOUR)).toEqual(["near"]);
    expect(inRangeIds(wide, t.times, 3 * HOUR)).toEqual(["near", "mid"]);
  });

  it("wideningToASupersetIsRoutingUntilTheNewIdsArrive", () => {
    const sites = [near, mid, far];
    let t = timesAt(START, { near: 0.5, mid: 2.5 });
    const wider = withinReach(sites, START, 3);
    const widest = withinReach(sites, START, 4);
    expect(ids(widest)).toEqual(["near", "mid", "far"]);
    expect(stage({ candidates: wider, times: t })).toBe("ready");
    expect(stage({ candidates: widest, times: t })).toBe("routing");
    t = mergeTimes(t, startKey(START), routed({ far: 3.5 }));
    expect(stage({ candidates: widest, times: t })).toBe("ready");
  });
});

describe("wantedSiteIds", () => {
  const stages: TravelStage[] = ["needsStart", "locating", "loadingSites", "routing", "ready"];

  it("aSitePageWantsItsOwnSiteAtEveryStage", () => {
    for (const stage of stages) {
      expect(wantedSiteIds({ page: "site", routeSiteId: "far", stage, inRangeIds: ["near"] })).toEqual([
        "far",
      ]);
    }
  });

  it("theListWantsTheInRangeIdsOnlyWhenReady", () => {
    for (const stage of stages) {
      const wanted = wantedSiteIds({ page: "list", routeSiteId: undefined, stage, inRangeIds: ["near"] });
      expect(wanted).toEqual(stage === "ready" ? ["near"] : undefined);
    }
  });

  it("theListWithNoStartWantsNothing", () => {
    expect(
      wantedSiteIds({ page: "list", routeSiteId: undefined, stage: "needsStart", inRangeIds: [] }),
    ).toBeUndefined();
  });

  it("aReadyListWithNothingInRangeWantsNoSites", () => {
    expect(wantedSiteIds({ page: "list", routeSiteId: undefined, stage: "ready", inRangeIds: [] })).toEqual(
      [],
    );
  });
});

describe("weatherLoadKey", () => {
  it("isTheSameInAnyIdOrder", () => {
    expect(weatherLoadKey(undefined, "ecmwf", ["b", "a", "c"])).toBe(
      weatherLoadKey(undefined, "ecmwf", ["c", "b", "a"]),
    );
  });

  it("differsByDayAndBySet", () => {
    expect(weatherLoadKey(undefined, "ecmwf", ["a"])).not.toBe(weatherLoadKey(date("2026-11-09"), "ecmwf", ["a"]));
    expect(weatherLoadKey(undefined, "ecmwf", ["a"])).not.toBe(weatherLoadKey(undefined, "ecmwf", ["a", "b"]));
    expect(weatherLoadKey(undefined, "ecmwf", ["a,b"])).not.toBe(weatherLoadKey(undefined, "ecmwf", ["a", "b"]));
  });

  it("differsByModel", () => {
    expect(weatherLoadKey(undefined, "ecmwf", ["a"])).not.toBe(weatherLoadKey(undefined, "rrfs", ["a"]));
    expect(weatherLoadKey(date("2026-11-09"), "rrfs", ["b", "a"])).toBe(weatherLoadKey(date("2026-11-09"), "rrfs", ["a", "b"]));
  });

  it("keepsItsTextFormatAndTreatsEqualDaysAlike", () => {
    expect(weatherLoadKey(date("2026-11-09"), "rrfs", ["b", "a"])).toBe('["2026-11-09","rrfs",["a","b"]]');
    expect(weatherLoadKey(undefined, "ecmwf", ["a"])).toBe('[null,"ecmwf",["a"]]');
  });

  it("doesNotReorderItsInput", () => {
    const input = ["b", "a"];
    weatherLoadKey(undefined, "ecmwf", input);
    expect(input).toEqual(["b", "a"]);
  });
});

describe("missingDestinations and mergeTimes", () => {
  const key = startKey(START);

  it("asksForEveryCandidateWithALaunchWhenNothingIsKnown", () => {
    expect(ids(missingDestinations([near, noLaunch, mid], undefined, key))).toEqual(["near", "mid"]);
    expect(routeDestinations([near])).toEqual([{ id: "near", coordinate: north(20) }]);
  });

  it("asksOnlyForCandidatesTheStartHasNoTimeFor", () => {
    const t = timesAt(START, { near: 1 });
    expect(ids(missingDestinations([near, mid], t, key))).toEqual(["mid"]);
    expect(missingDestinations([near], t, key)).toEqual([]);
  });

  it("asksForEverythingAgainForAnotherStart", () => {
    const t = timesAt(OTHER_START, { near: 1, mid: 1 });
    expect(ids(missingDestinations([near, mid], t, key))).toEqual(["near", "mid"]);
  });

  it("mergesIntoTheSameStartAndReplacesAnotherStart", () => {
    const merged = mergeTimes(timesAt(START, { near: 1 }), key, routed({ mid: 2 }));
    expect(merged.startKey).toBe(key);
    expect([...merged.times.keys()]).toEqual(["near", "mid"]);
    const replaced = mergeTimes(timesAt(OTHER_START, { near: 1 }), key, routed({ mid: 2 }));
    expect(replaced.startKey).toBe(key);
    expect([...replaced.times.keys()]).toEqual(["mid"]);
  });

  it("returnsTheSameObjectWhenNothingIsAdded", () => {
    const t = timesAt(START, { near: 1 });
    expect(mergeTimes(t, key, new Map())).toBe(t);
    expect(mergeTimes(undefined, key, new Map())).toEqual({ startKey: key, times: new Map() });
  });

  it("doesNotChangeItsInputs", () => {
    const t = timesAt(START, { near: 1 });
    const fetched = routed({ mid: 2 });
    mergeTimes(t, key, fetched);
    expect([...t.times.keys()]).toEqual(["near"]);
    expect([...fetched.keys()]).toEqual(["mid"]);
  });
});

describe("containsSites", () => {
  const result = (...sites: Site[]): RecommendationResult => ({
    model: "ecmwf",
    day: date("2026-11-07"),
    today: date("2026-11-07"),
    dayOver: false,
    fetchedAt: instant("2026-11-07T18:00Z"),
    fallback: undefined,
    sites: sites.map((site) => ({ site, call: "noGo", launches: [] })),
  });

  it("isTrueForASubsetAndFalseWhenAnIdIsMissing", () => {
    expect(containsSites(result(near, mid), ["mid"])).toBe(true);
    expect(containsSites(result(near, mid), [])).toBe(true);
    expect(containsSites(result(near), ["near", "mid"])).toBe(false);
  });

  it("listsTheMissingIdsInTheOrderAsked", () => {
    expect(missingSiteIds(result(near), ["mid", "near", "far"])).toEqual(["mid", "far"]);
    expect(missingSiteIds(result(near, mid), ["mid"])).toEqual([]);
  });
});
