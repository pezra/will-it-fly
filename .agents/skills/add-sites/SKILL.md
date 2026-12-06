---
name: add-sites
description: Add flying sites to the region files under sites/ from a site guide (club pages, a Google My Map, a PDF). Use to add sites, curate a new source, or fill in a site's directions, elevation, limits or soaring.
---

# Adding sites

`CONTRIBUTING.md` ("Site data") describes the fields. Scripts are in `.agents/skills/add-sites/scripts/` (`$S`). Run Python with `-I` and keep downloads in their own scratch directory.

## Sources

- Fetch every page about a site. Use only the source for directions, limits, ratings and hazards. Pages the source links to for a site count as the source: say which page a fact came from, and note any that couldn't be fetched.
- Look behind the rendered page before falling back to terrain. An edit or source link, a repo, or a KML or JSON export can hold fields the page doesn't show.
- Google My Map: use its KML export, `https://www.google.com/maps/d/kml?mid=<mid>&forcekml=1`, and `$S/kml_summary.py`. KML is longitude first.
- RMHPA (`rmhpa/`): one page per site under https://www.rmhpa.org/flying-sites.
- Pawnee (`pawnee/`): pawneeparagliding.com redirects to a My Map, `mid=1I8Q0FGZfJT_J_VO8GnWyizANwfYgwPu6`. Each folder is a site.
- BHGC (`bhgc/`): one page per region, e.g. https://www.bhgc.org/sites/laketahoe-renoarea/index.html, with `#site_<slug>` anchors. Its data file, https://raw.githubusercontent.com/BHGC/website/master/content/sites/sites.dcf, has `WindDirections` the page doesn't show. `Requirements` are hang gliding ratings. HangGliding.org links block automated fetches.
- APPI (`appi/`): flysite (flyzone) pages at https://flyappi.org/flyzone/<n>/ list their takeoffs, https://flyappi.org/take_off/<n>/, each with a wind rose and its coordinates in the page's `var lat`/`var long`. The rose's marked sectors are `hold other_orientation_<point>` spans, with nothing marked as best. Most entries are imported from XContest and unverified, with no elevation, limits or rating. To find takeoffs in an area, filter the `L.marker([lat, lon], ...)` entries on the APPI worldwide map, https://flyappi.org/appi_worldwide/<lat>/<lon>/9/olf/ (about 16 MB). Some takeoffs belong to no flyzone.
- Manual (`manual/`): sites the person adding them gives directly, without a guide. `sourceURL` is the region file it goes in, e.g. https://github.com/pezra/will-it-fly/blob/main/sites/us-co.json. `curationNotes` starts "Added by <name> (YYYY-MM-DD)" and says what they gave.

## Sites

Follow the source's grouping, except:

- Drive time uses a site's first launch. Launches far apart or with separate entrances are separate sites. Put the one nearest parking first.
- `status` is per site, so a launch with its own closure is its own site.
- A site's call comes from its best launch, so a launch with empty `ok` makes the whole site flyable in any wind. Keep uncurated launches out of curated sites.
- A training hill goes in as its own site with `"trainingHill": true`; the app hides it. A park for ground handling is a kiting site (below).

## Kiting sites

A kiting site is a park for ground handling. Add one only when the person adding sites gives it. It differs from a flying site in these ways:

- `"kind": "kite"` on the launch (after its `name`), no site-level `kind`, and no `rating`.
- `limits`: `{ "minMph": 5, "idealMph": 8, "idealMaxMph": 12, "maxMph": 18 }` with `"limitsSource": "author"`, unless the person adding it gives others. Leave out `gustFactorMph`, which kiting doesn't read.
- No `soaring` or `xc`. Kiting ignores them, and `sitesData.test.ts` rejects them.
- One launch, on the field. The directions are the wind directions the person adding it gives, not a slope's facing, so don't run the terrain script, and ask if they're missing.

## Launches

- Ids: `<source>/<slug>`, `<site id>/<slug>`. Coordinates to 4 decimals.
- `"kind": "foot"` on every launch, as the line after `name`. Use `"kind": "tow"` for a tow launch. Its directions are the tow directions the source gives; if it gives none or says any wind, ask the person adding the site, with `ok` empty until they answer. Tow launches never go in `soaring.launchIds`.
- Names: the site's name only, as the source writes it. Don't add a region, even for a regional guide, since the drive time gives the context.
- Directions:
  1. Explicit ok and ideal ranges as written.
  2. Only an ideal range or a stated facing: `ok` = the facing (or the ideal's middle) ±45°.
  3. Nothing: the terrain facing, checked on the contours, `ok` ±45°, `ideal` ±15°.
  4. Nothing, and no clear slope or a knob that drops off on several sides (`also` in `terrain.py`): ask the person adding the site, with `ok` empty until they answer.

  Compass points are 22.5° apart: "best W-WNW" is ideal 270–292.5. "Works NE-E-SE" with no "best" is ok only. "Best with S" is ideal `{180, 180}`. Arcs go the short way. Record the reading in `directionsSource`.
- Elevation, if missing: one call to `https://api.open-meteo.com/v1/elevation?latitude=a,b&longitude=x,y`, m × 3.28084, `"elevationSource": "open-meteo"`. If the source's elevation is over 150 ft from the terrain's (`!` in `terrain.py`), keep the source's and say so in `curationNotes`.
- Limits, if missing: `{ "minMph": 0, "maxMph": 15, "gustFactorMph": 5 }`, `"limitsSource": "default"`.
- Rating, `soaring`, `xc`: only from the source or the person adding the site. Otherwise `"Unrated"`, and ask. Ratings for other sports (H for hang gliding) go in the notes, and the site stays Unrated. A person's calls are credited by name and date in `curationNotes` ("The soaring note is Peter Williams's (2026-11-09)."), and a `soaring` or `xc` note that is their call starts "<name> (YYYY-MM-DD): ".
- Seasonal closures aren't modeled: keep the site open and lead its notes with the closure.

## Terrain

```sh
python3 -I $S/terrain.py <scratch>/tiles sites sites/<region>.json <source>/
python3 -I $S/terrain.py <scratch>/tiles launch <lat> <lon>     # estimates the facing
```

- An estimated facing (`*`) is the biggest drop within 200 m of the pin. It's wrong about one time in four, often because the pin is on the ridgetop, so check it on the contours. `launch` mode prints the drop toward each compass point.
- Its soaring suggestion is a question for the person adding the site, never a reason to set `soaring`.
- A face of 100 m or less needs about 10 mph for ridge lift: `idealMph` 12, and if it soars, `"soaring": {..., "minMph": 10}`.
- `$S/otm_stitch.py <lat> <lon> <dir>` shows contours, turbines, power lines and roads.
- Use User-Agent `will-it-fly site curation`. Never send that person's details.

## Writing

Put the new sites in a JSON list, in key order (`curationNotes` right after `notes`), and run `python3 -I $S/append_sites.py sites/<region>.json <new>.json`. A site goes in the region file named for the ISO 3166-2 subdivision of its first launch, lower-cased (`sites/us-co.json`). Create the file, as `{ "sites": [] }`, when it's missing. It writes them in the file's own formatting and refuses ids already there.

## Notes

`notes` holds pilot information: closures, directions, hazards, ratings and skills, access, camping, local weather resources. It goes into the briefing prompt, so anything a pilot needs belongs here, and when a sentence could go either way, it stays in `notes`. `curationNotes` holds every judgment call, what was derived or left out, and the source, with no `Curation notes:` prefix. The site page shows it, and the briefing never sees it. Leave out either key when it would be empty. Paraphrase.

## Tests and docs

- `test/core/sites/sitesData.test.ts`: the count, the `closedSites` list and, for a kiting site, `KITING_IDS`. For a new source, `SOURCE_HOSTS` and the `hasCleanIds` regex. Add `arcsContain` checks for arcs that could go the wrong way and for judgment calls.
- New source: an entry in `sources` in `sites/sources.json` (its id is the site id prefix, and its URL's host must match its sites' `sourceURL`s; the footer credits it by name), and "Sources" above.

## Verify

`npm test -- test/core/sites/sitesData.test.ts` (Node 24 via nvm).

## Report

How launches were grouped, what was left out, every estimate, and every Unrated site. Ask about ratings, soaring and XC with each launch's terrain line, and about any direction left for the person adding the site.
