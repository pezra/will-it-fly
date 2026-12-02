import { describe, expect, it, vi } from "vitest";
import sample from "../../fixtures/sites-sample.json?raw";
import { DEFAULT_WIND_LIMITS, elevationM } from "../../../src/core/sites/site";
import { bundledSiteProvider, memoizedProvider, type SiteProvider } from "../../../src/core/sites/siteProvider";
import { parseSites, parseSources, SiteDataError, type SiteRejection } from "../../../src/core/sites/parseSites";

const sampleJson: unknown = JSON.parse(sample);

function provider() {
  return bundledSiteProvider(sampleJson);
}

/** The sites `parseSites` kept. */
function sitesOf(json: unknown) {
  return parseSites(json).sites;
}

type Path = (string | number)[];

/** A deep copy of the sample with one value set (or deleted when `value` is undefined). */
function broken(path: Path, value?: unknown): unknown {
  const copy: unknown = JSON.parse(sample);
  let node = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1]!;
  if (value === undefined) delete node[last];
  else node[last] = value;
  return copy;
}

describe("bundledSiteProvider", () => {
  it("decodesSampleSites", async () => {
    const sites = await provider().sites();
    expect(sites.length).toBe(2);
    const glenwood = sites.find((s) => s.id === "rmhpa/glenwood-lookout");
    expect(glenwood).toBeDefined();
    if (glenwood === undefined) return;
    expect(glenwood.status).toEqual({ state: "open" });
    expect(glenwood.launches.length).toBe(2);
    expect(glenwood.launches.map((l) => l.id)).toEqual([
      "rmhpa/glenwood-lookout/north",
      "rmhpa/glenwood-lookout/south",
    ]);
    expect(glenwood.limits.idealMph).toBe(8);
    const [north, south] = glenwood.launches;
    expect(north?.limits).toBeUndefined();
    expect(south?.limits).toStrictEqual({ minMph: 3, maxMph: 12 });
    expect(north?.directions.ok).toEqual([{ from: 330, to: 30 }]);
    expect(Math.abs(elevationM(north!) - 2400.3)).toBeLessThan(0.1);
  });

  it("decodesClosedSite", async () => {
    const sites = await provider().sites();
    const wolcott = sites.find((s) => s.id === "rmhpa/wolcott");
    expect(wolcott?.status).toEqual({ state: "closed", reason: "CURRENTLY CLOSED" });
    expect(wolcott?.launches[0]?.directions.ok).toEqual([]);
  });

  it("missingResourceThrows (a non-catalog value rejects with SiteDataError)", async () => {
    await expect(bundledSiteProvider("nope").sites()).rejects.toBeInstanceOf(SiteDataError);
  });

  it("tells onRejected about dropped records, and keeps the rest", async () => {
    const calls: SiteRejection[][] = [];
    const j = broken(["sites", 0, "status"], { state: "ajar" });
    const sites = await bundledSiteProvider(j, (r) => calls.push(r)).sites();
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject([{ dropped: "site", where: expect.stringContaining("status") as string }]);
  });

  it("still serves the sites when onRejected throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const j = broken(["sites", 0, "status"], { state: "ajar" });
    const sites = await bundledSiteProvider(j, () => {
      throw new Error("reporting failed");
    }).sites();
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it("does not call onRejected for a clean catalog", async () => {
    const calls: SiteRejection[][] = [];
    await bundledSiteProvider(sampleJson, (r) => calls.push(r)).sites();
    expect(calls).toEqual([]);
  });

  it("memoizedProvider reads once and shares the result", async () => {
    let calls = 0;
    const inner: SiteProvider = {
      sites: () => {
        calls++;
        return provider().sites();
      },
    };
    const memo = memoizedProvider(inner);
    const [a, b] = [await memo.sites(), await memo.sites()];
    expect(calls).toBe(1);
    expect(a).toBe(b);
  });

  it("memoizedProvider retries after a failed read", async () => {
    let calls = 0;
    const memo = memoizedProvider({
      sites: () => (++calls === 1 ? Promise.reject(new Error("boom")) : provider().sites()),
    });
    await expect(memo.sites()).rejects.toThrow("boom");
    expect((await memo.sites()).length).toBe(2);
    expect(calls).toBe(2);
  });

  it("defaultLimits", () => {
    expect(DEFAULT_WIND_LIMITS).toStrictEqual({ minMph: 0, maxMph: 15, gustFactorMph: 5 });
    expect(DEFAULT_WIND_LIMITS.idealMph).toBeUndefined();
  });
});

describe("parseSites", () => {
  it("rejects a site with a missing launches", () => {
    const { sites, rejected } = parseSites(broken(["sites", 0, "launches"]));
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.dropped).toBe("site");
    expect(rejected[0]?.where).toMatch(/rmhpa\/glenwood-lookout\)\.launches/);
  });

  it("keeps a site given an empty launches", () => {
    const { sites, rejected } = parseSites(broken(["sites", 0, "launches"], []));
    expect(rejected).toEqual([]);
    expect(sites[0]?.launches).toEqual([]);
  });

  it("parses a missing rating as undefined", () => {
    const sites = sitesOf(broken(["sites", 0, "rating"]));
    expect(sites[0]?.rating).toBeUndefined();
    expect(sites[1]?.rating).toBe("P2");
  });

  it("rejects a site with a bad status state", () => {
    const { sites, rejected } = parseSites(broken(["sites", 0, "status"], { state: "ajar" }));
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ dropped: "site" });
    expect(rejected[0]?.where).toMatch(/status/);
    expect(rejected[0]?.problem).toMatch(/ajar/);
  });

  it("rejects a site with bad limits, and no other", () => {
    const { sites, rejected } = parseSites(broken(["sites", 1, "limits", "maxMph"], "windy"));
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/glenwood-lookout"]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ dropped: "site" });
    expect(rejected[0]?.where).toMatch(/limits\.maxMph/);
  });

  it("drops a malformed launch and keeps the site's good one", () => {
    const j = broken(["sites", 0, "launches", 0, "directions", "ok", 0, "to"], "north");
    const { sites, rejected } = parseSites(j);
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/glenwood-lookout", "rmhpa/wolcott"]);
    expect(sites[0]?.launches.map((l) => l.id)).toEqual(["rmhpa/glenwood-lookout/south"]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ dropped: "launch" });
    expect(rejected[0]?.where).toMatch(/launches\[0\]\.directions\.ok\[0\]\.to/);
  });

  it("drops a site whose only launch is malformed, recording both", () => {
    const j = broken(["sites", 1, "launches", 0, "name"], 5);
    const { sites, rejected } = parseSites(j);
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/glenwood-lookout"]);
    expect(rejected.map((r) => r.dropped)).toEqual(["launch", "site"]);
    expect(rejected[0]?.where).toMatch(/rmhpa\/wolcott\)\.launches\[0\]\.name/);
    expect(rejected[1]?.where).toMatch(/rmhpa\/wolcott\)\.launches/);
    expect(rejected[1]?.problem).toMatch(/every launch was rejected/);
  });

  it("reports only the site when a dropped site also had a malformed launch", () => {
    const j = broken(["sites", 0, "launches", 0, "name"], 5) as { sites: Record<string, unknown>[] };
    j.sites[0]!["limits"] = "fast";
    const { sites, rejected } = parseSites(j);
    expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ dropped: "site" });
    expect(rejected[0]?.where).toMatch(/\.limits$/);
  });

  it("drops a launch that isn't an object", () => {
    const { sites, rejected } = parseSites(broken(["sites", 0, "launches", 1], 7));
    expect(sites[0]?.launches).toHaveLength(1);
    expect(rejected).toMatchObject([{ dropped: "launch" }]);
  });

  it("names the record in the rejection", () => {
    const { rejected } = parseSites(broken(["sites", 1, "name"]));
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.where).toMatch(/rmhpa\/wolcott/);
  });

  it("has no rejections for a clean catalog", () => {
    expect(parseSites(sampleJson).rejected).toEqual([]);
  });

  it("rejects a malformed top level", () => {
    expect(() => parseSites(null)).toThrow(SiteDataError);
    expect(() => parseSites({ sites: "x" })).toThrow(/sites/);
    expect(() => parseSites({ sites: 3 })).toThrow(SiteDataError);
  });

  it("no longer checks curatedOn", () => {
    expect(parseSites({ curatedOn: 3, sites: [] })).toEqual({ sites: [], rejected: [] });
  });

  it("carries where and problem on a SiteDataError", () => {
    try {
      parseSites(null);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SiteDataError);
      expect(e).toMatchObject({ where: "catalog", problem: "expected an object", message: "catalog: expected an object" });
    }
  });

  it("rethrows an error that isn't a SiteDataError", () => {
    const site = { ...(sampleJson as { sites: Record<string, unknown>[] }).sites[0] };
    Object.defineProperty(site, "name", {
      get() {
        throw new TypeError("boom");
      },
    });
    expect(() => parseSites({ sites: [site] })).toThrow(TypeError);
  });

  it("defaults a closed status without a reason to Closed", () => {
    const j = broken(["sites", 1, "status"], { state: "closed" });
    expect(sitesOf(j)[1]?.status).toEqual({ state: "closed", reason: "Closed" });
  });

  it("treats null optionals as absent", () => {
    const j = broken(["sites", 0, "notes"], null);
    const k = broken(["sites", 0, "limits", "idealMph"], null);
    expect("notes" in sitesOf(j)[0]!).toBe(false);
    expect("idealMph" in sitesOf(k)[0]!.limits).toBe(false);
  });

  it("parses curationNotes, treats null as absent and rejects a non-string", () => {
    const j = broken(["sites", 0, "curationNotes"], "elevation from Open-Meteo");
    expect(sitesOf(j)[0]?.curationNotes).toBe("elevation from Open-Meteo");
    const k = broken(["sites", 0, "curationNotes"], null);
    expect("curationNotes" in sitesOf(k)[0]!).toBe(false);
    const { sites, rejected } = parseSites(broken(["sites", 0, "curationNotes"], 3));
    expect(rejected).toHaveLength(1);
    expect(sites).toHaveLength(1);
  });

  it("drops JSON-only fields", () => {
    const north = sitesOf(sampleJson)[0]?.launches[0];
    expect(north).toStrictEqual({
      id: "rmhpa/glenwood-lookout/north",
      name: "North Launch",
      kind: "foot",
      coordinate: { latitude: 39.5428, longitude: -107.3003 },
      elevationFt: 7875,
      directions: { ok: [{ from: 330, to: 30 }], ideal: [{ from: 350, to: 10 }] },
    });
  });

  it("does not mutate its input", () => {
    const before = sample;
    parseSites(sampleJson);
    expect(JSON.stringify(sampleJson)).toBe(JSON.stringify(JSON.parse(before)));
  });

  it("decodesSoaringAndXc", () => {
    const sites = sitesOf({
      sites: [
        {
          ...(sampleJson as { sites: Record<string, unknown>[] }).sites[0],
          soaring: { notes: "n", minMph: 9, launchIds: ["a"] },
          xc: { notes: "x" },
        },
      ],
    });
    expect(sites[0]?.soaring).toEqual({ notes: "n", minMph: 9, launchIds: ["a"] });
    expect(sites[0]?.xc).toEqual({ notes: "x" });
    const bad = parseSites(broken(["sites", 0, "soaring"], {}));
    expect(bad.rejected).toMatchObject([{ dropped: "site" }]);
  });

  describe("kind", () => {
    /** The sample with each of the first site's launches given the matching kind. */
    function withKinds(...kinds: unknown[]): unknown {
      const copy = JSON.parse(sample) as { sites: { launches: Record<string, unknown>[] }[] };
      kinds.forEach((kind, i) => {
        const launch = copy.sites[0]!.launches[i]!;
        if (kind === undefined) delete launch["kind"];
        else launch["kind"] = kind;
      });
      return copy;
    }

    it("reads a launch's kind", () => {
      expect(sitesOf(sampleJson)[0]?.launches.map((l) => l.kind)).toEqual(["foot", "foot"]);
      expect(sitesOf(withKinds("tow", "foot"))[0]?.launches.map((l) => l.kind)).toEqual(["tow", "foot"]);
    });

    it("rejects a launch with no kind, an unknown kind or a non-string kind", () => {
      for (const bad of [undefined, null, "winch", "", 3, true]) {
        const { sites, rejected } = parseSites(withKinds(bad, "foot"));
        expect(sites[0]?.launches.map((l) => l.id)).toEqual(["rmhpa/glenwood-lookout/south"]);
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ dropped: "launch" });
        expect(rejected[0]?.where).toBe("sites[0] (rmhpa/glenwood-lookout).launches[0].kind");
      }
    });

    it("derives the site's kind from its launches", () => {
      expect(sitesOf(withKinds("kite", "kite"))[0]?.kind).toBe("kiting");
      expect(sitesOf(withKinds("foot", "foot"))[0]?.kind).toBe("flying");
      expect(sitesOf(withKinds("foot", "tow"))[0]?.kind).toBe("flying");
      expect(sitesOf(withKinds("tow", "foot"))[0]?.kind).toBe("flying");
    });

    it("rejects a site that mixes kite launches with foot or tow launches", () => {
      for (const other of ["foot", "tow"]) {
        for (const kinds of [["kite", other], [other, "kite"]]) {
          const { sites, rejected } = parseSites(withKinds(...kinds));
          expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
          expect(rejected).toMatchObject([{ dropped: "site" }]);
          expect(rejected[0]?.where).toBe("sites[0] (rmhpa/glenwood-lookout).launches");
        }
      }
    });

    it("rejects a site-level kind", () => {
      for (const bad of ["kiting", "flying"]) {
        const { sites, rejected } = parseSites(broken(["sites", 0, "kind"], bad));
        expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
        expect(rejected).toMatchObject([
          { dropped: "site", problem: expect.stringContaining("set kind on each launch") as unknown },
        ]);
        expect(rejected[0]?.where).toBe("sites[0] (rmhpa/glenwood-lookout).kind");
      }
    });

    it("calls a site with no launches flying", () => {
      expect(sitesOf(broken(["sites", 0, "launches"], []))[0]?.kind).toBe("flying");
    });

    it("keeps a kite site's good launch when its other launch is rejected", () => {
      const { sites, rejected } = parseSites(withKinds("kite", "winch"));
      expect(sites[0]?.kind).toBe("kiting");
      expect(sites[0]?.launches).toHaveLength(1);
      expect(rejected).toMatchObject([{ dropped: "launch" }]);
    });
  });

  describe("trainingHill", () => {
    it("reads trainingHill: true", () => {
      const site = sitesOf(broken(["sites", 0, "trainingHill"], true))[0];
      expect(site?.trainingHill).toBe(true);
    });

    it("leaves no key for false, null or absent", () => {
      expect(sitesOf(broken(["sites", 0, "trainingHill"], false))[0]).not.toHaveProperty("trainingHill");
      expect(sitesOf(broken(["sites", 0, "trainingHill"], null))[0]).not.toHaveProperty("trainingHill");
      expect(sitesOf(sampleJson)[0]).not.toHaveProperty("trainingHill");
    });

    it("rejects a non-boolean trainingHill", () => {
      const { sites, rejected } = parseSites(broken(["sites", 0, "trainingHill"], "yes"));
      expect(sites.map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
      expect(rejected).toMatchObject([{ dropped: "site" }]);
      expect(rejected[0]?.where).toBe("sites[0] (rmhpa/glenwood-lookout).trainingHill");
    });

    it("rejects a kiting site that is a training hill", () => {
      const copy = broken(["sites", 0, "trainingHill"], true) as { sites: { launches: Record<string, unknown>[] }[] };
      for (const l of copy.sites[0]!.launches) l["kind"] = "kite";
      const { rejected } = parseSites(copy);
      expect(rejected).toMatchObject([{ dropped: "site", problem: expect.stringContaining("training hill") as unknown }]);
      expect(rejected[0]?.where).toBe("sites[0] (rmhpa/glenwood-lookout).trainingHill");
    });

    it("is parsed by parseSites but left out by bundledSiteProvider", async () => {
      const json = broken(["sites", 0, "trainingHill"], true);
      expect(sitesOf(json)).toHaveLength(2);
      expect((await bundledSiteProvider(json).sites()).map((x) => x.id)).toEqual(["rmhpa/wolcott"]);
    });
  });

  describe("idealMaxMph", () => {
    it("is read next to idealMph, on a site or a launch", () => {
      const site = sitesOf(broken(["sites", 0, "limits", "idealMaxMph"], 12))[0];
      expect(site?.limits).toStrictEqual({ minMph: 0, idealMph: 8, idealMaxMph: 12, maxMph: 15, gustFactorMph: 7 });

      const launchLimits = { minMph: 3, idealMph: 5, idealMaxMph: 9, maxMph: 12 };
      const onLaunch = sitesOf(broken(["sites", 0, "launches", 1, "limits"], launchLimits))[0];
      expect(onLaunch?.launches[1]?.limits).toStrictEqual(launchLimits);
    });

    it("is absent when the JSON has none, or has null", () => {
      expect("idealMaxMph" in sitesOf(sampleJson)[0]!.limits).toBe(false);
      const j = broken(["sites", 0, "limits", "idealMaxMph"], null);
      expect("idealMaxMph" in sitesOf(j)[0]!.limits).toBe(false);
    });

    it("accepts idealMaxMph equal to idealMph", () => {
      const j = broken(["sites", 0, "limits", "idealMaxMph"], 8);
      expect(sitesOf(j)[0]?.limits.idealMaxMph).toBe(8);
    });

    it("rejects idealMaxMph below idealMph", () => {
      const j = broken(["sites", 0, "limits", "idealMaxMph"], 7.9);
      expect(parseSites(j).rejected).toMatchObject([{ dropped: "site" }]);
      expect(parseSites(j).rejected[0]?.where).toMatch(/limits\.idealMaxMph/);
    });

    it("rejects idealMaxMph without idealMph", () => {
      const j = broken(["sites", 1, "limits", "idealMaxMph"], 12);
      expect(parseSites(j).rejected).toMatchObject([{ dropped: "site" }]);
      expect(parseSites(j).rejected[0]?.where).toMatch(/rmhpa\/wolcott\)\.limits\.idealMaxMph/);
    });

    it("rejects a non-numeric idealMaxMph", () => {
      const j = broken(["sites", 0, "limits", "idealMaxMph"], "12");
      expect(parseSites(j).rejected[0]?.where).toMatch(/limits\.idealMaxMph/);
    });
  });
});

describe("parseSites limitsSource", () => {
  const flagged = (source?: string) => sitesOf(broken(["sites", 0, "limitsSource"], source))[0]!.limitsDefaulted;

  it("flags limits the curator defaulted", () => {
    expect(flagged("default")).toBe(true);
    expect(flagged("default, ideal from terrain (OpenTopoMap contours)")).toBe(true);
  });

  it("leaves limits from the source unflagged", () => {
    expect(flagged("page")).toBeUndefined();
    expect(flagged(undefined)).toBeUndefined();
  });
});

describe("parseSources", () => {
  it("decodes the sources", () => {
    expect(parseSources(sampleJson)).toEqual([{ id: "rmhpa", name: "RMHPA", url: "https://www.rmhpa.org/" }]);
  });

  it("rejects a malformed or repeated source", () => {
    expect(() => parseSources(broken(["sources"]))).toThrow(/sources/);
    expect(() => parseSources(broken(["sources", 0, "name"]))).toThrow(/sources\[0\]\.name/);
    const repeated = broken(["sources", 1], { id: "rmhpa", name: "Again", url: "https://example.com/" });
    expect(() => parseSources(repeated)).toThrow(/repeats 'rmhpa'/);
  });
});
