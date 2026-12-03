import { describe, expect, it } from "vitest";
import { buildSiteTiles, isTileAsset, loadSiteTiles, sourceProblem } from "../../../src/core/sites/buildSiteTiles";
import { SiteDataError } from "../../../src/core/sites/parseSites";
import { cellOf } from "../../../src/core/sites/tiles";
import { appSites, regionFiles, sourcesFile } from "../../support/catalog";

const SOURCES = { sources: [{ id: "a", name: "A", url: "https://a.example/" }] };

function launch(id: string, latitude: number, longitude: number): Record<string, unknown> {
  return {
    id,
    name: id,
    kind: "foot",
    coordinate: { latitude, longitude },
    elevationFt: 5000,
    directions: { ok: [{ from: 0, to: 90 }], ideal: [] },
  };
}

function site(id: string, latitude: number, longitude: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: id,
    sourceURL: "https://a.example/page",
    status: { state: "open" },
    rating: "Unrated",
    limits: { minMph: 4, maxMph: 15 },
    launches: [launch(`${id}/main`, latitude, longitude)],
    ...extra,
  };
}

function problemsOf(regions: Record<string, unknown>, sources: unknown = SOURCES): string {
  try {
    buildSiteTiles(regions, sources);
  } catch (e) {
    expect(e).toBeInstanceOf(SiteDataError);
    return (e as SiteDataError).message;
  }
  throw new Error("expected buildSiteTiles to throw");
}

describe("buildSiteTiles", () => {
  it("groups raw records by the first launch's cell, sorted by id, and indexes every id", () => {
    const z = site("a/zed", 39.5, -105.5);
    const b = site("a/bee", 39.9, -105.1);
    const far = site("a/far", -33.5, 151.5);
    const { tiles, index } = buildSiteTiles({ "x.json": { sites: [z, far] }, "y.json": { sites: [b] } }, SOURCES);
    expect(tiles).toEqual({ n38w106: { sites: [b, z] }, s34e150: { sites: [far] } });
    expect(index).toEqual({ "a/bee": "n38w106", "a/zed": "n38w106", "a/far": "s34e150" });
  });

  it("leaves training hills out of the tiles and the index", () => {
    const hill = site("a/hill", 39.5, -105.5, { trainingHill: true });
    const real = site("a/real", 39.5, -105.5);
    const { tiles, index } = buildSiteTiles({ "x.json": { sites: [hill, real] } }, SOURCES);
    expect(tiles).toEqual({ n38w106: { sites: [real] } });
    expect(index).toEqual({ "a/real": "n38w106" });
  });

  it("names the file for a rejected record", () => {
    const bad = site("a/bad", 39.5, -105.5, { limits: "none" });
    expect(problemsOf({ "us-co.json": { sites: [bad] } })).toContain("us-co.json");
  });

  it("names the file and id for a site with no launches", () => {
    const empty = site("a/empty", 39.5, -105.5, { launches: [] });
    expect(problemsOf({ "us-co.json": { sites: [empty] } })).toContain("us-co.json");
  });

  it("names both files for an id in two files", () => {
    const dup = site("a/dup", 39.5, -105.5);
    const message = problemsOf({ "us-co.json": { sites: [dup] }, "us-nv.json": { sites: [dup] } });
    expect(message).toContain("us-nv.json: a/dup: also in us-co.json");
  });

  it("names the id for a prefix that is no source", () => {
    expect(problemsOf({ "us-co.json": { sites: [site("q/odd", 39.5, -105.5)] } })).toContain("us-co.json: q/odd");
  });

  it("names the id for a sourceURL off its source's host", () => {
    const off = site("a/off", 39.5, -105.5, { sourceURL: "https://elsewhere.example/x" });
    expect(problemsOf({ "us-co.json": { sites: [off] } })).toContain("us-co.json: a/off: sourceURL host");
  });

  it("rejects every prefix when sources.json lists no sources", () => {
    const regions = { "x.json": { sites: [site("a/x", 39.5, -105.5)] } };
    expect(problemsOf(regions, { sources: [] })).toContain("id prefix 'a' is not a source id");
  });

  it("throws for a bad sources file", () => {
    expect(problemsOf({ "us-co.json": { sites: [] } }, { sources: "nope" })).toContain("sources.json");
  });

  it("lists every problem at once", () => {
    const message = problemsOf({
      "us-co.json": { sites: [site("q/odd", 39.5, -105.5)] },
      "us-nv.json": { sites: [site("a/off", 39.5, -105.5, { sourceURL: "https://elsewhere.example/" })] },
    });
    expect(message).toContain("q/odd");
    expect(message).toContain("a/off");
  });

  it("builds the real region files, indexing every site the app lists", () => {
    const { tiles, index } = buildSiteTiles(regionFiles(), sourcesFile());
    expect(Object.keys(index).length).toBe(appSites().length);
    for (const s of appSites()) expect(index[s.id]).toBe(cellOf(s.launches[0]!.coordinate));
    expect(Object.values(tiles).reduce((n, t) => n + t.sites.length, 0)).toBe(appSites().length);
  });
});

describe("sourceProblem", () => {
  const sources = [{ id: "a", name: "A", url: "https://a.example/" }];
  it("accepts a matching host", () => {
    expect(sourceProblem("a/x", "https://a.example/deep", sources)).toBeUndefined();
  });
  it("ignores userinfo and a default port", () => {
    const rmhpa = [{ id: "a", name: "A", url: "https://www.rmhpa.org/" }];
    expect(sourceProblem("a/x", "https://www.rmhpa.org:443/x", rmhpa)).toBeUndefined();
    expect(sourceProblem("a/x", "https://me:pw@www.rmhpa.org/x", rmhpa)).toBeUndefined();
    expect(sourceProblem("a/x", "http://www.rmhpa.org:80/x", [{ id: "a", name: "A", url: "http://www.rmhpa.org/" }])).toBeUndefined();
    expect(sourceProblem("a/x", "https://www.rmhpa.org:8443/x", rmhpa)).toBeDefined();
    expect(sourceProblem("a/x", "https://www.rmhpa.org:80/x", rmhpa)).toBeDefined();
  });
  it("rejects an unknown prefix and a different host", () => {
    expect(sourceProblem("b/x", "https://a.example/", sources)).toBeDefined();
    expect(sourceProblem("a/x", "https://b.example/", sources)).toBeDefined();
  });
});

describe("loadSiteTiles", () => {
  const file = (name: string, json: unknown) => ({ name, text: JSON.stringify(json) });

  it("splits out sources.json and builds the region files", () => {
    const a = site("a/one", 39.5, -105.5);
    const { tiles, index } = loadSiteTiles([file("sources.json", SOURCES), file("us-co.json", { sites: [a] })]);
    expect(tiles).toEqual({ n38w106: { sites: [a] } });
    expect(index).toEqual({ "a/one": "n38w106" });
  });

  it("names the file of a rejected record", () => {
    const bad = site("a/bad", 39.5, -105.5, { limits: "none" });
    expect(() => loadSiteTiles([file("sources.json", SOURCES), file("us-co.json", { sites: [bad] })])).toThrow(
      /us-co\.json/,
    );
  });

  it("names a file that isn't JSON", () => {
    const broken = { name: "us-nv.json", text: "{ nope" };
    expect(() => loadSiteTiles([file("sources.json", SOURCES), broken])).toThrow(SiteDataError);
    expect(() => loadSiteTiles([file("sources.json", SOURCES), broken])).toThrow(/us-nv\.json/);
  });

  it("fails without sources.json", () => {
    expect(() => loadSiteTiles([file("us-co.json", { sites: [] })])).toThrow(/sources\.json/);
  });
});

describe("isTileAsset", () => {
  it("is true for built tiles and the index", () => {
    expect(isTileAsset("assets/sites-n38w106-B1x_9a.json")).toBe(true);
    expect(isTileAsset("assets/sites-s04w078-abc.json")).toBe(true);
    expect(isTileAsset("assets/site-index-abc.json")).toBe(true);
  });

  it("is false for the shell and other assets", () => {
    expect(isTileAsset("assets/index-abc.js")).toBe(false);
    expect(isTileAsset("assets/index-abc.css")).toBe(false);
    expect(isTileAsset("index.html")).toBe(false);
    expect(isTileAsset("sites-n38w106-abc.json")).toBe(false);
    expect(isTileAsset("assets/sites-n38w106-abc.js")).toBe(false);
  });
});
