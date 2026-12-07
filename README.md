# Will it fly?

Ranks the nearby paragliding sites (only a few regions so far) by how flyable they look today. Each site is evaluated for safey (no-go call), XC/Soaring potential, its best time window, how much the models agree. Flyable sites are labeled Soar, XC or Sledder, with any cautions listed beside the labels.

[Try it!](https://pezra.github.io/will-it-fly)

It's a static web app meant for a phone. Open it in Safari and use Share → Add to Home Screen to get an app-like icon that also opens offline with the last forecast.

**This is a decision aid, not a go/no-go authority.** Forecasts are wrong regularly and site data goes stale. Check the conditions at launch, read the site guide and make your own call.

## Usage

The list shows the sites within a drive time of your start point, in this order:

1. Sites with a flyable window show in their best window, best window score first.
2. Open sites without a window, nearest first, with the main reason.
3. Closed sites.

Flyable sites show condition labels (Soar, XC or Sledder). A caution line in amber lists any cautions in the best window. See [Condition labels](#condition-labels).

The heading is the day shown. Today is your device's date, and after sunset at the nearest site the list opens on tomorrow. Tap the heading to open Today, Tomorrow and a date picker. Under it are three menus: Fly or Kite, the drive time and the forecast model. The drive-time options say where they measure from, such as "2 h from Boulder" or "2 h from you". Its last option, "Change start…", opens the start panel. It holds the search box for the start point, and "Use my location" once you have searched for a place. Choosing a place, using your location or tapping Done closes the panel. With no start yet, the panel is always open.

Fly and Kite switch the list. Fly lists paragliding sites and never lists a kiting park. Training hills aren't listed in either mode. Kite lists only the parks for kiting (ground handling). Kiting sites are scored on surface wind and gusts only, by the rules in [Kiting sites](#kiting-sites), and an hour that works is labeled Kite. They show no rating. The mode is in the link, so a link to the Kite list opens in Kite mode, and Back and a reload keep it. Opening the app fresh, from the home screen icon too, starts in Fly. A site's page follows the site: a kiting park's page shows its ideal wind range, leaves out the cloud base and thermal index columns, and its back link goes to the Kite list.

The drive time starts at 2 h from your location, with 1, 2, 3 or 4 h to choose from. Kite mode offers 15 min, 30 min or 1 h instead, and starts at 30 min. Each mode remembers its own drive time, and both use the same start point. The search box shows the place you start from. Search for a town or address to start from there instead, and "Use my location" switches back to your location once a place is chosen. Start point and drive time are remembered on this device.

The forecast model is RRFS, ECMWF or GFS. The menu lists them in that order and hides the ones that don't cover your start point, since RRFS only covers the US, southern Canada and northern Mexico. The one you pick decides first. If it doesn't cover a site or a day, the next model in that order that does decides instead, and the list says so. Each site's page shows the two models it used. The choice is in the link, so a link you share, Back and a reload all keep it, and your last choice is remembered on this device. A link to a model that doesn't cover your start keeps that model, but the app uses the next one that does, and the menu shows it. [Forecasts](#forecasts) has the rules.

Without a start point the list is empty and asks you to set one, since there is nothing to measure from. When the list is empty, because there is no start point or no site within the drive time, "Check out how this looks for a location with sites" sets Boulder as the start point so you can see the app at work.

The app loads the sites for the area around the start as it needs them. If part of that area couldn't load, the list shows the sites that did, says "Couldn't load sites for part of this area." and offers Retry, and it doesn't offer Boulder, since it can't tell whether a site is in range. A site's page that can't load its site says so, with Retry. If the app was updated while the page was open, both ask you to reload instead.

The list labels a site with tow launches "Tow" or "Foot & tow"; foot-only sites show no label. Tap a site to see its launches (its page says whether each is a foot or tow launch), the two models it uses ("Forecast model"), the hour by hour conditions from both (the one making the call first), and the reasons for each hour's call. Refresh fetches a new forecast, unless the last one is under 5 minutes old. The list fills in as forecasts arrive, nearest sites first. If Open-Meteo, the weather service, limits requests, the sites that loaded stay on screen and the rest are retried by themselves about a minute later. A daily or hourly limit isn't retried, and the list shows Open-Meteo's own message instead. Each site's forecast is reused for an hour, and the age shown is that of the oldest one on screen. Hours are in each site's local time, labeled with its zone (PST, say) when that differs from your device's.

A site's page can also show "Site notes" from its guide and "Curation notes", which say how the site's data was taken from that guide.

A flying site's page also has a "Conditions briefing". "Brief with Claude" and "Brief with ChatGPT" open a new tab with a prompt filled in, and "Copy briefing prompt" copies it for another AI chat. The prompt holds the date and the site's public facts, and asks the AI for its own weather briefing. It leaves out this app's call. It isn't offered for kiting parks, closed sites or today after sunset. The briefing comes from a third-party AI that this app doesn't check. It can be wrong or out of date, so treat it as one more input and not a go/no-go.

If you allow location access, the drive times and distances are measured from where you are. Without it everything still works, but you must manually specify a start point.

## Data

- Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), using the free non-commercial tier.
- Drive times are routed by [OSRM](https://project-osrm.org/) and place search uses [Nominatim](https://nominatim.openstreetmap.org/). Both use [OpenStreetMap](https://www.openstreetmap.org/) data (© OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/)). Nominatim's [usage policy](https://operations.osmfoundation.org/policies/nominatim/) applies.
- For drive times, the start point rounded to about 1 km goes to the OSRM server, along with the site coordinates, which are public. The text you type in search goes to Nominatim. The app keeps the drive times for the last five rounded start points on your device.
- Open-Meteo gets the launch coordinates of the sites in drive range, or of the one site whose page you open. It never gets your start point.
- Forecasts are cached on your device per site, for the 30 most recently used sites.
- Your last forecast model choice is saved on your device.
- Usage is counted with [GoatCounter](https://www.goatcounter.com/), with no cookie. It gets your IP address, browser and screen size, the page you're on (a list or a site, without the date or model), the web page that linked you here (without its query), and which controls you use, such as the mode, model, drive time and briefing links. Your device remembers the last day, week and month it was counted, so each counts once. GoatCounter never gets your start point, location or search text.
- The briefing prompt goes to Anthropic (claude.ai) or OpenAI (chatgpt.com) only when you tap one of those links. It holds the site's public facts and the date, and no start point or location.
- Errors and failed weather, routing, search or site data requests are reported to [Sentry](https://sentry.io/). A report holds the error and its stack, the browser and OS, the page's route, the app version, and for a failed request the service's host and kind of failure, which stage it failed at, how long it took, whether the app was in the background, the connection type, how many earlier requests to that service worked, the request's rough length, and the browser's error message with anything that looks like an address, query or number removed. It holds no coordinates, search text or IP address. A 404 on a site file isn't reported, since it means a page was left open across an update. Site files that come back unreadable, and site records the app couldn't read, are reported too: how many, and for the first 20, where each is in the file (with the site's id when it has one), the field at fault and what's wrong with it.
- Site information is curated by hand from club guides and maps into region files under `sites/`, one per region (a US state, say). The sources are [RMHPA](https://www.rmhpa.org/), [pawneeparagliding.com](https://pawneeparagliding.com/), [BHGC](https://www.bhgc.org/), [APPI](https://flyappi.org/) and [Peter Williams](https://github.com/pezra/will-it-fly). The footer credits the sources of the sites on screen, and each site links to its source. Verify before flying.
- The app fetches the site data for the area around your start point, or for the one site whose page you open, from the server that hosts the app. That server sees roughly which area you're looking at, in cells about 200 km across, but not your start point.

## How sites are scored

Every number below lives in `SCORING_DEFAULTS` (`src/core/scoring/defaults.ts`).

### Forecasts

Each open launch gets forecasts from two of three models, from Open-Meteo:

- **RRFS** (`ncep_rrfs_conus`, the 3 km successor to HRRR). It's the default primary model.
- **ECMWF** (`ecmwf_ifs` for surface fields and boundary layer height, `ecmwf_ifs025` for the 700, 600 and 500 hPa levels).
- **GFS** (`gfs_global`, about 13 km, for every field).

A site's launches are close together, so they share the forecast for the site's highest launch, at its coordinate and elevation. A launch more than 1,000 ft below the highest gets its own forecast at its own elevation.

The models are tried in a priority order: the model you pick first, then the others in the default order, RRFS > ECMWF > GFS. For each launch and day, the **primary model** is the first model in that order that covers the day: it has at least three quarters (0.75) of the day's window hours, which are the daylight hours, from the current hour if it's today, that any model has. An hour counts as covered when the model has it with wind and precipitation. With no window hours left, the first model with a forecast for the launch stays primary, and if no model covers the day, the first model with a forecast is primary. The primary model's hours decide the calls, scores, reasons and windows. The **check model** is the first other model in the order with a forecast for the launch, however little of the day it covers; it's used for model agreement and storm detection. Both are evaluated with the same rules and thresholds; only the roles differ. A launch never mixes models within a day.

Each site is fetched with the first two models in the order that cover it and are expected to reach the day. RRFS covers the US, southern Canada and northern Mexico, and runs only about 3½ days ahead (through the day after tomorrow); ECMWF and GFS cover everywhere, ECMWF for about 15 days and GFS about 16. So with RRFS chosen, a site outside RRFS's area, or a day beyond its range, gets ECMWF, checked by GFS. In RRFS's area, on a day RRFS covers too little of, ECMWF decides and RRFS's hours, where it has them, still check it. The date picker reaches as far as the longest-running model, 15 days out; that day only GFS reaches, so every site gets GFS alone, with no check model.

Precipitation and gusts are reported for the hour *before* each timestamp, so flying hour h uses the larger of hour h and h+1. Everything else uses hour h.

**Launch wind** is the stronger of the 10 m wind and, for launches above the 700 hPa height, the pressure-level wind interpolated to launch elevation. Model terrain is smoothed, so the 10 m wind reads low at peak launches.

**Wind aloft** is the strongest wind at any pressure level between 600 m above launch and the top of lift. Top of lift is launch elevation plus the larger of the cloud base and the boundary layer height, or launch + 1500 m if both are missing.

### Hour calls

These are the rules for flying sites. Kiting sites have their own, in [Kiting sites](#kiting-sites).

Each hour is **no-go** if any of these hold:

| Rule | Threshold |
|---|---|
| Precipitation (hour h or h+1) | ≥ 0.25 mm |
| Launch wind over the site max | > max |
| Launch wind under the site min | < min, when min > 0 |
| Wind direction outside the launch's OK range | wind ≥ 0.5 mph (anything shown as 1 mph or more) |
| Over the back aloft | aloft wind ≥ 20 mph from outside the OK range |
| Strong wind aloft | ≥ 35 mph from any direction |
| Inconsistent wind 5 mi away | differs by > 90°, or by > 60° with the neighbor ≥ 10 mph (both ≥ 5 mph) |
| Wind 5 mi away outside the OK range | ≥ 10 mph and > 30° outside the launch's OK range |

These things produce warnings and lower the score:

| Rule | Threshold |
|---|---|
| Storms coming | within 2 h before an hour with a precipitation no-go and CAPE ≥ 200 J/kg |
| Check model sees storms (e.g. "GFS sees storms") | the check model has a precipitation no-go for this hour |
| Overdevelopment risk | CAPE ≥ 500 J/kg |
| Wind aloft | ≥ 25 mph |
| Near max | launch wind within 2 mph of the site max |
| Low cloud | cloud base < 1500 ft above launch, or low cloud cover ≥ 60% |
| Inconsistent wind 5 mi away | differs by > 60° (both ≥ 5 mph) |
| Wind 5 mi away outside the OK range | ≥ 5 mph from outside the OK range (the launch's own wind can be calm) |
| Direction OK but not ideal | inside the OK range, outside the ideal range |
| Direction not curated | the launch has no OK range |

One rule only costs points but doesn't produce a warning:

| Rule | Threshold |
|---|---|
| Sledder | boundary layer < 500 m and thermal index > 0 °C (if one is missing, the other decides) |

Sites with `xc` or `soaring` get a bonus if those look likely to work.

| Bonus | When | Points |
|---|---|---|
| Ridge lift | the site is marked soarable (some sites list only certain launches), the launch wind is in an ideal direction and ≥ 8 mph (a site can override the 8) | +10, and the sledder penalty is waived |
| XC potential | the site is marked XC and thermal index ≤ −3 °C, boundary layer ≥ 2000 m and wind aloft under 25 mph | +5 |

Ridge lift doesn't raise the site's wind max, that's a safety limit.

The direction rules (outside the OK range, not ideal, and the ideal-direction score) apply to any wind shown as 1 mph or more. A wind under 0.5 mph shows as 0 mph and has no meaningful direction, so they skip it.

If a launch has no ideal range, anywhere in its OK range counts as ideal. A single ideal heading (e.g. "Ideal 200") counts as ±15°.

The nearby-wind check compares 10 m winds at the site's grid point (at its highest launch) and at points 5 mi N, E, S and W, within one model. It uses the finest-grid model fetched for the site, whichever model is primary: RRFS where RRFS covers the site, because ECMWF's ~9 km grid barely resolves 5 mi, else ECMWF, and GFS on the last pickable day, when it's the only model. No other model's points stand in, so when that model has no wind for an hour (at the site or at every point 5 mi away), or Open-Meteo has no RRFS data for the site, the check is n/a. The check for wind 5 mi away outside the OK range uses the same four points and the same model. It compares each point's own wind with the launch's OK range, whatever the wind at launch, and only applies to launches with a curated OK range.

**Gusts are not scored** at flying sites. Model gusts on light thermal days often run 10–14 mph over the mean wind, which says little about what you'll find at launch. Instead, an hour shows "⚠ high gusts possible" when the gust factor (each hour's gust minus that hour's 10 m wind, the larger of h and h+1) is at least 3× the site's gust-factor limit. That's 15 mph at the default limit of 5.

### Hour score

No-go hours score 0. Other hours start at 50, then:

| Factor | Points |
|---|---|
| Wind speed | up to +20 at the site's ideal speed (or the middle of min and max), or anywhere in its ideal range if it has one, falling linearly to 0 at min and max |
| Wind from an ideal direction | +10 |
| Thermal index (lowest pressure level ≥ 1200 m above launch) | +10 if ≤ −3 °C, +5 if ≤ −1 °C |
| Boundary layer height | +5 if ≥ 1500 m |
| Cloud base | +5 if ≥ 3000 ft above launch |
| Ridge lift (soarable sites) | +10 |
| XC potential (XC sites) | +5 |
| Each flyable-level or sledder reason | −5 (the two nearby-wind cautions, inconsistent and outside the OK range, cost −5 together) |

The score is clamped to 0–100.

- **Cloud base** is (temperature − dewpoint) × 125 m above the elevation the 2 m values are for: the site's highest launch, or the launch itself when it is more than 1,000 ft lower. A launch below that elevation adds the difference, so the base is always given above the launch. It runs high at launches well above model terrain, which is why low cloud cover is checked as well and the base is shown as "≈".
- **Thermal index** is the level temperature minus a surface parcel lifted dry adiabatically (9.8 °C/km), starting from the elevation the 2 m temperature is for. Lower means stronger thermals.
- **Boundary layer height** is relative to the model's smoothed terrain, not to launch, so treat it as a rough signal.

### Kiting sites

Kiting sites are parks for ground handling, and only the wind at the field and storms matter there. They skip every rule above about wind aloft, cloud, thermals and wind 5 mi away, and they get no sledder penalty, ridge lift or XC bonus, so none of those show up as reasons, "n/a" ones included. The launch wind is the same as at flying sites, which at a park (below the 700 hPa height) is the 10 m wind.

Each hour is **no-go** if any of these hold:

| Rule | Threshold |
|---|---|
| Precipitation (hour h or h+1) | ≥ 0.25 mm |
| Launch wind over the site max | > max |
| Launch wind under the site min | < min, when min > 0 |
| Wind direction outside the launch's OK range | wind ≥ 0.5 mph (anything shown as 1 mph or more) |
| Gusts (the larger of hour h and h+1) | > 20 mph |

These produce warnings and lower the score:

| Rule | Threshold |
|---|---|
| Storms coming | within 2 h before an hour with a precipitation no-go and CAPE ≥ 200 J/kg |
| Check model sees storms (e.g. "GFS sees storms") | the check model has a precipitation no-go for this hour |
| Overdevelopment risk | CAPE ≥ 500 J/kg |
| High gusts possible | gust factor (each hour's gust minus that hour's 10 m wind, the larger of h and h+1) > 8 mph |
| Near max | launch wind within 2 mph of the site max |
| Direction OK but not ideal | inside the OK range, outside the ideal range |
| Direction not curated | the launch has no OK range |

With no gust forecast for hour h or h+1, the hour shows "gusts: n/a" and the other rules decide the call.

No-go hours score 0. Other hours start at 50, then:

| Factor | Points |
|---|---|
| Wind speed | up to +20 at the site's ideal speed or anywhere in its ideal range, falling linearly to 0 at min and max, as at flying sites |
| Wind from an ideal direction | +10 |
| Each warning | −5 |

The score is clamped to 0–100.

### Windows and confidence

A window is a run of consecutive daylight hours (from sunrise, or from the current hour today, until sunset) with no no-go or no-data hours. Its score is:

> mean hour score × run length weight × confidence weight

| Run length | Weight |
|---|---|
| 1 h | 0.6 |
| 2 h | 0.8 |
| 3 h or more | 1.0 |

The check model **agrees** with the primary model for an hour when the check model isn't no-go, the launch wind directions are within 30° at any speed (unless either wind is under 0.5 mph, shown as 0), and the speeds are within 5 mph.

| Confidence | When | Weight |
|---|---|---|
| High | the check model agrees on ≥ 75% of the hours it covers | 1.0 |
| Medium | ≥ 40% | 0.85 |
| Low | < 40% | 0.7 |
| Primary model only ("ECMWF only", "RRFS only" or "GFS only") | the check model covers less than half the window | 0.85 |

Each launch gets its best window, and a site takes its best launch. Ties go to the earlier window and to the launch listed first. A site with no flyable window shows its most common no-go reason.

### Condition labels

Flyable hours get one or more labels, shown as pills. They say what the hour offers. A label doesn't change the call, the score or the order.

- **Soar**: the ridge lift rule applies. The site is marked soarable, the launch wind is in an ideal direction and it is at least 8 mph (a site can override the 8). It needs the `soaring` note.
- **XC**: thermal index ≤ −3 °C, boundary layer ≥ 2000 m and wind aloft under 25 mph. This applies at any site, whether or not it is marked XC.
- **Sledder**: neither Soar nor XC applies.
- **Kite**: every good or flyable hour at a kiting site. It's the only label a kiting site gets.

An hour can have both Soar and XC. Sledder is only the fallback. It is not the sledder penalty above, which uses different thresholds.

A site's pills come from its best window: Soar and XC if any hour in the window has them, otherwise Sledder, and Kite at a kiting site. So a window with XC hours and Sledder hours shows only XC.

Cautions show on their own amber line, not as pills. Each kind of caution appears once, up to two are shown, and any others are counted as "+N more".

