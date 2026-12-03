import manifest from "virtual:site-tiles";
import { parseSources } from "../core/sites/parseSites";
import type { SiteRejection } from "../core/sites/parseSites";
import type { SiteSource } from "../core/sites/site";
import { tileCatalog } from "../core/sites/tileCatalog";
import type { TileCatalog } from "../core/sites/tileCatalog";
import type { TileManifest } from "../core/sites/tiles";
import sourcesFile from "../../sites/sources.json";
import { reportCatalogRejections, reportError } from "./sentry";
import { fetchTransport } from "./transport";

/**
 * `manifest` with every path resolved against `base`, so each request and its failure report has a
 * full URL. A built manifest's URLs are already absolute and stay as they are; the dev server's are
 * root-relative.
 */
export function absoluteManifest(manifest: TileManifest, base: string): TileManifest {
  const absolute = (path: string): string => new URL(path, base).href;
  return {
    index: absolute(manifest.index),
    cells: Object.fromEntries(Object.entries(manifest.cells).map(([cell, path]) => [cell, absolute(path)])),
  };
}

/** Each tile's dropped records go to the console and Sentry. */
function onRejected(rejected: SiteRejection[]): void {
  console.warn("Site catalog rejected records", rejected);
  reportCatalogRejections(rejected);
}

/** A tile or the index that came back unreadable goes to the console and Sentry. */
function onError(error: unknown): void {
  console.error("Could not load site data", error);
  reportError(error);
}

let catalog: TileCatalog | undefined;

/**
 * The app's tile catalog, built on the first call and shared after that, so each tile is fetched
 * and its dropped records reported once per page load. Built lazily because it reads the page's
 * base URL, which tests importing the hooks in node don't have.
 */
export function appTileCatalog(): TileCatalog {
  catalog ??= tileCatalog({
    manifest: absoluteManifest(manifest, document.baseURI),
    transport: fetchTransport,
    onRejected,
    onError,
  });
  return catalog;
}

/** The sources to credit in the footer. A malformed list credits none rather than breaking the page. */
function readSources(): SiteSource[] {
  try {
    return parseSources(sourcesFile);
  } catch {
    return [];
  }
}

export const appSources = readSources();
