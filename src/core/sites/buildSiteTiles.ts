import { isRecord } from "../isRecord";
import { tryParseJSON } from "../json";
import { parseSites, parseSources, SiteDataError } from "./parseSites";
import { compareById } from "./site";
import type { SiteSource } from "./site";
import { cellOf } from "./tiles";
import type { CellKey } from "./tiles";

/** The tiles, each holding the raw records of the sites in its cell, and the site id to cell index. */
export interface SiteTiles {
  tiles: Record<CellKey, { sites: unknown[] }>;
  index: Record<string, CellKey>;
}

/**
 * What is wrong with a site's id prefix or `sourceURL`, or undefined when both are fine: the id
 * must start with a source id, and the `sourceURL` must be on that source's host.
 */
export function sourceProblem(siteId: string, sourceURL: string, sources: SiteSource[]): string | undefined {
  const prefix = siteId.split("/")[0] ?? "";
  const source = sources.find((s) => s.id === prefix);
  if (source === undefined) return `id prefix '${prefix}' is not a source id`;
  const expected = hostOf(source.url);
  const actual = hostOf(sourceURL);
  if (expected === undefined) return `source '${source.id}' has an unparseable url '${source.url}'`;
  if (actual === undefined) return `sourceURL '${sourceURL}' is not a URL`;
  if (actual !== expected) return `sourceURL host '${actual}' is not source '${source.id}' host '${expected}'`;
  return undefined;
}

/**
 * The host of an http(s) URL without any `user[:pass]@` or default port, or undefined. No `URL`
 * global: this file also builds under a lib without DOM.
 */
function hostOf(url: string): string | undefined {
  const match = /^(https?):\/\/([^/?#\s]+)/i.exec(url);
  if (match === null) return undefined;
  const scheme = (match[1] ?? "").toLowerCase();
  const host = (match[2] ?? "").slice((match[2] ?? "").lastIndexOf("@") + 1).toLowerCase();
  return host.endsWith(scheme === "http" ? ":80" : ":443") ? host.slice(0, host.lastIndexOf(":")) : host;
}

/**
 * Builds the tiles and index from the region files (by file name) and `sources.json`. Records stay
 * raw; a site's cell is its first launch's, training hills are left out, and each tile's records
 * are sorted by id. Throws one SiteDataError listing every problem: a bad sources file, a
 * rejected record, a site without launches, an id in two files, an id prefix that is no source,
 * or a `sourceURL` off its source's host.
 */
export function buildSiteTiles(regions: Record<string, unknown>, sources: unknown): SiteTiles {
  const problems: string[] = [];
  let sourceList: SiteSource[] = [];
  let sourcesOk = false;
  try {
    sourceList = parseSources(sources);
    sourcesOk = true;
  } catch (e) {
    if (!(e instanceof SiteDataError)) throw e;
    problems.push(`sources.json: ${e.message}`);
  }

  const fileOfId = new Map<string, string>();
  const entries: { id: string; cell: CellKey; raw: unknown }[] = [];
  for (const [file, json] of Object.entries(regions)) {
    let parsed;
    try {
      parsed = parseSites(json);
    } catch (e) {
      if (!(e instanceof SiteDataError)) throw e;
      problems.push(`${file}: ${e.message}`);
      continue;
    }
    for (const r of parsed.rejected) problems.push(`${file}: ${r.where}: ${r.problem} (dropped ${r.dropped})`);
    // With nothing rejected, parsed sites line up one for one with the raw records.
    const raws = (json as { sites: unknown[] }).sites;
    parsed.sites.forEach((site, i) => {
      const where = `${file}: ${site.id}`;
      const first = site.launches[0];
      if (first === undefined) {
        problems.push(`${where}: has no launches`);
        return;
      }
      const other = fileOfId.get(site.id);
      if (other !== undefined) problems.push(`${where}: also in ${other}`);
      else fileOfId.set(site.id, file);
      if (sourcesOk) {
        const problem = sourceProblem(site.id, site.sourceURL, sourceList);
        if (problem !== undefined) problems.push(`${where}: ${problem}`);
      }
      if (site.trainingHill === true || parsed.rejected.length > 0) return;
      const raw = raws[i];
      if (isRecord(raw)) entries.push({ id: site.id, cell: cellOf(first.coordinate), raw });
    });
  }
  if (problems.length > 0) throw new SiteDataError("site files", problems.join("\n"));

  entries.sort(compareById);
  const tiles: SiteTiles["tiles"] = {};
  const index: SiteTiles["index"] = {};
  for (const { id, cell, raw } of entries) {
    (tiles[cell] ??= { sites: [] }).sites.push(raw);
    index[id] = cell;
  }
  return { tiles, index };
}

/** The name of the sources file among the files under `sites/`. */
export const SOURCES_FILE = "sources.json";

/**
 * Builds the tiles from the text of every file under `sites/`: `sources.json` and the region
 * files. Throws a SiteDataError naming each file that is missing or isn't JSON, and otherwise
 * whatever `buildSiteTiles` throws.
 */
export function loadSiteTiles(files: { name: string; text: string }[]): SiteTiles {
  const problems: string[] = [];
  const regions: Record<string, unknown> = {};
  let sources: unknown;
  let haveSources = false;
  for (const { name, text } of files) {
    const parsed = tryParseJSON(text);
    if (!parsed.ok) {
      problems.push(`${name}: not JSON (${parsed.error instanceof Error ? parsed.error.message : String(parsed.error)})`);
      continue;
    }
    const json = parsed.value;
    if (name === SOURCES_FILE) {
      sources = json;
      haveSources = true;
    } else regions[name] = json;
  }
  if (!haveSources && !problems.some((p) => p.startsWith(`${SOURCES_FILE}:`))) {
    problems.push(`${SOURCES_FILE}: missing`);
  }
  if (problems.length > 0) throw new SiteDataError("site files", problems.join("\n"));
  return buildSiteTiles(regions, sources);
}

/** Whether a built file (a path under the output directory) is a site tile or the site index. */
export function isTileAsset(path: string): boolean {
  return /^assets\/(?:sites-[ns]\d{2}[ew]\d{3}|site-index)-[^/]*\.json$/.test(path);
}
