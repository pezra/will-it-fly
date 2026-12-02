import bundledSites from "../../sites.json";
import { bundledSiteProvider, memoizedProvider } from "../core/sites/siteProvider";
import { reportCatalogRejections } from "./sentry";

/**
 * The app's site catalog, parsed once per page load, so records it drops are reported once. The
 * list and every forecast load share it, and the sites are read-only.
 */
export const appSiteProvider = memoizedProvider(
  bundledSiteProvider(bundledSites, (rejected) => {
    console.warn("Site catalog rejected records", rejected);
    reportCatalogRejections(rejected);
  }),
);
