import type { TileCatalog } from "../core/sites/tileCatalog";
import type { Site } from "../core/sites/site";
import type { CellKey } from "../core/sites/tiles";

/**
 * The tiles loaded so far and the cells whose load failed. Tiles are immutable within an app
 * version, so a tile loaded for any start is as good as one loaded for this one: results are merged
 * and never stale, and what is ready is derived from the cells currently wanted (`nearbyView`).
 */
export interface NearbyState {
  loaded: Record<CellKey, Site[]>;
  failed: Record<CellKey, { notFound: boolean }>;
}

export const EMPTY_NEARBY: NearbyState = { loaded: {}, failed: {} };

/** What `TileCatalog.load` answers. */
export type NearbyResult = Awaited<ReturnType<TileCatalog["load"]>>;

/**
 * `state` with `result` merged in. A loaded cell is added and its failure removed; a failure for a
 * cell that is already loaded is ignored. Returns `state` itself when nothing changes.
 */
export function mergeNearby(state: NearbyState, result: NearbyResult): NearbyState {
  const loaded = { ...state.loaded };
  const failed = { ...state.failed };
  let changed = result.loaded.length > 0;
  for (const { cell, sites } of result.loaded) {
    loaded[cell] = sites;
    delete failed[cell];
  }
  for (const { cell, notFound } of result.failed) {
    if (cell in loaded || failed[cell]?.notFound === notFound) continue;
    failed[cell] = { notFound };
    changed = true;
  }
  return changed ? { loaded, failed } : state;
}

/**
 * `state` with the failures of `cells` cleared, so a cell about to be fetched again doesn't count as
 * settled on its old failure. Returns `state` itself when none of them failed.
 */
export function retryNearby(state: NearbyState, cells: readonly CellKey[]): NearbyState {
  if (!cells.some((cell) => cell in state.failed)) return state;
  const failed = { ...state.failed };
  for (const cell of cells) delete failed[cell];
  return { loaded: state.loaded, failed };
}

/** The `cells` that `state` hasn't loaded, in the order given: the ones a load must fetch. */
export function unloadedCells(state: NearbyState, cells: readonly CellKey[]): CellKey[] {
  return cells.filter((cell) => !(cell in state.loaded));
}

/** What `nearbyView` says about the current cells. */
export interface NearbyView {
  /** Every cell is loaded or failed, so nothing is still on its way. */
  settled: boolean;
  /** The loaded sites of the cells, sorted by id. */
  sites: Site[];
  /** The cells that failed. */
  failedCells: CellKey[];
  /** True if any failed cell was a 404: the app is out of date, so a retry can't help. */
  notFound: boolean;
}

const byId = (a: Site, b: Site): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The state of `cells` in `state`. Cells outside `cells` count for nothing. */
export function nearbyView(state: NearbyState, cells: readonly CellKey[]): NearbyView {
  const failedCells = cells.filter((cell) => !(cell in state.loaded) && cell in state.failed);
  return {
    settled: cells.every((cell) => cell in state.loaded || cell in state.failed),
    sites: cells.flatMap((cell) => state.loaded[cell] ?? []).sort(byId),
    failedCells,
    notFound: failedCells.some((cell) => state.failed[cell]?.notFound === true),
  };
}

/** The cells, sorted and joined: a string that is the same for the same set, for a hook dependency. */
export function cellsKey(cells: readonly CellKey[]): string {
  return [...cells].sort().join(",");
}
