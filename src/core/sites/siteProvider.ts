import type { Site } from "./site";

/** Looks sites up by id. */
export interface SiteProvider {
  /** The sites with these ids, sorted by id. Unknown ids are left out. */
  sites(ids: readonly string[]): Promise<Site[]>;
}
