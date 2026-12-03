# Contributing

## Setup

You need Node 24. With nvm:

```sh
nvm use
npm ci
```

## Layout

```
src/core/            all logic, with no DOM or browser globals
  sites/             site types, arcs, coordinates
  forecast/          Open-Meteo client and parser, per-site forecast cache
  scoring/           SCORING_DEFAULTS, derived values, hour evaluator,
                     model agreement, window finder
  recommendation/    per-launch evaluation, ranking, getRecommendations
  travel/            straight-line prefilter, drive times (OSRM, with estimates), place search,
                     which sites are in range
  time.ts            date parsing and labels, hour labels, zone names and `hourKey`
  usage.ts           GoatCounter URLs, first-open-of-day/week/month markers
src/ui/              Preact components, location, storage, debug params
sites/               the curated site catalog: sources.json and one region file per subdivision
public/              manifest, icons, service worker template
test/                Vitest tests, mirroring src/core
scripts/             make-icons.mjs
```

`src/core` talks to the outside world only through what it's given: a `Transport` for HTTP, a `KeyValueStore` for the cache, a `now` function and the device's time zone. It's type-checked with `tsconfig.core.json`, which has no DOM types, and `test/coreBoundary.test.ts` fails if it imports `preact` or anything from `src/ui`. Keep it that way, so the logic stays testable in Node.

Times are [Temporal](https://tc39.es/proposal-temporal/docs/) values. A time tied to a site (a forecast hour, sunrise and sunset, a window's start and end) is a `Temporal.ZonedDateTime` in the site's zone, as Open-Meteo reports it, so its hours and labels read in that zone with no zone passed around. Any other time (`now`, `fetchedAt`) is a `Temporal.Instant`. The parser builds one set of `ZonedDateTime`s per site and every series of the site shares them. Numbers appear only at the edges, converted there: Open-Meteo's unix times, the cache's stored `fetchedAt` and `usedAt` (epoch ms), and `?now=`. Maps and sets that index hours by time key them by `hourKey` (epoch ms), since two equal Temporal values are different objects, so a Temporal value is never a `Map` or `Set` key, a preact `key` or a hook dependency. A date (the day on screen, today, a requested day) is a `Temporal.PlainDate`: a site's days come from its times' `toPlainDate()`, and today is `now.toZonedDateTimeISO(deviceZone).toPlainDate()`. The route reads a date with `parseDate` (strictly `YYYY-MM-DD`) and every edge writes one with `toString()`, so the hash, the cache's day keys, `weatherLoadKey` and the usage markers keep the same text. Hooks depend on a date's `toString()`, since each hash change parses a new object. Compare times and dates with `.equals`, `compare` or `sameDay` (which also takes undefined, the default day), never `===`, `<` or arithmetic. Nothing uses `Date`. Only the usage markers use America/Denver: the day, the Monday of its week and the month there, stored as `"2026-12-01"`, `"2026-11-30"` and `"2026-12"`.

`src/main.tsx` imports `temporal-polyfill/global` first, which uses the browser's own `Temporal` where there is one (not Safari yet). The Vitest setup file, `test/support/temporal.ts`, imports it the same way for Node.

## Testing

```sh
npm test                     # Vitest, once
TZ=UTC npm test              # catches code that leans on the machine's time zone
TZ=Asia/Kolkata npm test     # and +5:30 catches what UTC hides
npm run check                # tsc for the app, the DOM-free core and vite.config.ts
npm run build                # production build into dist/
```

Tests read fixture files with Vite's `?raw` import rather than `node:fs`.

Tests build times with `instant(iso)` and `zdt(iso, zone)`, and dates with `date(iso)`, from `test/support/time.ts`. A Temporal value has no enumerable fields, so the setup file adds an equality tester: `toEqual` and `toMatchObject` compare two values of the same kind with `equals` (a `ZonedDateTime` needs the same zone too), even nested, and a Temporal value never equals anything else. Snapshots don't use the tester, so a snapshot holds plain data, with times as epoch milliseconds.

`bash scripts/e2e-error-reporting/run.sh` checks what a production build actually sends to Sentry. It builds the app with a fake DSN, opens it in headless Chrome with the weather and routing APIs unreachable, and asserts on the events a fake Sentry server receives: the API-failure fields, the per-load limits, and that nothing personal (coordinates, the page's query string, cookies, a user) is in them. It needs Chrome (`CHROME=/path/to/chrome` overrides the macOS default), takes about 20 seconds, and uses ports 4173, 9333 and 9999. It isn't part of `npm test`, and `npm run check` doesn't type-check `.mjs` scripts.

`node scripts/e2e-load-recovery/drive.mjs` checks how a forecast load recovers from failures in the real app. It runs the dev server in headless Chrome against a stub Open-Meteo and checks what the page shows for:

- a 429 on the first batch (`429-once`): the waiting status, no request while the hold runs even when the model is switched, and the load that runs by itself 70 s later;
- a 429 on the second batch (`429-partial`, with a 4 h radius): the first 10 sites listed, the rest named under the list, no third batch, a site page that waits instead of loading, and a retry that fetches only what's missing;
- a retry that comes due while the page is hidden (`429-hidden`): nothing is sent until the page is visible, then it runs at once;
- a 503, a request that hangs once (one silent retry), one that always hangs, and a page hidden mid-load (the retry waits until it is visible).

`429-give-up` checks a 429 that never lifts: three automatic retries 70 s apart, then "Couldn't load the forecast." with a held Retry. It waits out three 70 s holds, about 4 minutes, so it runs only by name. Pass scenario names (`429-once 429-partial 429-hidden 503 hang-once hang hidden 429-give-up`) to run only some; with none, all but `429-give-up` run, in about 5 minutes, most of it waiting out the 70 s hold. The stub counts requests per kind (surface, levels, neighbors), so its modes (`429-once`, `429-after-first`, `429`) say which set of three a 429 hits. It never contacts the real APIs and needs Chrome like the Sentry check. Every scenario starts with no cached forecast, so the Refresh button and the fallback banners aren't covered.

## Running it

`npm run dev` serves the app at http://localhost:5173/. The hash picks the page: `#/` and `#/site/<id>` are the default day, and `#/day/YYYY-MM-DD` and `#/day/YYYY-MM-DD/site/<id>` are that day. `#/kite` and `#/kite/YYYY-MM-DD` are the same lists in Kite mode, which shows only kiting sites. Every other list is Fly mode, and a site's page has no mode in its hash, since it follows the site's `kind`. Every hash ends in `?model=ecmwf` or `?model=rrfs`, the primary forecast model. One with no model, or a bad one, is rewritten in place (no history entry) to the saved default, which is RRFS until someone uses the model control. Only the control saves the default; opening a link with a model never does. Dev builds honor a few query parameters for checking states by hand. Production builds ignore them. Only a production build served from pezra.github.io sends usage counts to GoatCounter, so dev servers, previews and forks never do.

| Parameter | Effect |
|---|---|
| `?now=2026-11-08T18:30:00-07:00` | fixes the clock (after sunset shows tomorrow). It needs an offset or `Z`. The picker's range follows it |
| `?tz=Europe/Zurich` | fakes the device's time zone, which decides today's date. An invalid zone is ignored |
| `?routeBase=https://invalid.example` | points at a dead OSRM host. Drive times fall back to the "≈" estimates |
| `?lat=39.74&lon=-104.99` | fakes a location |
| `?nolocation` | behaves as if location were denied |
| `?base=https://invalid.example` | points at a dead Open-Meteo host. Combined with a `now` more than an hour after the last fetch, it shows the offline fallback |

The service worker only registers in production builds. To try it, run `npm run build && npm run preview`, load the page twice, stop the server and reload.

## Order of work

The UI loads things in this order, and each step narrows what the next one asks for:

1. The location (or the place the user chose). With no start point nothing else loads.
2. `withinReach`: sites of the other kind, and sites farther than 80 mph times the chosen drive time in a straight line, are dropped.
3. OSRM drive times for the sites left. Only the sites with no time for this start are asked for, so narrowing the radius asks for nothing and widening asks for the new sites only.
4. Weather, only for the sites within the drive time. A site's detail page loads just its own site at once, without waiting for 1 to 3.

Only the in-range sites' launch coordinates go to Open-Meteo, and the rounded start point goes only to OSRM. Forecasts are cached per site in `will-it-fly/forecast-v4` in localStorage, keeping the 30 most recently used sites (about 0.8 MB). Each entry has its own fetch time, so a changed radius fetches only the sites with no fresh entry. The old `forecast-v1`, `forecast-v2` and `forecast-v3` entries are deleted when the cache is created. The radius choices are 1 to 4 h in Fly mode and 15 min, 30 min or 1 h in Kite mode, each remembered apart from the other; there is no unlimited option.

## Scoring

The rules are in `src/core/scoring/hourEvaluator.ts`, and every threshold and weight is in `SCORING_DEFAULTS` (`src/core/scoring/defaults.ts`). The flow for each launch is:

1. `evaluateHour` gives each hour, for each model, a call (good, flyable, no-go or no data), a score and reasons.
2. `applyStormLookahead` marks the hours before a convective no-go.
3. `findBestWindow` picks the best run of daylight hours, weighted by how well the check model agrees.
4. The ranker picks each site's best launch and orders the sites.

**Any change to `SCORING_DEFAULTS` or to a rule must update the "How sites are scored" section of the README in the same commit.** That section is how a pilot sanity-checks a call, so it has to match the code exactly. A test pins every default, so a changed value fails until the test is updated too.

## Site data

Sites live in the region files under `sites/` (`sites/<iso-3166-2>.json`), curated by hand from the guides in the `sources` list of `sites/sources.json`. Each source has an `id`, a `name` the footer credits it by, and a `url` whose host matches its sites' `sourceURL`s. The `manual` source is for sites a person adds directly, without a guide. `parseSites` validates the file when it loads. It drops a malformed launch or site and reports it, so one bad record doesn't break the app. `test/core/sites/sitesData.test.ts` fails on any rejection, and checks the file for plausible values.

Each site has an `id` (`<source>/<slug>`, where the source is a `sources` id), `name`, `sourceURL`, optional `rating`, `status` (`{"state": "open"}` or `{"state": "closed", "reason": "..."}`), site-level PG `limits` in mph (`minMph`, `idealMph`, `idealMaxMph`, `maxMph`, `gustFactorMph`), optional `notes` (pilot information: hazards, access, advice), optional `curationNotes` (provenance and judgment calls: how the data was taken from the source; the site page shows it and the briefing never includes it), and `launches`. Each launch has an `id` (`<site id>/<slug>`), `name`, `kind`, `coordinate`, `elevationFt`, `directions` and optional `limits` that replace the site's.

A launch's `kind` is required and is `"foot"`, `"tow"` or `"kite"`. A site has no `kind` in the JSON: the app derives it from the launches, so a site is kiting when every launch is `"kite"` and flying otherwise (also with no launches). `parseSites` rejects a launch with no kind or an unknown one, a site that sets `kind`, and a site that mixes `"kite"` launches with `"foot"` or `"tow"` ones. A site can also set `"trainingHill": true` (a boolean; `false` is the same as absent). `parseSites` still reads and checks it, but `bundledSiteProvider` leaves it out, so the app never lists it. A kiting site can't be a training hill. A kiting site is a park for ground handling. It is scored on surface wind and gusts only, listed only in Kite mode, and has no `soaring` or `xc`. It has no `rating`, which is optional, and the app shows none. `idealMaxMph`, which needs `idealMph` and can't be below it, makes the ideal speed a range, `idealMph` to `idealMaxMph`. Kiting sites use `{ "minMph": 5, "idealMph": 8, "idealMaxMph": 12, "maxMph": 18 }`.

`directions` holds `ok` and `ideal` lists of arcs, `{"from": 250, "to": 310}` in degrees clockwise. An arc can wrap through north (`{"from": 337.5, "to": 135}`). An empty `ok` means the direction isn't curated, and the launch is then always flyable at best. An empty `ideal` means anywhere in `ok` counts as ideal.

The `*Source` fields (`elevationSource`, `limitsSource`, `directionsSource`) and `landingZones` are notes for curators that the app never shows. It reads only whether `limitsSource` starts with "default", to tell the briefing prompt the limits are placeholders; it ignores the rest. `curationNotes` is the exception among curator fields: the site page shows it.

`curationNotes` attributes the people who added and curated a site, by name and date. A site added without a guide says who added it ("Added by Peter Williams (2026-11-10)"), and any call a person made rather than the guide, such as a rating, a soaring or XC call, or a direction, is credited to them ("The soaring note is Peter Williams's (2026-11-09)."). A `soaring` or `xc` note that is someone's call starts with their name and the date ("Peter Williams (2026-11-09): ...").

How to read a site guide and turn it into these fields is in the `add-sites` skill, `.agents/skills/add-sites/SKILL.md`.

## Open-Meteo fixtures

`test/fixtures/openmeteo-surface.json`, `openmeteo-levels.json` and `openmeteo-neighbors.json` are real responses for the same three launches: Glenwood Lookout North, Crested Butte and Boulder Wonderland Upper. Next to each one, the `.url.txt` file holds the exact URL it came from. `buildersMatchRecordedURLs` checks that the client still builds those URLs, so a change to the request fails until the fixtures are re-recorded:

```sh
curl -s "$(cat test/fixtures/openmeteo-surface.url.txt)" > test/fixtures/openmeteo-surface.json
curl -s "$(cat test/fixtures/openmeteo-levels.url.txt)" > test/fixtures/openmeteo-levels.json
curl -s "$(cat test/fixtures/openmeteo-neighbors.url.txt)" > test/fixtures/openmeteo-neighbors.json
```

(Update the `.url.txt` files from the new builder output first.) Some tests assert values from the recorded day, so expect to update those too.

The URLs ask for explicit dates (`start_date` and `end_date`), so a re-record keeps the recorded days. Open-Meteo serves past dates for only a few months, so once the recorded days age out, re-record for new days and update the tests that assert the dates.

## Adding a site provider

Sites come through the `SiteProvider` interface in `src/core/sites/siteProvider.ts`, which is a single `sites(): Promise<Site[]>`. A new source, e.g. ParaglidingEarth, maps its data into the same `Site` type, and scoring and the UI need no changes. Merging two providers (and deduplicating sites that appear in both) would take a small composite provider that doesn't exist yet.

## Analytics and error tracking

- Analytics: <https://will-it-fly.goatcounter.com/>
- Errors: <https://will-it-fly.sentry.io>

## decisions.md

`decisions.md` records the architectural decisions that would be costly to reverse, newest first. Read it before changing how something fundamental works, so you don't undo a choice someone already argued through. When you make such a decision, add an entry in the same change: a heading that states the decision, with the date and branch, then what was decided, why, and a "Rejected" list of the alternatives and what was wrong with each.

## README.md

Only discuss the current state of the application in README.md. No history lessons or future wishes (except possibly safety-related caveats). Focus on usage and confidence-building information about how the app decides which sites are flyable.
