import { describe, expect, it } from "vitest";
import { testLaunch, testSite } from "../support/builders";
import { date, instant, zdt } from "../support/time";
import { parseDate } from "../../src/core/time";
import type { LaunchEvaluation, SiteRecommendation } from "../../src/core/recommendation/types";
import type { ModelName, Reason } from "../../src/core/scoring/hourEvaluator";
import { OpenMeteoError } from "../../src/core/forecast/openMeteoClient";
import type { SiteKind } from "../../src/core/sites/site";
import {
  CONDITION_LABEL,
  approxHeight,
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
  distance,
  elevation,
  forecastAge,
  fallbackBanner,
  fallbackLine,
  footerSources,
  heldLabel,
  hourlyColumns,
  idealLabel,
  isHeld,
  launchFallbackNote,
  launchKindLabel,
  launchKindsLabel,
  listLaunchKindsLabel,
  limitsLine,
  loadFailureMessage,
  loadingMoreLine,
  oneDecimal,
  partialAreaLine,
  loadFailure,
  partialAreaNote,
  radiusOptionLabel,
  reasonText,
  retryNotice,
  siteIdsOnScreen,
  siteModel,
  sourceLabel,
  speed,
  speedValue,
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
  it("rounds cloud base to 100 ft or 50 m with a leading ≈", () => {
    expect(approxHeight(1000, "imperial")).toBe("≈ 3,300 ft");
    expect(approxHeight(0, "imperial")).toBe("≈ 0 ft");
    expect(approxHeight(undefined, "imperial")).toBe("n/a");
    expect(approxHeight(1012, "metric")).toBe("≈ 1,000 m");
    expect(approxHeight(1030, "metric")).toBe("≈ 1,050 m");
    expect(approxHeight(undefined, "metric")).toBe("n/a");
  });
  it("gives speeds in mph or km/h, whole", () => {
    expect(speed(12.4, "imperial")).toBe("12 mph");
    expect(speed(12.5, "imperial")).toBe("13 mph");
    expect(speed(12, "metric")).toBe("19 km/h");
    expect(speed(18, "metric")).toBe("29 km/h");
    expect(speedValue(10, "metric")).toBe(16);
    expect(speedValue(10, "imperial")).toBe(10);
  });
  it("gives elevations in feet or meters", () => {
    expect(elevation(9200, "imperial")).toBe("9,200 ft");
    expect(elevation(9200, "metric")).toBe("2,804 m");
  });
  it("gives distances in miles or kilometers, one decimal under 10", () => {
    expect(distance(16093.44, "imperial")).toBe("10 mi");
    expect(distance(8046.72, "imperial")).toBe("5.0 mi");
    expect(distance(undefined, "imperial")).toBeUndefined();
    expect(distance(16093.44, "metric")).toBe("16 km");
    expect(distance(8046.72, "metric")).toBe("8.0 km");
    expect(distance(undefined, "metric")).toBeUndefined();
  });
  it("formats cape and TI", () => {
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
    expect(limitsLine(testSite(), testLaunch(), "imperial")).toBe("5–18 mph, ideal 10 mph, gust factor 6 mph");
  });
  it("gives a flying site's ideal range when it has a top", () => {
    const site = testSite({ limits: { minMph: 5, idealMph: 8, idealMaxMph: 12, maxMph: 18, gustFactorMph: 6 } });
    expect(limitsLine(site, testLaunch(), "imperial")).toBe("5–18 mph, ideal 8–12 mph, gust factor 6 mph");
  });
  it("leaves the gust factor out of a kiting site", () => {
    const launch = testLaunch({ kind: "kite" });
    const site = testSite({ kind: "kiting", launches: [launch], limits: { minMph: 5, idealMph: 8, idealMaxMph: 12, maxMph: 18 } });
    expect(limitsLine(site, launch, "imperial")).toBe("5–18 mph, ideal 8–12 mph");
  });
  it("gives the limits in km/h", () => {
    expect(limitsLine(testSite(), testLaunch(), "metric")).toBe("8–29 km/h, ideal 16 km/h, gust factor 10 km/h");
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
  const evaluation = (fellBack: boolean): LaunchEvaluation => ({
    launch: testLaunch(),
    model: fellBack ? "ecmwf" : "rrfs",
    fellBack,
    daylight: [],
    window: undefined,
  });
  /** A site with one evaluation per entry: `true` for a launch that fell back. Empty means closed. */
  const site = (...launches: boolean[]): SiteRecommendation => ({
    site: testSite(),
    call: launches.length === 0 ? "closed" : "noGo",
    launches: launches.map(evaluation),
  });

  it("is undefined for ECMWF, even if a launch says it fell back", () => {
    expect(fallbackLine("ecmwf", [site(true), site(true)])).toBeUndefined();
  });
  it("is undefined for RRFS when nothing fell back, or nothing is shown", () => {
    expect(fallbackLine("rrfs", [site(false), site(false, false)])).toBeUndefined();
    expect(fallbackLine("rrfs", [])).toBeUndefined();
  });
  it("says RRFS doesn't cover the day when every evaluated site fell back", () => {
    expect(fallbackLine("rrfs", [site(true), site(true, true), site(true)])).toBe(
      "RRFS doesn't cover this day, so it uses ECMWF.",
    );
  });
  it("counts the sites that fell back when only some did", () => {
    expect(fallbackLine("rrfs", [site(true), site(false), site(true)])).toBe(
      "2 sites use ECMWF (RRFS doesn't cover this day).",
    );
  });
  it("uses the singular for one site out of several", () => {
    expect(fallbackLine("rrfs", [site(true), site(false), site(false)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover this day).",
    );
  });
  it("gives the all-sites line for a single evaluated site that fell back", () => {
    expect(fallbackLine("rrfs", [site(true)])).toBe("RRFS doesn't cover this day, so it uses ECMWF.");
  });
  it("counts a site as fallen back when any of its launches did", () => {
    expect(fallbackLine("rrfs", [site(true, false), site(false)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover this day).",
    );
  });
  it("doesn't count a site with no launch evaluations", () => {
    expect(fallbackLine("rrfs", [site(), site(true), site(true)])).toBe(
      "RRFS doesn't cover this day, so it uses ECMWF.",
    );
    expect(fallbackLine("rrfs", [site(), site(false), site(true)])).toBe(
      "1 site uses ECMWF (RRFS doesn't cover this day).",
    );
    expect(fallbackLine("rrfs", [site(), site()])).toBeUndefined();
  });
});

describe("siteModel", () => {
  const evaluation = (model: ModelName, fellBack: boolean): LaunchEvaluation => ({
    launch: testLaunch(),
    model,
    fellBack,
    daylight: [],
    window: undefined,
  });
  const rec = (launches: LaunchEvaluation[], best?: ModelName): SiteRecommendation => ({
    site: testSite(),
    call: best === undefined ? "noGo" : "flyable",
    launches,
    best:
      best === undefined
        ? undefined
        : {
            launch: testLaunch(),
            model: best,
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
  });

  it("is the best launch's model", () => {
    expect(siteModel(rec([evaluation("ecmwf", true), evaluation("rrfs", false)], "ecmwf"), "rrfs")).toBe("ecmwf");
    expect(siteModel(rec([evaluation("ecmwf", true), evaluation("rrfs", false)], "rrfs"), "rrfs")).toBe("rrfs");
  });
  it("is ECMWF with no window when every launch fell back", () => {
    expect(siteModel(rec([evaluation("ecmwf", true), evaluation("ecmwf", true)]), "rrfs")).toBe("ecmwf");
  });
  it("is the requested model with no window and mixed launches, or none", () => {
    expect(siteModel(rec([evaluation("ecmwf", true), evaluation("rrfs", false)]), "rrfs")).toBe("rrfs");
    expect(siteModel(rec([]), "rrfs")).toBe("rrfs");
  });
});

describe("launchFallbackNote", () => {
  it("says the launch uses ECMWF", () => {
    expect(launchFallbackNote).toBe("RRFS doesn't cover this day here, so this launch uses ECMWF.");
  });
});

describe("hourlyColumns", () => {
  const headers = (model: ModelName, kind: SiteKind): string[] =>
    hourlyColumns(model, kind, "imperial").map((c) => c.header);
  const reads = (model: ModelName, kind: SiteKind): string[] =>
    hourlyColumns(model, kind, "imperial").map((c) => `${c.side ?? "-"}:${c.value}`);

  it("puts the primary model first when it is ECMWF", () => {
    expect(headers("ecmwf", "flying")).toEqual([
      "Time",
      "ECMWF",
      "Wind / gust / dir (mph)",
      "RRFS",
      "RRFS wind / dir (mph)",
      "CAPE J/kg",
      "Cloud base",
      "TI °C",
    ]);
  });
  it("puts the primary model first when it is RRFS", () => {
    expect(headers("rrfs", "flying")).toEqual([
      "Time",
      "RRFS",
      "Wind / gust / dir (mph)",
      "ECMWF",
      "ECMWF wind / dir (mph)",
      "CAPE J/kg",
      "Cloud base",
      "TI °C",
    ]);
  });
  it("leaves out cloud base and TI at a kiting site, keeping CAPE", () => {
    expect(headers("rrfs", "kiting")).toEqual([
      "Time",
      "RRFS",
      "Wind / gust / dir (mph)",
      "ECMWF",
      "ECMWF wind / dir (mph)",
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
  it("shows the gust only on the primary wind column", () => {
    const withGust = hourlyColumns("rrfs", "flying", "imperial").filter((c) => c.value === "wind" && c.withGust);
    expect(withGust.map((c) => c.side)).toEqual(["primary"]);
  });
  it("names km/h in the wind headers", () => {
    const winds = hourlyColumns("rrfs", "flying", "metric").filter((c) => c.value === "wind");
    expect(winds.map((c) => c.header)).toEqual(["Wind / gust / dir (km/h)", "ECMWF wind / dir (km/h)"]);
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
  const low = (lowCloudPct: number): Reason => ({ kind: "lowCloud", severity: "caution", lowCloudPct });
  const aloft: Reason = { kind: "aloftWind", severity: "caution", aloft: { speedMph: 28, dirDeg: 270 } };

  it("has no line without cautions", () => {
    expect(cautionLine([], "imperial")).toBeUndefined();
  });
  it("lists one or two cautions without a count", () => {
    expect(cautionLine([low(70)], "imperial")).toBe("⚠ low cloud: 70% low cloud");
    expect(cautionLine([low(70), aloft], "imperial")).toBe("⚠ low cloud: 70% low cloud, wind aloft W 28 mph");
  });
  it("words the cautions in the units given", () => {
    expect(cautionLine([aloft], "metric")).toBe("⚠ wind aloft W 45 km/h");
  });
  it("shows at most two and counts the rest", () => {
    expect(cautionLine([low(61), low(62), low(63)], "imperial")).toBe(
      "⚠ low cloud: 61% low cloud, low cloud: 62% low cloud +1 more",
    );
    expect(cautionLine([low(61), low(62), low(63), low(64), low(65)], "imperial")).toMatch(/ \+3 more$/);
  });
  it("honours a custom cap", () => {
    expect(cautionLine([low(61), low(62), low(63)], "imperial", 1)).toBe("⚠ low cloud: 61% low cloud +2 more");
  });
  it("keeps commas inside a caution's text", () => {
    const both: Reason = { kind: "lowCloud", severity: "caution", cloudBaseM: 300, lowCloudPct: 70 };
    expect(cautionLine([both, aloft], "imperial")).toBe(
      "⚠ low cloud: base ≈984 ft above launch, 70% low cloud, wind aloft W 28 mph",
    );
  });
});

describe("reasonText", () => {
  const sev = { severity: "caution" } as const;
  const wind = (speedMph: number, dirDeg: number) => ({ speedMph, dirDeg });
  const neighbor = { distanceM: 8047, bearingDeg: 180, wind: wind(12, 0) };
  const cases: [Reason | { kind: "noFlyableHour"; severity: "info" }, string, string][] = [
    [{ kind: "noFlyableHour", severity: "info" }, "no flyable hour", "no flyable hour"],
    [{ kind: "noData", ...sev, missing: ["wind", "precipitation"] }, "no data: wind, precipitation", "no data: wind, precipitation"],
    [{ kind: "precipitation", ...sev, precipMm: 1.23 }, "rain 1.2 mm", "rain 1.2 mm"],
    [{ kind: "windTooStrong", ...sev, windMph: 22.4, maxMph: 18 }, "wind 22 mph over max 18 mph", "wind 36 km/h over max 29 km/h"],
    [{ kind: "nearMaxWind", ...sev, windMph: 17, maxMph: 18 }, "wind 17 mph near max 18 mph", "wind 27 km/h near max 29 km/h"],
    [{ kind: "windTooWeak", ...sev, windMph: 3, minMph: 5 }, "wind 3 mph under min 5 mph", "wind 5 km/h under min 8 km/h"],
    [{ kind: "gustTooStrong", ...sev, gustMph: 23, maxGustMph: 20 }, "gusts 23 mph over 20 mph", "gusts 37 km/h over 32 km/h"],
    [{ kind: "wrongDirection", ...sev, dirDeg: 0 }, "wind from N, outside launch directions", "wind from N, outside launch directions"],
    [{ kind: "overTheBack", ...sev, aloft: wind(22, 90) }, "over the back aloft: E 22 mph", "over the back aloft: E 35 km/h"],
    [{ kind: "strongAloft", ...sev, aloft: wind(36, 270) }, "wind aloft W 36 mph", "wind aloft W 58 km/h"],
    [{ kind: "aloftWind", ...sev, aloft: wind(26, 270) }, "wind aloft W 26 mph", "wind aloft W 42 km/h"],
    [{ kind: "neighborWindStrong", ...sev, ...neighbor, model: "rrfs" }, "inconsistent wind nearby: 5 mi S: N 12 mph (RRFS)", "inconsistent wind nearby: 8 km S: N 19 km/h (RRFS)"],
    [{ kind: "neighborWind", ...sev, ...neighbor, model: "ecmwf" }, "inconsistent wind nearby: 5 mi S: N 12 mph (ECMWF)", "inconsistent wind nearby: 8 km S: N 19 km/h (ECMWF)"],
    [{ kind: "neighborOffDirectionStrong", ...sev, ...neighbor }, "off-direction wind 5 mi S: N 12 mph", "off-direction wind 8 km S: N 19 km/h"],
    [{ kind: "neighborOffDirection", ...sev, ...neighbor }, "off-direction wind 5 mi S: N 12 mph", "off-direction wind 8 km S: N 19 km/h"],
    [{ kind: "stormsComing", ...sev, by: zdt("2026-11-10T15:00-07:00", "America/Denver") }, "storms forecast by 15:00", "storms forecast by 15:00"],
    [{ kind: "rrfsSeesStorms", ...sev }, "RRFS sees storms", "RRFS sees storms"],
    [{ kind: "ecmwfSeesStorms", ...sev }, "ECMWF sees storms", "ECMWF sees storms"],
    [{ kind: "overdevelopment", ...sev, capeJkg: 612.4 }, "overdevelopment risk (CAPE 612 J/kg)", "overdevelopment risk (CAPE 612 J/kg)"],
    [{ kind: "kitingGusts", ...sev, gustFactorMph: 9 }, "high gusts possible (gust factor 9 mph)", "high gusts possible (gust factor 14 km/h)"],
    [{ kind: "highGusts", ...sev, gustFactorMph: 12 }, "high gusts possible (gust factor 12 mph)", "high gusts possible (gust factor 19 km/h)"],
    [{ kind: "lowCloud", ...sev, cloudBaseM: 300 }, "low cloud: base ≈984 ft above launch", "low cloud: base ≈300 m above launch"],
    [{ kind: "lowCloud", ...sev, cloudBaseM: 300, lowCloudPct: 70 }, "low cloud: base ≈984 ft above launch, 70% low cloud", "low cloud: base ≈300 m above launch, 70% low cloud"],
    [{ kind: "directionNotIdeal", ...sev }, "wind direction only OK", "wind direction only OK"],
    [{ kind: "notCurated", ...sev }, "launch direction not curated", "launch direction not curated"],
    [{ kind: "sledder", ...sev }, "sledder", "sledder"],
    [{ kind: "ridgeLift", ...sev, wind: wind(14, 270) }, "ridge lift: W 14 mph on the ridge", "ridge lift: W 23 km/h on the ridge"],
    [{ kind: "xcPotential", ...sev, thermalIndexC: -3.14, blhM: 2100.4 }, "XC potential (thermal index -3.1 °C, BLH 2100 m)", "XC potential (thermal index -3.1 °C, BLH 2100 m)"],
    [{ kind: "capeUnavailable", ...sev }, "CAPE: n/a", "CAPE: n/a"],
    [{ kind: "gustUnavailable", ...sev }, "gusts: n/a", "gusts: n/a"],
    [{ kind: "aloftWindUnavailable", ...sev }, "wind aloft: n/a", "wind aloft: n/a"],
    [{ kind: "cloudBaseUnavailable", ...sev }, "cloud base: n/a", "cloud base: n/a"],
    [{ kind: "lowCloudCoverUnavailable", ...sev }, "low cloud cover: n/a", "low cloud cover: n/a"],
    [{ kind: "blhUnavailable", ...sev }, "BLH: n/a", "BLH: n/a"],
    [{ kind: "thermalIndexUnavailable", ...sev }, "thermal index: n/a", "thermal index: n/a"],
    [{ kind: "neighborUnavailable", ...sev }, "wind nearby: n/a", "wind nearby: n/a"],
  ];

  it.each(cases)("words $kind", (reason, imperial, metric) => {
    expect(reasonText(reason, "imperial")).toBe(imperial);
    expect(reasonText(reason, "metric")).toBe(metric);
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
