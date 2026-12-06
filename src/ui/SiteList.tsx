import { useMemo } from "preact/hooks";
import type { FetchFailureKind } from "../core/forecast/fetchFailure";
import type { Recommendations } from "./useRecommendations";
import { EXAMPLE_PLACE, offersExample } from "./useTravel";
import type { Travel } from "./useTravel";
import type { ModelName } from "../core/forecast/forecastModels";
import { missingSiteIds } from "../core/travel/inRange";
import { DayTitle } from "./DayTitle";
import { ForecastStatus } from "./ForecastStatus";
import { HeldButton, useSecondTick } from "./HeldButton";
import { fallbackBanner, fallbackLine, forecastAge, loadingMoreLine, partialAreaNote, retryNotice, stageMessage, unloadedLine, waitingLine } from "./format";
import { listHref } from "./route";
import { SiteRow } from "./SiteRow";
import { TravelBar } from "./TravelBar";
import { trackEvent } from "./usage";
import { todayIn } from "../core/time";

function LocationNote({ location }: { location: Recommendations["location"] }) {
  if (location === "denied") {
    return (
      <p class="note">
        Location is off, so distances are hidden. To turn it on: Settings → Safari → Location.
      </p>
    );
  }
  if (location === "unavailable") {
    return <p class="note">Couldn't get your location, so distances are hidden.</p>;
  }
  return null;
}

/**
 * The open sites that got no forecast, by `retryNotice`: nothing while a retry of them runs (the
 * "Loading N more" line covers them), a countdown while a rate limit's retry is scheduled, else
 * why they didn't load, with a Retry. `names` are the sites', nearest first, and `reason` is
 * Open-Meteo's for a rate limit.
 */
function UnloadedNote({ names, kind, reason, refreshing, autoRetry, retry, retryAt }: {
  names: readonly string[];
  kind: FetchFailureKind;
  reason: string | undefined;
  refreshing: boolean;
  autoRetry: boolean;
  retry: () => void;
  retryAt: number | undefined;
}) {
  const notice = retryNotice({ refreshing, autoRetry, kind, reason });
  useSecondTick(notice.form === "waiting");
  if (notice.form === "loading") return null;
  if (notice.form === "waiting") {
    return <p class="note" role="status">{waitingLine(names, retryAt, performance.now())}</p>;
  }
  return (
    <div class="banner" role="alert">
      <p>{unloadedLine(names.length, notice.message)}</p>
      <HeldButton label="Retry" retryAt={retryAt} onClick={retry} />
    </div>
  );
}

/** Says that some cells around the start couldn't load, with a Retry when that could help. */
function PartialAreaNote({ travel }: { travel: Travel }) {
  const note = partialAreaNote(travel.failedCells.length, travel.notFound);
  if (note === undefined) return null;
  return (
    <p class="note" role="alert">
      {note.message}
      {note.retry && (
        <>
          {" "}
          <button type="button" onClick={travel.retrySites}>Retry</button>
        </>
      )}
    </p>
  );
}

/** A one-tap start from `EXAMPLE_PLACE`, for an empty list. */
function ExampleButton({ travel }: { travel: Travel }) {
  return (
    <p class="note">
      <button
        type="button"
        onClick={() => {
          trackEvent("example/boulder");
          travel.setPlace(EXAMPLE_PLACE);
        }}
      >
        Check out how this looks for a location with sites
      </button>
    </p>
  );
}

/**
 * `day` is the route's day, undefined for the default day; `model` is the route's model, kept by
 * every link, and `setModel` switches it. `effectiveModel` is the one the forecast loaded with. Lists `travel.shown`, the sites of `travel.mode`.
 */
export function SiteList({
  travel,
  day,
  model,
  effectiveModel,
  modelMenu,
  setModel,
}: {
  travel: Travel;
  day: Temporal.PlainDate | undefined;
  model: ModelName;
  /** The model the forecast loads with, and the models whose menu entries are offered. */
  effectiveModel: ModelName;
  modelMenu: readonly ModelName[];
  setModel: (model: ModelName) => void;
}) {
  const { state, location, now, timeZone, refresh, retry, retryAt, autoRetry, rateLimitReason } = travel.recs;
  const loaded = state.status === "loaded";
  const unloadedIds = state.status === "loaded" ? state.result.unloaded?.siteIds : undefined;
  // Memoized per result and loaded sites, so other re-renders (the age's tick, travel updates) don't rescan them.
  const unloadedNames = useMemo(
    () => unloadedIds?.map((id) => travel.sites.find((s) => s.id === id)?.name ?? id),
    [travel.sites, unloadedIds],
  );
  const missing = loaded ? missingSiteIds(state.result, travel.inRangeIds).length : 0;
  const example =
    offersExample({ stage: travel.stage, loaded, missing, shownCount: travel.shown.length, failedCells: travel.failedCells.length }) && (
      <ExampleButton travel={travel} />
    );

  // With no start, a loaded result can only be a site page's own site, so it is not the list.
  const noStart = travel.stage === "needsStart" || travel.stage === "locating";
  if (state.status !== "loaded" || noStart) {
    const today = todayIn(now(), timeZone);
    const message = stageMessage(travel.stage);
    return (
      <>
        <DayTitle key="title" shownDay={day ?? today} today={today} model={model} mode={travel.mode} />
        {/* The travel bar is the only way to set a start when there is none. The same `key` as the
            loaded view's, so a switch that passes through loading keeps the search box's text. */}
        <TravelBar
          key="travel"
          travel={travel}
          model={model}
          effectiveModel={effectiveModel}
          modelMenu={modelMenu}
          setModel={setModel}
          routeDay={day}
        />
        {state.status === "failed" || (state.status === "loading" && message === undefined) ? (
          <ForecastStatus
            state={state}
            retry={retry}
            retryAt={retryAt}
            autoRetry={autoRetry}
            rateLimitReason={rateLimitReason}
          />
        ) : (
          <p class={noStart ? "status prompt" : "status"} role="status">{message}</p>
        )}
        <PartialAreaNote travel={travel} />
        {example}
        {travel.effectiveStart === undefined && <LocationNote location={location} />}
      </>
    );
  }

  const { result } = state;
  const fallback = fallbackLine(result.model, travel.shown);
  const loadingMore = state.loading?.length ?? missing;
  const { unloaded } = result;
  return (
    <>
      <DayTitle key="title" shownDay={result.day} today={result.today} model={model} mode={travel.mode}>
        <HeldButton
          label={state.refreshing ? "Refreshing…" : "Refresh"}
          // A load the app started itself can run during a hold; it shows as refreshing, not a countdown.
          retryAt={state.refreshing ? undefined : retryAt}
          onClick={() => {
            trackEvent("refresh");
            refresh();
          }}
          disabled={state.refreshing}
        />
      </DayTitle>
      <p class="age">{forecastAge(result.fetchedAt, now())}</p>
      <TravelBar
        key="travel"
        travel={travel}
        model={model}
        effectiveModel={effectiveModel}
        modelMenu={modelMenu}
        setModel={setModel}
        routeDay={day}
      />
      {fallback !== undefined && !result.dayOver && <p class="note">{fallback}</p>}
      <PartialAreaNote travel={travel} />
      {example}
      {result.fallback !== undefined && (
        <p class="banner" role="status">{fallbackBanner(result.fallback)}</p>
      )}
      {state.refreshError !== undefined && (
        <p class="banner" role="alert">Refresh failed: {state.refreshError.message}</p>
      )}
      {result.dayOver ? (
        <p class="banner">
          Today's sunset has passed. <a href={listHref(model, travel.mode, result.today.add({ days: 1 }))}>See tomorrow</a>
        </p>
      ) : (
        <ul class="rows">
          {travel.shown.map((rec) => (
            <SiteRow key={rec.site.id} rec={rec} day={day} model={model} deviceZone={timeZone} />
          ))}
        </ul>
      )}
      {state.refreshing && loadingMore > 0 && <p class="note">{loadingMoreLine(loadingMore)}</p>}
      {unloaded !== undefined && unloadedNames !== undefined && unloadedNames.length > 0 && (
        <UnloadedNote
          names={unloadedNames}
          kind={unloaded.kind}
          reason={result.rateLimitReason ?? rateLimitReason}
          refreshing={state.refreshing}
          autoRetry={autoRetry}
          retry={retry}
          retryAt={retryAt}
        />
      )}
    </>
  );
}
