import bundledSites from "../../../sites.json";
import { parseSites, parseSources } from "./parseSites";
import type { SiteRejection } from "./parseSites";
import type { Site, SiteSource } from "./site";

export interface SiteProvider {
  sites(): Promise<Site[]>;
}

/**
 * Serves the curated catalog, validating it at runtime. A malformed record is dropped, and
 * `onRejected` hears about the dropped records, when there are any. Training hills are parsed and
 * checked but left out of the result. A catalog that isn't a `{ sites: [...] }` object rejects.
 */
export function bundledSiteProvider(
  json: unknown = bundledSites,
  onRejected?: (rejected: SiteRejection[]) => void,
): SiteProvider {
  return {
    sites: async () => {
      const { sites, rejected } = parseSites(json);
      if (rejected.length > 0) {
        try {
          onRejected?.(rejected);
        } catch (error) {
          // Reporting must never cost the pilot the sites that did load.
          console.error("Could not report rejected site records", error);
        }
      }
      return sites.filter((s) => s.trainingHill !== true);
    },
  };
}

/** Reads `provider` once and shares the result. A failure is not kept, so the next call tries again. */
export function memoizedProvider(provider: SiteProvider): SiteProvider {
  let cached: Promise<Site[]> | undefined;
  return {
    sites: () => {
      cached ??= provider.sites().catch((error: unknown) => {
        cached = undefined;
        throw error;
      });
      return cached;
    },
  };
}

/** The bundled catalog's sources. Throws SiteDataError when they're malformed. */
export function bundledSources(json: unknown = bundledSites): SiteSource[] {
  return parseSources(json);
}
