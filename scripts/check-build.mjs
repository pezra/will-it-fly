// Checks the build in dist/ for the site tiles: no site record is bundled in the JS, the tiles and
// the index were emitted, the service worker doesn't precache them, and every tile the JS names
// exists. Run after `npm run build`: node scripts/check-build.mjs. Exits 1 if a check fails.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const assets = join(dist, "assets");
const sitesDir = join(root, "sites");

const TILE = /^sites-[ns]\d{2}[ew]\d{3}-[A-Za-z0-9_-]+\.json$/;
const INDEX = /^site-index-[A-Za-z0-9_-]+\.json$/;
// A tile or the index as the JS names it.
const ASSET_REF = /(?:sites-[ns]\d{2}[ew]\d{3}|site-index)-[A-Za-z0-9_-]+\.json/g;
// A site record's field with a string value, as JSON or as a minified object literal. The parser
// reads `sourceURL` too, but never as a key with a string beside it.
const RECORD_FIELD = /["'`]?sourceURL["'`]?\s*:\s*["'`]/;

const problems = [];

if (!existsSync(assets)) {
  console.error("check-build: dist/assets doesn't exist. Run `npm run build` first.");
  process.exit(1);
}

// Every site id in the region files, training hills included: none belongs in the JS.
const ids = readdirSync(sitesDir)
  .filter((name) => name.endsWith(".json") && name !== "sources.json")
  .flatMap((name) => JSON.parse(readFileSync(join(sitesDir, name), "utf8")).sites.map((site) => site.id));
if (ids.length === 0) problems.push("no site ids found in sites/*.json");

const files = readdirSync(assets);
const scripts = files.filter((name) => name.endsWith(".js"));
if (scripts.length === 0) problems.push("no JS in dist/assets");

const referenced = new Set();
for (const name of scripts) {
  const js = readFileSync(join(assets, name), "utf8");
  const quoted = ids.filter((id) => ["\"", "'", "`"].some((q) => js.includes(`${q}${id}${q}`)));
  if (quoted.length > 0) {
    problems.push(`${name} holds site ids (a bundled catalog?): ${quoted.slice(0, 5).join(", ")}${quoted.length > 5 ? ", …" : ""}`);
  }
  if (RECORD_FIELD.test(js)) problems.push(`${name} holds a site record's sourceURL`);
  for (const match of js.matchAll(ASSET_REF)) referenced.add(match[0]);
}

const tiles = files.filter((name) => TILE.test(name));
const indexes = files.filter((name) => INDEX.test(name));
if (tiles.length === 0) problems.push("no sites-*.json tile in dist/assets");
if (indexes.length !== 1) problems.push(`expected one site-index-*.json in dist/assets, found ${indexes.length}`);

const precache = /const PRECACHE = (.*);/.exec(readFileSync(join(dist, "sw.js"), "utf8"))?.[1];
if (precache === undefined) {
  problems.push("dist/sw.js has no PRECACHE list");
} else {
  const precached = JSON.parse(precache).filter((path) => {
    const name = path.split("/").pop();
    return TILE.test(name) || INDEX.test(name);
  });
  if (precached.length > 0) problems.push(`dist/sw.js precaches site files: ${precached.join(", ")}`);
}

if (referenced.size === 0) problems.push("the JS names no tile or index");
for (const name of referenced) {
  if (!files.includes(name)) problems.push(`the JS names ${name}, which isn't in dist/assets`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-build: ${problem}`);
  process.exit(1);
}
console.log(
  `check-build: OK. ${scripts.length} JS file(s) hold none of ${ids.length} site ids; ${tiles.length} tiles and the index are emitted, not precached, and all ${referenced.size} the JS names exist.`,
);
