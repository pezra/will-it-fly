import type { SiteKind } from "../core/sites/site";
import type { SiteLookupResult } from "../core/sites/tileCatalog";
import { appUpdatedLine, couldNotLoadSite } from "./format";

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

/** What a site page says in place of the forecast, undefined while loading and when found. */
export function siteLookupMessage(lookup: SiteLookup): string | undefined {
  switch (lookup.status) {
    case "unknown":
      return "No site with that id.";
    case "failed":
      return lookup.notFound ? appUpdatedLine : couldNotLoadSite;
    case "loading":
    case "found":
      return undefined;
  }
}

/** Whether looking the site up again could help: a failure that wasn't a 404 (a 404 means the app was updated). */
export function lookupRetries(lookup: SiteLookup): boolean {
  return lookup.status === "failed" && !lookup.notFound;
}
