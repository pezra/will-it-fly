import { describe, expect, it, vi } from "vitest";
import type { Transport, TransportResponse } from "../../../src/core/forecast/openMeteoClient";
import { buildSiteTiles } from "../../../src/core/sites/buildSiteTiles";
import type { SiteTiles } from "../../../src/core/sites/buildSiteTiles";
import type { SiteRejection } from "../../../src/core/sites/parseSites";
import { tileCatalog } from "../../../src/core/sites/tileCatalog";
import type { TileManifest } from "../../../src/core/sites/tiles";
import { withinReach, MAX_ROAD_MPH } from "../../../src/core/travel/driveTime";
import { appSites, regionFiles, sourcesFile } from "../../support/catalog";

const SOURCES = { sources: [{ id: "a", name: "A", url: "https://a.example/" }] };
const INDEX_URL = "/t/index.json";
const DENVER = { latitude: 39.74, longitude: -104.99 };
const RENO = { latitude: 39.53, longitude: -119.81 };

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

function site(id: string, latitude: number, longitude: number): Record<string, unknown> {
  return {
    id,
    name: id,
    sourceURL: "https://a.example/page",
    status: { state: "open" },
    rating: "Unrated",
    limits: { minMph: 4, maxMph: 15 },
    launches: [launch(`${id}/main`, latitude, longitude)],
  };
}

const ok = (json: unknown): TransportResponse => ({ status: 200, body: JSON.stringify(json) });
const tileUrl = (cell: string): string => `/t/sites-${cell}.json`;

/** A transport serving `tiles` under `/t/`. Requests are recorded; `hold` parks a URL's responses until `release`. */
class FakeNet {
  readonly requests: string[] = [];
  readonly routes = new Map<string, TransportResponse | Error>();
  private readonly held = new Set<string>();
  private readonly parked = new Map<string, (() => void)[]>();

  constructor(tiles: SiteTiles) {
    this.routes.set(INDEX_URL, ok(tiles.index));
    for (const [cell, tile] of Object.entries(tiles.tiles)) this.routes.set(tileUrl(cell), ok(tile));
  }

  readonly transport: Transport = async (url) => {
    this.requests.push(url);
    if (this.held.has(url)) await new Promise<void>((resolve) => this.parked.set(url, [...(this.parked.get(url) ?? []), resolve]));
    const route = this.routes.get(url) ?? { status: 404, body: "" };
    if (route instanceof Error) throw route;
    return route;
  };

  hold(...urls: string[]): void {
    for (const u of urls) this.held.add(u);
  }

  release(...urls: string[]): void {
    for (const u of urls) {
      this.held.delete(u);
      for (const resolve of this.parked.get(u) ?? []) resolve();
      this.parked.delete(u);
    }
  }

  count(url: string): number {
    return this.requests.filter((r) => r === url).length;
  }
}

function manifestFor(tiles: SiteTiles): TileManifest {
  return { index: INDEX_URL, cells: Object.fromEntries(Object.keys(tiles.tiles).map((c) => [c, tileUrl(c)])) };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

// Two sites in n38w106 (Denver), one in n38w108 (west of it), one in s34e150 (Sydney).
function fixture() {
  const tiles = buildSiteTiles(
    {
      "x.json": {
        sites: [
          site("a/zed", 39.5, -105.5),
          site("a/bee", 39.9, -105.1),
          site("a/west", 39.5, -107.5),
          site("a/far", -33.5, 151.5),
        ],
      },
    },
    SOURCES,
  );
  const net = new FakeNet(tiles);
  const catalog = tileCatalog({ manifest: manifestFor(tiles), transport: net.transport });
  return { tiles, net, catalog };
}

describe("tileCatalog cellsFor", () => {
  it("leaves out cells missing from the manifest", () => {
    const { catalog } = fixture();
    // Denver's 20 miles stay in one cell; 150 miles reach the tile to the west. Neighbors with no tile are left out.
    expect(catalog.cellsFor(DENVER, 20)).toEqual(["n38w106"]);
    expect(catalog.cellsFor(DENVER, 150)).toEqual(["n38w108", "n38w106"]);
    expect(catalog.cellsFor({ latitude: 0, longitude: 0 }, 50)).toEqual([]);
  });
});

describe("tileCatalog load", () => {
  it("issues every request before any resolves", async () => {
    const { net, catalog } = fixture();
    net.hold(tileUrl("n38w106"), tileUrl("n38w108"));
    const loading = catalog.load(["n38w106", "n38w108"]);
    await flush();
    expect(net.requests).toEqual([tileUrl("n38w106"), tileUrl("n38w108")]);
    net.release(tileUrl("n38w106"), tileUrl("n38w108"));
    const { loaded, failed } = await loading;
    expect(failed).toEqual([]);
    expect(loaded.map((l) => l.cell)).toEqual(["n38w106", "n38w108"]);
    expect(loaded[0]?.sites.map((s) => s.id)).toEqual(["a/bee", "a/zed"]);
    expect(loaded[1]?.sites.map((s) => s.id)).toEqual(["a/west"]);
  });

  it("fetches only cells it hasn't got, on a repeat or an overlapping call", async () => {
    const { net, catalog } = fixture();
    await catalog.load(["n38w106"]);
    const again = await catalog.load(["n38w106", "n38w108"]);
    expect(again.loaded.map((l) => l.cell)).toEqual(["n38w106", "n38w108"]);
    await catalog.load(["n38w106", "n38w108"]);
    expect(net.requests).toEqual([tileUrl("n38w106"), tileUrl("n38w108")]);
  });

  it("shares one in-flight fetch between concurrent callers", async () => {
    const { net, catalog } = fixture();
    net.hold(tileUrl("n38w106"));
    const first = catalog.load(["n38w106"]);
    const second = catalog.load(["n38w106"]);
    await flush();
    expect(net.count(tileUrl("n38w106"))).toBe(1);
    net.release(tileUrl("n38w106"));
    expect((await first).loaded).toHaveLength(1);
    expect((await second).loaded).toHaveLength(1);
  });

  it("treats a cell missing from the manifest as empty", async () => {
    const { net, catalog } = fixture();
    expect(await catalog.load(["n00e000"])).toEqual({ loaded: [{ cell: "n00e000", sites: [] }], failed: [] });
    expect(net.requests).toEqual([]);
  });

  it("reports a failure to every concurrent caller, then refetches on the next call", async () => {
    const { net, catalog } = fixture();
    const url = tileUrl("n38w106");
    net.routes.set(url, { status: 503, body: "" });
    net.hold(url);
    const first = catalog.load(["n38w106"]);
    const second = catalog.load(["n38w106"]);
    await flush();
    net.release(url);
    for (const result of [await first, await second]) {
      expect(result.loaded).toEqual([]);
      expect(result.failed).toEqual([{ cell: "n38w106", notFound: false }]);
    }
    expect(net.count(url)).toBe(1);

    net.routes.set(url, ok({ sites: [site("a/bee", 39.9, -105.1)] }));
    const retry = await catalog.load(["n38w106"]);
    expect(net.count(url)).toBe(2);
    expect(retry.failed).toEqual([]);
    expect(retry.loaded[0]?.sites.map((s) => s.id)).toEqual(["a/bee"]);
  });

  it("keeps the good cells when another fails, and tells a 404 from other failures", async () => {
    const { net, catalog } = fixture();
    net.routes.set(tileUrl("n38w108"), { status: 404, body: "" });
    const { loaded, failed } = await catalog.load(["n38w106", "n38w108"]);
    expect(loaded.map((l) => l.cell)).toEqual(["n38w106"]);
    expect(failed).toEqual([{ cell: "n38w108", notFound: true }]);
  });

  it("fails on a network error, bad JSON, or a body that isn't a catalog, without rejecting", async () => {
    const { net, catalog } = fixture();
    net.routes.set(tileUrl("n38w106"), new Error("offline"));
    net.routes.set(tileUrl("n38w108"), { status: 200, body: "<html>" });
    net.routes.set(tileUrl("s34e150"), ok({ nope: [] }));
    const { loaded, failed } = await catalog.load(["n38w106", "n38w108", "s34e150"]);
    expect(loaded).toEqual([]);
    expect(failed).toEqual([
      { cell: "n38w106", notFound: false },
      { cell: "n38w108", notFound: false },
      { cell: "s34e150", notFound: false },
    ]);
  });
});

describe("tileCatalog site", () => {
  it("finds a site through the index: one index fetch, one tile fetch", async () => {
    const { net, catalog } = fixture();
    const result = await catalog.site("a/zed");
    expect(result.status).toBe("found");
    expect(result.status === "found" && result.site.id).toBe("a/zed");
    expect(net.requests).toEqual([INDEX_URL, tileUrl("n38w106")]);
  });

  it("finds a site of a loaded tile without fetching", async () => {
    const { net, catalog } = fixture();
    await catalog.load(["n38w106"]);
    net.requests.length = 0;
    expect((await catalog.site("a/bee")).status).toBe("found");
    expect(net.requests).toEqual([]);
  });

  it("answers unknown for an id the index lacks, including names on Object.prototype", async () => {
    const { net, catalog } = fixture();
    expect(await catalog.site("a/nope")).toEqual({ status: "unknown" });
    expect(await catalog.site("constructor")).toEqual({ status: "unknown" });
    expect(net.requests).toEqual([INDEX_URL]);
  });

  it("fails on an index error, with notFound on a 404, and refetches the index after", async () => {
    const { net, catalog } = fixture();
    const good = net.routes.get(INDEX_URL);
    net.routes.set(INDEX_URL, { status: 500, body: "" });
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: false });
    net.routes.set(INDEX_URL, { status: 404, body: "" });
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: true });
    net.routes.set(INDEX_URL, good ?? new Error("no route"));
    expect((await catalog.site("a/zed")).status).toBe("found");
    expect(net.count(INDEX_URL)).toBe(3);
  });

  it("fails on a malformed index", async () => {
    const { net, catalog } = fixture();
    net.routes.set(INDEX_URL, ok({ "a/zed": 5 }));
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: false });
  });

  it("fails on a tile error, with notFound on a 404, and refetches the tile after", async () => {
    const { net, catalog } = fixture();
    const url = tileUrl("n38w106");
    net.routes.set(url, { status: 404, body: "" });
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: true });
    net.routes.set(url, { status: 502, body: "" });
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: false });
    net.routes.set(url, ok({ sites: [site("a/zed", 39.5, -105.5)] }));
    expect((await catalog.site("a/zed")).status).toBe("found");
    expect(net.count(url)).toBe(3);
  });

  it("fetches the index once across calls, concurrent or not", async () => {
    const { net, catalog } = fixture();
    net.hold(INDEX_URL);
    const a = catalog.site("a/zed");
    const b = catalog.site("a/west");
    await flush();
    net.release(INDEX_URL);
    await Promise.all([a, b]);
    await catalog.site("a/far");
    expect(net.count(INDEX_URL)).toBe(1);
  });
});

describe("tileCatalog sites", () => {
  it("returns the sites sorted by id, whatever the order asked", async () => {
    const { catalog } = fixture();
    const ids = ["a/zed", "a/west", "a/bee"];
    expect((await catalog.sites(ids)).map((s) => s.id)).toEqual(["a/bee", "a/west", "a/zed"]);
    expect((await catalog.sites([...ids].reverse())).map((s) => s.id)).toEqual(["a/bee", "a/west", "a/zed"]);
  });

  it("fetches nothing for loaded ids, and goes through the index for the rest", async () => {
    const { net, catalog } = fixture();
    await catalog.load(["n38w106"]);
    net.requests.length = 0;
    await catalog.sites(["a/bee", "a/zed"]);
    expect(net.requests).toEqual([]);
    await catalog.sites(["a/bee", "a/west", "a/far"]);
    expect(net.requests).toEqual([INDEX_URL, tileUrl("n38w108"), tileUrl("s34e150")]);
  });

  it("leaves out ids the index lacks, and returns an empty list for no ids without fetching", async () => {
    const { net, catalog } = fixture();
    expect((await catalog.sites(["a/zed", "a/nope"])).map((s) => s.id)).toEqual(["a/zed"]);
    net.requests.length = 0;
    expect(await catalog.sites([])).toEqual([]);
    expect(net.requests).toEqual([]);
  });

  it("returns one site for a repeated id", async () => {
    const { catalog } = fixture();
    expect((await catalog.sites(["a/zed", "a/zed"])).map((s) => s.id)).toEqual(["a/zed"]);
  });

  it("rejects on a failed tile or index, and works after the failure clears", async () => {
    const { net, catalog } = fixture();
    const url = tileUrl("n38w108");
    net.routes.set(url, { status: 503, body: "" });
    await expect(catalog.sites(["a/bee", "a/west"])).rejects.toThrow();
    net.routes.set(url, ok({ sites: [site("a/west", 39.5, -107.5)] }));
    expect((await catalog.sites(["a/bee", "a/west"])).map((s) => s.id)).toEqual(["a/bee", "a/west"]);

    const other = fixture();
    other.net.routes.set(INDEX_URL, { status: 500, body: "" });
    await expect(other.catalog.sites(["a/bee"])).rejects.toThrow();
  });
});

describe("tileCatalog rejections", () => {
  function withBadRecord(onRejected: (rejected: SiteRejection[]) => void) {
    const tiles = buildSiteTiles({ "x.json": { sites: [site("a/bee", 39.9, -105.1)] } }, SOURCES);
    const net = new FakeNet(tiles);
    const bad = { id: "a/bad", name: "Bad" };
    net.routes.set(tileUrl("n38w106"), ok({ sites: [site("a/bee", 39.9, -105.1), bad] }));
    return { net, catalog: tileCatalog({ manifest: manifestFor(tiles), transport: net.transport, onRejected }) };
  }

  it("reports a tile's rejected records once per tile, and keeps the good sites", async () => {
    const onRejected = vi.fn();
    const { catalog } = withBadRecord(onRejected);
    const first = await catalog.load(["n38w106"]);
    await catalog.load(["n38w106"]);
    await catalog.site("a/bee");
    expect(first.loaded[0]?.sites.map((s) => s.id)).toEqual(["a/bee"]);
    expect(onRejected).toHaveBeenCalledTimes(1);
    const rejected = onRejected.mock.calls[0]?.[0] as SiteRejection[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.dropped).toBe("site");
  });

  it("still loads the tile when onRejected throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { catalog } = withBadRecord(() => {
        throw new Error("reporter down");
      });
      expect((await catalog.load(["n38w106"])).loaded).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });
});

describe("tileCatalog against the real data", () => {
  // The radii the app offers, from src/ui/travelSettings.ts (core tests may not import src/ui):
  // Kite 15, 30 and 60 min; Fly 1 to 4 h.
  const RADII = [
    { kind: "kiting", hours: 15 / 60 },
    { kind: "kiting", hours: 30 / 60 },
    { kind: "kiting", hours: 1 },
    { kind: "flying", hours: 1 },
    { kind: "flying", hours: 2 },
    { kind: "flying", hours: 3 },
    { kind: "flying", hours: 4 },
  ] as const;

  const tiles = buildSiteTiles(regionFiles(), sourcesFile());

  for (const [name, start] of [
    ["Denver", DENVER],
    ["Reno", RENO],
  ] as const) {
    it(`lists the same sites near ${name} as the whole catalog does`, async () => {
      const catalog = tileCatalog({ manifest: manifestFor(tiles), transport: new FakeNet(tiles).transport });
      let any = false;
      for (const { kind, hours } of RADII) {
        const cells = catalog.cellsFor(start, MAX_ROAD_MPH * hours);
        const { loaded, failed } = await catalog.load(cells);
        expect(failed).toEqual([]);
        const fromTiles = withinReach(
          loaded.flatMap((l) => l.sites).filter((s) => s.kind === kind),
          start,
          hours,
        );
        const fromCatalog = withinReach(
          appSites().filter((s) => s.kind === kind),
          start,
          hours,
        );
        const ids = (sites: { id: string }[]): string[] => sites.map((s) => s.id).sort();
        expect(ids(fromTiles), `${kind} ${hours} h`).toEqual(ids(fromCatalog));
        if (fromCatalog.length > 0) any = true;
      }
      expect(any).toBe(true);
    });
  }
});

describe("tileCatalog onError", () => {
  function withOnError(onError: (error: unknown) => void) {
    const { tiles, net } = fixture();
    return { net, catalog: tileCatalog({ manifest: manifestFor(tiles), transport: net.transport, onError }) };
  }

  it("hears a 200 body that isn't JSON once, however many callers share the fetch", async () => {
    const onError = vi.fn();
    const { net, catalog } = withOnError(onError);
    net.routes.set(tileUrl("n38w106"), { status: 200, body: "<html>" });
    const [a, b] = await Promise.all([catalog.load(["n38w106"]), catalog.load(["n38w106"])]);
    expect(a.failed).toHaveLength(1);
    expect(b.failed).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("hears a tile that isn't a site catalog and an index that isn't a map", async () => {
    const onError = vi.fn();
    const { net, catalog } = withOnError(onError);
    net.routes.set(tileUrl("n38w106"), ok({ nope: true }));
    await catalog.load(["n38w106"]);
    expect(onError).toHaveBeenCalledTimes(1);
    net.routes.set(INDEX_URL, ok([1]));
    expect(await catalog.site("a/zed")).toEqual({ status: "failed", notFound: false });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("leaves HTTP failures and failed requests to the transport's listener", async () => {
    const onError = vi.fn();
    const { net, catalog } = withOnError(onError);
    net.routes.set(tileUrl("n38w106"), { status: 503, body: "" });
    net.routes.set(tileUrl("n38w108"), new Error("offline"));
    net.routes.set(INDEX_URL, { status: 404, body: "" });
    await catalog.load(["n38w106", "n38w108"]);
    await catalog.site("a/zed");
    expect(onError).not.toHaveBeenCalled();
  });

  it("still loads when onError throws", async () => {
    const { net, catalog } = withOnError(() => {
      throw new Error("sentry down");
    });
    net.routes.set(tileUrl("n38w106"), { status: 200, body: "<html>" });
    const { loaded, failed } = await catalog.load(["n38w106", "n38w108"]);
    expect(failed.map((f) => f.cell)).toEqual(["n38w106"]);
    expect(loaded.map((l) => l.cell)).toEqual(["n38w108"]);
  });
});
