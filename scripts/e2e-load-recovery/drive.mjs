// Checks how forecast loads recover from failures: drives the dev app in headless Chrome against a stub Open-Meteo and prints
// PASS/FAIL per check. Run from anywhere (Node 24, repo deps installed):
//   node drive.mjs [429-once] [429-partial] [429-hidden] [503] [hang-once] [hang] [hidden] [429-give-up]
// With no arguments it runs all of them except 429-give-up (about 5 minutes). 429-give-up waits out
// three 70 s holds (about 4 minutes), so it only runs by name.
// Never talks to api.open-meteo.com, router.project-osrm.org or nominatim: the app is pointed at the
// stub with ?base= and ?routeBase=. Starts only: the stub (in-process), vite dev, and one headless
// Chrome per scenario, each in its own process group, and stops exactly those on exit.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const chromeBin = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Requests per load, sent in parallel. Every site in the e2e catalog and the start are in RRFS's area,
// so a US load fetches RRFS and ECMWF; only RRFS, the finest grid, gets the neighbors ring. A retry
// sends them all again.
const US_SET = ["surface:rrfs", "levels:rrfs", "neighbors:rrfs", "surface:ecmwf", "levels:ecmwf"];
// A start outside RRFS's area fetches ECMWF and GFS; ECMWF is the finest grid there.
const OUTSIDE_SET = ["surface:ecmwf", "levels:ecmwf", "neighbors:ecmwf", "surface:gfs", "levels:gfs"];
const REQUESTS = US_SET.length;
// The hold after a 429 (RATE_LIMIT_HOLD_MS), in ms, and the most auto-retries in a row.
const HOLD_MS = 70_000;
const AUTO_RETRIES = 3;
// Names and ids of the catalog's sites, to map the names a page shows back to ids.
const catalog = readdirSync(join(root, "sites"))
  .filter((f) => f.endsWith(".json") && f !== "sources.json")
  .sort()
  .flatMap((f) => JSON.parse(readFileSync(join(root, "sites", f), "utf8")).sites)
  .map((s) => ({ id: s.id, name: s.name }));

const TEXT = {
  rate: "Open-Meteo, the weather service, is limiting how often the app can ask for forecasts. Try again in about a minute.",
  waiting: "Waiting for Open-Meteo… Retrying in",
  waitingList: "Waiting for Open-Meteo, which is limiting requests:",
  server: "Open-Meteo, the weather service, is having trouble (HTTP 503). Try again shortly.",
  network: "Couldn't reach Open-Meteo. Check your connection and try again.",
};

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
  ws.onmessage = (m) => {
    const data = JSON.parse(m.data);
    if (data.id !== undefined) pending.get(data.id)?.(data);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (r) => (r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const { exceptionDetails, result } = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(`evaluating ${expression}: ${exceptionDetails.text}`);
    return result.value;
  };
  return { send, run, close: () => ws.close() };
}

async function launchChrome(debugPort, profile) {
  start(chromeBin, [
    "--headless=new", `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`,
    "--remote-allow-origins=*", "--no-first-run", "--no-default-browser-check", "about:blank",
  ]);
  for (let i = 0; i < 100; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
      const page = targets.find((t) => t.type === "page");
      if (page) return page;
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome did not start");
}

// Los Tanques, Colombia: outside RRFS's area.
const COLOMBIA_START = {
  start: { kind: "place", name: "e2e Colombia", coordinate: { latitude: 4.4763, longitude: -76.1535 } },
  maxHours: 2,
  kiteMinutes: 30,
};
const STORED_START = {
  start: { kind: "place", name: "e2e", coordinate: { latitude: 40.015, longitude: -105.27 } },
  maxHours: 2,
  kiteMinutes: 30,
};

/** One scenario: a fresh Chrome profile and a fresh stub. `body(ctx)` does the scenario's checks. */
async function scenario(name, mode, appPort, body, stored = STORED_START) {
  console.log(`\n== ${name} (stub mode ${mode}) ==`);
  const stub = await startStub({ mode });
  const profile = mkdtemp("profile");
  const debugPort = await freePort();
  const chrome = children.length;
  const page = await launchChrome(debugPort, profile);
  const cdp = await connect(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("willItFly.travel.v1", ${JSON.stringify(JSON.stringify(stored))});
      window.__vis = []; document.addEventListener("visibilitychange", () => window.__vis.push([Math.round(performance.now()), document.visibilityState]));
      window.__life = [];
      window.__poll = []; setInterval(() => { const v = document.visibilityState; if (window.__poll.at(-1)?.[1] !== v) window.__poll.push([Math.round(performance.now()), v]); }, 50);
      window.__fetches = []; const realFetch = window.fetch; window.fetch = function (u, ...r) { window.__fetches.push([Math.round(performance.now()), String(u).replace(/\\?.*/, "").slice(-25), document.visibilityState]); return realFetch.call(this, u, ...r); };
      for (const type of ["freeze", "resume"]) document.addEventListener(type, () => window.__life.push([Math.round(performance.now()), type, document.visibilityState]));
      window.addEventListener("pageshow", (e) => window.__life.push([Math.round(performance.now()), "pageshow", e.persisted]));
      window.addEventListener("pagehide", (e) => window.__life.push([Math.round(performance.now()), "pagehide", e.persisted]));`,
  });
  const url = `http://127.0.0.1:${appPort}/?base=${encodeURIComponent(`http://127.0.0.1:${stub.port}`)}&routeBase=${encodeURIComponent(`http://127.0.0.1:${stub.port}`)}`;
  const t0 = Date.now();
  await cdp.send("Page.navigate", { url });

  // Sample the page every 500 ms until stopped.
  const samples = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try {
        const s = await cdp.run(`({
          text: document.body.innerText,
          vis: document.visibilityState,
          buttons: [...document.querySelectorAll("button")].map((b) => ({ text: b.innerText.trim(), disabled: b.disabled })),
        })`);
        samples.push({ t: Date.now() - t0, ...s });
      } catch {}
      await sleep(500);
    }
  })();
  const ctx = {
    cdp, stub, debugPort, samples, t0, url,
    elapsed: () => Date.now() - t0,
    last: () => samples[samples.length - 1],
    waitFor: async (predicate, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = samples.findLast(predicate);
        if (hit) return hit;
        await sleep(250);
      }
      return undefined;
    },
    firstSample: (predicate) => samples.find(predicate),
  };
  try {
    await body(ctx);
  } finally {
    sampling = false;
    await sampler;
    cdp.close();
    // Stop this scenario's Chrome now, so profiles don't pile up.
    stopChild(children[chrome]);
    await Promise.race([exited(children[chrome]), sleep(5_000)]);
    await sleep(500); // helper processes outlive the main one briefly
    await stub.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  return ctx;
}

function mkdtemp(label) {
  const dir = mkdtempSync(join(tmpdir(), `load-recovery-${label}-`));
  tmpDirs.push(dir);
  return dir;
}

/** True when `ms` is about one hold (68 to 76 s). */
const aboutOneHold = (ms) => ms >= HOLD_MS - 2_000 && ms <= HOLD_MS + 6_000;
/** When the first request of `set` (the n-th of a kind and model) reached the stub, in epoch ms. */
const setStart = (c, set) => {
  const ts = c.stub.forecastRequests().filter((r) => r.set === set).map((r) => r.t);
  return ts.length ? Math.min(...ts) : undefined;
};
/** The catalog's sites named in `text` ("A, B and C"), longest names first so one inside another isn't double counted. */
function namesIn(text) {
  const found = [];
  let rest = text;
  for (const site of [...catalog].sort((a, b) => b.name.length - a.name.length)) {
    if (rest.includes(site.name)) { found.push(site); rest = rest.replace(site.name, "\u0000"); }
  }
  return found;
}

const has = (needle) => (s) => s.text.includes(needle);
const buttonMatching = (re) => (s) => s.buttons.find((b) => re.test(b.text));
const fmt = (ms) => `${(ms / 1000).toFixed(1)}s`;
const snippet = (s) => JSON.stringify(s?.text.replace(/\s+/g, " ").slice(0, 300));

// ---- scenarios ----
const scenarios = {
  async "429-once"(appPort) {
    await scenario("429-once", "429-once", appPort, async (c) => {
      const waiting = await c.waitFor(has(TEXT.waiting), 15_000);
      check("429-once: the page shows 'Waiting for Open-Meteo… Retrying in'", !!waiting, waiting ? `at ${fmt(waiting.t)}: ${snippet(waiting)}` : snippet(c.last()));
      check("429-once: it is a status with no Retry button", !!waiting && !waiting.buttons.some((b) => /^Retry/.test(b.text)), JSON.stringify(waiting?.buttons));
      const reqs = c.stub.forecastRequests();
      check(`429-once: one set of ${REQUESTS} requests so far, all 429`,
        reqs.length === REQUESTS && new Set(reqs.map((r) => `${r.kind}:${r.model}`)).size === REQUESTS && reqs.every((r) => r.outcome === "429"),
        reqs.map((r) => `${r.kind}:${r.outcome}`).join(","));
      const hold = setStart(c, 1);

      // Cache-only: switching the model during the hold sends nothing and keeps the waiting status.
      await sleep(3_000);
      await c.cdp.run(`(() => { const s = document.querySelector('select[aria-label="Forecast model"]'); s.value = "ecmwf"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await sleep(3_000);
      check("429-once: switching the model during the hold sends no request", c.stub.forecastRequests().length === REQUESTS, `${c.stub.forecastRequests().length} requests`);
      check("429-once: the page still shows the waiting status after the switch", has(TEXT.waiting)(c.last()) && !c.last().text.includes("Couldn't"), snippet(c.last()));
      check("429-once: the model select reads ECMWF", (await c.cdp.run(`document.querySelector('select[aria-label="Forecast model"]').value`)) === "ecmwf");

      // No click from here on: the retry runs by itself about 70 s after the 429.
      const loaded = await c.waitFor((s) => listLoaded(s) && s.t > hold - c.t0, 100_000);
      check("429-once: the list loads with no click", !!loaded, loaded ? `at ${fmt(loaded.t)}` : snippet(c.last()));
      const second = setStart(c, 2);
      check("429-once: the retry was sent about 70 s after the 429 (68 to 76 s)", second !== undefined && aboutOneHold(second - hold),
        second !== undefined ? fmt(second - hold) : "never sent");
      check(`429-once: the request count grew by ${REQUESTS}`, c.stub.forecastRequests().length === 2 * REQUESTS && c.stub.forecastRequests().slice(REQUESTS).every((r) => r.outcome === "200"),
        c.stub.forecastRequests().map((r) => `${r.kind}:${r.outcome}`).join(","));
      const info = await c.cdp.run(`JSON.stringify({ model: document.querySelector('select[aria-label="Forecast model"]').value, hash: location.hash })`);
      check("429-once: the retry loaded the switched (ECMWF) model's list", JSON.parse(info).model === "ecmwf" && JSON.parse(info).hash.includes("model=ecmwf"), info);
      check("429-once: no \"Couldn't\" text in any sample", !c.samples.some(has("Couldn't")));
    });
  },

  async "429-partial"(appPort) {
    await scenario("429-partial", "429-after-first", appPort, async (c) => {
      const partial = await c.waitFor((s) => listLoaded(s) && s.text.includes(TEXT.waitingList), 30_000);
      check("429-partial: the list shows with the waiting section", !!partial, partial ? `at ${fmt(partial.t)}` : snippet(c.last()));
      const first = c.stub.forecastRequests().find((r) => r.kind === "surface" && r.model === "ecmwf" && r.set === 1);
      // A batch is 10 sites; a site with a launch far below its highest one has a second point.
      const batchOk = first !== undefined && first.locations >= 10 && first.locations <= 12;
      check("429-partial: precondition: the first surface request carries one batch of 10 sites (10 to 12 points)", batchOk, `${first?.locations} locations`);
      if (!batchOk || !partial) return;
      await sleep(3_000);
      const hold = setStart(c, 2);
      const bySet = (n) => c.stub.forecastRequests().filter((r) => r.set === n);
      check(`429-partial: batch 1 answered ok, batch 2 got 429 (${REQUESTS} each)`,
        bySet(1).length === REQUESTS && bySet(1).every((r) => r.outcome === "200") && bySet(2).length === REQUESTS && bySet(2).every((r) => r.outcome === "429"),
        c.stub.forecastRequests().map((r) => `${r.set}:${r.kind}:${r.outcome}:${r.locations}`).join(" "));
      check("429-partial: no third set is requested after the 429", bySet(3).length === 0, `${bySet(3).length} requests`);
      const page = JSON.parse(await c.cdp.run(`JSON.stringify({
        rows: [...document.querySelectorAll("ul.rows a.row")].map((a) => ({ id: a.getAttribute("href").match(/#\\/(?:day\\/[^/]+\\/)?site\\/([^?]+)/)[1], name: a.querySelector(".row-name").innerText })),
        waiting: document.querySelector('[role="status"].note')?.innerText ?? "",
      })`));
      const rest = namesIn(page.waiting.slice(page.waiting.indexOf(":") + 1));
      check("429-partial: the first batch's 10 sites are rows", page.rows.length >= 10, `${page.rows.length} rows`);
      check("429-partial: the waiting section names 10 sites, none of them a row",
        rest.length === 10 && rest.every((site) => !page.rows.some((r) => r.id === site.id)),
        `${rest.length} names; ${JSON.stringify(page.waiting)}`);
      check("429-partial: the waiting section counts down ('Retrying in m:ss.')", /Retrying in \d:\d\d\.$/.test(page.waiting), page.waiting);

      // Open the page of a site that is waiting: the same waiting status, never "Loading forecast…".
      const site = rest[0];
      const opened = c.elapsed();
      await c.cdp.run(`location.hash = "#/site/${site.id}?model=rrfs"`);
      await sleep(3_000);
      const settled = c.samples.filter((s) => s.t > opened + 1_500);
      check("429-partial: the unloaded site's page shows the waiting status", settled.length > 0 && settled.every(has(TEXT.waiting)), snippet(c.last()));
      check("429-partial: the unloaded site's page never shows 'Loading forecast…' once settled", !settled.some(has("Loading forecast")));
      check("429-partial: opening the site page sent no request", bySet(3).length === 0, `${bySet(3).length} requests`);

      // The limit lifts. The auto-retry then loads only that site.
      c.stub.setMode("ok");
      const done = await c.waitFor((s) => s.t > opened && s.text.includes(site.name) && !s.text.includes(TEXT.waiting) && !s.text.includes("Loading forecast"), 100_000);
      check("429-partial: after the hold the site page loads with no click", !!done, done ? `at ${fmt(done.t)}` : snippet(c.last()));
      const third = bySet(3);
      check("429-partial: the retry came about 70 s after the 429 (68 to 76 s)", third.length > 0 && aboutOneHold(setStart(c, 3) - hold),
        third.length ? fmt(setStart(c, 3) - hold) : "never sent");
      check(`429-partial: the retry fetched only that site (${REQUESTS} requests, far smaller than batch 2's)`,
        third.length === REQUESTS && third.every((r) => r.outcome === "200" && r.locations < bySet(2).find((b) => b.kind === r.kind && b.model === r.model).locations / 4) && bySet(4).length === 0,
        c.stub.forecastRequests().filter((r) => r.set >= 3).map((r) => `${r.set}:${r.kind}:${r.outcome}:${r.locations}`).join(" "));
    }, { ...STORED_START, maxHours: 4 });
  },

  async "429-hidden"(appPort) {
    await scenario("429-hidden", "429-once", appPort, async (c) => {
      const waiting = await c.waitFor(has(TEXT.waiting), 15_000);
      check("429-hidden: the page shows the waiting status", !!waiting, waiting ? `at ${fmt(waiting.t)}` : snippet(c.last()));
      const hold = setStart(c, 1);
      // A second tab brought to the front hides the first page for real.
      const second = await (await fetch(`http://127.0.0.1:${c.debugPort}/json/new?about:blank`, { method: "PUT" })).json();
      const other = await connect(second.webSocketDebuggerUrl);
      await other.send("Page.bringToFront");
      await sleep(500);
      const vs = await c.cdp.run("document.visibilityState");
      check("429-hidden: the page is hidden before the retry is due", vs === "hidden" && c.elapsed() < HOLD_MS - 10_000, `${vs} at ${fmt(c.elapsed())}`);
      // Keep it hidden past the end of the hold (70 s after the 429) by 10 s.
      await sleep(Math.max(0, hold + HOLD_MS + 10_000 - Date.now()));
      check("429-hidden: no request is sent while hidden, past the end of the hold",
        c.stub.forecastRequests().length === REQUESTS && (await c.cdp.run("document.visibilityState")) === "hidden",
        `${c.stub.forecastRequests().length} requests`);
      check("429-hidden: the page still shows the waiting status, no failure", has("Waiting for Open-Meteo")(c.last()) && !c.samples.some(has("Couldn't")), snippet(c.last()));
      await c.cdp.send("Page.bringToFront");
      const visibleAt = c.elapsed();
      const loaded = await c.waitFor((s) => s.t > visibleAt && listLoaded(s), 10_000);
      check("429-hidden: on becoming visible the retry runs at once and the list loads",
        !!loaded && c.stub.forecastRequests().length === 2 * REQUESTS && loaded.t - visibleAt < 5_000,
        loaded ? `${fmt(loaded.t - visibleAt)} after bringToFront; ${c.stub.forecastRequests().length} requests` : snippet(c.last()));
      check("429-hidden: no \"Couldn't\" text in any sample", !c.samples.some(has("Couldn't")));
      other.close();
    });
  },

  async "429-give-up"(appPort) {
    await scenario("429-give-up", "429", appPort, async (c) => {
      const waiting = await c.waitFor(has(TEXT.waiting), 15_000);
      check("429-give-up: the waiting page shows", !!waiting, waiting ? `at ${fmt(waiting.t)}` : snippet(c.last()));
      const sets = () => c.stub.forecastRequests().length / REQUESTS;
      // Wait for the 3rd retry's answer, then the failure.
      const failed = await c.waitFor(has("Couldn't load the forecast."), (AUTO_RETRIES * HOLD_MS) + 40_000);
      check("429-give-up: after the third retry 'Couldn't load the forecast.' shows", !!failed, failed ? `at ${fmt(failed.t)}` : snippet(c.last()));
      await sleep(2_000);
      const reqs = c.stub.forecastRequests();
      check(`429-give-up: ${1 + AUTO_RETRIES} sets of ${REQUESTS} requests, all 429`, reqs.length === (1 + AUTO_RETRIES) * REQUESTS && reqs.every((r) => r.outcome === "429"),
        reqs.map((r) => `${r.set}:${r.kind}:${r.outcome}`).join(" "));
      const starts = [1, 2, 3, 4].map((n) => setStart(c, n));
      const gaps = starts.slice(1).map((t, i) => t - starts[i]);
      check("429-give-up: the retries came about 70 s apart (68 to 76 s)", gaps.length === AUTO_RETRIES && gaps.every(aboutOneHold), gaps.map(fmt).join(", "));
      check("429-give-up: the waiting status showed between the retries and no failure before the last",
        !c.samples.some((s) => s.t < (failed?.t ?? Infinity) - 5_000 && s.text.includes("Couldn't")) && c.samples.some((s) => s.t > starts[2] - c.t0 && s.t < starts[3] - c.t0 && has(TEXT.waiting)(s)));
      check(`429-give-up: the message is the minute-limit text`, c.last().text.includes(TEXT.rate), snippet(c.last()));
      const retry = buttonMatching(/^Retry/)(c.last());
      check("429-give-up: a Retry button is shown, held ('Retry in 1:dd')", !!retry && retry.disabled && /^Retry in 1:\d\d$/.test(retry.text), JSON.stringify(c.last().buttons));
      await sleep(4_000);
      check("429-give-up: nothing more is sent", sets() === 1 + AUTO_RETRIES, `${sets()} sets`);
    });
  },

  async outside(appPort) {
    await scenario("outside", "ok", appPort, async (c) => {
      const loaded = await c.waitFor(listLoaded, 20_000);
      check("outside: the list loads", !!loaded, loaded ? `at ${fmt(loaded.t)}` : snippet(c.last()));
      await sleep(1_500);
      const reqs = c.stub.forecastRequests();
      const sent = reqs.map((r) => `${r.kind}:${r.model}`).sort();
      check("outside: no RRFS request", !reqs.some((r) => r.model === "rrfs"), sent.join(","));
      // The sites in range may fill more than one batch; each batch sends the whole set.
      const batches = reqs.length / OUTSIDE_SET.length;
      const perKind = (k) => reqs.filter((r) => `${r.kind}:${r.model}` === k).length;
      check("outside: every batch sends ECMWF surface/levels/neighbors and GFS surface/levels, nothing else",
        Number.isInteger(batches) && batches >= 1 && OUTSIDE_SET.every((k) => perKind(k) === batches) && reqs.every((r) => r.outcome === "200"),
        reqs.map((r) => `${r.kind}:${r.model}:${r.outcome}`).join(" "));
      const options = JSON.parse(await c.cdp.run(`JSON.stringify([...document.querySelectorAll('select[aria-label="Forecast model"] option')].map((o) => o.value))`));
      check("outside: the model menu offers exactly ECMWF and GFS", [...options].sort().join(",") === "ecmwf,gfs", JSON.stringify(options));
      check("outside: no \"Couldn't\" text in any sample", !c.samples.some(has("Couldn't")));
    }, COLOMBIA_START);
  },

  async "503"(appPort) {
    await scenario("503", "503", appPort, async (c) => {
      const failed = await c.waitFor(has(TEXT.server), 15_000);
      check("503: failed screen shows the server text with (HTTP 503)", !!failed, failed ? `at ${fmt(failed.t)}` : snippet(c.last()));
      const b = buttonMatching(/^Retry$/)(c.last() ?? { buttons: [] });
      check("503: Retry is enabled at once", !!b && !b.disabled, JSON.stringify(c.last()?.buttons));
      await sleep(3_000);
      check(`503: no automatic retry (${REQUESTS} requests)`, c.stub.forecastRequests().length === REQUESTS,
        c.stub.forecastRequests().map((r) => `${r.kind}:${r.outcome}`).join(","));
      await c.cdp.run(`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Retry")?.click()`);
      await sleep(2_500);
      check("503: clicking Retry sends new requests (not held)", c.stub.forecastRequests().length === 2 * REQUESTS,
        `${c.stub.forecastRequests().length} requests`);
      check("503: no 'Retry in' countdown ever shown", !c.samples.some((s) => s.buttons.some((x) => /Retry in/.test(x.text))));
    });
  },

  async "hang-once"(appPort) {
    await scenario("hang-once", "hang-once", appPort, async (c) => {
      const loaded = await c.waitFor(listLoaded, 20_000);
      check("hang-once: the list loads", !!loaded, loaded ? `at ${fmt(loaded.t)}` : snippet(c.last()));
      check("hang-once: it loaded after about 5 s (4.5 to 8 s)", !!loaded && loaded.t >= 4_500 && loaded.t <= 8_000, loaded ? fmt(loaded.t) : "");
      const bad = c.samples.find(has("Couldn't"));
      check("hang-once: no \"Couldn't\" text in any sample", !bad, bad ? `at ${fmt(bad.t)}: ${snippet(bad)}` : `${c.samples.length} samples`);
      const reqs = c.stub.forecastRequests();
      const outcomes = reqs.map((r) => r.outcome);
      // Only how many hung and how many answered matters, not their order.
      const expected = [...Array(REQUESTS).fill("200"), ...Array(REQUESTS).fill("hang")].join(",");
      check(`hang-once: ${2 * REQUESTS} requests (${REQUESTS} hung, then ${REQUESTS} answered)`,
        [...outcomes].sort().join(",") === expected,
        reqs.map((r) => `${r.kind}:${r.outcome}@${fmt(r.t - c.t0)}`).join(" "));
      const hung = reqs.filter((r) => r.outcome === "hang");
      check("hang-once: the app aborted the hung requests after about 5 s",
        hung.every((r) => r.closedAt && r.closedAt - r.t >= 4_800 && r.closedAt - r.t <= 6_000),
        hung.map((r) => r.closedAt ? fmt(r.closedAt - r.t) : "still open").join(", "));
      console.log(`   list sample: ${snippet(loaded)}`);
    });
  },

  async hang(appPort) {
    await scenario("hang", "hang", appPort, async (c) => {
      const failed = await c.waitFor(has(TEXT.network), 20_000);
      check("hang: the network text shows", !!failed, failed ? "" : snippet(c.last()));
      const first = c.firstSample(has(TEXT.network));
      check("hang: it first shows after about 10 s (9.5 to 12.5 s: 5 s, one retry, 5 s)",
        !!first && first.t >= 9_500 && first.t <= 12_500, first ? fmt(first.t) : "");
      const early = c.samples.find((s) => s.t < 9_000 && s.text.includes("Couldn't"));
      check("hang: no failure shown before the retry finishes", !early, early ? snippet(early) : "");
      await sleep(8_000);
      const reqs = c.stub.forecastRequests();
      check(`hang: exactly ${2 * REQUESTS} requests (one retry, no second)`, reqs.length === 2 * REQUESTS,
        reqs.map((r) => `${r.kind}@${fmt(r.t - c.t0)}`).join(" "));
      const b = buttonMatching(/^Retry$/)(c.last());
      check("hang: Retry is enabled (no hold for a network failure)", !!b && !b.disabled, JSON.stringify(c.last().buttons));
      console.log(`   failed screen: ${snippet(first)}`);
    });
  },

  async hidden(appPort) {
    // A. Freeze and resume the page (what iOS does) during a hang-once load.
    await scenario("hidden A: Page.setWebLifecycleState frozen/active", "hang-once", appPort, async (c) => {
      await sleep(1_500);
      const before = await c.cdp.run("document.visibilityState");
      await c.cdp.run("window.__marker = performance.timeOrigin");
      let frozenResult = "ok";
      const tFrozen = c.elapsed();
      try { await c.cdp.send("Page.setWebLifecycleState", { state: "frozen" }); } catch (e) { frozenResult = e.message; }
      await sleep(8_000); // longer than the 5 s timeout
      const tActive = c.elapsed();
      let activeResult = "ok";
      try { await c.cdp.send("Page.setWebLifecycleState", { state: "active" }); } catch (e) { activeResult = e.message; }
      await sleep(500);
      const after = await c.cdp.run("document.visibilityState").catch((e) => `error: ${e.message}`);
      const vis = await c.cdp.run("JSON.stringify(window.__vis)").catch(() => "?");
      console.log(`   visibilityState before=${before} after=${after}; visibilitychange events: ${vis}; frozen: ${frozenResult}; active: ${activeResult}`);
      console.log(`   samples taken while frozen: ${c.samples.filter((s) => s.t > 1_500 && s.t < 9_500).length} (of ~16 expected)`);
      await sleep(6_000);
      console.log(`   visibilityState timeline (sampled): ${visTimeline(c.samples)}`);
      console.log(`   freeze/resume/pageshow/pagehide events: ${await c.cdp.run("JSON.stringify(window.__life)").catch(() => "?")}`);
      console.log(`   timing: frozen sent at ${fmt(tFrozen)}, active sent at ${fmt(tActive)}; hung requests closed at ${c.stub.forecastRequests().map((r) => r.closedAt ? fmt(r.closedAt - c.t0) : "-").join(",")}`);
      const same = await c.cdp.run("window.__marker === performance.timeOrigin").catch(() => "?");
      console.log(`   same document after active (window marker survived): ${same}`);
      console.log(`   in-page visibility poll (50 ms timer; ms since page start): ${await c.cdp.run("JSON.stringify(window.__poll)").catch(() => "?")}`);
      console.log(`   in-page fetch calls [ms, url tail, visibilityState]: ${await c.cdp.run("JSON.stringify(window.__fetches)").catch(() => "?")}`);
      console.log(`   final visibilitychange events: ${await c.cdp.run("JSON.stringify(window.__vis)").catch(() => "?")}`);
      const loaded = await c.waitFor(listLoaded, 20_000);
      console.log(`   INFO (not a check): the document was ${same === false ? "RELOADED by setWebLifecycleState frozen->active, not resumed" : "resumed"}; list loaded at ${loaded ? fmt(loaded.t) : "never"}`);
      console.log(`   requests (all, incl. osrm): ${c.stub.requests.map((r) => `${r.kind}:${r.outcome}@${fmt(r.t - c.t0)}`).join(" ")}`);
      console.log(`   requests: ${c.stub.forecastRequests().map((r) => `${r.kind}:${r.outcome}@${fmt(r.t - c.t0)}`).join(" ")}`);
      c.visibilityBecameHidden = String(vis).includes("hidden");
    });

    // B. A second tab brought to the front hides the first page for real. Then the first page is
    // brought back to the front. This is the real-Chrome version of the hidden-page path.
    await scenario("hidden B: second tab + Page.bringToFront (real hidden state)", "hang-once", appPort, async (c) => {
      await sleep(1_000);
      const second = await (await fetch(`http://127.0.0.1:${c.debugPort}/json/new?about:blank`, { method: "PUT" })).json();
      const other = await connect(second.webSocketDebuggerUrl);
      await other.send("Page.bringToFront");
      await sleep(500);
      const vs = await c.cdp.run("document.visibilityState");
      check("hidden B: opening a second tab + bringToFront makes the first page's document.visibilityState 'hidden'", vs === "hidden", `got ${vs}`);
      await sleep(8_000); // the 5 s timeout lands at ~5.6 s while hidden
      const reqsHidden = c.stub.forecastRequests().length;
      check(`hidden B: while hidden, no retry request is sent (still ${REQUESTS} hung requests)`, reqsHidden === REQUESTS, `${reqsHidden} requests`);
      check("hidden B: while hidden, no failure shown and no list (still loading)",
        !c.samples.some(has("Couldn't")) && c.last().text.includes("Loading forecast"), snippet(c.last()));
      await c.cdp.send("Page.bringToFront");
      const visibleAt = c.elapsed();
      await sleep(500);
      console.log(`   after Page.bringToFront on the first page: visibilityState=${await c.cdp.run("document.visibilityState")}; events ${await c.cdp.run("JSON.stringify(window.__vis)")}`);
      const loaded = await c.waitFor((s) => s.t > visibleAt && listLoaded(s), 10_000);
      check("hidden B: once visible again the retry runs and the list loads", !!loaded && c.stub.forecastRequests().length === 2 * REQUESTS,
        loaded ? `${fmt(loaded.t - visibleAt)} after bringToFront; ${c.stub.forecastRequests().length} requests` : snippet(c.last()));
      check("hidden B: no \"Couldn't\" text in any sample", !c.samples.some(has("Couldn't")));
      other.close();
    });

    // C. Simulated: override document.visibilityState (the property the app reads) and fire the
    // event. This exercises the app's wiring, not Chrome's real hidden state.
    await scenario("hidden C: simulated hidden page (visibilityState overridden)", "hang-once", appPort, async (c) => {
      await sleep(1_000);
      await c.cdp.run(`Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"))`);
      await sleep(8_500); // the 5 s timeout lands at ~5.6 s while "hidden"
      const mid = c.last();
      const reqsHidden = c.stub.forecastRequests().length;
      check(`hidden C: while hidden, no retry request is sent (still ${REQUESTS} hung requests)`, reqsHidden === REQUESTS, `${reqsHidden} requests`);
      check("hidden C: while hidden, no failure and no list is shown (still loading)",
        !c.samples.some(has("Couldn't")) && mid.text.includes("Loading forecast"), snippet(mid));
      const hungClosed = c.stub.forecastRequests().every((r) => r.closedAt);
      check("hidden C: the hung requests were aborted (timeout fired while hidden)", hungClosed);
      await c.cdp.run(`delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange"))`);
      const visibleAt = c.elapsed();
      const loaded = await c.waitFor((s) => s.t > visibleAt && listLoaded(s), 10_000);
      check("hidden C: after the page is visible again the retry runs and the list loads",
        !!loaded && c.stub.forecastRequests().length === 2 * REQUESTS, loaded ? `${fmt(loaded.t - visibleAt)} after visible; ${c.stub.forecastRequests().length} requests` : snippet(c.last()));
      check("hidden C: no \"Couldn't\" text in any sample", !c.samples.some(has("Couldn't")));
    });
  },
};

const visTimeline = (samples) => {
  const out = [];
  for (const s of samples) if (out.at(-1)?.[1] !== s.vis) out.push([fmt(s.t), s.vis]);
  return out.map(([t, v]) => `${t}:${v}`).join(" ");
};
const listLoaded = (s) => s.text.includes("Forecast from") && !s.text.includes("Couldn't");

// ---- main ----
const wanted = process.argv.slice(2);
const optIn = ["429-give-up"]; // slow: only by name
const names = wanted.length ? wanted : Object.keys(scenarios).filter((n) => !optIn.includes(n));
for (const n of names) if (!scenarios[n]) { console.error(`unknown scenario ${n}`); process.exit(2); }

const appPort = await freePort();
start(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--configLoader", "runner", "--host", "127.0.0.1", "--port", String(appPort), "--strictPort"], { cwd: root });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${appPort}/`)).ok) break; } catch {}
  await sleep(200);
}
console.log(`vite dev on ${appPort}`);
try {
  for (const n of names) await scenarios[n](appPort);
} finally {
  cleanup();
}
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
