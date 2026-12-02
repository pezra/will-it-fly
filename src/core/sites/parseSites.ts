import { isRecord } from "../isRecord";
import { isLaunchKind } from "./site";
import type {
  DegreeArc,
  DirectionRanges,
  Launch,
  LaunchKind,
  Site,
  SiteSoaring,
  SiteSource,
  SiteStatus,
  SiteXC,
  WindLimits,
} from "./site";

/** Thrown for malformed site data. `where` is the record and field path, `problem` what's wrong with it. */
export class SiteDataError extends Error {
  constructor(
    readonly where: string,
    readonly problem: string,
  ) {
    super(`${where}: ${problem}`);
    this.name = "SiteDataError";
  }
}

/** A record `parseSites` dropped, and what it dropped: one launch, or the whole site. */
export interface SiteRejection {
  where: string;
  problem: string;
  dropped: "launch" | "site";
}

/** What `parseSites` could read, and the records it dropped. */
export interface ParsedCatalog {
  sites: Site[];
  rejected: SiteRejection[];
}

type Obj = Record<string, unknown>;

function fail(where: string, problem: string): never {
  throw new SiteDataError(where, problem);
}

function obj(v: unknown, where: string): Obj {
  if (!isRecord(v)) fail(where, "expected an object");
  return v;
}

function str(o: Obj, key: string, where: string): string {
  const v = o[key];
  if (typeof v !== "string") fail(`${where}.${key}`, "expected a string");
  return v;
}

function num(o: Obj, key: string, where: string): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${where}.${key}`, "expected a number");
  return v;
}

function arr(o: Obj, key: string, where: string): unknown[] {
  const v = o[key];
  if (!Array.isArray(v)) fail(`${where}.${key}`, "expected an array");
  return v;
}

/** null counts as absent, like Swift's decodeIfPresent. */
function present(o: Obj, key: string): boolean {
  return o[key] !== undefined && o[key] !== null;
}

function optStr(o: Obj, key: string, where: string): string | undefined {
  return present(o, key) ? str(o, key, where) : undefined;
}

function optNum(o: Obj, key: string, where: string): number | undefined {
  return present(o, key) ? num(o, key, where) : undefined;
}

function parseLimits(v: unknown, where: string): WindLimits {
  const o = obj(v, where);
  const limits: WindLimits = { minMph: num(o, "minMph", where), maxMph: num(o, "maxMph", where) };
  const ideal = optNum(o, "idealMph", where);
  if (ideal !== undefined) limits.idealMph = ideal;
  const idealMax = optNum(o, "idealMaxMph", where);
  if (idealMax !== undefined) {
    if (ideal === undefined) fail(`${where}.idealMaxMph`, "needs idealMph");
    if (idealMax < ideal) fail(`${where}.idealMaxMph`, `${idealMax} is below idealMph ${ideal}`);
    limits.idealMaxMph = idealMax;
  }
  const gust = optNum(o, "gustFactorMph", where);
  if (gust !== undefined) limits.gustFactorMph = gust;
  return limits;
}

function parseArcs(o: Obj, key: string, where: string): DegreeArc[] {
  return arr(o, key, where).map((a, i) => {
    const w = `${where}.${key}[${i}]`;
    const ao = obj(a, w);
    return { from: num(ao, "from", w), to: num(ao, "to", w) };
  });
}

function parseDirections(v: unknown, where: string): DirectionRanges {
  const o = obj(v, where);
  return { ok: parseArcs(o, "ok", where), ideal: parseArcs(o, "ideal", where) };
}

function parseStatus(v: unknown, where: string): SiteStatus {
  const o = obj(v, where);
  const state = str(o, "state", where);
  if (state === "open") return { state: "open" };
  if (state === "closed") return { state: "closed", reason: optStr(o, "reason", where) ?? "Closed" };
  return fail(`${where}.state`, `unknown site state '${state}'`);
}

function parseLaunch(v: unknown, where: string): Launch {
  const o = obj(v, where);
  const coordWhere = `${where}.coordinate`;
  const c = obj(o["coordinate"], coordWhere);
  const launch: Launch = {
    id: str(o, "id", where),
    name: str(o, "name", where),
    kind: parseLaunchKind(o, where),
    coordinate: { latitude: num(c, "latitude", coordWhere), longitude: num(c, "longitude", coordWhere) },
    elevationFt: num(o, "elevationFt", where),
    directions: parseDirections(o["directions"], `${where}.directions`),
  };
  if (present(o, "limits")) launch.limits = parseLimits(o["limits"], `${where}.limits`);
  return launch;
}

function parseLaunchKind(o: Obj, where: string): LaunchKind {
  const kind = str(o, "kind", where);
  if (!isLaunchKind(kind)) fail(`${where}.kind`, `unknown launch kind '${kind}'`);
  return kind;
}

function parseSoaring(v: unknown, where: string): SiteSoaring {
  const o = obj(v, where);
  const soaring: SiteSoaring = { notes: str(o, "notes", where) };
  const minMph = optNum(o, "minMph", where);
  if (minMph !== undefined) soaring.minMph = minMph;
  if (present(o, "launchIds")) {
    soaring.launchIds = arr(o, "launchIds", where).map((id, i) => {
      if (typeof id !== "string") fail(`${where}.launchIds[${i}]`, "expected a string");
      return id;
    });
  }
  return soaring;
}

/** A site whose launches were all rejected. It carries their rejections, which say why. */
class AllLaunchesRejected extends SiteDataError {
  constructor(
    where: string,
    readonly launchRejections: SiteRejection[],
  ) {
    super(where, "every launch was rejected");
  }
}

/** Parses each launch on its own, recording a malformed one in `rejected` and skipping it. */
function parseLaunches(o: Obj, where: string, rejected: SiteRejection[]): Launch[] {
  const raw = arr(o, "launches", where);
  const launches: Launch[] = [];
  raw.forEach((l, i) => {
    try {
      launches.push(parseLaunch(l, `${where}.launches[${i}]`));
    } catch (e) {
      if (!(e instanceof SiteDataError)) throw e;
      rejected.push({ where: e.where, problem: e.problem, dropped: "launch" });
    }
  });
  if (raw.length > 0 && launches.length === 0) throw new AllLaunchesRejected(`${where}.launches`, rejected);
  return launches;
}

function parseSite(v: unknown, where: string, rejected: SiteRejection[]): Site {
  const o = obj(v, where);
  const id = optStr(o, "id", where);
  // Name the record by id once we know it, for clearer messages.
  const w = id === undefined ? where : `${where} (${id})`;
  if (present(o, "kind")) fail(`${w}.kind`, "a site's kind comes from its launches; set kind on each launch");
  const launches = parseLaunches(o, w, rejected);
  const kites = launches.filter((l) => l.kind === "kite").length;
  if (kites > 0 && kites < launches.length) fail(`${w}.launches`, "mixes kite launches with foot or tow launches");
  const trainingHill = present(o, "trainingHill") ? o["trainingHill"] : false;
  if (typeof trainingHill !== "boolean") fail(`${w}.trainingHill`, "expected a boolean");
  if (trainingHill === true && kites > 0) fail(`${w}.trainingHill`, "a kiting site can't be a training hill");
  const site: Site = {
    id: str(o, "id", w),
    name: str(o, "name", w),
    kind: kites > 0 ? "kiting" : "flying",
    sourceURL: str(o, "sourceURL", w),
    status: parseStatus(o["status"], `${w}.status`),
    launches,
    limits: parseLimits(o["limits"], `${w}.limits`),
  };
  if (trainingHill === true) site.trainingHill = true;
  if (optStr(o, "limitsSource", w)?.startsWith("default") === true) site.limitsDefaulted = true;
  const rating = optStr(o, "rating", w);
  if (rating !== undefined) site.rating = rating;
  const notes = optStr(o, "notes", w);
  if (notes !== undefined) site.notes = notes;
  const curationNotes = optStr(o, "curationNotes", w);
  if (curationNotes !== undefined) site.curationNotes = curationNotes;
  if (present(o, "soaring")) site.soaring = parseSoaring(o["soaring"], `${w}.soaring`);
  if (present(o, "xc")) {
    const xc = obj(o["xc"], `${w}.xc`);
    const parsed: SiteXC = { notes: str(xc, "notes", `${w}.xc`) };
    site.xc = parsed;
  }
  return site;
}

/**
 * Validates a `{ sites }` catalog and returns fresh Site objects. Each launch and site is parsed on
 * its own: a malformed launch is dropped from its site, and a malformed site (including one with a
 * site-level `kind`, one mixing kite launches with foot or tow ones, or one whose launches were all
 * dropped) is dropped from the catalog, each recorded in `rejected`. A site's kind is derived from
 * its launches: kiting when they are all kite launches.
 * JSON-only fields (elevationSource, directionsSource, landingZones) are dropped, and
 * limitsSource is kept only as `limitsDefaulted`, set when it starts with "default".
 * Throws SiteDataError when the file isn't an object or has no `sites` array, and rethrows anything
 * that isn't a SiteDataError.
 */
export function parseSites(json: unknown): ParsedCatalog {
  const top = obj(json, "catalog");
  const sites: Site[] = [];
  const rejected: SiteRejection[] = [];
  arr(top, "sites", "catalog").forEach((s, i) => {
    // A dropped launch is reported only with a site that loads, or as the reason its site was dropped.
    const launchRejections: SiteRejection[] = [];
    try {
      sites.push(parseSite(s, `sites[${i}]`, launchRejections));
      rejected.push(...launchRejections);
    } catch (e) {
      if (!(e instanceof SiteDataError)) throw e;
      if (e instanceof AllLaunchesRejected) rejected.push(...e.launchRejections);
      rejected.push({ where: e.where, problem: e.problem, dropped: "site" });
    }
  });
  return { sites, rejected };
}

/**
 * Validates the catalog's `sources` and returns fresh SiteSource objects. Throws SiteDataError on a
 * malformed or repeated source.
 */
export function parseSources(json: unknown): SiteSource[] {
  const top = obj(json, "catalog");
  const ids = new Set<string>();
  return arr(top, "sources", "catalog").map((s, i) => {
    const w = `sources[${i}]`;
    const o = obj(s, w);
    const source: SiteSource = { id: str(o, "id", w), name: str(o, "name", w), url: str(o, "url", w) };
    if (ids.has(source.id)) fail(`${w}.id`, `repeats '${source.id}'`);
    ids.add(source.id);
    return source;
  });
}
