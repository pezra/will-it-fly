import { bundledSiteProvider, bundledSources, memoizedProvider } from "../core/sites/siteProvider";
import type { SiteSource } from "../core/sites/site";
import { reportCatalogRejections } from "./sentry";

const files = import.meta.glob<{ sites: unknown[] }>("../../sites/*.json", { eager: true, import: "default" });
const sourcesFile = files["../../sites/sources.json"];

/** Every region file's sites in one `{ sites: [...] }`, in file-name order then file order. */
const bundledSites = {
  sites: Object.entries(files)
    .filter(([path]) => path !== "../../sites/sources.json")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([, json]) => json.sites),
};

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

/** The sources to credit in the footer. A malformed list credits none rather than breaking the page. */
function footerSources(): SiteSource[] {
  try {
    return bundledSources(sourcesFile);
  } catch {
    return [];
  }
}

export const appSources = footerSources();
