import { useEffect, useState } from "preact/hooks";
import type { Site } from "../core/sites/site";
import { appSiteProvider } from "./siteCatalog";
import { reportError } from "./sentry";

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
