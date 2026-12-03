import { parseSites } from "../../src/core/sites/parseSites";
import type { Site } from "../../src/core/sites/site";

const files = import.meta.glob<unknown>("../../sites/*.json", { eager: true, import: "default" });
const SOURCES_PATH = "../../sites/sources.json";

/** The region files by file name (`us-co.json`), without `sources.json`, in file-name order. */
export function regionFiles(): Record<string, unknown> {
  const entries = Object.entries(files)
    .filter(([path]) => path !== SOURCES_PATH)
    .map(([path, json]): [string, unknown] => [path.slice(path.lastIndexOf("/") + 1), json])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

/** `sites/sources.json`. */
export function sourcesFile(): unknown {
  return files[SOURCES_PATH];
}

/** Every region file's raw sites in one `{ sites: [...] }`, in file-name order then file order. */
export function catalogJson(): { sites: unknown[] } {
  return {
    sites: Object.values(regionFiles()).flatMap((json) => (json as { sites: unknown[] }).sites),
  };
}

/** Every site, parsed, training hills kept. */
export function allSites(): Site[] {
  return parseSites(catalogJson()).sites;
}

/** The sites the app lists: no training hills. */
export function appSites(): Site[] {
  return allSites().filter((s) => s.trainingHill !== true);
}
