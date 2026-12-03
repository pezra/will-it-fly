import { Fragment } from "preact";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type { SiteSource } from "../core/sites/site";
import { wantedSiteIds } from "../core/travel/inRange";
import type { ModelName } from "../core/scoring/hourEvaluator";
import type { DebugParams } from "./debugParams";
import { footerSources, siteIdsOnScreen } from "./format";
import { loadDefaultModel, switchModel } from "./modelSettings";
import { activeMode, resolveRoute } from "./route";
import type { CanonicalRoute } from "./route";
import { SiteDetail } from "./SiteDetail";
import { SiteList } from "./SiteList";
import { lookupFor } from "./siteLookup";
import type { LookupState, SiteLookup } from "./siteLookup";
import { appSources, appTileCatalog } from "./siteCatalog";
import { localStorageStore } from "./storage";
import { useRecommendations } from "./useRecommendations";
import { useTravel, useTravelView } from "./useTravel";
import { UNIT_SYSTEMS, isUnitSystem, loadUnits, saveUnits } from "./unitSettings";
import type { UnitSystem } from "./unitSettings";
import { trackEvent, useUsage } from "./usage";

/**
 * The route for the current hash. A hash that isn't canonical (no model, say) is rewritten in
 * place, with no new history entry, to the one with the saved default model. The default is read
 * on every call, so it is never stale.
 */
function currentRoute(): CanonicalRoute {
  const { route, rewrite } = resolveRoute(window.location.hash, loadDefaultModel(localStorageStore()));
  if (rewrite !== undefined) window.history.replaceState(null, "", rewrite);
  return route;
}

/** "A, B and C", each linked to its source. */
function SourceLinks({ sources }: { sources: SiteSource[] }) {
  return (
    <>
      {sources.map((s, i) => (
        <Fragment key={s.id}>
          {i === 0 ? "" : i === sources.length - 1 ? " and " : ", "}
          <a href={s.url}>{s.name}</a>
        </Fragment>
      ))}
    </>
  );
}

const UNIT_LABEL: Readonly<Record<UnitSystem, string>> = { imperial: "mph, feet", metric: "km/h, meters" };

/**
 * The units the page shows and a setter that saves them. Until the units control is used they
 * follow the device's language and region, or the debug `lang`.
 */
function useUnitSetting(debug: DebugParams): [UnitSystem, (units: UnitSystem) => void] {
  const [units, setUnits] = useState(() => loadUnits(localStorageStore(), debug.lang ?? navigator.language));
  const choose = (next: UnitSystem): void => {
    saveUnits(localStorageStore(), next);
    setUnits(next);
  };
  return [units, choose];
}

/** The units control, a select in the footer. */
function UnitsSelect({ units, setUnits }: { units: UnitSystem; setUnits: (units: UnitSystem) => void }) {
  return (
    <label class="units">
      Units{" "}
      <select
        value={units}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (isUnitSystem(value)) {
            trackEvent(`units/${value}`);
            setUnits(value);
          }
        }}
      >
        {UNIT_SYSTEMS.map((u) => (
          <option key={u} value={u}>{UNIT_LABEL[u]}</option>
        ))}
      </select>
    </label>
  );
}

/** The current route, canonical from the first render on. */
function useHashRoute(): CanonicalRoute {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    // `replaceState` fires no `hashchange`, so a rewrite here doesn't come back around.
    const onChange = (): void => {
      setRoute(currentRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

/**
 * The lookup of the site page `routeId` (undefined on a list, which has none), and a retry that
 * looks it up again. Each answer is kept with its id and attempt, so it never shows for another
 * page (`lookupFor`), and the kept answer is cleared whenever a lookup starts or the page leaves a
 * site, so coming back to a page whose lookup failed shows loading, not the old failure.
 */
function useSiteLookup(routeId: string | undefined): { lookup: SiteLookup | undefined; retry: () => void } {
  const [state, setState] = useState<LookupState | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setState(undefined);
    if (routeId === undefined) return;
    // An answer that lands after the page moved on is dropped, so it can't come back later.
    let current = true;
    // Never rejects.
    void appTileCatalog()
      .site(routeId)
      .then((result) => {
        if (current) setState({ id: routeId, attempt, result });
      });
    return () => {
      current = false;
    };
  }, [routeId, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { lookup: routeId === undefined ? undefined : lookupFor(state, routeId, attempt), retry };
}

export function App({ debug }: { debug: DebugParams }) {
  const route = useHashRoute();
  const { model } = route;
  const [units, setUnits] = useUnitSetting(debug);
  useUsage(route);
  const { lookup, retry: retryLookup } = useSiteLookup(route.page === "site" ? route.id : undefined);
  const found = lookup?.status === "found";
  // A list's own mode, else the site's kind on its page (Fly until the site is found).
  const mode = activeMode(route, lookup);
  // Location, nearby sites, prefilter and drive times first; weather only for the sites they leave
  // (or the site page's own site, once it is found). A site page loads nothing nearby until its
  // site is found, so a kiting park's page never loads the Fly radius's sites.
  const travel = useTravel(debug, mode, route.page === "list" || found);
  const wanted = wantedSiteIds({
    page: route.page,
    routeSiteId: route.page === "site" && found ? route.id : undefined,
    stage: travel.stage,
    inRangeIds: travel.inRangeIds,
  });
  // The route's mode, not the site's kind on its page: see `useRecommendations`.
  const recs = useRecommendations(debug, route.day, model, route.page === "list" ? route.mode : undefined, wanted);
  const view = useTravelView(travel, recs);
  const credited = useMemo(
    () => footerSources(appSources, siteIdsOnScreen(lookup, view.shown)),
    [lookup, view.shown],
  );
  // Sets the hash, which pushes a history entry and fires `hashchange`, so Back undoes a switch.
  const setModel = (next: ModelName): void => {
    window.location.hash = switchModel(localStorageStore(), route, next);
  };

  return (
    <>
      <main>
        {route.page === "site" ? (
          <SiteDetail
            siteId={route.id}
            day={route.day}
            model={model}
            mode={mode}
            recs={view.recs}
            lookup={lookup ?? { status: "loading" }}
            retryLookup={retryLookup}
            units={units}
          />
        ) : (
          <SiteList travel={view} day={route.day} model={model} setModel={setModel} units={units} />
        )}
      </main>
      <footer>
        <UnitsSelect units={units} setUnits={setUnits} />
        Weather data by{" "}
        <a href="https://open-meteo.com/">Open-Meteo.com</a> (CC BY 4.0) ·{" "}
        {credited.length > 0 ? (
          <>
            Site info from <SourceLinks sources={credited} />, verify before flying
          </>
        ) : (
          "Verify site info before flying"
        )}{" "}
        · Routing by{" "}
        <a href="https://project-osrm.org/">OSRM</a> and place search by{" "}
        <a href="https://nominatim.org/">Nominatim</a>, ©{" "}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · Drive times send your start point, rounded to about 1 km,
        to OSRM · Usage is counted by{" "}
        <a href="https://www.goatcounter.com/">GoatCounter</a>, with no cookie.
      </footer>
    </>
  );
}
