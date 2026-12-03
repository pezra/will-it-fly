# Agents

Read `CONTRIBUTING.md` for the layout, how the app loads and scores, and the site data format. Read `decisions.md` before changing anything architectural.

## Before calling a change done

Use Node 24 (`nvm use`). All of these must pass:

```sh
npm test
TZ=UTC npm test
TZ=Asia/Kolkata npm test
npm run check
```

## Rules

- `src/core` has no DOM or browser globals and imports nothing from `preact` or `src/ui`. It reaches the outside world only through the `Transport`, `KeyValueStore`, `now` and device time zone it's given.
- Times are Temporal values: a time tied to a site is a `Temporal.ZonedDateTime` in the site's zone, and any other time a `Temporal.Instant`. Numbers appear only at I/O edges (Open-Meteo's unix times, stored `fetchedAt` and `usedAt`, `?now=`), converted there, and as `hourKey` map keys. Dates are `Temporal.PlainDate`, parsed from text with `parseDate` and written out with `toString()` at the edges (the route, cache keys, `weatherLoadKey`, usage markers), whose text never changes. Compare times and dates with `.equals`, `compare` or `sameDay`, never `===`, `<` or arithmetic, and never make one a `Map` or `Set` key, a preact `key` or a hook dependency (depend on a date's `toString()`). Nothing uses `Date`.
- In tests, `toEqual` and `toMatchObject` compare Temporal values with `equals`, through the equality tester in `test/support/temporal.ts`. Snapshots don't use it, so a snapshot holds plain data, with times as epoch milliseconds.
- A change to `SCORING_DEFAULTS` or to a scoring rule updates the "How sites are scored" section of `README.md` in the same commit.
- Tests read fixtures with Vite's `?raw` import, not `node:fs`. Open-Meteo fixtures are re-recorded with the commands in `CONTRIBUTING.md`, never edited by hand.
- `README.md` describes the app as it is now: usage, and how it decides which sites are flyable. No history or plans, except safety caveats.
- Training hills go in the region files under `sites/` with `"trainingHill": true` (the app hides them), tow launches with `"kind": "tow"`, and parks for ground handling as sites whose launch is `"kind": "kite"`. Adding sites follows the `add-sites` skill, `.agents/skills/add-sites/SKILL.md`.
- A decision that would be costly to reverse gets an entry in `decisions.md`, as described in `CONTRIBUTING.md`.
