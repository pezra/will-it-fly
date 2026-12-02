import bundledSites from "../../../sites.json";
import { parseSites, parseSources } from "./parseSites";
import type { SiteRejection } from "./parseSites";
import type { Site, SiteSource } from "./site";

export interface SiteProvider {
  sites(): Promise<Site[]>;
}

/**
 * Serves the curated catalog, validating it at runtime. A malformed record is dropped, and
 * `onRejected` hears about the dropped records, when there are any. A catalog that isn't a
 * `{ sites: [...] }` object rejects.
 */
export function bundledSiteProvider(
  json: unknown = bundledSites,
  onRejected?: (rejected: SiteRejection[]) => void,
): SiteProvider {
  return {
    sites: async () => {
      const { sites, rejected } = parseSites(json);
      if (rejected.length > 0) onRejected?.(rejected);
      return sites;
    },
  };
}

/** The bundled catalog's sources. Throws SiteDataError when they're malformed. */
export function bundledSources(json: unknown = bundledSites): SiteSource[] {
  return parseSources(json);
}
