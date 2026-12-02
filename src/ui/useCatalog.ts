import { useEffect, useState } from "preact/hooks";
import type { Site } from "../core/sites/site";
import bundledSites from "../../sites.json";
import { bundledSiteProvider, memoizedProvider } from "../core/sites/siteProvider";
import { reportCatalogRejections, reportError } from "./sentry";

/**
 * The app's site catalog, parsed once per page load, so records it drops are reported once. The
 * sites are shared between loads and read-only.
 */
export const appSiteProvider = memoizedProvider(
  bundledSiteProvider(bundledSites, (rejected) => {
    console.warn("Site catalog rejected records", rejected);
    reportCatalogRejections(rejected);
  }),
);

/** The bundled site catalog, undefined until it is read. A failed read is logged and stays undefined. */
export function useCatalog(): Site[] | undefined {
  const [sites, setSites] = useState<Site[] | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    appSiteProvider.sites().then(
      (all) => {
        if (!cancelled) setSites(all);
      },
      (error: unknown) => {
        console.error("Could not read the site catalog", error);
        reportError(error);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return sites;
}
