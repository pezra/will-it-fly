import type { RemovableStore } from "../../src/core/keyValueStore";
import type { Reason, ReasonKind, ReasonOf } from "../../src/core/scoring/hourEvaluator";
import type { Launch, Site, WindLimits } from "../../src/core/sites/site";
import { METERS_PER_FOOT } from "../../src/core/units";
import { PERFECT_LAUNCH_ELEVATION_M } from "./hourBuilder";
import { TEST_ZONE as ZONE } from "./time";

export { TEST_ZONE } from "./time";

/** Limits that put the perfect hour's 10 mph at ideal, with a min > 0. */
export const TEST_LIMITS: Readonly<WindLimits> = Object.freeze({
  minMph: 5,
  idealMph: 10,
  maxMph: 18,
  gustFactorMph: 6,
});

/** A fresh launch at the perfect-hour elevation with no curated directions, plus overrides. */
export function testLaunch(overrides: Partial<Launch> = {}): Launch {
  return {
    id: "test/site/launch",
    name: "Test launch",
    kind: "foot",
    coordinate: { latitude: 39.5, longitude: -106 },
    elevationFt: PERFECT_LAUNCH_ELEVATION_M / METERS_PER_FOOT,
    directions: { ok: [], ideal: [] },
    ...overrides,
  };
}

/** A fresh open site with one `testLaunch()` and `TEST_LIMITS`, plus overrides. */
export function testSite(overrides: Partial<Site> = {}): Site {
  return {
    id: "test/site",
    name: "Test site",
    kind: "flying",
    sourceURL: "https://example.com",
    rating: "P2",
    status: { state: "open" },
    launches: [testLaunch()],
    limits: { ...TEST_LIMITS },
    ...overrides,
  };
}

/** A `RemovableStore` over a `Map` (a new one unless given). */
export function mapStore(map = new Map<string, string>()): RemovableStore {
  return {
    get: (k) => map.get(k),
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

/** The reason kinds of a result, in order. */
export function kinds(r: { reasons: readonly Reason[] }): ReasonKind[] {
  return r.reasons.map((x) => x.kind);
}

/** The reason kinds a kiting hour never has: everything aloft, cloud, thermal and nearby, and the flying gust warning. */
export const FLYING_ONLY_KINDS: readonly ReasonKind[] = Object.freeze([
  "overTheBack",
  "strongAloft",
  "neighborWindStrong",
  "neighborOffDirectionStrong",
  "aloftWind",
  "lowCloud",
  "neighborWind",
  "neighborOffDirection",
  "sledder",
  "ridgeLift",
  "xcPotential",
  "highGusts",
  "aloftWindUnavailable",
  "cloudBaseUnavailable",
  "lowCloudCoverUnavailable",
  "blhUnavailable",
  "thermalIndexUnavailable",
  "neighborUnavailable",
]);

const W = { speedMph: 12, dirDeg: 270 };
const NEIGHBOR = { distanceM: 8047, bearingDeg: 180, wind: { speedMph: 12, dirDeg: 0 } };

/** One reason of every kind, with plausible values. */
const TEST_REASONS: { readonly [K in ReasonKind]: ReasonOf<K> } = {
  noData: { kind: "noData", severity: "noGo", missing: ["wind"] },
  precipitation: { kind: "precipitation", severity: "noGo", precipMm: 1.2 },
  windTooStrong: { kind: "windTooStrong", severity: "noGo", windMph: 22, maxMph: 18 },
  gustTooStrong: { kind: "gustTooStrong", severity: "noGo", gustMph: 23, maxGustMph: 20 },
  windTooWeak: { kind: "windTooWeak", severity: "noGo", windMph: 3, minMph: 5 },
  wrongDirection: { kind: "wrongDirection", severity: "noGo", dirDeg: 0 },
  overTheBack: { kind: "overTheBack", severity: "noGo", aloft: { speedMph: 22, dirDeg: 90 } },
  strongAloft: { kind: "strongAloft", severity: "noGo", aloft: { speedMph: 36, dirDeg: 270 } },
  neighborWindStrong: { kind: "neighborWindStrong", severity: "noGo", ...NEIGHBOR, model: "rrfs" },
  neighborOffDirectionStrong: { kind: "neighborOffDirectionStrong", severity: "noGo", ...NEIGHBOR },
  stormsComing: { kind: "stormsComing", severity: "caution", by: Temporal.ZonedDateTime.from(`2026-11-10T15:00[${ZONE}]`) },
  rrfsSeesStorms: { kind: "rrfsSeesStorms", severity: "caution" },
  ecmwfSeesStorms: { kind: "ecmwfSeesStorms", severity: "caution" },
  overdevelopment: { kind: "overdevelopment", severity: "caution", capeJkg: 600 },
  aloftWind: { kind: "aloftWind", severity: "caution", aloft: { speedMph: 26, dirDeg: 270 } },
  nearMaxWind: { kind: "nearMaxWind", severity: "caution", windMph: 17, maxMph: 18 },
  kitingGusts: { kind: "kitingGusts", severity: "caution", gustFactorMph: 9 },
  lowCloud: { kind: "lowCloud", severity: "caution", lowCloudPct: 70 },
  neighborWind: { kind: "neighborWind", severity: "caution", ...NEIGHBOR, model: "rrfs" },
  neighborOffDirection: { kind: "neighborOffDirection", severity: "caution", ...NEIGHBOR },
  directionNotIdeal: { kind: "directionNotIdeal", severity: "caution" },
  notCurated: { kind: "notCurated", severity: "caution" },
  sledder: { kind: "sledder", severity: "penalty" },
  ridgeLift: { kind: "ridgeLift", severity: "bonus", wind: W },
  xcPotential: { kind: "xcPotential", severity: "bonus", thermalIndexC: -3, blhM: 2500 },
  highGusts: { kind: "highGusts", severity: "warning", gustFactorMph: 12 },
  capeUnavailable: { kind: "capeUnavailable", severity: "info" },
  gustUnavailable: { kind: "gustUnavailable", severity: "info" },
  aloftWindUnavailable: { kind: "aloftWindUnavailable", severity: "info" },
  cloudBaseUnavailable: { kind: "cloudBaseUnavailable", severity: "info" },
  lowCloudCoverUnavailable: { kind: "lowCloudCoverUnavailable", severity: "info" },
  blhUnavailable: { kind: "blhUnavailable", severity: "info" },
  thermalIndexUnavailable: { kind: "thermalIndexUnavailable", severity: "info" },
  neighborUnavailable: { kind: "neighborUnavailable", severity: "info" },
};

/** A reason of `kind` with plausible values, its severity the kind's own. */
export function testReason<K extends ReasonKind>(kind: K): ReasonOf<K> {
  return TEST_REASONS[kind];
}
