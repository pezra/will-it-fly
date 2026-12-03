// Checks the site tiles end to end in a production build: builds the app into a temp dir, serves it
// with `vite preview`, drives headless Chrome over the DevTools protocol, and prints PASS/FAIL per
// check. Run from anywhere (Node 24, repo deps installed, Chrome):
//   node scripts/e2e-tiles/drive.mjs [nearby] [tile-blocked] [index-blocked] [offline]
// With no arguments it runs all four (about 1 minute). CHROME overrides the macOS Chrome path.
//
// Scenarios:
//   nearby         a Denver list asks only for the tiles of the cells around the start that exist
//   tile-blocked   the tiles answer 503: the list says part of the area didn't load, with Retry;
//                  unblocked, Retry brings the sites
//   index-blocked  a cold site link with the index answering 503: "Couldn't load this site." and
//                  Retry; unblocked, Retry shows the site
//   offline        after the service worker has cached the tiles, the server stops and a reload
//                  still lists the same sites
//
// A production build ignores ?base=, ?routeBase= and ?now=, so the start comes from the stored
// travel settings, and the weather and routing APIs are answered through CDP Fetch interception:
// Open-Meteo and OSRM requests are forwarded to the stub of the load-recovery driver (running
// in-process), anything else outside the app (Nominatim) fails. The real hosts are also made
// unresolvable in Chrome, so nothing reaches them even if an interception is missed.
// Starts only: the build, one `vite preview` per scenario (free port), one Chrome per scenario
// (free debugging port, temp profile), each in its own process group, and stops exactly those.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "../e2e-load-recovery/stub.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const chromeBin = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const viteBin = join(root, "node_modules/vite/bin/vite.js");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DENVER = { latitude: 39.74, longitude: -104.99 };
const STORED = {
  start: { kind: "place", name: "e2e Denver", coordinate: DENVER },
  maxHours: 2,
  kiteMinutes: 30,
};
const TEXT = {
  partial: "Couldn't load sites for part of this area.",
  couldNotLoadSite: "Couldn't load this site.",
  noSite: "No site with that id.",
  // What the empty list offers, which a list that merely failed to load must not.
  example: "Check out how this looks for a location with sites",
  sunsetPassed: "Today's sunset has passed.",
};

// The sites of the catalog: names to look for on the page, and which region file each is in.
const catalog = readdirSync(join(root, "sites"))
  .filter((f) => f.endsWith(".json") && f !== "sources.json")
  .sort()
  .flatMap((f) => JSON.parse(readFileSync(join(root, "sites", f), "utf8")).sites.map((s) => ({ ...s, file: f })));
const visible = catalog.filter((s) => !s.trainingHill);
const colorado = visible.filter((s) => s.file === "us-co.json");
const nevada = visible.filter((s) => s.file === "us-nv.json");
// A flying site to open cold, in Colorado.
const linkedSite = colorado.find((s) => s.launches.every((l) => l.kind !== "kite"));

// ---- process bookkeeping: only what this script started, by process group ----
const children = [];
const tmpDirs = [];
function start(command, args, options) {
  const child = spawn(command, args, { detached: true, stdio: "ignore", ...options });
  children.push(child);
  return child;
}
function stopChild(child) {
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
}
const exited = (child) => new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", resolve)));
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of children) stopChild(child);
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
}
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(130); });

function mkdtemp(label) {
  const dir = mkdtempSync(join(tmpdir(), `e2e-tiles-${label}-`));
  tmpDirs.push(dir);
  return dir;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

// ---- results ----
let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`);
}

// ---- CDP ----
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.onmessage = (m) => {
    const data = JSON.parse(m.data);
    if (data.id !== undefined) pending.get(data.id)?.(data);
    else for (const handler of handlers.get(data.method) ?? []) handler(data.params);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (r) => (r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const { exceptionDetails, result } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(`evaluating ${expression}: ${exceptionDetails.text} ${exceptionDetails.exception?.description ?? ""}`);
    return result.value;
  };
  const on = (method, handler) => handlers.set(method, [...(handlers.get(method) ?? []), handler]);
  return { send, run, on, close: () => ws.close() };
}

async function launchChrome(debugPort, profile) {
  const child = start(chromeBin, [
    "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
    "--remote-allow-origins=*", "--no-first-run", "--no-default-browser-check",
    "--host-resolver-rules=MAP api.open-meteo.com ~NOTFOUND, MAP router.project-osrm.org ~NOTFOUND, MAP nominatim.openstreetmap.org ~NOTFOUND",
    "about:blank",
  ]);
  for (let i = 0; i < 100; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
      const page = targets.find((t) => t.type === "page");
      if (page) return { page, child };
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

// ---- the build and the preview server ----
let dist;
/** Builds the app into a temp dir, never the repo's dist/. */
async function build() {
  dist = join(mkdtemp("build"), "dist");
  const child = start(process.execPath, [viteBin, "build", "--configLoader", "runner", "--outDir", dist, "--emptyOutDir"], {
    cwd: root,
    env: { ...process.env, VITE_SENTRY_DSN: "" },
  });
  const code = await new Promise((resolve) => child.once("exit", resolve));
  if (code !== 0) throw new Error(`vite build exited with ${code}`);
}

async function startPreview() {
  const port = await freePort();
  const child = start(process.execPath, [viteBin, "preview", "--configLoader", "runner", "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--outDir", dist], { cwd: root });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return { port, child }; } catch {}
    await sleep(200);
  }
  throw new Error("vite preview did not start");
}

// ---- which tiles the build holds, and which the app should ask for ----
// The tile file names under dist/assets/ are the manifest: sites-<cell>-<hash>.json.
function builtCells() {
  const cells = new Set();
  for (const name of readdirSync(join(dist, "assets"))) {
    const match = /^sites-([ns]\d{2}[ew]\d{3})-[A-Za-z0-9_-]+\.json$/.exec(name);
    if (match) cells.add(match[1]);
  }
  return cells;
}

/** `const NAME = <number>` from a source file, so a changed constant changes what this script expects. */
function constantFrom(file, name) {
  const match = new RegExp(`export const ${name} = ([0-9_.]+);`).exec(readFileSync(join(root, file), "utf8"));
  if (!match) throw new Error(`${name} not found in ${file}`);
  return Number(match[1].replaceAll("_", ""));
}

/**
 * The cells the app should load for a flying list: the tiles that exist among the cells touching
 * the bounding box of the circle the prefilter uses (the same rule as `cellsNear` in
 * src/core/sites/tiles.ts, written out here rather than imported, so it checks the app's
 * result independently). The radius is MAX_ROAD_MPH times the drive limit, as `reachMiles` has it.
 */
function expectedCells(start, hours) {
  const cell = constantFrom("src/core/sites/tiles.ts", "CELL_DEG");
  const earth = constantFrom("src/core/sites/coordinate.ts", "EARTH_RADIUS_M");
  const metersPerMile = constantFrom("src/core/units.ts", "METERS_PER_MILE");
  const mph = constantFrom("src/core/travel/driveTime.ts", "MAX_ROAD_MPH");
  const angle = (mph * hours * metersPerMile) / earth; // radians
  const deg = (angle * 180) / Math.PI;
  const south = start.latitude - deg;
  const north = start.latitude + deg;
  // The widest longitude reach of a circle on the sphere: asin(sin(angle) / cos(latitude)).
  const half = (Math.asin(Math.sin(angle) / Math.cos((start.latitude * Math.PI) / 180)) * 180) / Math.PI;
  const west = start.longitude - half;
  const east = start.longitude + half;
  const pad = (n, width) => String(n).padStart(width, "0");
  const named = (lat, lon) => `${lat >= 0 ? "n" : "s"}${pad(Math.abs(lat), 2)}${lon >= 0 ? "e" : "w"}${pad(Math.abs(lon), 3)}`;
  const cells = [];
  for (let lat = Math.floor(south / cell) * cell; lat <= Math.floor(north / cell) * cell; lat += cell) {
    for (let lon = Math.floor(west / cell) * cell; lon <= Math.floor(east / cell) * cell; lon += cell) cells.push(named(lat, lon));
  }
  const built = builtCells();
  return cells.filter((c) => built.has(c)).sort();
}

const cellOfUrl = (url) => /\/sites-([ns]\d{2}[ew]\d{3})-/.exec(url)?.[1];

// ---- one scenario: a fresh Chrome, a fresh stub, a fresh preview server ----
/**
 * `body(ctx)` does the scenario's checks. Options: `stored` (travel settings in localStorage, or
 * undefined for none), `bypassServiceWorker` (default true, so every request is seen on the
 * network and a blocked file can't be served from a cache), `block(url)` decides which tile
 * requests get a 503 right now (set `ctx.blocking`), and `serviceWorker` to leave the SW alone.
 */
async function scenario(name, { stored, serviceWorker = false }, body) {
  console.log(`\n== ${name} ==`);
  const stub = await startStub({ mode: "ok" });
  const preview = await startPreview();
  const profile = mkdtemp("profile");
  const debugPort = await freePort();
  const { page, child: chrome } = await launchChrome(debugPort, profile);
  const cdp = await connect(page.webSocketDebuggerUrl);
  const ctx = {
    cdp, stub, preview,
    origin: `http://127.0.0.1:${preview.port}`,
    /** Which of "tiles" and "index" the page's requests get a 503 for. */
    blocking: new Set(),
    /** Every site tile and index request the page makes (URLs), and every external API host it tries. */
    tileRequests: [],
    indexRequests: [],
    hosts: new Set(),
    weatherOnline: true,
    weatherFailed: 0,
    text: () => cdp.run("document.body.innerText"),
    buttons: () => cdp.run(`[...document.querySelectorAll("button")].map((b) => b.innerText.trim())`),
    click: (label) => cdp.run(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`),
    /** Polls the page until `predicate(text)` holds or `timeoutMs` passes. Returns the text that satisfied it, or undefined. */
    waitForText: async (predicate, timeoutMs = 20_000) => {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        try {
          const text = await cdp.run("document.body.innerText");
          if (predicate(text)) return text;
        } catch {}
        await sleep(250);
      }
      return undefined;
    },
    navigate: (hash = "") => cdp.send("Page.navigate", { url: `${ctx.origin}/${hash}` }),
  };
  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    if (!serviceWorker) await cdp.send("Network.setBypassServiceWorker", { bypass: true });
    if (stored) {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `localStorage.setItem("willItFly.travel.v1", ${JSON.stringify(JSON.stringify(stored))})`,
      });
    }
    cdp.on("Network.requestWillBeSent", ({ request }) => {
      if (/\/assets\/sites-[^/]*\.json/.test(request.url)) ctx.tileRequests.push(request.url);
      if (/\/assets\/site-index-[^/]*\.json/.test(request.url)) ctx.indexRequests.push(request.url);
    });
    // The page's requests for the weather and routing APIs go to the stub; the site files can be blocked.
    cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
      const url = new URL(request.url);
      ctx.hosts.add(url.host);
      try {
        if (url.host === "api.open-meteo.com" || url.host === "router.project-osrm.org") {
          if (!ctx.weatherOnline && url.host === "api.open-meteo.com") {
            ctx.weatherFailed++;
            await cdp.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
            return;
          }
          const reply = await fetch(`http://127.0.0.1:${stub.port}${url.pathname}${url.search}`);
          const body = Buffer.from(await reply.arrayBuffer()).toString("base64");
          await cdp.send("Fetch.fulfillRequest", {
            requestId, responseCode: reply.status, body,
            responseHeaders: [
              { name: "content-type", value: reply.headers.get("content-type") ?? "text/plain" },
              { name: "access-control-allow-origin", value: "*" },
            ],
          });
        } else if (/\/assets\/sites-/.test(url.pathname) && ctx.blocking.has("tiles")) {
          await cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 503, body: Buffer.from("blocked by e2e").toString("base64") });
        } else if (/\/assets\/site-index-/.test(url.pathname) && ctx.blocking.has("index")) {
          await cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 503, body: Buffer.from("blocked by e2e").toString("base64") });
        } else if (url.origin === ctx.origin) {
          await cdp.send("Fetch.continueRequest", { requestId });
        } else {
          await cdp.send("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
        }
      } catch (error) {
        console.log(`  (fetch interception for ${request.url} failed: ${error.message})`);
      }
    });
    // The site files are paused only when no service worker is in play, since a SW-cached answer
    // never reaches the network, and the interception would sit in front of the SW's own fetch.
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "https://api.open-meteo.com/*" },
        { urlPattern: "https://router.project-osrm.org/*" },
        { urlPattern: "https://nominatim.openstreetmap.org/*" },
        ...(serviceWorker ? [] : [{ urlPattern: `${ctx.origin}/assets/site*` }]),
      ],
    });
    await body(ctx);
  } finally {
    cdp.close();
    stopChild(chrome);
    stopChild(preview.child);
    await Promise.race([Promise.all([exited(chrome), exited(preview.child)]), sleep(5_000)]);
    await sleep(500); // helper processes outlive the main one briefly
    await stub.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** The catalog's visible sites whose names appear in `text`. */
const namesIn = (text) => visible.filter((s) => text.includes(s.name));

/**
 * Waits for the list to show sites. After sunset in Denver the stub's "today" has no daylight, so
 * the app offers tomorrow: follow that link, as a pilot would.
 */
async function waitForList(ctx, timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  let followed = false;
  while (performance.now() < deadline) {
    const text = await ctx.waitForText((t) => namesIn(t).length > 0 || t.includes(TEXT.sunsetPassed), Math.max(1_000, deadline - performance.now()));
    if (text === undefined) return undefined;
    if (namesIn(text).length > 0) return { text, followedTomorrow: followed };
    if (!followed) {
      followed = true;
      await ctx.cdp.run(`[...document.querySelectorAll("a")].find((a) => a.innerText.trim() === "See tomorrow")?.click()`);
    }
    await sleep(500);
  }
  return undefined;
}

const sorted = (xs) => [...xs].sort();
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// ---- scenarios ----
const scenarios = {
  async nearby() {
    // Starts at 1 h so that widening has a new cell to fetch: Denver's 1 h cells are four of the five
    // that 2 h touches, and 4 h touches no built cell beyond those five.
    await scenario("nearby (Denver, Fly, 1 h then 2 h and 4 h)", { stored: { ...STORED, maxHours: 1 } }, async (c) => {
      const driveTime = (minutes) => c.cdp.run(`(() => { const s = document.querySelector('select[aria-label="Drive time"]'); s.value = ${JSON.stringify(String(minutes))}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      const askedCells = () => c.tileRequests.map(cellOfUrl);
      const built = builtCells();
      const [one, two, four] = [1, 2, 4].map((h) => expectedCells(DENVER, h));
      await c.navigate();
      const list = await waitForList(c);
      check("nearby: the list shows sites", !!list, list ? `${namesIn(list.text).length} named${list.followedTomorrow ? ", via See tomorrow" : ""}` : "no site name on the page");
      await sleep(1_000); // let any later tile request show
      check("nearby: at 1 h exactly the tiles of the cells around the start were requested, each once",
        one.length > 0 && same(askedCells(), one) && new Set(askedCells()).size === one.length,
        `asked ${sorted(askedCells()).join(",")}; expected ${one.join(",")}`);
      check("nearby: the index was not requested for a list", c.indexRequests.length === 0, `${c.indexRequests.length} requests`);
      const shown = namesIn(list?.text ?? "");
      check("nearby: the list names Colorado sites", shown.some((s) => s.file === "us-co.json"), shown.slice(0, 4).map((s) => s.name).join(", "));
      check("nearby: the list names no Nevada site", !shown.some((s) => nevada.some((n) => n.id === s.id)));
      check("nearby: no \"Couldn't\" text", !(list?.text ?? "").includes("Couldn't"));
      check("nearby: built tiles beyond the radius exist and were not requested", built.size > one.length, `${built.size} built, ${one.length} near`);

      // Widen to 2 h: only the cells not loaded yet are fetched, and 2 h's cells are all loaded after.
      await driveTime(120);
      await sleep(3_000);
      check("nearby: widening to 2 h fetched only the new cells, so every 2 h cell was requested once",
        two.length > one.length && same(askedCells(), two) && new Set(askedCells()).size === two.length,
        `asked ${sorted(askedCells()).join(",")}; expected ${two.join(",")}`);
      // 4 h reaches no more built cells; narrowing fetches nothing either.
      const before = c.tileRequests.length;
      await driveTime(240);
      await sleep(2_000);
      await driveTime(60);
      await sleep(2_000);
      check("nearby: widening to 4 h and narrowing to 1 h fetched nothing more", same(four, two) && c.tileRequests.length === before,
        `${c.tileRequests.length - before} new requests; 4 h cells ${four.join(",")}`);
    });
  },

  async "tile-blocked"() {
    await scenario("tile-blocked (every tile answers 503)", { stored: STORED }, async (c) => {
      c.blocking.add("tiles");
      await c.navigate();
      const failed = await c.waitForText((t) => t.includes(TEXT.partial), 30_000);
      check("tile-blocked: the list says part of the area couldn't load", !!failed, failed ? undefined : JSON.stringify((await c.text()).slice(0, 200)));
      await sleep(1_000);
      const text = await c.text();
      const buttons = await c.buttons();
      check("tile-blocked: Retry is offered", buttons.includes("Retry"), JSON.stringify(buttons));
      check("tile-blocked: no site is listed", namesIn(text).length === 0);
      check("tile-blocked: no empty-list claim or example start (sites in range aren't known)", !text.includes(TEXT.example));
      const blockedCells = c.tileRequests.map(cellOfUrl);
      check("tile-blocked: the expected tiles were tried", same(blockedCells, expectedCells(DENVER, 2)), sorted(blockedCells).join(","));

      c.blocking.clear();
      const before = c.tileRequests.length;
      check("tile-blocked: Retry clicked", await c.click("Retry"));
      const list = await waitForList(c);
      check("tile-blocked: after Retry the sites appear", !!list, list ? `${namesIn(list.text).length} named` : JSON.stringify((await c.text()).slice(0, 200)));
      check("tile-blocked: the note is gone", !(list?.text ?? "").includes(TEXT.partial));
      check("tile-blocked: Retry fetched the same cells again", c.tileRequests.length - before === before, `${before} first, ${c.tileRequests.length - before} on Retry`);
    });
  },

  async "index-blocked"() {
    await scenario("index-blocked (cold site link, the index answers 503)", {}, async (c) => {
      c.blocking.add("index");
      await c.navigate(`#/site/${linkedSite.id}`);
      const failed = await c.waitForText((t) => t.includes(TEXT.couldNotLoadSite), 30_000);
      check("index-blocked: the page says it couldn't load the site", !!failed, failed ? undefined : JSON.stringify((await c.text()).slice(0, 200)));
      const text = await c.text();
      check("index-blocked: it does not say the id is unknown", !text.includes(TEXT.noSite));
      check("index-blocked: the site's name is not shown", !text.includes(linkedSite.name));
      check("index-blocked: Retry is offered", (await c.buttons()).includes("Retry"));
      check("index-blocked: no tile was requested without the index", c.tileRequests.length === 0, `${c.tileRequests.length} requests`);

      c.blocking.clear();
      check("index-blocked: Retry clicked", await c.click("Retry"));
      const found = await c.waitForText((t) => t.includes(linkedSite.name), 30_000);
      check("index-blocked: after Retry the site's name shows", !!found, found ? linkedSite.name : JSON.stringify((await c.text()).slice(0, 200)));
      check("index-blocked: the failure text is gone", !(found ?? "").includes(TEXT.couldNotLoadSite));
      check("index-blocked: only the site's own tile was requested", c.tileRequests.length === 1, c.tileRequests.map(cellOfUrl).join(","));
    });

    // An id the index lacks still says so, with no Retry.
    await scenario("index-blocked: unknown id (index served)", {}, async (c) => {
      await c.navigate("#/site/nope/nope");
      const unknown = await c.waitForText((t) => t.includes(TEXT.noSite), 20_000);
      check("index-blocked: an id not in the index says \"No site with that id.\"", !!unknown);
      check("index-blocked: ... and does not say it couldn't load", !(unknown ?? "").includes(TEXT.couldNotLoadSite));
    });
  },

  async offline() {
    await scenario("offline (service worker, server stopped)", { stored: STORED, serviceWorker: true }, async (c) => {
      // Load 1 registers the service worker. It takes control (clients.claim) after it activates.
      await c.navigate();
      const first = await waitForList(c);
      check("offline: first load lists sites", !!first, first ? `${namesIn(first.text).length} named` : JSON.stringify((await c.text()).slice(0, 200)));
      const controlled = async () => c.cdp.run("navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)");
      let hasController = false;
      for (let i = 0; i < 40 && !hasController; i++) {
        hasController = await controlled();
        if (!hasController) await sleep(250);
      }
      // Load 2 runs under the service worker, which caches each tile as the page asks for it.
      await c.navigate();
      const second = await waitForList(c);
      check("offline: second load lists sites", !!second);
      const underSw = await c.cdp.run("!!navigator.serviceWorker.controller");
      check("offline: the service worker controls the page", underSw, hasController ? "controller present after the first load" : "controller only after the second");
      await sleep(1_000);
      const cached = await c.cdp.run(`caches.keys().then(async (names) => (await Promise.all(names.map(async (n) => (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname)))).flat())`);
      const cachedTiles = cached.filter((p) => /\/assets\/sites-/.test(p)).map((p) => cellOfUrl(p));
      check("offline: the service worker cached the tiles the list used and no others (tiles aren't precached)",
        same(cachedTiles, expectedCells(DENVER, 2)), `cached ${sorted(cachedTiles).join(",")}; ${builtCells().size} built`);
      const namesOnline = namesIn(second?.text ?? "").map((s) => s.id);

      // Stop the server (this scenario's own, by its process group) and the weather, then reload.
      stopChild(c.preview.child);
      await exited(c.preview.child);
      let down = false;
      try { await fetch(`${c.origin}/`, { signal: AbortSignal.timeout(2_000) }); } catch { down = true; }
      check("offline: the preview server is stopped", down);
      c.weatherOnline = false;
      c.tileRequests.length = 0;
      await c.navigate();
      const offline = await waitForList(c);
      const namesOffline = namesIn(offline?.text ?? "").map((s) => s.id);
      check("offline: after the reload the list shows sites", !!offline, offline ? `${namesOffline.length} named` : JSON.stringify((await c.text()).slice(0, 300)));
      check("offline: the same sites are listed as online", same(namesOffline, namesOnline) && namesOnline.length > 0,
        `online ${namesOnline.length}, offline ${namesOffline.length}`);
      const text = await c.text();
      check("offline: no site-load failure note", !text.includes(TEXT.partial) && !text.includes(TEXT.couldNotLoadSite));
      console.log(`  offline: ${c.weatherFailed} Open-Meteo requests failed while offline`);
      console.log(`  offline view, first 300 chars: ${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 300))}`);
    });
  },
};

// ---- main ----
const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(scenarios);
for (const n of names) if (!scenarios[n]) { console.error(`unknown scenario ${n}`); process.exit(2); }
if (!linkedSite) throw new Error("no Colorado flying site in sites/us-co.json");

console.log("building the app…");
try {
  await build();
  for (const n of names) await scenarios[n]();
} finally {
  cleanup();
}
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
