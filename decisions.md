# Decisions

Architectural decisions that would be costly to reverse. Newest first.

## Forecast models are picked by priority order, and each site fetches its first two (2026-12-07, `40-region-specific-check-models`)

Models are metadata records (coverage, range, grid size, daylight), and roles are configuration: per launch and day the primary is the first model in the order (the chosen one, then RRFS > ECMWF > GFS) covering three quarters of the window hours, and the check is the first other model with a forecast. RRFS covers only North America for 3½ days, and GFS is the one global Open-Meteo model with every field the scorer reads. Each site fetches only its first two models in area and range, with the ring from the finer grid, and the per-model cache (`forecast-v6`) keeps a switch to at most one more model.

### Rejected
- A fixed check model per region: each new model is another special case.
- Fetching every model that covers a site: every US load pays for GFS it rarely uses.
- ICON as the worldwide check: no boundary layer height.
- Requiring the check to cover the day: a partial RRFS would stop checking ECMWF.

## One Open-Meteo request per model, RRFS only inside its grid (2026-12-05, `per-model-forecast-requests`)

Each batch sends ECMWF's surface, levels and neighbor requests for every site, and RRFS's for the sites whose forecast and ring points are all inside the HRRR 3 km grid, 15 km in from its edges. A two-model request suffixes each location's series with the model only where both models have data; elsewhere Open-Meteo drops RRFS silently and returns plain keys, so reading it rested on undocumented, per-location behavior. One model per request gives plain keys everywhere. An RRFS request with any point off its grid fails for every point, so the client has to know the grid, and a site is in or out as a whole. If RRFS still answers "No data is available", the batch loads with ECMWF only. Each site now fetches only its first two models by priority order, and only the finer-grid one gets a neighbor ring (updated 2026-12-07, `40-region-specific-check-models`). The cost: Open-Meteo charges at least one call per location per request, so the two-variable neighbor ring costs twice what it did, about 14.5 weighted calls per US site instead of 9.6.

### Rejected
- Keeping two-model requests and reading plain keys as ECMWF: it rests on Open-Meteo's undocumented habit and adds a third way to name a key.
- One combined neighbor request to keep its cost: two parsing rules to save one call per ring point.
- Sending RRFS for every site and treating a 400 as no RRFS: one site off the grid takes RRFS from its whole batch.
- A latitude/longitude box for the grid: the grid is a Lambert rectangle, so a box either cuts off Calgary and Halifax or takes in Jasper and St. John's.

## Sites load by area from tiles built at deploy time (2026-12-03, `34-worldwide-sites`)

Curated sites live in one file per ISO 3166-2 region under `sites/`. The build validates them, failing on any bad record, and writes a content-hashed JSON tile for each non-empty cell of a fixed 2° grid, placing each site by its first launch, plus an id → cell index. A list fetches the cells within the drive time's straight-line reach of the start, and a site page reads the index, so the bundle holds no site records. The catalog is meant to grow to thousands of sites across the Americas, which bundled would add about 700 KB gzipped to every load, nearly all of it for places the pilot never drives to. Placing a site by its first launch, the point the prefilter measures, means every site the prefilter keeps is in a fetched cell. Tiles are hashed assets left out of the precache, so the service worker caches each on first use and a deploy renames only the tiles that changed. A tab older than the deploy gets 404s, which aren't errors, and is told to reload. Tiles don't change within a version, so results loaded for any start are merged, and whether a list is ready is derived from the cells its start needs.

### Rejected
- GeoParquet or FlatGeobuf with range requests. The Cache API can't store a 206, so offline would need custom caching, and for tens of thousands of nested records read whole a columnar file gains nothing over gzipped JSON.
- A file per source. Some guides list over 10,000 sites.
- Curated files that are the grid cells. The names mean nothing to a curator, and a coordinate fix would move a site between files.
- Committing the tiles, or precaching them. Every data change would show twice in diffs, and a first install would download every tile.
- Adaptive tiles, such as a quadtree. More moving parts, and the grid size is one constant whose output lives only in a deploy, so it can change later.
- The cell in site ids. Ids are in URLs, cache keys and usage paths, and a coordinate fix would break them.

## A bad site record is dropped and reported, not fatal (2026-12-02, `36-site-flags`)

`parseSites` parses each launch and site on its own. A malformed launch is dropped from its site, a malformed site (or one left with no launches) from the catalog, and each is returned as a rejection naming the record and field. Only a file with no site list fails. The app parses the catalog once per page load and sends the rejections to the console and to Sentry as one warning, with the count and the first 20. The data test fails on any rejection, so the bundled file stays clean. Harvested sites (#34) will have bad records, and one bad field used to cost a pilot every site.

### Rejected
- Dropping the whole site for one bad launch. Its other launches are still good data.
- One Sentry event per rejection. A broken harvest would use the 25-event cap and crowd out real errors.
- Showing rejections in the app. A pilot can't act on them.

## How a launch is flown is on the launch, and a site's kind follows from it (2026-12-02, `36-site-flags`)

(Updated 2026-12-03, `34-worldwide-sites`: training hills are in the region files under `sites/`, and the tile build leaves them out.)

Every launch has a required `kind`, `foot`, `tow` or `kite`. A site's kind is no longer in `sites.json`: it is kiting when all its launches are kite launches and flying otherwise, and a site mixing the two is rejected, so scoring, the modes and the site page stay per site. Training hills go in `sites.json` with `"trainingHill": true` and `bundledSiteProvider` leaves them out, so they're kept for later without being shown. Tow launches are labeled and scored like foot launches. A site needing checking is still one with an empty `ok`; there is no separate provisional flag, so a fully populated harvested site gets the same calls as a curated one.

### Rejected
- A separate `launchType` beside the site's `kind`. Two fields for one question.
- Splitting a mixed kite and flying site into two sites when parsing. No site needs it yet, and the JSON shape allows it later (noted on #34).
- Grouping launches into sites by proximity when loading. Ids would change when a launch is added, and curated grouping follows entrances, closures and shared LZs.
- A `provisional` flag. It says what an empty `ok` already says.

## Pilot notes and curation notes are separate fields (2026-12-02, `36-site-flags`)

`notes` holds what a pilot needs and goes into the briefing prompt. `curationNotes` holds how the data was taken from the guide, credited by name and date; the site page shows it and the briefing never does. Mixed together, the AI read our derivations as the guide's facts, which the briefing decision rules out.

### Rejected
- `curationNotes` on launches too. Launch provenance already has `directionsSource` and `elevationSource`, and a second place for it would drift.

## A site's hours are in its own zone, and today is the device's date (2026-12-02, `35-local-time-zones`)

Each forecast is requested with `timezone=auto` and explicit dates, and carries the IANA zone Open-Meteo resolves for its point. Daylight, windows and the hourly table read in that zone, labeled with its abbreviation only when it isn't the device's. "Today" is the device's date, from a zone core is handed the way it's handed `now`, re-read on resume and hourly. The default day follows the nearest loaded site. Pinning everything to Denver read Reno's windows an hour off and got today wrong outside Mountain time, and a pilot plans in the site's local hours. Usage analytics still count Denver days, so their history stays comparable.

### Rejected
- Showing every hour in the device's zone. A window at a site in another zone reads in the wrong hours for flying there.
- A `timeZone` field in `sites.json`. Open-Meteo already resolves it per point, and a hand-kept field can be wrong.
- Comparing zone names. Devices and Open-Meteo can name one zone differently (`Asia/Calcutta`, `Asia/Kolkata`), so zones are compared by Temporal.

## Every date and time is a Temporal value, through the global polyfill (2026-12-02, `35-local-time-zones`)

Times tied to a site are `ZonedDateTime`, other times `Instant`, dates `PlainDate`. Numbers stay only at I/O edges (Open-Meteo's unix times, stored epoch ms, `?now=`) and as `hourKey` map keys, so stored formats didn't change. `temporal-polyfill/global` is `main.tsx`'s first import: it uses native Temporal where present (Chrome, Firefox) and fills in Safari. With epoch ms and day strings, every call site had to know which zone a number or a "YYYY-MM-DD" meant, and the Denver pinning was spread across all of them. Temporal objects aren't comparable by identity, so they're never `Map`/`Set` keys or hook dependencies. Evaluation costs about 20 ms more for 32 sites under the polyfill, so a site's series share one time axis.

### Rejected
- Keeping epoch ms with zone-aware helpers. The zone still travels separately from the value.
- Loading the polyfill only where Temporal is missing. It duplicated what the global polyfill does, and under `vite dev` the modules imported beside it ran before it loaded. Every browser now downloads about 19 kB gzipped.
- The full `@js-temporal/polyfill`. It's larger, for no behavior this app uses.

## Forecast loads are batched, and a rate limit holds every load and then retries (2026-12-01, `improve-rate-limit-handling`)

Sites are fetched ten at a time, nearest first, one batch after another. A 429 stops the rest of the load: what loaded stays, and the rest wait. For 70 s after a rate limit every load is served from the cache only. Then the load re-runs by itself, up to three times while the page is visible, unless Open-Meteo's reason names an hourly, daily or monthly limit. Open-Meteo limits per IP and per minute, so a request during the hold only extends it, and one refused batch shouldn't cost the sites that already loaded.

### Rejected
- Parallel batches. They're faster, but the sites that survive a 429 would be random rather than the nearest.
- The hook merging per-batch results. The ranking and the day would then be worked out in two layers.
- Saving the hold across a reload. It needs the wall clock, and auto-retry makes reloading rare.

## Forecasts are fetched per site point, and each model only for what it's read for (2026-11-18, `cheaper-forecast-requests`)

A site's launches share the forecast for its highest launch. Only a launch more than 1,000 ft below that gets its own forecast. Each site has one neighbor ring. Surface and pressure-level variables go in separate requests, so each model is asked only for what is read from it. Each model now has its own requests too (updated 2026-12-05, `per-model-forecast-requests`). A full load had cost about 560 of Open-Meteo's 600 weighted calls a minute per IP, most of it on duplicate points and model/variable pairs nobody read. Elevation is the one input that changes the forecast between a site's launches.

### Rejected
- Our own lapse-rate correction for lower launches. It's a scoring rule built on a guess at Open-Meteo's downscaling.
- Deduplicating only identical launch points. That leaves 47 points instead of 37.

## Failed forecast loads are retried once, only for network failures (2026-11-18, `improve-forecast-fetch-reliability`)

A load that fails on a timeout or network error is retried once, after the page is visible again if it was hidden. HTTP errors aren't retried, except that a 429 is retried by itself after a 70 s hold (updated 2026-12-01, `improve-rate-limit-handling`). Requests give up after 5 s without headers, 20 s for the body. iOS freezes requests in a hidden page, and a full load costs about 560 of Open-Meteo's 600 weighted calls a minute per IP, so extra loads have to be rare.

### Rejected
- Restarting an in-flight load on resume: a second full load even when the first would land.
- One request per site: the same quota cost, and Open-Meteo's HTTP/1.1 queues them behind six connections.
- A flat 5 s timeout: a slow connection can't download a full response in 5 s.

## Errors go to Sentry, with nothing personal in them (2026-11-17, `error-tracking`)

Production builds on a real host report uncaught errors, render crashes, failed recommendations loads, and failed Open-Meteo, OSRM and Nominatim requests to Sentry, through `@sentry/browser` bundled from npm and started before the first render. Default integrations are off, so nothing records breadcrumbs or wraps `fetch`, and `dataCollection` keeps out user info, cookies, page queries and headers other than User-Agent. Failed requests are reported from the one fetch transport in `src/ui`, through a listener hook so neither the transport nor `src/core` imports the SDK. A failed request is described by its host, the leading words of its path (OSRM puts the start point in the path), and the error's name or HTTP status, which together group it. It also carries context that tells failures apart when the browser hides the reason: the stage it failed at, timing, whether the page was hidden during it (iOS kills backgrounded requests), connection type, earlier successes, URL length rounded to 100, and the error message with every word holding a digit or `/ ? = & : @` redacted, since URL-shaped text is where coordinates and search text would be. Redacting by that word rule fails safe for messages no one has seen yet, where matching URL patterns missed uppercase schemes and bare coordinates (updated 2026-11-17, `api-failure-detail`). Each host and kind is sent once per page load, nothing is sent offline, and a page load sends at most 25 events, which keeps an outage inside the free quota. Source maps are public, since the source is.

The app had no way to learn it was broken for someone. The privacy limits follow from what the app already promises in the README: the start point and search text never leave the device except to the services that need them. Sentry's server stores the request IP unless the project's "Prevent Storing of IP Addresses" setting is on, so that setting is part of this decision.

### Rejected
- GlitchTip, Bugsnag, Rollbar or Honeybadger. Similar free tiers, and Sentry is the usual choice for browser JS. GlitchTip takes the same SDK, so it stays a drop-in option.
- Sentry's CDN loader. It's third-party code loaded at runtime, and it can miss errors from the first render.
- Uploading private source maps from CI. It needs a token in GitHub secrets to hide source that's already public.
- Reporting from inside `src/core`. Core can't import UI or SDK code, and the transport already sees every request.
- Reporting the `console.warn` recoveries too. They're mostly the same network failures the transport already reports.
- Sending errors to GoatCounter as events. Counts only, no stack, and usage analytics and error tracking are kept apart.

## Usage is counted with GoatCounter, with no identifier sent (2026-11-17, `usage-analytics`)

The app reports page views and events straight to GoatCounter's `/count` endpoint (`sendBeacon`, image fallback), only from a production build on `pezra.github.io`. Pages are normalized to `/`, `/kite` and `/site/<id>`, and events are path-style names from one typed union (`mode/kite`, `drive/fly/3h`). Weekly and monthly unique devices come from markers in `willItFly.usage.v1`: the device remembers the last Denver day, ISO week and month it was counted, and sends `active/day|week|month` on the first open of each.

The app is a static site with no logs, so counting needs a hosted service that handles hash routes and custom events. Without a stored ID GoatCounter can't link visits across days, and the markers fix that without sending one. Paths and event names are the keys of the collected history, so renaming them splits it. Allowing one host keeps dev, LAN previews and forks out of the counts.

### Rejected
- Cloudflare Web Analytics. No hash-route support, no custom events, and it reports visits, not unique visitors.
- `count.js`. Third-party code in the page for what one request does.
- A random device ID sent with each hit. It's an identifier, and the markers give the same counts.
- Blocking only localhost. Forks and LAN previews of a production build would count as real use.

## The briefing prompt holds only the guide's site facts (2026-11-16, `27-ai-flight-briefing`)

The conditions briefing hands a site-day to Claude or ChatGPT with a prompt built only from the `Site` and the day, so the app's call and the start point never reach it. Facts are given as the guide states them: curated ideal arcs, uncurated directions marked as such, and placeholder limits flagged, which is the one bit of `limitsSource` that `parseSites` keeps (`limitsDefaulted`). The point is an independent second opinion, and an agent shown our verdict or made-up limits judges against them.

### Rejected
- Including the app's verdict for the agent to check. It anchors the agent.
- Detecting placeholder limits by comparing with `DEFAULT_WIND_LIMITS`. A guide can publish the same numbers.

## Sites have a kind, and Kite mode is in the list URL (2026-11-11, `14-kiting-sites`)

(Updated 2026-12-02, `36-site-flags`: the kind is now derived from the launches' kinds, not set on the site.)

A site in `sites.json` is `"kind": "flying"` (the default) or `"kiting"`, and its kind decides how it is scored, wherever it is shown. Kiting parks are scored on surface wind and gusts only, with the gust rules in `SCORING_DEFAULTS`. The mode only chooses which kind a list shows. Kite lists are `#/kite` and `#/kite/<date>`, and site pages have no mode in their URL, because the site's kind gives it. Nothing saves the mode on the device. The weather load is keyed by the list's mode like the model, and a site page loads with no mode. Kite has its own radius (`kiteMinutes`) in `willItFly.travel.v1`.

A site page has no mode in its URL, so if the mode decided the rules a park could be scored as a flying site. A link should open in the mode it names, but a fresh open should be Fly, so the mode lives in the URL and not on the device. Keying the load by mode keeps one mode's list from showing under the other. Leaving the site page's load unkeyed keeps it from restarting when the catalog arrives.

### Rejected
- A separate kiting catalog. It needs a second provider and the composite provider that doesn't exist yet, and a site would have two shapes.
- The mode deciding the rules. A site page has no mode, so a park could get flying calls.
- The mode in the query string or saved on the device. A device default would make the home screen icon open in Kite after one use.
- Keeping the other mode's result on screen during a switch. Filtered by kind, it showed as an empty list.

## The primary model is a per-request choice, evaluated by role (2026-11-09, `primary-model-switch`)

The request names a primary model (ECMWF or RRFS). Each launch is evaluated with that model deciding and the other as the cross-check, and every result past the hour evaluator (daylight rows, windows, agreement, confidence) is shaped by role, not by model name. With RRFS asked for, a launch falls back to ECMWF for the whole day when RRFS covers less than 75% of the day's window hours. A site outside RRFS's area always uses ECMWF (updated 2026-12-05, `per-model-forecast-requests`). Superseded in part by "Forecast models are picked by priority order": the roles now come from a priority order over three models, and the check is the first other model with a forecast.

RRFS is better in some places but stops about 3½ days out. It is a straight swap of roles, so one set of rules serves both models. Role-named fields make the compiler find every reader that assumed ECMWF decides. A whole-day fallback keeps a window's hours and its agreement on one model. The threshold is 75% rather than half, because RRFS usually ends late morning on day +3, which is about half a November day, and keeping RRFS then hides afternoon windows.

### Rejected
- Model-named rows plus a "which is primary" key. Any reader that forgot the key would quietly keep showing ECMWF.
- Falling back hour by hour. Windows and agreement would mix models.
- One generic "other model sees storms" reason kind. A kind has fixed text and severity, and two kinds cost one line each. Reversed 2026-12-07: with models as data, a kind per model meant editing the scorer for every new model.

## The model choice is in the URL, with a device default only the control writes (2026-11-09, `primary-model-switch`)

Every app URL carries `?model=` in the hash, and a URL without one is rewritten in place to a default saved on the device (`willItFly.model.v1`). Only the model control writes that default. The model is part of the weather load key, so a switch re-evaluates from the cached forecast, which holds both models, and shows loading rather than the old model's result. A switch now fetches at most one more model (updated 2026-12-07, `40-region-specific-check-models`).

A shared link, Back and a reload must keep the model, and the home screen icon has no model in its URL. Unlike the start point, the model isn't private, so the URL is fine for it. Opening someone else's link shouldn't change what your app opens with.

### Rejected
- Model only in the URL. The home screen icon would always open on the built-in default.
- Model only on the device. Links couldn't share it and Back couldn't undo a switch.
- Any URL with a model updating the default. A friend's link would change your default.
- Keeping the previous result on screen during a switch. It would briefly label one model's calls as the other's.

## Condition labels are derived in the scorer, apart from the call and the score (2026-11-09, `condition-labels`)

`evaluateHour` outputs the condition labels (Soar, XC, Sledder) as a field on each hour result, and windows summarize them. The labels don't change an hour's call, its score or the list order. The XC label uses the thermal test at any site, while the XC bonus and reason still need a site curated `xc`.

The UI is not allowed to re-derive scoring thresholds, and the labels needed facts (ungated XC) that no reason carries. Keeping the call and score untouched means a display change can't reorder sites.

### Rejected
- Emitting a new reason kind for the labels. Reasons drive caution counts and the no-window reason, and the severity would be new.
- Applying the XC bonus to every site. It would reorder lists and ignore RMHPA's own site descriptions.
- Deriving labels in the UI from reason kinds. It can't see the ungated XC fact and would duplicate rules across layers.

## Weather is fetched only for sites in drive range

The page works out which sites are in range before it asks Open-Meteo for anything: find the start point, drop sites farther than 80 mph × the chosen hours in a straight line, route the rest with OSRM, then fetch weather for the sites within the drive time. With no start point nothing is fetched. A link to a site's page fetches just that site and doesn't wait for the location.

The first version fetched every site's weather and hid the far ones afterwards. That is wasted traffic and it grows with the catalog, which is expected to get much bigger. The 80 mph prefilter is a bound, not an estimate (no road trip is faster), so it can't drop a site that is really in range. The 40 mph estimate is only the displayed time and the fallback when OSRM is down.

### Rejected
- Filter after the forecast. Changing the radius never refetched, but every site was fetched on every visit.
- Prefilter at the 40 mph estimate. It would drop sites that highways make reachable.
- Showing every site when there is no start point. Doesn't scale with the catalog.

## Weather is cached per site

**Decision.** Raw Open-Meteo responses are cached per site, under one `localStorage` key (`will-it-fly/forecast-v3`), each entry with its own fetch time. At most 30 entries are kept, least recently used first, day entries before main ones, and never an entry the current load used. A load fetches only the sites with no fresh entry. The old one-blob `forecast-v1` entries are removed, and so are the `forecast-v2` entries from before forecasts were fetched per site point (updated 2026-11-18, `cheaper-forecast-requests`).

**Motivation.** The one-blob cache only worked for the exact same list of launches, so any change of radius or start point missed it and refetched everything. Per-site entries let a widened radius fetch only the new sites and a narrowed one fetch nothing.

**Rejected.**
- A cache per set of sites. Simplest, but a different radius is a different set, so it misses every time.
- One `localStorage` key per site. Cheaper writes, but eviction needs an index that can disagree with the entries. The tradeoff is rewriting about 2 MB per save (tracked in an issue).

## Drive times come from OSRM, with a straight-line fallback

**Decision.** Drive times come from one OSRM `table` request per start point, using the public demo server, with the start rounded to 0.01° (about 1 km) before it leaves the device. If OSRM fails or can't route a site, that site gets straight-line miles at 40 mph, shown with "≈". Place search uses Nominatim, only when the user presses Search.

**Motivation.** Mountain roads make straight-line distance wrong by 2× for sites like Aspen and Crested Butte. OSRM costs one request per start however many sites there are, and the estimate means an outage degrades the numbers, not the app.

**Rejected.**
- Straight-line estimates only.
- Open-Meteo geocoding. It knows towns, not addresses.
- Self-hosted routing. It needs a backend this app doesn't have. The OSRM base URL is one constant, so we can move later.

## The start point and radius are stored on the device, not in the URL

**Decision.** The start point and drive time are kept in `localStorage` (`willItFly.travel.v1`). They never go in the URL hash.

**Motivation.** A shareable URL would leak someone's home location into every link they send.

**Rejected.** Putting them in the URL hash.

## Get weather forecasts from Open-Meteo

Use Open-Meteo for all weather forecast data, with ECMWF and RRFS as the two models.

### Motivation

Windy's point forecast API doesn't include ECMWF because of licensing, and ECMWF is needed as the check model and for days past RRFS's range. Open-Meteo is free for non-commercial use and has the models we need. HRRR on Open-Meteo is discontinued at the end of November 2026, and RRFS is NOAA's replacement, so use RRFS.

### Rejected
- Using Windy.com with HRRR as primary and some other weak model for cross checks.
- using different APIs for different models.
