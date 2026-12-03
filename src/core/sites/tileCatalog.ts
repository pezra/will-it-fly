import type { Transport } from "../forecast/openMeteoClient";
import { isRecord } from "../isRecord";
import { tryParseJSON } from "../json";
import { parseSites } from "./parseSites";
import type { SiteRejection } from "./parseSites";
import { compareById } from "./site";
import type { Coordinate, Site } from "./site";
import type { CellKey, TileManifest } from "./tiles";
import { cellsNear } from "./tiles";

/** What looking one site up found. `notFound` is true when the server answered 404. */
export type SiteLookupResult =
  | { status: "found"; site: Site }
  | { status: "unknown" }
  | { status: "failed"; notFound: boolean };

/** A tile or the index that couldn't be read. */
export class TileLoadError extends Error {
  readonly notFound: boolean;
  /** True when the transport's request listener already reported the failure: an HTTP status or a failed request. */
  readonly reported: boolean;

  constructor(message: string, options?: { notFound?: boolean; reported?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "TileLoadError";
    this.notFound = options?.notFound ?? false;
    this.reported = options?.reported ?? false;
  }
}

export interface TileCatalog {
  /** The cells within `radiusMiles` of `start` that have a tile, so an empty cell is never "loading". */
  cellsFor(start: Coordinate, radiusMiles: number): CellKey[];
  /**
   * Fetches the tiles of `cells` that aren't loaded, all at once, and returns the sites of each
   * cell that is loaded, in the order asked, and the cells that failed. Never rejects. A cell
   * with no tile is loaded and empty. A failure isn't kept, so the next call fetches it again.
   */
  load(cells: readonly CellKey[]): Promise<{
    loaded: { cell: CellKey; sites: Site[] }[];
    failed: { cell: CellKey; notFound: boolean }[];
  }>;
  /** Looks one site up through the index, then its tile. Never rejects. */
  site(id: string): Promise<SiteLookupResult>;
  /**
   * The sites with these ids, sorted by id, fetching what isn't loaded through the index. An id the
   * index lacks is left out. Rejects with a TileLoadError when the index or a needed tile fails.
   */
  sites(ids: readonly string[]): Promise<Site[]>;
}

export interface TileCatalogOptions {
  manifest: TileManifest;
  transport: Transport;
  /** Hears each tile's dropped records, once per tile. */
  onRejected?: (rejected: SiteRejection[]) => void;
  /**
   * Hears each failed fetch that the transport didn't already report: a body that isn't JSON or
   * isn't the expected shape, or an unexpected exception. Once per fetch, however many callers wait on it.
   */
  onError?: (error: unknown) => void;
}

/**
 * Tiles from the manifest, fetched on demand through `transport` and kept for the page's life. A
 * tile or index fetch that fails isn't kept. Concurrent callers share one fetch per file.
 */
export function tileCatalog({ manifest, transport, onRejected, onError }: TileCatalogOptions): TileCatalog {
  const siteById = new Map<string, Site>();
  const tiles = new Map<CellKey, Promise<Site[]>>();
  let indexPromise: Promise<Record<string, CellKey>> | undefined;

  /**
   * Passes a failed fetch the transport didn't report to `onError`. Every tile and index fetch's
   * failure comes through here once, where its promise fails. Reporting must never break loading.
   */
  function reportFailure(error: unknown): void {
    if (error instanceof TileLoadError && error.reported) return;
    try {
      onError?.(error);
    } catch (reportError) {
      console.error("Could not report site data error", reportError);
    }
  }

  async function fetchJson(url: string, what: string): Promise<unknown> {
    let response;
    try {
      response = await transport(url);
    } catch (cause) {
      throw new TileLoadError(`${what}: request failed`, { reported: true, cause });
    }
    if (response.status !== 200) {
      throw new TileLoadError(`${what}: HTTP ${response.status}`, { notFound: response.status === 404, reported: true });
    }
    const parsed = tryParseJSON(response.body);
    if (!parsed.ok) throw new TileLoadError(`${what}: not JSON`, { cause: parsed.error });
    return parsed.value;
  }

  async function fetchTile(cell: CellKey): Promise<Site[]> {
    const url = Object.hasOwn(manifest.cells, cell) ? manifest.cells[cell] : undefined;
    // A cell the manifest lacks has no tile, which is not a failure.
    if (url === undefined) return [];
    const what = `site tile ${cell}`;
    const json = await fetchJson(url, what);
    let parsed;
    try {
      parsed = parseSites(json);
    } catch (cause) {
      throw new TileLoadError(`${what}: not a site catalog`, { cause });
    }
    if (parsed.rejected.length > 0) {
      try {
        onRejected?.(parsed.rejected);
      } catch (error) {
        // Reporting must never cost the pilot the sites that did load.
        console.error("Could not report rejected site records", error);
      }
    }
    for (const site of parsed.sites) siteById.set(site.id, site);
    return parsed.sites;
  }

  function tile(cell: CellKey): Promise<Site[]> {
    const have = tiles.get(cell);
    if (have !== undefined) return have;
    const promise = fetchTile(cell).catch((error: unknown) => {
      reportFailure(error);
      if (tiles.get(cell) === promise) tiles.delete(cell);
      throw error;
    });
    tiles.set(cell, promise);
    return promise;
  }

  async function fetchIndex(): Promise<Record<string, CellKey>> {
    const json = await fetchJson(manifest.index, "site index");
    if (!isRecord(json) || !Object.values(json).every((v) => typeof v === "string")) {
      throw new TileLoadError("site index: not an id to cell map");
    }
    return json as Record<string, CellKey>;
  }

  function index(): Promise<Record<string, CellKey>> {
    const promise = (indexPromise ??= fetchIndex().catch((error: unknown) => {
      reportFailure(error);
      if (indexPromise === promise) indexPromise = undefined;
      throw error;
    }));
    return promise;
  }

  const notFoundOf = (error: unknown): boolean => error instanceof TileLoadError && error.notFound;

  return {
    cellsFor: (start, radiusMiles) => cellsNear(start, radiusMiles).filter((c) => Object.hasOwn(manifest.cells, c)),

    async load(cells) {
      const outcomes = await Promise.all(
        cells.map((cell) =>
          tile(cell).then(
            (sites) => ({ cell, sites }),
            (error: unknown) => ({ cell, notFound: notFoundOf(error) }),
          ),
        ),
      );
      const loaded: { cell: CellKey; sites: Site[] }[] = [];
      const failed: { cell: CellKey; notFound: boolean }[] = [];
      for (const outcome of outcomes) {
        if ("notFound" in outcome) failed.push(outcome);
        else loaded.push(outcome);
      }
      return { loaded, failed };
    },

    async site(id) {
      try {
        const have = siteById.get(id);
        if (have !== undefined) return { status: "found", site: have };
        const ids = await index();
        if (!Object.hasOwn(ids, id)) return { status: "unknown" };
        await tile(ids[id] as CellKey);
        const site = siteById.get(id);
        return site === undefined ? { status: "unknown" } : { status: "found", site };
      } catch (error) {
        // Already reported where the index or tile fetch failed.
        return { status: "failed", notFound: notFoundOf(error) };
      }
    },

    async sites(ids) {
      const wanted = [...new Set(ids)];
      const missing = wanted.filter((id) => !siteById.has(id));
      if (missing.length > 0) {
        const cellOfId = await index();
        const cells = new Set<CellKey>();
        for (const id of missing) if (Object.hasOwn(cellOfId, id)) cells.add(cellOfId[id] as CellKey);
        await Promise.all([...cells].map(tile));
      }
      return wanted.flatMap((id) => siteById.get(id) ?? []).sort(compareById);
    },
  };
}
