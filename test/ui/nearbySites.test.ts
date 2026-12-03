import { describe, expect, it } from "vitest";
import type { Site } from "../../src/core/sites/site";
import { EMPTY_NEARBY, cellsKey, mergeNearby, nearbyView, retryNearby, unloadedCells } from "../../src/ui/nearbySites";
import type { NearbyResult, NearbyState } from "../../src/ui/nearbySites";
import { testSite } from "../support/builders";

const a = testSite({ id: "x/a" });
const b = testSite({ id: "x/b" });
const c = testSite({ id: "x/c" });
const d = testSite({ id: "x/d" });

const ok = (cell: string, ...sites: Site[]): NearbyResult["loaded"][number] => ({ cell, sites });
const bad = (cell: string, notFound = false): NearbyResult["failed"][number] => ({ cell, notFound });
const result = (loaded: NearbyResult["loaded"], failed: NearbyResult["failed"] = []): NearbyResult => ({
  loaded,
  failed,
});
const ids = (sites: readonly Site[]): string[] => sites.map((s) => s.id);

describe("mergeNearby", () => {
  it("adds loaded cells", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a), ok("n2")]));
    expect(state.loaded).toEqual({ n1: [a], n2: [] });
    expect(state.failed).toEqual({});
  });

  it("merges results that arrive out of order, an old start's after a new one's", () => {
    const newStart = mergeNearby(EMPTY_NEARBY, result([ok("n2", b)]));
    const both = mergeNearby(newStart, result([ok("n1", a), ok("n2", b)]));
    expect(nearbyView(both, ["n1", "n2"]).sites).toEqual([a, b]);
    // The old start's result adding a cell the new one doesn't need changes nothing for the new one.
    const merged = mergeNearby(newStart, result([ok("far", d)]));
    expect(nearbyView(merged, ["n2"]).sites).toEqual([b]);
    expect(nearbyView(merged, ["n2", "far"]).sites).toEqual([b, d]);
  });

  it("records failures with whether they were a 404", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2"), bad("n3", true)]));
    expect(state.failed).toEqual({ n2: { notFound: false }, n3: { notFound: true } });
  });

  it("removes a cell's failure when it loads", () => {
    const failed = mergeNearby(EMPTY_NEARBY, result([], [bad("n1")]));
    const retried = mergeNearby(failed, result([ok("n1", a)]));
    expect(retried.failed).toEqual({});
    expect(retried.loaded).toEqual({ n1: [a] });
  });

  it("ignores a failure for a cell that already loaded", () => {
    const loaded = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)]));
    const late = mergeNearby(loaded, result([], [bad("n1")]));
    expect(late).toBe(loaded);
    expect(nearbyView(late, ["n1"])).toMatchObject({ settled: true, failedCells: [] });
  });

  it("replaces a failure with the newer one", () => {
    const failed = mergeNearby(EMPTY_NEARBY, result([], [bad("n1")]));
    expect(mergeNearby(failed, result([], [bad("n1", true)])).failed).toEqual({ n1: { notFound: true } });
  });

  it("returns the same state when nothing changes", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2")]));
    expect(mergeNearby(state, result([], []))).toBe(state);
    expect(mergeNearby(state, result([], [bad("n2")]))).toBe(state);
  });

  it("does not change the state it was given", () => {
    const state: NearbyState = { loaded: { n1: [a] }, failed: { n2: { notFound: false } } };
    mergeNearby(state, result([ok("n2", b)], [bad("n3")]));
    expect(state).toEqual({ loaded: { n1: [a] }, failed: { n2: { notFound: false } } });
  });
});

describe("retryNearby", () => {
  const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2"), bad("n3", true), bad("n4")]));

  it("clears the failures of the given cells only", () => {
    const retried = retryNearby(state, ["n2", "n3"]);
    expect(retried.failed).toEqual({ n4: { notFound: false } });
    expect(retried.loaded).toEqual({ n1: [a] });
  });

  it("returns the same state when none of the cells failed", () => {
    expect(retryNearby(state, ["n1", "n9"])).toBe(state);
    expect(retryNearby(state, [])).toBe(state);
  });

  it("does not change the state it was given", () => {
    retryNearby(state, ["n2"]);
    expect(Object.keys(state.failed)).toEqual(["n2", "n3", "n4"]);
  });
});

describe("nearbyView", () => {
  it("is settled with no cells", () => {
    expect(nearbyView(EMPTY_NEARBY, [])).toEqual({ settled: true, sites: [], failedCells: [], notFound: false });
  });

  it("is not settled while any cell is neither loaded nor failed", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2")]));
    expect(nearbyView(state, ["n1", "n2", "n3"]).settled).toBe(false);
    expect(nearbyView(EMPTY_NEARBY, ["n1"]).settled).toBe(false);
  });

  it("is settled when every cell is loaded or failed, with the loaded sites sorted by id", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n2", c, a), ok("n1", b)], [bad("n3")]));
    expect(nearbyView(state, ["n1", "n2", "n3"])).toEqual({
      settled: true,
      sites: [a, b, c],
      failedCells: ["n3"],
      notFound: false,
    });
  });

  it("is settled with every cell failed, and has no sites", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([], [bad("n1"), bad("n2")]));
    expect(nearbyView(state, ["n1", "n2"])).toEqual({
      settled: true,
      sites: [],
      failedCells: ["n1", "n2"],
      notFound: false,
    });
  });

  it("says notFound when any failed cell was a 404", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([], [bad("n1"), bad("n2", true)]));
    expect(nearbyView(state, ["n1", "n2"]).notFound).toBe(true);
    expect(nearbyView(state, ["n1"]).notFound).toBe(false);
  });

  it("is limited to the current cells", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a), ok("n2", b)], [bad("n3", true)]));
    expect(ids(nearbyView(state, ["n1"]).sites)).toEqual(["x/a"]);
    expect(nearbyView(state, ["n1"])).toMatchObject({ failedCells: [], notFound: false });
    expect(nearbyView(state, ["n2", "n3"])).toMatchObject({ failedCells: ["n3"], notFound: true });
  });

  it("is settled at once when the radius narrows to a subset of loaded cells", () => {
    const wide = ["n1", "n2", "n3"];
    const state = mergeNearby(EMPTY_NEARBY, result(wide.map((cell) => ok(cell))));
    expect(nearbyView(state, wide).settled).toBe(true);
    expect(nearbyView(state, ["n2"]).settled).toBe(true);
  });

  it("is not settled, and has no partial note, when a start returns to a cell that failed earlier", () => {
    const failedEarlier = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2")]));
    expect(nearbyView(failedEarlier, ["n1", "n2"])).toMatchObject({ settled: true, failedCells: ["n2"] });
    // The load effect clears the failures of the cells it is about to fetch.
    const retrying = retryNearby(failedEarlier, ["n2"]);
    expect(nearbyView(retrying, ["n1", "n2"])).toMatchObject({ settled: false, failedCells: [], notFound: false });
    const done = mergeNearby(retrying, result([ok("n2", b)]));
    expect(nearbyView(done, ["n1", "n2"])).toMatchObject({ settled: true, failedCells: [] });
  });
});

describe("cellsKey", () => {
  it("is the same for the same cells in any order", () => {
    expect(cellsKey(["n2", "n1", "n3"])).toBe(cellsKey(["n3", "n1", "n2"]));
    expect(cellsKey(["n2", "n1"])).toBe("n1,n2");
  });
  it("differs for different cells", () => {
    expect(cellsKey(["n1"])).not.toBe(cellsKey(["n1", "n2"]));
    expect(cellsKey([])).toBe("");
  });
  it("does not reorder its argument", () => {
    const cells = ["n2", "n1"];
    cellsKey(cells);
    expect(cells).toEqual(["n2", "n1"]);
  });
});

describe("unloadedCells", () => {
  it("is the cells not loaded, failed ones included, in the order given", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a)], [bad("n2")]));
    expect(unloadedCells(state, ["n3", "n2", "n1"])).toEqual(["n3", "n2"]);
  });
  it("is empty when every cell is loaded, so narrowing the radius loads nothing", () => {
    const state = mergeNearby(EMPTY_NEARBY, result([ok("n1", a), ok("n2", b)]));
    expect(unloadedCells(state, ["n1"])).toEqual([]);
    expect(unloadedCells(state, [])).toEqual([]);
  });
});
