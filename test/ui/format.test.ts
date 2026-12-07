import { describe, expect, it } from "vitest";
import { testLaunch, testSite } from "../support/builders";
import { date, instant, zdt } from "../support/time";
import { parseDate } from "../../src/core/time";
import type { LaunchEvaluation, Fallback, SiteRecommendation } from "../../src/core/recommendation/types";
import type { Reason } from "../../src/core/scoring/hourEvaluator";
import type { ModelName } from "../../src/core/forecast/forecastModels";
import { OpenMeteoError } from "../../src/core/forecast/openMeteoClient";
import type { SiteKind } from "../../src/core/sites/site";
import {
  CONDITION_LABEL,
  approxFeet,
  arcLabel,
  callDisplay,
  callGlyph,
  callLabel,
  cautionLine,
  confidenceLabel,
  appUpdatedLine,
  couldNotLoadSite,
  countdown,
  dayLabel,
  driveLabel,
  feet,
  forecastAge,
  fallbackBanner,
  fallbackLine,
  modelFact,
  footerSources,
  heldLabel,
  hourlyColumns,
  idealLabel,
  isHeld,
  launchKindLabel,
  launchKindsLabel,
  listLaunchKindsLabel,
  limitsLine,
  loadFailureMessage,
  loadingMoreLine,
  miles,
  oneDecimal,
  partialAreaLine,
  loadFailure,
  partialAreaNote,
  radiusOptionLabel,
  retryNotice,
  siteIdsOnScreen,
  sourceLabel,
  stageMessage,
  startIdentity,
  unloadedLine,
  unloadedMessage,
  waitingLine,
  waitingStatus,
  whole,
} from "../../src/ui/format";

describe("sourceLabel", () => {
  it("names the source by its host, without www", () => {
    expect(sourceLabel("https://www.rmhpa.org/flying-sites/kenosha-pass")).toBe("rmhpa.org");
    expect(sourceLabel("https://pawneeparagliding.com/")).toBe("pawneeparagliding.com");
  });
});

describe("number formats", () => {
  it("rounds cloud base to 100 ft with a leading ≈", () => {
    expect(approxFeet(1000)).toBe("≈ 3,300 ft");
    expect(approxFeet(0)).toBe("≈ 0 ft");
    expect(approxFeet(undefined)).toBe("n/a");
  });
  it("formats feet, miles, cape and TI", () => {
    expect(feet(9200)).toBe("9,200 ft");
    expect(miles(16093.44)).toBe("10 mi");
    expect(miles(8046.72)).toBe("5.0 mi");
    expect(miles(undefined)).toBeUndefined();
    expect(whole(1400.4)).toBe("1,400");
    expect(whole(undefined)).toBe("n/a");
    expect(oneDecimal(-2.14)).toBe("−2.1");
    expect(oneDecimal(3)).toBe("3.0");
    expect(oneDecimal(undefined)).toBe("n/a");
  });
});

describe("forecastAge", () => {
  const now = instant("2026-11-10T18:00Z");
  it("uses minutes, hours and days", () => {
    expect(forecastAge(now, now)).toBe("Forecast from just now");
    expect(forecastAge(now.subtract({ seconds: 59 }), now)).toBe("Forecast from just now");
    expect(forecastAge(now.subtract({ minutes: 12 }), now)).toBe("Forecast from 12 min ago");
    expect(forecastAge(now.subtract({ minutes: 12, seconds: 59 }), now)).toBe("Forecast from 12 min ago");
    expect(forecastAge(now.subtract({ hours: 3 }), now)).toBe("Forecast from 3 h ago");
    expect(forecastAge(now.subtract({ hours: 72 }), now)).toBe("Forecast from 3 days ago");
  });
  it("treats a future fetch time as just now", () => {
    expect(forecastAge(now.add({ minutes: 1 }), now)).toBe("Forecast from just now");
  });
});

describe("labels", () => {
  it("labels arcs with compass names", () => {
    expect(arcLabel({ from: 270, to: 310 })).toBe("270–310° (W–NW)");
    expect(arcLabel({ from: 330, to: 30 })).toBe("330–30° (NNW–NNE)");
  });
  it("gives every call a label and a glyph", () => {
    for (const call of ["noGo", "noData"] as const) {
      expect(callLabel(call).length).toBeGreaterThan(0);
      expect(callGlyph(call).length).toBeGreaterThan(0);
    }
    expect(callLabel("noGo")).toBe("No-go");
  });
  it("labels confidence", () => {
    expect(confidenceLabel("high", "ecmwf")).toBe("high confidence");
  });
  it("names the primary model in the only-one-model label", () => {
    expect(confidenceLabel("primaryOnly", "ecmwf")).toBe("ECMWF only");
    expect(confidenceLabel("primaryOnly", "rrfs")).toBe("RRFS only");
  });
  it("leaves the other confidence levels alone whatever the model", () => {
    for (const model of ["ecmwf", "rrfs"] as const) {
      expect(confidenceLabel("high", model)).toBe("high confidence");
      expect(confidenceLabel("medium", model)).toBe("medium confidence");
      expect(confidenceLabel("low", model)).toBe("low confidence");
    }
  });
  it("labels days relative to today", () => {
    expect(dayLabel(date("2026-11-08"), date("2026-11-08"))).toBe("Today");
    expect(dayLabel(date("2026-11-09"), date("2026-11-08"))).toBe("Tomorrow");
    expect(dayLabel(date("2026-11-10"), date("2026-11-08"))).toBe("Tue, Nov 10");
    expect(dayLabel(date("2027-01-01"), date("2026-12-31"))).toBe("Tomorrow");
  });
  it("labels the route's day Today when it equals a separately built today", () => {
    // The route parses its day from the hash; today comes from the clock. Different objects.
    const routeDay = parseDate("2026-11-08")!;
    const today = instant("2026-11-08T19:00Z").toZonedDateTimeISO("America/Denver").toPlainDate();
    expect(routeDay === today).toBe(false);
    expect(dayLabel(routeDay, today)).toBe("Today");
    expect(dayLabel(parseDate("2026-11-09")!, today)).toBe("Tomorrow");
  });
});

describe("idealLabel", () => {
  const withIdeal = (ideal: { from: number; to: number }[]) =>
    idealLabel(testLaunch({ directions: { ok: [{ from: 180, to: 270 }], ideal } }));

  it("says anywhere in the OK range when there are no ideal arcs", () => {
    expect(withIdeal([])).toBe("anywhere in the OK range");
  });
  it("shows a zero-width ideal as the heading plus or minus 15 degrees", () => {
    expect(withIdeal([{ from: 200, to: 200 }])).toBe("185–215° (S–SW)");
  });
  it("wraps a widened arc below 0", () => {
    expect(withIdeal([{ from: 5, to: 5 }])).toMatch(/^350–20°/);
  });
  it("shows a normal arc as is", () => {
    expect(withIdeal([{ from: 250, to: 290 }])).toMatch(/^250–290°/);
  });
});

describe("limitsLine", () => {
  it("gives a flying site's limits with the gust factor", () => {
    expect(limitsLine(testSite(), testLaunch())).toBe("5–18 mph, ideal 10 mph, gust factor 6 mph");
  });
  it("gives a flying site's ideal range when it has a top", () => {
    const site = testSite({ limits: { minMph: 5, idealMph: 8, idealMaxMph: 12, maxMph: 18, gustFactorMph: 6 } });
    expect(limitsLine(site, testLaunch())).toBe("5–18 mph, ideal 8–12 mph, gust factor 6 mph");
  });
  it("leaves the gust factor out of a kiting site", () => {
    const launch = testLaunch({ kind: "kite" });
    const site = testSite({ kind: "kiting", launches: [launch], limits: { minMph: 5, idealMph: 8, idealMaxMph: 12, maxMph: 18 } });
    expect(limitsLine(site, launch)).toBe("5–18 mph, ideal 8–12 mph");
  });
});

describe("driveLabel", () => {
  const route = (seconds: number) => ({ seconds, source: "route" as const });
  it("shows minutes under an hour and hours with leftover minutes", () => {
    expect(driveLabel(route(2700))).toBe("45m");
    expect(driveLabel(route(4800))).toBe("1h 20m");
    expect(driveLabel(route(3600))).toBe("1h");
  });
  it("rounds up to whole minutes, so a site labelled 2h is never over a 2 h limit", () => {
    expect(driveLabel(route(7200))).toBe("2h");
    expect(driveLabel(route(7201))).toBe("2h 1m");
    expect(driveLabel(route(4741))).toBe("1h 20m");
    expect(driveLabel(route(1))).toBe("1m");
  });
  it("prefixes estimates with ≈", () => {
    expect(driveLabel({ seconds: 4800, source: "estimate" })).toBe("≈ 1h 20m");
  });
});

describe("fallbackLine", () => {
  const evaluation = (fellBack: Fallback | undefined, used: ModelName): LaunchEvaluation => ({
    launch: testLaunch(),
    model: fellBack === undefined ? "rrfs" : used,
    check: undefined,
    fellBack,
    daylight: [],
    window: undefined,
  });
  /** A site with one evaluation per entry, each with its fallback reason. Empty means closed. */
  const siteUsing = (used: ModelName, ...launches: (Fallback | undefined)[]): SiteRecommendation => ({
    site: testSite(),
    call: launches.length === 0 ? "closed" : "noGo",
    launches: launches.map((l) => evaluation(l, used)),
  });
  const site = (...launches: (Fallback | undefined)[]) => siteUsing("ecmwf", ...launches);
  const R = "range";
  const A = "area";

  it("is undefined when nothing fell back, or nothing is shown", () => {
    expect(fallbackLine("rrfs", [site(undefined), site(undefined, undefined)])).toBeUndefined();
    expect(fallbackLine("rrfs", [])).toBeUndefined();
    expect(fallbackLine("rrfs", [site(), site()])).toBeUndefined();
  });
  it("names the chosen and used models from the metadata, whatever they are", () => {
    expect(fallbackLine("ecmwf", [siteUsing("gfs", R)])).toBe("ECMWF doesn't cover this day, so it uses GFS.");
    expect(fallbackLine("gfs", [siteUsing("rrfs", A), siteUsing("rrfs", A)])).toBe(
      "GFS doesn't cover these sites, so they use RRFS.",
    );
  });
  it("says other models when the sites used different ones", () => {
    expect(fallbackLine("rrfs", [siteUsing("ecmwf", A), siteUsing("gfs", A)])).toBe(
      "RRFS doesn't cover these sites, so they use other models.",
    );
    expect(fallbackLine("rrfs", [siteUsing("ecmwf", R), siteUsing("gfs", R), site(undefined)])).toBe(
      "2 sites use other models (RRFS doesn't cover this day).",
    );
  });

  it("all sites, all for range", () => {
    expect(fallbackLine("rrfs", [site(R), site(R, R), site(R)])).toBe("RRFS doesn't cover this day, so it uses ECMWF.");
    expect(fallbackLine("rrfs", [site(R)])).toBe("RRFS doesn't cover this day, so it uses ECMWF.");
  });
  it("all sites, all for area", () => {
    expect(fallbackLine("rrfs", [site(A), site(A, A)])).toBe("RRFS doesn't cover these sites, so they use ECMWF.");
    expect(fallbackLine("rrfs", [site(A)])).toBe("RRFS doesn't cover this site, so it uses ECMWF.");
  });
  it("all sites, mixed", () => {
    expect(fallbackLine("rrfs", [site(R), site(A)])).toBe(
      "RRFS doesn't cover these sites on this day, so they use ECMWF.",
    );
  });
  it("some sites, all for range", () => {
    expect(fallbackLine("rrfs", [site(R), site(undefined), site(R)])).toBe(
      "2 sites use ECMWF (RRFS doesn't cover this day).",
    );
    expect(fallbackLine("rrfs", [site(R), site(undefined), site(undefined)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover this day).",
    );
  });
  it("some sites, all for area", () => {
    expect(fallbackLine("rrfs", [site(A), site(undefined), site(A)])).toBe(
      "2 sites use ECMWF (RRFS doesn't cover them).",
    );
    expect(fallbackLine("rrfs", [site(A), site(undefined), site(undefined)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover it).",
    );
  });
  it("some sites, mixed", () => {
    expect(fallbackLine("rrfs", [site(R), site(A), site(undefined)])).toBe(
      "2 sites use ECMWF (RRFS doesn't cover them on this day).",
    );
  });
  it("counts a site as fallen back when any of its launches did", () => {
    expect(fallbackLine("rrfs", [site(R, undefined), site(undefined)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover this day).",
    );
    expect(fallbackLine("rrfs", [site(undefined, A), site(undefined)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover it).",
    );
  });
  it("doesn't count a site with no launch evaluations", () => {
    expect(fallbackLine("rrfs", [site(), site(R), site(R)])).toBe("RRFS doesn't cover this day, so it uses ECMWF.");
    expect(fallbackLine("rrfs", [site(), site(undefined), site(A)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover it).",
    );
  });
});

describe("modelFact", () => {
  const evaluation = (id: string, model: ModelName, check: ModelName | undefined): LaunchEvaluation => ({
    launch: testLaunch({ id }),
    model,
    check,
    fellBack: undefined,
    daylight: [],
    window: undefined,
  });
  const rec = (launches: LaunchEvaluation[], bestId?: string): SiteRecommendation => {
    const best = launches.find((l) => l.launch.id === bestId);
    return {
      site: testSite(),
      call: best === undefined ? "noGo" : "flyable",
      launches,
      best:
        best === undefined
          ? undefined
          : {
              launch: best.launch,
              model: best.model,
              window: {
                start: zdt("2026-11-10T18:00Z"),
                end: zdt("2026-11-10T19:00Z"),
                hours: [],
                score: 0,
                confidence: "high",
                warnings: [],
                conditions: [],
                cautions: [],
              },
            },
    };
  };

  it("names the best launch's pair", () => {
    const launches = [evaluation("a", "ecmwf", "gfs"), evaluation("b", "rrfs", "ecmwf")];
    expect(modelFact(rec(launches, "a"), "rrfs")).toBe("ECMWF, checked by GFS");
    expect(modelFact(rec(launches, "b"), "rrfs")).toBe("RRFS, checked by ECMWF");
  });
  it("says only when the best launch has no check", () => {
    expect(modelFact(rec([evaluation("a", "ecmwf", undefined)], "a"), "rrfs")).toBe("ECMWF only");
  });
  it("is the one pair every launch used when there is no window", () => {
    expect(modelFact(rec([evaluation("a", "ecmwf", "gfs"), evaluation("b", "ecmwf", "gfs")]), "rrfs")).toBe(
      "ECMWF, checked by GFS",
    );
    expect(modelFact(rec([evaluation("a", "ecmwf", undefined)]), "rrfs")).toBe("ECMWF only");
  });
  it("lists each launch's pair once, in launch order, with no window and mixed launches", () => {
    const mixed = [evaluation("a", "rrfs", "ecmwf"), evaluation("b", "ecmwf", "rrfs"), evaluation("c", "rrfs", "ecmwf")];
    expect(modelFact(rec(mixed), "rrfs")).toBe("RRFS, checked by ECMWF; ECMWF, checked by RRFS");
    expect(modelFact(rec([evaluation("a", "ecmwf", "gfs"), evaluation("b", "ecmwf", undefined)]), "gfs")).toBe(
      "ECMWF, checked by GFS; ECMWF only",
    );
  });
  it("is the chosen model only with no launches", () => {
    expect(modelFact(rec([]), "ecmwf")).toBe("ECMWF only");
  });
});

describe("hourlyColumns", () => {
  const other = (model: ModelName): ModelName => (model === "ecmwf" ? "rrfs" : "ecmwf");
  const headers = (model: ModelName, kind: SiteKind): string[] =>
    hourlyColumns(model, other(model), kind).map((c) => c.header);
  const reads = (model: ModelName, kind: SiteKind): string[] =>
    hourlyColumns(model, other(model), kind).map((c) => `${c.side ?? "-"}:${c.value}`);

  it("puts the primary model first when it is ECMWF", () => {
    expect(headers("ecmwf", "flying")).toEqual([
      "Time",
      "ECMWF",
      "Wind / gust / dir",
      "RRFS",
      "RRFS wind / dir",
      "CAPE J/kg",
      "Cloud base",
      "TI °C",
    ]);
  });
  it("puts the primary model first when it is RRFS", () => {
    expect(headers("rrfs", "flying")).toEqual([
      "Time",
      "RRFS",
      "Wind / gust / dir",
      "ECMWF",
      "ECMWF wind / dir",
      "CAPE J/kg",
      "Cloud base",
      "TI °C",
    ]);
  });
  it("leaves out cloud base and TI at a kiting site, keeping CAPE", () => {
    expect(headers("rrfs", "kiting")).toEqual([
      "Time",
      "RRFS",
      "Wind / gust / dir",
      "ECMWF",
      "ECMWF wind / dir",
      "CAPE J/kg",
    ]);
    expect(reads("rrfs", "kiting")).toEqual([
      "-:time",
      "primary:call",
      "primary:wind",
      "check:call",
      "check:wind",
      "primary:cape",
    ]);
  });
  it("reads the primary side for the call, the wind, CAPE, cloud base and TI, and the check side for the check", () => {
    const expected = [
      "-:time",
      "primary:call",
      "primary:wind",
      "check:call",
      "check:wind",
      "primary:cape",
      "primary:cloudBase",
      "primary:thermalIndex",
    ];
    expect(reads("ecmwf", "flying")).toEqual(expected);
    expect(reads("rrfs", "flying")).toEqual(expected);
  });
  it("heads the check columns generically when there is no check model, reading the check side", () => {
    const columns = hourlyColumns("ecmwf", undefined, "flying");
    expect(columns.map((c) => c.header)).toEqual([
      "Time",
      "ECMWF",
      "Wind / gust / dir",
      "Check",
      "Check wind / dir",
      "CAPE J/kg",
      "Cloud base",
      "TI °C",
    ]);
    expect(columns.filter((c) => c.side === "check").map((c) => c.value)).toEqual(["call", "wind"]);
  });
  it("shows the gust only on the primary wind column", () => {
    const withGust = hourlyColumns("rrfs", "ecmwf", "flying").filter((c) => c.value === "wind" && c.withGust);
    expect(withGust.map((c) => c.side)).toEqual(["primary"]);
  });
});

describe("stageMessage", () => {
  it("names what the list is waiting for", () => {
    expect(stageMessage("locating")).toBe("Finding your location…");
    expect(stageMessage("loadingSites")).toBe("Loading sites…");
    expect(stageMessage("routing")).toBe("Finding sites in range…");
    expect(stageMessage("needsStart")).toBe("Set a starting point");
  });
  it("has nothing to say once ready", () => {
    expect(stageMessage("ready")).toBeUndefined();
  });
});

describe("site load lines", () => {
  it("says what a partly failed area, an out-of-date app and a failed site lookup mean", () => {
    expect(partialAreaLine).toBe("Couldn't load sites for part of this area.");
    expect(appUpdatedLine).toBe("The app has been updated. Reload to load sites.");
    expect(couldNotLoadSite).toBe("Couldn't load this site.");
  });
});

describe("footerSources", () => {
  const sources = [
    { id: "rmhpa", name: "RMHPA", url: "https://example.com/rmhpa" },
    { id: "bhpa", name: "BHPA", url: "https://example.com/bhpa" },
    { id: "ushpa", name: "USHPA", url: "https://example.com/ushpa" },
  ];
  const names = (siteIds: string[]): string[] => footerSources(sources, siteIds).map((s) => s.name);

  it("credits nobody for no sites", () => {
    expect(names([])).toEqual([]);
  });
  it("credits the source of one site, by the id prefix before the first slash", () => {
    expect(names(["bhpa/some-hill"])).toEqual(["BHPA"]);
    expect(names(["bhpa/region/some-hill"])).toEqual(["BHPA"]);
  });
  it("credits a source once however many of its sites there are", () => {
    expect(names(["rmhpa/a", "rmhpa/b", "rmhpa/c"])).toEqual(["RMHPA"]);
  });
  it("ignores a prefix no source has, and an id with no slash", () => {
    expect(names(["nobody/a", "bhpa"])).toEqual([]);
    expect(names(["nobody/a", "ushpa/b"])).toEqual(["USHPA"]);
  });
  it("keeps the order of the sources, not of the sites", () => {
    expect(names(["ushpa/z", "bhpa/y", "rmhpa/x"])).toEqual(["RMHPA", "BHPA", "USHPA"]);
  });
});

describe("loadingMoreLine", () => {
  it("counts the sites still loading", () => {
    expect(loadingMoreLine(4)).toBe("Loading 4 more sites…");
  });
  it("uses the singular for one", () => {
    expect(loadingMoreLine(1)).toBe("Loading 1 more site…");
  });
});

describe("CONDITION_LABEL", () => {
  it("names the four conditions", () => {
    expect(CONDITION_LABEL).toEqual({ soar: "Soar", xc: "XC", sledder: "Sledder", kite: "Kite" });
  });
});

describe("callDisplay", () => {
  it("gives pills for a good or flyable hour with conditions", () => {
    expect(callDisplay("good", ["soar", "xc"])).toEqual({
      kind: "pills",
      conditions: ["soar", "xc"],
    });
    expect(callDisplay("flyable", ["sledder"])).toEqual({
      kind: "pills",
      conditions: ["sledder"],
    });
    expect(callDisplay("good", ["kite"])).toEqual({ kind: "pills", conditions: ["kite"] });
  });
  it("falls back to a Sledder pill when conditions are missing or empty", () => {
    expect(callDisplay("good", undefined)).toEqual({ kind: "pills", conditions: ["sledder"] });
    expect(callDisplay("flyable", [])).toEqual({ kind: "pills", conditions: ["sledder"] });
  });
  it("gives a badge for no-go, no-data and closed, ignoring conditions", () => {
    expect(callDisplay("noGo", ["soar"])).toEqual({ kind: "badge", call: "noGo" });
    expect(callDisplay("noData", undefined)).toEqual({ kind: "badge", call: "noData" });
    expect(callDisplay("closed", [])).toEqual({ kind: "badge", call: "closed" });
  });
});

describe("cautionLine", () => {
  const caution = (text: string): Reason => ({ kind: "lowCloud", severity: "caution", text });

  it("has no line without cautions", () => {
    expect(cautionLine([])).toBeUndefined();
  });
  it("lists one or two cautions without a count", () => {
    expect(cautionLine([caution("low cloud")])).toBe("⚠ low cloud");
    expect(cautionLine([caution("low cloud"), caution("wind aloft 28 mph")])).toBe(
      "⚠ low cloud, wind aloft 28 mph",
    );
  });
  it("shows at most two and counts the rest", () => {
    expect(
      cautionLine([caution("a"), caution("b"), caution("c")]),
    ).toBe("⚠ a, b +1 more");
    expect(
      cautionLine([caution("a"), caution("b"), caution("c"), caution("d"), caution("e")]),
    ).toBe("⚠ a, b +3 more");
  });
  it("honours a custom cap", () => {
    expect(cautionLine([caution("a"), caution("b"), caution("c")], 1)).toBe("⚠ a +2 more");
  });
  it("keeps commas inside a caution's text", () => {
    expect(cautionLine([caution("wind 28 mph, gusty"), caution("low cloud")])).toBe(
      "⚠ wind 28 mph, gusty, low cloud",
    );
  });
});

describe("radiusOptionLabel", () => {
  const golden = { latitude: 39.7555, longitude: -105.2211 };
  const place = { kind: "place", name: "Boulder", coordinate: golden } as const;
  it("names a place start", () => {
    expect(radiusOptionLabel(120, place, golden)).toBe("2 h from Boulder");
    expect(radiusOptionLabel(30, place, golden)).toBe("30 min from Boulder");
  });
  it("says \"you\" for the location", () => {
    expect(radiusOptionLabel(120, { kind: "geolocation" }, golden)).toBe("2 h from you");
  });
  it("is just the time when there is no start yet", () => {
    expect(radiusOptionLabel(120, { kind: "geolocation" }, undefined)).toBe("2 h");
  });
});

describe("startIdentity", () => {
  const at = (latitude: number, longitude: number) =>
    ({ kind: "place", name: "x", coordinate: { latitude, longitude } }) as const;
  it("is the same for the same start and differs between starts", () => {
    expect(startIdentity({ kind: "geolocation" })).toBe("geolocation");
    expect(startIdentity(at(40, -105))).toBe(startIdentity(at(40, -105)));
    expect(startIdentity(at(40, -105))).not.toBe(startIdentity(at(39, -105)));
    expect(startIdentity(at(40, -105))).not.toBe(startIdentity({ kind: "geolocation" }));
  });
});

describe("fallbackBanner", () => {
  it("saysOfflineForNetwork", () => {
    expect(fallbackBanner("network")).toBe("Offline: showing the last saved forecast.");
  });

  it("saysOpenMeteoIsLimitingRequestsForRateLimited", () => {
    expect(fallbackBanner("rateLimited")).toBe("Open-Meteo is limiting requests: showing the last saved forecast.");
  });

  it("saysOpenMeteoIsHavingTroubleForServer", () => {
    expect(fallbackBanner("server")).toBe("Open-Meteo is having trouble: showing the last saved forecast.");
  });

  it("isGenericForOther", () => {
    expect(fallbackBanner("other")).toBe("Couldn't get a new forecast: showing the last saved one.");
  });
});

describe("loadFailureMessage", () => {
  it("saysOpenMeteoIsLimitingRequestsOnA429", () => {
    expect(loadFailureMessage(new OpenMeteoError("http", "request failed", { status: 429 }))).toBe(
      "Open-Meteo, the weather service, is limiting how often the app can ask for forecasts. Try again in about a minute.",
    );
  });

  it("quotesOpenMeteosReasonForAnHourlyOrDailyLimit", () => {
    const daily = new OpenMeteoError("http", "Daily API request limit exceeded. Please try again tomorrow.", { status: 429 });
    expect(loadFailureMessage(daily)).toBe(
      "Open-Meteo, the weather service, says: Daily API request limit exceeded. Please try again tomorrow.",
    );
  });

  it("namesTheStatusOfAServerError", () => {
    expect(loadFailureMessage(new OpenMeteoError("http", "request failed", { status: 503 }))).toBe(
      "Open-Meteo, the weather service, is having trouble (HTTP 503). Try again shortly.",
    );
  });

  it("saysOpenMeteoCouldNotBeReachedOnATimeoutOrNetworkError", () => {
    const network = "Couldn't reach Open-Meteo. Check your connection and try again.";
    expect(loadFailureMessage(new DOMException("Fetch is aborted", "AbortError"))).toBe(network);
    expect(loadFailureMessage(new TypeError("Load failed"))).toBe(network);
  });

  it("keepsTheMessageOfAnyOtherError", () => {
    const shape = new OpenMeteoError("unexpectedShape", "body is not valid JSON");
    expect(loadFailureMessage(shape)).toBe(shape.message);
    expect(loadFailureMessage(new Error("boom"))).toBe("boom");
  });
});

describe("countdown", () => {
  it("showsWholeSecondsRoundedUpAsMinutesAndSeconds", () => {
    expect(countdown(90_000)).toBe("1:30");
    expect(countdown(1)).toBe("0:01");
    expect(countdown(61_000)).toBe("1:01");
    expect(countdown(59_001)).toBe("1:00");
  });

  it("showsZeroForZeroAndNegative", () => {
    expect(countdown(0)).toBe("0:00");
    expect(countdown(-5_000)).toBe("0:00");
  });
});

describe("isHeld", () => {
  it("isHeldOnlyBeforeRetryAt", () => {
    expect(isHeld(undefined, 1_000)).toBe(false);
    expect(isHeld(2_000, 1_999)).toBe(true);
    expect(isHeld(2_000, 2_000)).toBe(false);
    expect(isHeld(2_000, 2_001)).toBe(false);
  });
});

describe("heldLabel", () => {
  it("addsTheCountdownWhileHeld", () => {
    expect(heldLabel("Retry", 91_000, 1_000)).toBe("Retry in 1:30");
  });

  it("isThePlainLabelWhenNotHeld", () => {
    expect(heldLabel("Retry", undefined, 1_000)).toBe("Retry");
    expect(heldLabel("Retry", 2_000, 2_000)).toBe("Retry");
    expect(heldLabel("Retry", 2_000, 3_000)).toBe("Retry");
  });
});

describe("unloadedMessage", () => {
  it("saysTryAgainInAboutAMinuteForAMinutelyLimitOrNoReason", () => {
    const minute = "Open-Meteo, the weather service, is limiting how often the app can ask for forecasts. Try again in about a minute.";
    expect(unloadedMessage({ kind: "rateLimited", reason: undefined })).toBe(minute);
    expect(unloadedMessage({ kind: "rateLimited", reason: "Minutely API request limit exceeded. Please try again in one minute." })).toBe(minute);
  });

  it("quotesTheReasonForALongLimit", () => {
    expect(unloadedMessage({ kind: "rateLimited", reason: "Daily API request limit exceeded. Please try again tomorrow." })).toBe(
      "Open-Meteo, the weather service, says: Daily API request limit exceeded. Please try again tomorrow.",
    );
  });

  it("describesAServerOrNetworkFailure", () => {
    expect(unloadedMessage({ kind: "server", reason: undefined })).toBe(
      "Open-Meteo, the weather service, is having trouble. Try again shortly.",
    );
    expect(unloadedMessage({ kind: "network", reason: undefined })).toBe(
      "Couldn't reach Open-Meteo. Check your connection and try again.",
    );
    expect(unloadedMessage({ kind: "other", reason: undefined })).toBe("Something went wrong loading the forecast. Try again.");
  });
});

describe("waitingLine", () => {
  it("namesOneSite", () => {
    expect(waitingLine(["Fruita"], 66_000, 1_000)).toBe(
      "Waiting for Open-Meteo, which is limiting requests: Fruita. Retrying in 1:05.",
    );
  });

  it("joinsTwoWithAnd", () => {
    expect(waitingLine(["A", "B"], 66_000, 1_000)).toBe(
      "Waiting for Open-Meteo, which is limiting requests: A and B. Retrying in 1:05.",
    );
  });

  it("joinsThreeWithACommaAndAnd", () => {
    expect(waitingLine(["A", "B", "C"], 66_000, 1_000)).toBe(
      "Waiting for Open-Meteo, which is limiting requests: A, B and C. Retrying in 1:05.",
    );
  });

  it("dropsTheCountdownOnceItEnds", () => {
    expect(waitingLine(["A"], 1_000, 2_000)).toBe("Waiting for Open-Meteo, which is limiting requests: A. Retrying.");
    expect(waitingLine(["A"], undefined, 2_000)).toBe("Waiting for Open-Meteo, which is limiting requests: A. Retrying.");
  });
});

describe("unloadedLine", () => {
  it("usesTheSingularForOne", () => {
    expect(unloadedLine(1, "Try again shortly.")).toBe("Couldn't load 1 site: Try again shortly.");
  });

  it("usesThePluralOtherwise", () => {
    expect(unloadedLine(3, "Try again shortly.")).toBe("Couldn't load 3 sites: Try again shortly.");
  });
});

describe("waitingStatus", () => {
  it("showsTheCountdown", () => {
    expect(waitingStatus(66_000, 1_000)).toBe("Waiting for Open-Meteo… Retrying in 1:05.");
  });

  it("dropsTheCountdownOnceItEnds", () => {
    expect(waitingStatus(1_000, 2_000)).toBe("Waiting for Open-Meteo… Retrying.");
    expect(waitingStatus(undefined, 2_000)).toBe("Waiting for Open-Meteo… Retrying.");
  });
});

describe("retryNotice", () => {
  const notice = (o: Partial<Parameters<typeof retryNotice>[0]> = {}) =>
    retryNotice({ refreshing: false, autoRetry: false, kind: "rateLimited", reason: undefined, ...o });
  const minute = "Open-Meteo, the weather service, is limiting how often the app can ask for forecasts. Try again in about a minute.";

  it("showsLoadingWhileARetryIsRunning", () => {
    expect(notice({ refreshing: true })).toStrictEqual({ form: "loading" });
    expect(notice({ refreshing: true, autoRetry: true })).toStrictEqual({ form: "loading" });
    expect(notice({ refreshing: true, kind: "server", message: "boom" })).toStrictEqual({ form: "loading" });
  });

  it("waitsForARateLimitThatRetriesByItself", () => {
    expect(notice({ autoRetry: true })).toStrictEqual({ form: "waiting" });
    expect(notice({ autoRetry: true, message: "ignored" })).toStrictEqual({ form: "waiting" });
  });

  it("failsForAnyOtherFailureEvenWhileARetryIsScheduled", () => {
    for (const kind of ["server", "network", "other"] as const) {
      expect(notice({ autoRetry: true, kind })).toStrictEqual({
        form: "failed",
        message: unloadedMessage({ kind, reason: undefined }),
      });
    }
    expect(notice({ autoRetry: true, kind: "other", message: "That day is out of range." })).toStrictEqual({
      form: "failed",
      message: "That day is out of range.",
    });
  });

  it("failsForARateLimitThatDoesNotRetry", () => {
    expect(notice()).toStrictEqual({ form: "failed", message: minute });
    expect(notice({ message: "Held." })).toStrictEqual({ form: "failed", message: "Held." });
  });

  it("quotesALongLimitsReason", () => {
    const daily = "Daily API request limit exceeded. Please try again tomorrow.";
    expect(notice({ reason: daily })).toStrictEqual({
      form: "failed",
      message: `Open-Meteo, the weather service, says: ${daily}`,
    });
  });
});

describe("launch kind labels", () => {
  const foot = testLaunch({ kind: "foot" });
  const tow = testLaunch({ kind: "tow" });
  const flying = (...launches: ReturnType<typeof testLaunch>[]) => testSite({ launches });

  it("labels a site by its launches, in either order", () => {
    expect(launchKindsLabel(flying(foot, foot))).toBe("Foot");
    expect(launchKindsLabel(flying(tow))).toBe("Tow");
    expect(launchKindsLabel(flying(foot, tow))).toBe("Foot & tow");
    expect(launchKindsLabel(flying(tow, foot))).toBe("Foot & tow");
  });

  it("has no site label for a kiting site or one with no launches", () => {
    const kite = testLaunch({ kind: "kite" });
    expect(launchKindsLabel(testSite({ kind: "kiting", launches: [kite] }))).toBeUndefined();
    expect(launchKindsLabel(flying())).toBeUndefined();
  });

  it("leaves all-foot sites unlabeled in the list", () => {
    expect(listLaunchKindsLabel(flying(foot))).toBeUndefined();
    expect(listLaunchKindsLabel(flying(tow))).toBe("Tow");
    expect(listLaunchKindsLabel(flying(foot, tow))).toBe("Foot & tow");
    expect(listLaunchKindsLabel(testSite({ kind: "kiting", launches: [testLaunch({ kind: "kite" })] }))).toBeUndefined();
  });

  it("labels each launch of a flying site, not a kiting site's", () => {
    expect(launchKindLabel(flying(foot, tow), foot)).toBe("Foot");
    expect(launchKindLabel(flying(foot, tow), tow)).toBe("Tow");
    const kite = testLaunch({ kind: "kite" });
    expect(launchKindLabel(testSite({ kind: "kiting", launches: [kite] }), kite)).toBeUndefined();
  });
});

describe("partialAreaNote", () => {
  it("says nothing when no cell failed", () => {
    expect(partialAreaNote(0, false)).toBeUndefined();
  });
  it("says part of the area couldn't load, with a Retry", () => {
    expect(partialAreaNote(2, false)).toEqual({ message: partialAreaLine, retry: true });
  });
  it("asks for a reload, with no Retry, after a 404", () => {
    expect(partialAreaNote(1, true)).toEqual({ message: appUpdatedLine, retry: false });
  });
});

describe("loadFailure", () => {
  it("gives the message with a Retry", () => {
    expect(loadFailure(false, "Oops.")).toEqual({ message: "Oops.", retry: true });
  });
  it("asks for a reload, with no Retry, after a 404", () => {
    expect(loadFailure(true, "Oops.")).toEqual({ message: appUpdatedLine, retry: false });
  });
});

describe("siteIdsOnScreen", () => {
  const rec = (id: string): SiteRecommendation => ({ site: testSite({ id }), call: "noGo", launches: [] });
  const listed = [rec("rmhpa/a"), rec("bhgc/b")];

  it("is the listed sites on a list", () => {
    expect(siteIdsOnScreen(undefined, listed)).toEqual(["rmhpa/a", "bhgc/b"]);
    expect(siteIdsOnScreen(undefined, [])).toEqual([]);
  });
  it("is the page's site once found, whatever is listed", () => {
    expect(siteIdsOnScreen({ status: "found", site: testSite({ id: "pawnee/c" }) }, listed)).toEqual(["pawnee/c"]);
  });
  it("is none on a site page whose site isn't found", () => {
    expect(siteIdsOnScreen({ status: "loading" }, listed)).toEqual([]);
    expect(siteIdsOnScreen({ status: "unknown" }, listed)).toEqual([]);
    expect(siteIdsOnScreen({ status: "failed", notFound: false }, listed)).toEqual([]);
  });
});
