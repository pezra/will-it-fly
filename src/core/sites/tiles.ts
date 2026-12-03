import { EARTH_RADIUS_M, toDeg, toRad } from "./coordinate";
import { normalizedDegrees } from "./degreeArc";
import type { Coordinate } from "./site";
import { METERS_PER_MILE } from "../units";

/** The side of a tile cell in degrees. Changing it changes only generated files. */
export const CELL_DEG = 2;

/** A cell named by its south-west corner: `n38w106` is latitude [38, 40), longitude [-106, -104). */
export type CellKey = string;

/** Where the built tiles are: the id-to-cell index and each non-empty cell's tile. Values are URLs or paths. */
export interface TileManifest {
  index: string;
  cells: Record<CellKey, string>;
}

const LAT_CELLS = 180 / CELL_DEG;
const LON_CELLS = 360 / CELL_DEG;

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** Longitude folded into [-180, 180). */
function normalizedLongitude(lon: number): number {
  return normalizedDegrees(lon + 180) - 180;
}

/** The row of the cell holding `lat`, counted north from the south pole. Latitude 90 is in the top row. */
function latRow(lat: number): number {
  return Math.min(LAT_CELLS - 1, Math.max(0, Math.floor((lat + 90) / CELL_DEG)));
}

/** The column of the cell holding `lon` (already in [-180, 180)), counted east from -180. */
function lonColumn(lon: number): number {
  return Math.min(LON_CELLS - 1, Math.floor((lon + 180) / CELL_DEG));
}

function cellKey(row: number, column: number): CellKey {
  const lat = row * CELL_DEG - 90;
  const lon = column * CELL_DEG - 180;
  return `${lat >= 0 ? "n" : "s"}${pad(Math.abs(lat), 2)}${lon >= 0 ? "e" : "w"}${pad(Math.abs(lon), 3)}`;
}

/** The cell that holds `c`. */
export function cellOf(c: Coordinate): CellKey {
  return cellKey(latRow(c.latitude), lonColumn(normalizedLongitude(c.longitude)));
}

/**
 * The cells touching the bounding box of the circle of `radiusMiles` around `start`, rows south to
 * north, and within a row columns in ascending order from -180, so a box across the antimeridian
 * lists the w180 side first. The box wraps across the antimeridian, stops at the poles, and
 * spans every longitude when the circle holds a pole.
 */
export function cellsNear(start: Coordinate, radiusMiles: number): CellKey[] {
  const angle = (radiusMiles * METERS_PER_MILE) / EARTH_RADIUS_M;
  const radiusDeg = toDeg(angle);
  const south = Math.max(-90, start.latitude - radiusDeg);
  const north = Math.min(90, start.latitude + radiusDeg);

  // The widest longitude extent of a spherical cap of angular radius d centred at latitude phi
  // is asin(sin d / cos phi), reached where the circle is tangent to a meridian. When
  // sin d >= cos phi the circle holds a pole and every longitude is in range.
  const ratio = Math.sin(angle) / Math.cos(toRad(start.latitude));
  const reachesPole = north >= 90 || south <= -90 || !(ratio < 1);

  const columns = new Set<number>();
  if (reachesPole) {
    for (let c = 0; c < LON_CELLS; c++) columns.add(c);
  } else {
    const halfSpan = toDeg(Math.asin(ratio));
    const centre = normalizedLongitude(start.longitude);
    const first = Math.floor((centre - halfSpan + 180) / CELL_DEG);
    const last = Math.floor((centre + halfSpan + 180) / CELL_DEG);
    for (let c = first; c <= last; c++) columns.add(((c % LON_CELLS) + LON_CELLS) % LON_CELLS);
  }
  const sortedColumns = [...columns].sort((a, b) => a - b);

  const keys: CellKey[] = [];
  for (let row = latRow(south); row <= latRow(north); row++) {
    for (const column of sortedColumns) keys.push(cellKey(row, column));
  }
  return keys;
}
