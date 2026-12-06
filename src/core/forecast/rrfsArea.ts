import { toRad } from "../sites/coordinate";
import type { Coordinate } from "../sites/site";

/** The HRRR grid's own sphere, which Open-Meteo's `ncep_rrfs_conus` uses. Not `EARTH_RADIUS_M`. */
const GRID_RADIUS_M = 6_371_229;
/** Lambert conformal conic: the standard parallel and the origin latitude coincide. */
const STANDARD_PARALLEL_DEG = 38.5;
const CENTRAL_MERIDIAN_DEG = -97.5;
const CELL_M = 3000;
const FIRST_CELL = { latitude: 21.138123, longitude: -122.719528 };
const GRID_COLUMNS = 1799;
const GRID_ROWS = 1059;
/**
 * Cells (15 km) kept clear of the grid's edges. Open-Meteo may pick a cell some way from the point,
 * and one RRFS point off the grid fails the whole request.
 */
const INSET_CELLS = 5;

const PARALLEL = toRad(STANDARD_PARALLEL_DEG);
const CONE = Math.sin(PARALLEL);
const SCALE = (Math.cos(PARALLEL) * Math.tan(Math.PI / 4 + PARALLEL / 2) ** CONE) / CONE;
const RHO_0 = (GRID_RADIUS_M * SCALE) / Math.tan(Math.PI / 4 + PARALLEL / 2) ** CONE;

function project({ latitude, longitude }: Coordinate): { x: number; y: number } {
  const rho = (GRID_RADIUS_M * SCALE) / Math.tan(Math.PI / 4 + toRad(latitude) / 2) ** CONE;
  const theta = CONE * toRad(longitude - CENTRAL_MERIDIAN_DEG);
  return { x: rho * Math.sin(theta), y: RHO_0 - rho * Math.cos(theta) };
}

const ORIGIN = project(FIRST_CELL);

/**
 * Whether Open-Meteo's `ncep_rrfs_conus` (RRFS) covers a point: inside the HRRR 3 km Lambert grid
 * (1799 by 1059 cells from 21.138123 N, 122.719528 W), less a 5-cell (15 km) inset at every edge.
 * Checked against Open-Meteo's answers on 2026-12-05 for the places in
 * test/core/forecast/rrfsArea.test.ts.
 */
export function inRrfsArea(coordinate: Coordinate): boolean {
  const { x, y } = project(coordinate);
  const i = (x - ORIGIN.x) / CELL_M;
  const j = (y - ORIGIN.y) / CELL_M;
  return (
    i >= INSET_CELLS &&
    i <= GRID_COLUMNS - 1 - INSET_CELLS &&
    j >= INSET_CELLS &&
    j <= GRID_ROWS - 1 - INSET_CELLS
  );
}
