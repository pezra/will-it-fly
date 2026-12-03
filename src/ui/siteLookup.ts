import type { SiteKind } from "../core/sites/site";
import type { SiteLookupResult } from "../core/sites/tileCatalog";
import { couldNotLoadSite, loadFailure } from "./format";

/** A site page's lookup: still on its way, or what the catalog answered. */
export type SiteLookup = { status: "loading" } | SiteLookupResult;

/** The result of looking `id` up on try number `attempt`, kept with both so it can't be taken for another page's. */
export interface LookupState {
  id: string;
  attempt: number;
  result?: SiteLookupResult;
}

/**
 * The lookup for the page `routeId` on try `attempt`: `state`'s result if it is for that id and
 * attempt, else loading. So going from site A to site B shows loading, not A's answer.
 */
export function lookupFor(state: LookupState | undefined, routeId: string, attempt: number): SiteLookup {
  if (state?.id !== routeId || state.attempt !== attempt || state.result === undefined) {
    return { status: "loading" };
  }
  return state.result;
}

/** The site's kind when found, else Fly: the mode a site page runs in. */
export function sitePageMode(lookup: SiteLookup): SiteKind {
  return lookup.status === "found" ? lookup.site.kind : "flying";
}

/** What a site page says in place of the forecast, and whether to offer a Retry. Undefined while loading and when found. */
export function siteLookupNote(lookup: SiteLookup): { message: string; retry: boolean } | undefined {
  switch (lookup.status) {
    case "unknown":
      return { message: "No site with that id.", retry: false };
    case "failed":
      return loadFailure(lookup.notFound, couldNotLoadSite);
    case "loading":
    case "found":
      return undefined;
  }
}
