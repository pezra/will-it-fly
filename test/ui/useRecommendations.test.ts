import { describe, expect, it } from "vitest";
import type { ModelName } from "../../src/core/scoring/hourEvaluator";
import type { RecommendationResult } from "../../src/core/recommendation/types";
import type { SiteKind } from "../../src/core/sites/site";
import type { FetchFailureKind } from "../../src/core/forecast/fetchFailure";
import {
  afterLoad,
  autoRetries,
  autoRetryDue,
  droppedState,
  failedState,
  loadDecision,
  MAX_AUTO_RETRIES,
  nextHold,
  progressApplies,
  RATE_LIMIT_HOLD_MS,
  pendingState,
  resumeAction,
  visibleState,
} from "../../src/ui/useRecommendations";
import type { Hold, LoadOutcome, PendingLoad, RecommendationsState } from "../../src/ui/useRecommendations";
import { testSite } from "../support/builders";
import { date } from "../support/time";

// The states and pending loads below build their day afresh each time, so every comparison with
// `DAY` is between separately built equal dates, as between a route's day and a loaded one.
const DAY_TEXT = "2026-11-10";
const DAY = date(DAY_TEXT);
const OTHER_DAY = date("2026-11-11");

function result(model: ModelName, ids: readonly string[]): RecommendationResult {
  return {
    model,
    day: date(DAY_TEXT),
    today: date("2026-11-09"),
    dayOver: false,
    fetchedAt: Temporal.Instant.fromEpochMilliseconds(0),
    fallback: undefined,
    sites: ids.map((id) => ({ site: testSite({ id }), call: "noGo", launches: [] })),
  };
}

function loaded(
  model: ModelName,
  ids: readonly string[],
  extra: {
    requested?: Temporal.PlainDate | undefined;
    mode?: SiteKind | undefined;
    refreshing?: boolean;
    refreshError?: string;
    loading?: readonly string[];
  } = {},
): RecommendationsState {
  const { refreshing = false, refreshError, loading } = extra;
  // `requested: undefined` is the default day, not "use DAY", and `mode: undefined` a site page's load.
  const requested = "requested" in extra ? extra.requested : date(DAY_TEXT);
  const mode = "mode" in extra ? extra.mode : "flying";
  const state: RecommendationsState = { status: "loaded", requested, mode, result: result(model, ids), refreshing };
  return {
    ...state,
    // Every failure in these tests is a network one.
    ...(refreshError === undefined ? {} : { refreshError: { message: refreshError, kind: "network" as const } }),
    ...(loading === undefined ? {} : { loading }),
  };
}

function pending(
  model: ModelName,
  ids: readonly string[],
  day: Temporal.PlainDate | undefined = date(DAY_TEXT),
  mode: SiteKind | undefined = "flying",
): PendingLoad {
  return { day, model, mode, ids };
}

const LOADING: RecommendationsState = { status: "loading" };
const FAILED: RecommendationsState = { status: "failed", message: "offline", kind: "network" };

describe("a day built separately from the loaded one", () => {
  // The route parses a new date on every hash change, and a result's is its own object.
  const routeDay = Temporal.PlainDate.from("2026-11-10");
  const prev = loaded("ecmwf", ["a", "b"], { requested: Temporal.PlainDate.from("2026-11-10") });

  it("is the same day to the result loaded for it", () => {
    expect(loadDecision(prev, routeDay, "ecmwf", "flying", ["a"], undefined)).toBe("drop");
    expect(pendingState(prev, routeDay, "ecmwf", "flying")).toStrictEqual(
      loaded("ecmwf", ["a", "b"], { refreshing: true }),
    );
    expect(visibleState(prev, routeDay, "ecmwf", "flying")).toBe(prev);
    expect(droppedState(prev, routeDay, "ecmwf", "flying")).toStrictEqual(prev);
  });

  it("is the same day to the load in flight for it", () => {
    const inFlight = pending("ecmwf", ["a", "b", "c"], Temporal.PlainDate.from("2026-11-10"));
    expect(loadDecision(prev, routeDay, "ecmwf", "flying", ["a", "b"], inFlight)).toBe("keep");
    const loadedA = loaded("ecmwf", ["a"]);
    expect(loadDecision(loadedA, routeDay, "ecmwf", "flying", ["a", "b"], inFlight)).toBe("load");
  });

  it("is still another day when it differs", () => {
    const next = Temporal.PlainDate.from("2026-11-11");
    expect(loadDecision(prev, next, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    expect(pendingState(prev, next, "ecmwf", "flying")).toStrictEqual(LOADING);
  });
});

describe("loadDecision", () => {
  it("dropsWhenTheSameDayModelAndIdsAreLoadedAndNothingIsPending", () => {
    const prev = loaded("ecmwf", ["a", "b"]);
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a", "b"], undefined)).toBe("drop");
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["b"], undefined)).toBe("drop");
  });

  it("keepsAnInFlightLoadThatCoversTheIdsForTheSameDayAndModel", () => {
    const prev = loaded("ecmwf", ["a", "b"]);
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a", "b"], pending("ecmwf", ["a", "b"]))).toBe("keep");
    // A pending load for more ids still covers.
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a"], pending("ecmwf", ["a", "b", "c"]))).toBe("keep");
  });

  it("loadsTheSameDayAndIdsForAnotherModel", () => {
    expect(loadDecision(loaded("ecmwf", ["a", "b"]), DAY, "rrfs", "flying", ["a", "b"], undefined)).toBe("load");
    expect(loadDecision(loaded("rrfs", ["a", "b"]), DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
  });

  it("loadsTheSameDayModelAndIdsForAnotherMode", () => {
    expect(loadDecision(loaded("ecmwf", ["a", "b"]), DAY, "ecmwf", "kiting", ["a", "b"], undefined)).toBe("load");
    const kite = loaded("ecmwf", ["a", "b"], { mode: "kiting" });
    expect(loadDecision(kite, DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
  });

  it("loadsAListOverASitePagesResult", () => {
    // A site page's own load has no mode, so no list takes it as its own.
    const sitePage = loaded("ecmwf", ["a"], { mode: undefined });
    expect(loadDecision(sitePage, DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    expect(loadDecision(sitePage, DAY, "ecmwf", "kiting", ["a"], undefined)).toBe("load");
  });

  it("doesNotReloadASitePageWhoseSiteIsInAListsResult", () => {
    for (const mode of ["flying", "kiting"] as const) {
      expect(loadDecision(loaded("ecmwf", ["a", "b"], { mode }), DAY, "ecmwf", undefined, ["b"], undefined)).toBe(
        "drop",
      );
    }
    expect(loadDecision(loaded("ecmwf", ["a"], { mode: undefined }), DAY, "ecmwf", undefined, ["a"], undefined)).toBe(
      "drop",
    );
  });

  it("loadsASitePageWhoseSiteIsMissingOrIsForAnotherDayOrModel", () => {
    const kite = loaded("ecmwf", ["a"], { mode: "kiting" });
    expect(loadDecision(kite, DAY, "ecmwf", undefined, ["b"], undefined)).toBe("load");
    expect(loadDecision(kite, OTHER_DAY, "ecmwf", undefined, ["a"], undefined)).toBe("load");
    expect(loadDecision(kite, DAY, "rrfs", undefined, ["a"], undefined)).toBe("load");
  });

  it("keepsASitePagesOwnLoadInFlight", () => {
    // A Refresh on the site page: the next render must not restart it.
    const prev = loaded("ecmwf", ["a"], { mode: undefined, refreshing: true });
    expect(loadDecision(prev, DAY, "ecmwf", undefined, ["a"], pending("ecmwf", ["a"], DAY, undefined))).toBe("keep");
    // A list's load in flight that has the site lands as a result the site page takes.
    const kite = loaded("ecmwf", ["a", "b"], { mode: "kiting", refreshing: true });
    expect(loadDecision(kite, DAY, "ecmwf", undefined, ["a"], pending("ecmwf", ["a", "b"], DAY, "kiting"))).toBe(
      "keep",
    );
  });

  it("loadsAnotherDay", () => {
    expect(loadDecision(loaded("ecmwf", ["a"]), OTHER_DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    expect(loadDecision(loaded("ecmwf", ["a"]), undefined, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    const defaultDay = loaded("ecmwf", ["a"], { requested: undefined });
    expect(loadDecision(defaultDay, DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
  });

  it("loadsIdsTheResultIsMissing", () => {
    expect(loadDecision(loaded("ecmwf", ["a"]), DAY, "ecmwf", "flying", ["a", "b"], undefined)).toBe("load");
    // Even with a covering load in flight: the effect only keeps one when nothing needs loading.
    expect(
      loadDecision(loaded("ecmwf", ["a"]), DAY, "ecmwf", "flying", ["a", "b"], pending("ecmwf", ["a", "b"])),
    ).toBe("load");
  });

  it("loadsFromAFailedOrLoadingState", () => {
    expect(loadDecision(FAILED, DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    expect(loadDecision(LOADING, DAY, "ecmwf", "flying", ["a"], undefined)).toBe("load");
    expect(loadDecision(LOADING, DAY, "ecmwf", "flying", [], undefined)).toBe("load");
  });

  it("dropsAnInFlightLoadForAnotherModel", () => {
    const prev = loaded("ecmwf", ["a", "b"]);
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a", "b"], pending("rrfs", ["a", "b"]))).toBe("drop");
  });

  it("dropsAnInFlightLoadForAnotherMode", () => {
    const prev = loaded("ecmwf", ["a", "b"], { mode: "kiting" });
    expect(loadDecision(prev, DAY, "ecmwf", "kiting", ["a", "b"], pending("ecmwf", ["a", "b"]))).toBe("drop");
    // A site page's own load in flight lands with no mode, which the list doesn't take.
    const sitePage = pending("ecmwf", ["a", "b"], DAY, undefined);
    expect(loadDecision(prev, DAY, "ecmwf", "kiting", ["a", "b"], sitePage)).toBe("drop");
  });

  it("dropsAnInFlightLoadForAnotherDayOrFewerIds", () => {
    const prev = loaded("ecmwf", ["a", "b"]);
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a", "b"], pending("ecmwf", ["a", "b"], OTHER_DAY))).toBe(
      "drop",
    );
    expect(loadDecision(prev, DAY, "ecmwf", "flying", ["a", "b"], pending("ecmwf", ["a"]))).toBe("drop");
  });

  it("dropsWhenThereAreNoIdsEvenWithALoadInFlight", () => {
    expect(loadDecision(loaded("ecmwf", ["a"]), DAY, "ecmwf", "flying", undefined, pending("ecmwf", ["a"]))).toBe(
      "drop",
    );
    expect(loadDecision(loaded("ecmwf", ["a"]), DAY, "rrfs", "flying", undefined, undefined)).toBe("drop");
    expect(loadDecision(LOADING, DAY, "ecmwf", "flying", undefined, undefined)).toBe("drop");
  });
});

describe("droppedState", () => {
  it("showsLoadingWhenTheLoadedResultIsForAnotherModel", () => {
    // Undefined ids while routing: the other model's result must not stay on screen.
    expect(droppedState(loaded("ecmwf", ["a"]), DAY, "rrfs", "flying")).toStrictEqual(LOADING);
  });

  it("showsLoadingWhenTheLoadedResultIsForAnotherDay", () => {
    expect(droppedState(loaded("ecmwf", ["a"]), OTHER_DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
  });

  it("showsLoadingWhenTheLoadedResultIsForAnotherMode", () => {
    // Undefined ids while the new mode's sites are routed: the other mode's list must not stay.
    expect(droppedState(loaded("ecmwf", ["a"]), DAY, "ecmwf", "kiting")).toStrictEqual(LOADING);
    expect(droppedState(loaded("ecmwf", ["a"], { mode: undefined }), DAY, "ecmwf", "flying")).toStrictEqual(
      LOADING,
    );
  });

  it("keepsAListsResultWithItsModeOnASitePage", () => {
    const prev = loaded("ecmwf", ["a"], { mode: "kiting", refreshing: true });
    expect(droppedState(prev, DAY, "ecmwf", undefined)).toStrictEqual(loaded("ecmwf", ["a"], { mode: "kiting" }));
  });

  it("keepsTheSameModelsResultWithoutTheRefreshOrItsError", () => {
    const prev = loaded("ecmwf", ["a"], { refreshing: true, refreshError: "offline" });
    const next = droppedState(prev, DAY, "ecmwf", "flying");
    expect(next).toStrictEqual(loaded("ecmwf", ["a"]));
    expect("refreshError" in next).toBe(false);
  });

  it("replacesAFailureWithLoading", () => {
    expect(droppedState(FAILED, DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
  });

  it("leavesLoadingAsItIs", () => {
    expect(droppedState(LOADING, DAY, "rrfs", "flying")).toBe(LOADING);
  });

  it("clearsTheSitesStillLoading", () => {
    // A dropped load sends no more batches, so "Loading N more sites" must go.
    const prev = loaded("ecmwf", ["a"], { refreshing: true, loading: ["b", "c"] });
    const next = droppedState(prev, DAY, "ecmwf", "flying");
    expect(next).toStrictEqual(loaded("ecmwf", ["a"]));
    expect("loading" in next).toBe(false);
  });
});

describe("failedState", () => {
  it("keepsALoadedResultWithTheErrorAndNoSitesStillLoading", () => {
    const prev = loaded("ecmwf", ["a"], { refreshing: true, loading: ["b"] });
    const next = failedState(prev, "offline", "network");
    expect(next).toStrictEqual(loaded("ecmwf", ["a"], { refreshError: "offline" }));
    expect("loading" in next).toBe(false);
  });

  it("failsWithNothingLoaded", () => {
    expect(failedState(LOADING, "offline", "network")).toStrictEqual(FAILED);
    expect(failedState(FAILED, "offline", "network")).toStrictEqual(FAILED);
  });
});

describe("pendingState", () => {
  it("showsLoadingForAnotherModel", () => {
    expect(pendingState(loaded("ecmwf", ["a"]), DAY, "rrfs", "flying")).toStrictEqual(LOADING);
  });

  it("showsLoadingForAnotherMode", () => {
    expect(pendingState(loaded("ecmwf", ["a"]), DAY, "ecmwf", "kiting")).toStrictEqual(LOADING);
    expect(pendingState(loaded("ecmwf", ["a"], { mode: undefined }), DAY, "ecmwf", "kiting")).toStrictEqual(
      LOADING,
    );
  });

  it("showsAListsResultAsRefreshingWithItsModeWhileASitePageLoads", () => {
    const prev = loaded("ecmwf", ["a"], { mode: "kiting" });
    expect(pendingState(prev, DAY, "ecmwf", undefined)).toStrictEqual(
      loaded("ecmwf", ["a"], { mode: "kiting", refreshing: true }),
    );
  });

  it("showsTheSameModelsResultAsRefreshingWithoutAnOldError", () => {
    const prev = loaded("rrfs", ["a"], { refreshError: "offline" });
    const next = pendingState(prev, DAY, "rrfs", "flying");
    expect(next).toStrictEqual(loaded("rrfs", ["a"], { refreshing: true }));
    expect("refreshError" in next).toBe(false);
  });

  it("showsLoadingForAnotherDayOrWithNothingLoaded", () => {
    expect(pendingState(loaded("ecmwf", ["a"]), OTHER_DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
    expect(pendingState(FAILED, DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
    expect(pendingState(LOADING, DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
  });
});

describe("visibleState", () => {
  it("showsTheResultLoadedForThisDayModelAndMode", () => {
    const prev = loaded("ecmwf", ["a"], { mode: "kiting", refreshing: true });
    expect(visibleState(prev, DAY, "ecmwf", "kiting")).toBe(prev);
  });

  it("readsAnotherModesResultAsLoading", () => {
    // The render between a switch and the reload effect.
    expect(visibleState(loaded("ecmwf", ["a"]), DAY, "ecmwf", "kiting")).toStrictEqual(LOADING);
    expect(visibleState(loaded("ecmwf", ["a"], { mode: "kiting" }), DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
    expect(visibleState(loaded("ecmwf", ["a"], { mode: undefined }), DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
  });

  it("readsAnotherDaysOrModelsResultAsLoading", () => {
    expect(visibleState(loaded("ecmwf", ["a"]), OTHER_DAY, "ecmwf", "flying")).toStrictEqual(LOADING);
    expect(visibleState(loaded("ecmwf", ["a"]), undefined, "ecmwf", "flying")).toStrictEqual(LOADING);
    expect(visibleState(loaded("ecmwf", ["a"]), DAY, "rrfs", "flying")).toStrictEqual(LOADING);
  });

  it("showsAnyModesResultOnASitePage", () => {
    for (const mode of ["flying", "kiting", undefined] as const) {
      const prev = loaded("ecmwf", ["a"], { mode });
      expect(visibleState(prev, DAY, "ecmwf", undefined)).toBe(prev);
    }
    expect(visibleState(loaded("ecmwf", ["a"], { mode: "kiting" }), DAY, "rrfs", undefined)).toStrictEqual(LOADING);
  });

  it("leavesLoadingAndFailedAsTheyAre", () => {
    expect(visibleState(LOADING, DAY, "ecmwf", "kiting")).toBe(LOADING);
    expect(visibleState(FAILED, DAY, "ecmwf", "kiting")).toBe(FAILED);
  });
});


describe("progressApplies", () => {
  it("appliesOnAFirstLoad", () => {
    expect(progressApplies(LOADING, result("ecmwf", ["a"]), DAY, "ecmwf", "flying")).toBe(true);
    expect(progressApplies(FAILED, result("ecmwf", ["a"]), DAY, "ecmwf", "flying")).toBe(true);
  });

  it("doesNotShrinkTheListShownForThisDayModelAndMode", () => {
    // A Refresh, or a load after the cache expired: the old list stays until the final result.
    const prev = loaded("ecmwf", ["a", "b", "c"], { refreshing: true });
    expect(progressApplies(prev, result("ecmwf", ["a"]), DAY, "ecmwf", "flying")).toBe(false);
    expect(progressApplies(prev, result("ecmwf", ["a", "c", "d"]), DAY, "ecmwf", "flying")).toBe(false);
  });

  it("appliesWhenItHasEverySiteShown", () => {
    // A widened radius: the cached sites come first, then the new ones fill in.
    const prev = loaded("ecmwf", ["a", "b"], { refreshing: true });
    expect(progressApplies(prev, result("ecmwf", ["a", "b"]), DAY, "ecmwf", "flying")).toBe(true);
    expect(progressApplies(prev, result("ecmwf", ["b", "a", "c"]), DAY, "ecmwf", "flying")).toBe(true);
  });

  it("appliesOverAnotherDaysModelsOrModesResult", () => {
    // That result isn't shown for this load (`visibleState` reads it as loading).
    const prev = loaded("ecmwf", ["a", "b"]);
    expect(progressApplies(prev, result("ecmwf", ["a"]), OTHER_DAY, "ecmwf", "flying")).toBe(true);
    expect(progressApplies(prev, result("rrfs", ["a"]), DAY, "rrfs", "flying")).toBe(true);
    expect(progressApplies(prev, result("ecmwf", ["a"]), DAY, "ecmwf", "kiting")).toBe(true);
  });
});

/** A settled load's outcome, not cache-only unless asked. */
function failure(
  kind: FetchFailureKind,
  extra: { scope?: "minute" | "long"; cacheOnly?: boolean; reason?: string } = {},
): LoadOutcome {
  const scope = extra.scope ?? (kind === "rateLimited" ? "minute" : undefined);
  return { ok: false, kind, scope, reason: extra.reason, cacheOnly: extra.cacheOnly ?? false };
}

function success(
  extra: {
    fallback?: FetchFailureKind;
    unloaded?: FetchFailureKind;
    scope?: "minute" | "long";
    reason?: string;
    cacheOnly?: boolean;
  } = {},
): LoadOutcome {
  const unloaded = extra.unloaded === undefined ? undefined : { kind: extra.unloaded };
  return {
    ok: true,
    fallback: extra.fallback,
    unloaded,
    scope: extra.scope,
    reason: extra.reason,
    cacheOnly: extra.cacheOnly ?? false,
  };
}

describe("afterLoad", () => {
  const settled = (
    outcome: LoadOutcome,
    extra: { isRetry?: boolean; hiddenDuring?: boolean; hiddenNow?: boolean } = {},
  ) => afterLoad({ outcome, isRetry: false, hiddenDuring: false, hiddenNow: false, ...extra });

  it("retriesANetworkFailureAtOnceWhileVisible", () => {
    expect(settled(failure("network"))).toBe("retry");
    expect(settled(failure("network"), { hiddenDuring: true })).toBe("retry");
  });

  it("retriesANetworkFailureWhenVisibleIfHiddenNow", () => {
    expect(settled(failure("network"), { hiddenDuring: true, hiddenNow: true })).toBe("retryWhenVisible");
  });

  it("showsANetworkFailureOnARetry", () => {
    expect(settled(failure("network"), { isRetry: true })).toBe("show");
    expect(settled(failure("network"), { isRetry: true, hiddenDuring: true, hiddenNow: true })).toBe("show");
  });

  it("showsEveryOtherFailure", () => {
    for (const kind of ["rateLimited", "server", "other"] as const) {
      expect(settled(failure(kind))).toBe("show");
      expect(settled(failure(kind), { hiddenDuring: true, hiddenNow: true })).toBe("show");
    }
  });

  it("showsASuccessWithNoFallback", () => {
    expect(settled(success())).toBe("show");
    expect(settled(success(), { hiddenDuring: true, hiddenNow: true })).toBe("show");
  });

  it("retriesANetworkFallbackIfHiddenDuringTheLoad", () => {
    expect(settled(success({ fallback: "network" }), { hiddenDuring: true })).toBe("retry");
    expect(settled(success({ fallback: "network" }), { hiddenDuring: true, hiddenNow: true })).toBe(
      "retryWhenVisible",
    );
  });

  it("showsANetworkFallbackIfVisibleThroughout", () => {
    expect(settled(success({ fallback: "network" }))).toBe("show");
  });

  it("showsEveryOtherFallbackEvenIfHiddenDuringTheLoad", () => {
    for (const fallback of ["rateLimited", "server", "other"] as const) {
      expect(settled(success({ fallback }), { hiddenDuring: true })).toBe("show");
      expect(settled(success({ fallback }), { hiddenDuring: true, hiddenNow: true })).toBe("show");
    }
  });

  it("showsANetworkFallbackOnARetry", () => {
    expect(settled(success({ fallback: "network" }), { isRetry: true, hiddenDuring: true })).toBe("show");
    expect(settled(success({ fallback: "network" }), { isRetry: true, hiddenDuring: true, hiddenNow: true })).toBe(
      "show",
    );
  });

  it("retriesAPartialResultWithSitesUnloadedByANetworkFailure", () => {
    // A batch timed out: like a failed load, whether or not the page was hidden.
    expect(settled(success({ unloaded: "network" }))).toBe("retry");
    expect(settled(success({ unloaded: "network", fallback: "network" }))).toBe("retry");
    expect(settled(success({ unloaded: "network" }), { hiddenDuring: true, hiddenNow: true })).toBe(
      "retryWhenVisible",
    );
    expect(settled(success({ unloaded: "network" }), { isRetry: true })).toBe("show");
  });

  it("showsAPartialResultWithSitesUnloadedByAnyOtherFailure", () => {
    // A rate limit is retried by the hold's timer, never by the network retry.
    for (const unloaded of ["rateLimited", "server", "other"] as const) {
      expect(settled(success({ unloaded }))).toBe("show");
      expect(settled(success({ unloaded, fallback: unloaded }), { hiddenDuring: true })).toBe("show");
    }
  });

  it("neverRetriesACacheOnlyLoad", () => {
    expect(settled(failure("rateLimited", { cacheOnly: true }))).toBe("show");
    expect(settled(success({ unloaded: "rateLimited", cacheOnly: true }))).toBe("show");
    // It sends no request, so a network failure can't be its cause; but it never retries anyway.
    expect(settled(failure("network", { cacheOnly: true }))).toBe("show");
    expect(settled(success({ fallback: "network", cacheOnly: true }), { hiddenDuring: true })).toBe("show");
  });
});

describe("resumeAction", () => {
  it("runsARememberedRetryEvenWithALoadInFlight", () => {
    expect(resumeAction({ forceRefresh: true, isRetry: true }, 1, false)).toStrictEqual({
      load: true,
      forceRefresh: true,
      isRetry: true,
    });
    expect(resumeAction({ forceRefresh: false, isRetry: true }, 0, false)).toStrictEqual({
      load: true,
      forceRefresh: false,
      isRetry: true,
    });
  });

  it("runsARememberedAutoRetryAsAFreshLoad", () => {
    // So it still gets the one network retry, as a visible auto-retry does.
    expect(resumeAction({ forceRefresh: false, isRetry: false }, 0, true)).toStrictEqual({
      load: true,
      forceRefresh: false,
      isRetry: false,
    });
  });

  it("runsADueAutoRetryEvenWithALoadInFlight", () => {
    // The load in flight can only be a cache-only one: any other would have used up the auto-retry.
    expect(resumeAction(undefined, 1, true)).toStrictEqual({ load: true, forceRefresh: false, isRetry: false });
    expect(resumeAction(undefined, 0, true)).toStrictEqual({ load: true, forceRefresh: false, isRetry: false });
  });

  it("startsAPlainLoadWhenNothingIsInFlight", () => {
    expect(resumeAction(undefined, 0, false)).toStrictEqual({ load: true, forceRefresh: false, isRetry: false });
  });

  it("loadsNothingWhileALoadIsInFlight", () => {
    expect(resumeAction(undefined, 1, false)).toStrictEqual({ load: false });
  });
});

describe("nextHold", () => {
  const NOW = 1_000_000;
  const until = NOW + RATE_LIMIT_HOLD_MS;
  // An earlier hold, ended by now.
  const hold = (attempts: number, scope: "minute" | "long" = "minute", spent = true): Hold => ({
    until: NOW - 5_000,
    attempts,
    scope,
    spent,
  });

  it("aRateLimitedFallbackWithALongReasonDoesNotAutoRetry", () => {
    const h = nextHold(success({ fallback: "rateLimited", scope: "long" }), NOW, undefined);
    expect(h?.scope).toBe("long");
    expect(autoRetries(h)).toBe(false);
  });

  it("holdsFor70SecondsAfterAMinutelyRateLimit", () => {
    expect(RATE_LIMIT_HOLD_MS).toBe(70_000);
    expect(nextHold(failure("rateLimited"), NOW, undefined)).toStrictEqual({
      until,
      attempts: 1,
      scope: "minute",
      spent: false,
      reason: undefined,
    });
  });

  it("countsRateLimitsInARow", () => {
    const minute = { until, scope: "minute", spent: false, reason: undefined };
    expect(nextHold(failure("rateLimited"), NOW, hold(1))).toStrictEqual({ ...minute, attempts: 2 });
    expect(nextHold(failure("rateLimited"), NOW, hold(3))).toStrictEqual({ ...minute, attempts: 4 });
    // Whether the previous hold's retry has started or not.
    expect(nextHold(failure("rateLimited"), NOW, hold(1, "minute", false))).toStrictEqual({ ...minute, attempts: 2 });
  });

  it("storesOpenMeteosReasonOnANewHold", () => {
    const daily = "Daily API request limit exceeded. Please try again tomorrow.";
    expect(nextHold(failure("rateLimited", { scope: "long", reason: daily }), NOW, undefined)).toStrictEqual({
      until,
      attempts: 1,
      scope: "long",
      spent: false,
      reason: daily,
    });
    expect(nextHold(success({ unloaded: "rateLimited", scope: "long", reason: daily }), NOW, hold(1))?.reason).toBe(daily);
  });

  it("aSpentHoldStillCountsTowardsTheCap", () => {
    // Each retry spends its hold before it lands, and the next rate limit still counts on from it.
    let h: Hold | undefined;
    for (let i = 1; i <= MAX_AUTO_RETRIES; i++) {
      h = nextHold(failure("rateLimited"), NOW, h === undefined ? undefined : { ...h, spent: true });
      expect(h?.spent).toBe(false);
      expect(autoRetries(h)).toBe(true);
    }
    h = nextHold(failure("rateLimited"), NOW, h === undefined ? undefined : { ...h, spent: true });
    expect(h?.attempts).toBe(MAX_AUTO_RETRIES + 1);
    expect(autoRetries(h)).toBe(false);
  });

  it("autoRetriesUpToThreeTimes", () => {
    expect(MAX_AUTO_RETRIES).toBe(3);
    let h: Hold | undefined;
    for (let i = 1; i <= 3; i++) {
      h = nextHold(failure("rateLimited"), NOW, h);
      expect(autoRetries(h)).toBe(true);
    }
    h = nextHold(failure("rateLimited"), NOW, h);
    expect(h?.attempts).toBe(4);
    expect(autoRetries(h)).toBe(false);
  });

  it("neverAutoRetriesALongLimit", () => {
    const h = nextHold(failure("rateLimited", { scope: "long" }), NOW, undefined);
    expect(h).toStrictEqual({ until, attempts: 1, scope: "long", spent: false, reason: undefined });
    expect(autoRetries(h)).toBe(false);
  });

  it("countsAPartialResultWithSitesUnloadedByARateLimit", () => {
    expect(nextHold(success({ unloaded: "rateLimited" }), NOW, undefined)).toStrictEqual({
      until,
      attempts: 1,
      scope: "minute",
      spent: false,
      reason: undefined,
    });
    expect(nextHold(success({ unloaded: "rateLimited", scope: "long" }), NOW, hold(1))).toStrictEqual({
      until,
      attempts: 2,
      scope: "long",
      spent: false,
      reason: undefined,
    });
  });

  it("countsAFallbackCausedByARateLimit", () => {
    expect(nextHold(success({ fallback: "rateLimited" }), NOW, undefined)).toStrictEqual({
      until,
      attempts: 1,
      scope: "minute",
      spent: false,
      reason: undefined,
    });
  });

  it("endsTheHoldOnAnyOtherOutcome", () => {
    for (const prev of [hold(2), hold(1, "long"), undefined]) {
      for (const kind of ["server", "network", "other"] as const) {
        expect(nextHold(failure(kind), NOW, prev)).toBeUndefined();
        expect(nextHold(success({ fallback: kind }), NOW, prev)).toBeUndefined();
        expect(nextHold(success({ unloaded: kind }), NOW, prev)).toBeUndefined();
      }
      // A clean success resets the count.
      expect(nextHold(success(), NOW, prev)).toBeUndefined();
    }
  });

  it("leavesTheHoldAsItIsAfterACacheOnlyLoad", () => {
    // A cache-only load runs only during a hold, and its rate limit is the hold itself.
    const daily: Hold = { until: NOW + 30_000, attempts: 1, scope: "long", spent: false };
    // A day change after a daily limit: its uncached sites mustn't make the hold minutely.
    expect(nextHold(success({ unloaded: "rateLimited", cacheOnly: true }), NOW, daily)).toBe(daily);
    expect(nextHold(failure("rateLimited", { cacheOnly: true }), NOW, daily)).toBe(daily);
    // A model switch served from the cache doesn't end it.
    const minute: Hold = { until: NOW + 30_000, attempts: 2, scope: "minute", spent: false };
    expect(nextHold(success({ cacheOnly: true }), NOW, minute)).toBe(minute);
    expect(nextHold(success({ fallback: "rateLimited", cacheOnly: true }), NOW, minute)).toBe(minute);
    expect(nextHold(failure("other", { cacheOnly: true }), NOW, minute)).toBe(minute);
    expect(nextHold(success({ cacheOnly: true }), NOW, undefined)).toBeUndefined();
    // Nor a spent one: it stays spent, with its count and reason.
    const spent: Hold = { until: NOW + 30_000, attempts: 2, scope: "minute", spent: true, reason: "Minutely" };
    expect(nextHold(success({ unloaded: "rateLimited", cacheOnly: true }), NOW, spent)).toBe(spent);
  });
});

describe("autoRetries", () => {
  it("isFalseWithNoHold", () => {
    expect(autoRetries(undefined)).toBe(false);
  });

  it("isFalseOnceTheRetryHasStarted", () => {
    // So a retry that then fails some other way (a timeout's network retry) isn't shown as waiting.
    expect(autoRetries({ until: 0, attempts: 1, scope: "minute", spent: false })).toBe(true);
    expect(autoRetries({ until: 0, attempts: 1, scope: "minute", spent: true })).toBe(false);
  });
});

describe("autoRetryDue", () => {
  const NOW = 1_000_000;

  it("isDueOnceTheHoldEnds", () => {
    const h: Hold = { until: NOW, attempts: 1, scope: "minute", spent: false };
    expect(autoRetryDue(h, NOW - 1)).toBe(false);
    expect(autoRetryDue(h, NOW)).toBe(true);
    expect(autoRetryDue(h, NOW + 60_000)).toBe(true);
  });

  it("isNeverDueForALongLimitTooManyAttemptsOrNoHold", () => {
    expect(autoRetryDue({ until: NOW, attempts: 1, scope: "long", spent: false }, NOW)).toBe(false);
    expect(autoRetryDue({ until: NOW, attempts: MAX_AUTO_RETRIES + 1, scope: "minute", spent: false }, NOW)).toBe(false);
    expect(autoRetryDue(undefined, NOW)).toBe(false);
  });

  it("isNeverDueOnceSpent", () => {
    // A late timer or a resume racing the retry can't send it twice.
    expect(autoRetryDue({ until: NOW, attempts: 1, scope: "minute", spent: true }, NOW + 1_000)).toBe(false);
  });
});
