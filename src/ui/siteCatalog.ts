import { parseSites, parseSources } from "../core/sites/parseSites";
import type { Site, SiteSource } from "../core/sites/site";
import type { SiteProvider } from "../core/sites/siteProvider";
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
 * The app's site catalog, parsed once per page load, so records it drops are reported once. A
 * malformed record is dropped and reported, and training hills are left out. A catalog that isn't a
 * `{ sites: [...] }` object rejects. The list and every forecast load share it, and the sites are
 * read-only.
 */
export const appCatalog: Promise<Site[]> = (async () => {
  const { sites, rejected } = parseSites(bundledSites);
  if (rejected.length > 0) {
    try {
      console.warn("Site catalog rejected records", rejected);
      reportCatalogRejections(rejected);
    } catch (error) {
      // Reporting must never cost the pilot the sites that did load.
      console.error("Could not report rejected site records", error);
    }
  }
  return sites.filter((s) => s.trainingHill !== true);
})();

export const appSiteProvider: SiteProvider = {
  sites: async (ids) => {
    const wanted = new Set(ids);
    return (await appCatalog)
      .filter((s) => wanted.has(s.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  },
};

/** The sources to credit in the footer. A malformed list credits none rather than breaking the page. */
function footerSources(): SiteSource[] {
  try {
    return parseSources(sourcesFile);
  } catch {
    return [];
  }
}

export const appSources = footerSources();
