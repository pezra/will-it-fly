import type { LaunchEvaluation } from "../core/recommendation/types";
import { FORECAST_MODELS } from "../core/forecast/forecastModels";
import type { ModelName } from "../core/forecast/forecastModels";
import type { Site, SiteKind } from "../core/sites/site";
import { BriefingSection } from "./BriefingSection";
import { showsBriefing } from "./briefing";
import { ResultBadge } from "./CallBadge";
import { ForecastStatus } from "./ForecastStatus";
import { HeldButton } from "./HeldButton";
import { arcsLabel, cautionLine, confidenceLabel, dayLabel, driveLabel, feet, idealLabel, launchFallbackNote, launchKindLabel, launchKindsLabel, limitsLine, miles, retryNotice, siteModel, sourceLabel } from "./format";
import { HourlyTable } from "./HourlyTable";
import { listHref } from "./route";
import { siteLookupNote } from "./siteLookup";
import type { SiteLookup } from "./siteLookup";
import type { TimeZone } from "../core/time";
import { windowText } from "./timeZone";
import type { Recommendations, RecommendationsState } from "./useRecommendations";

function LaunchSection({
  site,
  evaluation,
  chosen,
  deviceZone,
}: {
  site: Site;
  evaluation: LaunchEvaluation;
  /** The model the result was asked for. */
  chosen: ModelName;
  deviceZone: TimeZone;
}) {
  const { launch, window } = evaluation;
  const kind = launchKindLabel(site, launch);
  return (
    <section class="launch">
      <h3>{launch.name}</h3>
      <dl class="facts">
        {kind !== undefined && (
          <>
            <dt>Launch</dt>
            <dd>{kind}</dd>
          </>
        )}
        <dt>Elevation</dt>
        <dd>{feet(launch.elevationFt)}</dd>
        <dt>Works best</dt>
        <dd>{idealLabel(launch)}</dd>
        <dt>OK</dt>
        <dd>{arcsLabel(launch.directions.ok)}</dd>
        <dt>Wind limits</dt>
        <dd>{limitsLine(site, launch)}</dd>
        <dt>Best window</dt>
        <dd>
          {window === undefined
            ? "none"
            : `${windowText(window, deviceZone)}, ${confidenceLabel(window.confidence, evaluation.model)}`}
        </dd>
      </dl>
      {evaluation.fellBack !== undefined && <p class="note">{launchFallbackNote(evaluation.fellBack, chosen, evaluation.model)}</p>}
      <HourlyTable evaluation={evaluation} kind={site.kind} deviceZone={deviceZone} />
    </section>
  );
}

/**
 * The status of a site page whose site isn't in the shown result. That result can be the list's
 * while this site's own load starts or is in flight, so only a failed load with none running shows
 * the failure. A site the load couldn't fetch shows as loading only while a retry of it runs;
 * otherwise it waits for a scheduled retry or has failed (`retryNotice`).
 */
function pageStatus(
  state: RecommendationsState,
  siteId: string,
  recs: Recommendations,
): Exclude<RecommendationsState, { status: "loaded" }> {
  if (state.status !== "loaded") return state;
  const { result } = state;
  const unloaded = result.unloaded?.siteIds.includes(siteId) === true ? result.unloaded : undefined;
  if (unloaded !== undefined) {
    const notice = retryNotice({
      refreshing: state.refreshing,
      autoRetry: recs.autoRetry,
      kind: unloaded.kind,
      reason: result.rateLimitReason ?? recs.rateLimitReason,
    });
    if (notice.form === "loading") return { status: "loading" };
    // ForecastStatus decides the same way again, so a waiting notice stays waiting there.
    const message = notice.form === "failed" ? notice.message : "";
    return { status: "failed", kind: unloaded.kind, message };
  }
  if (state.refreshing || state.refreshError === undefined) return { status: "loading" };
  return { status: "failed", ...state.refreshError };
}

/**
 * `day` is the route's day, undefined for the default day, and `model` its model; the back link
 * keeps both. `mode` is the site's kind (Fly until it is found), and the back link goes to that
 * mode's list. `lookup` is the site's: while it loads the page shows the forecast's loading status
 * (its forecast isn't asked for until the site is found), and when it fails or the id is unknown,
 * why, with `retryLookup` when looking again could help.
 */
export function SiteDetail({
  siteId,
  day,
  model,
  mode,
  recs,
  lookup,
  retryLookup,
}: {
  siteId: string;
  day: Temporal.PlainDate | undefined;
  model: ModelName;
  mode: SiteKind;
  recs: Recommendations;
  lookup: SiteLookup;
  retryLookup: () => void;
}) {
  const { state } = recs;
  const back = <a class="back" href={listHref(model, mode, day)}>← All sites</a>;

  const lookupNote = siteLookupNote(lookup);
  if (lookupNote !== undefined) {
    return (
      <>
        {back}
        {lookup.status === "failed" ? (
          <div class="error" role="alert">
            <p><strong>{lookupNote.message}</strong></p>
            {lookupNote.retry && <HeldButton label="Retry" retryAt={undefined} onClick={retryLookup} />}
          </div>
        ) : (
          <p class="status">{lookupNote.message}</p>
        )}
      </>
    );
  }

  const rec = state.status === "loaded" ? state.result.sites.find((r) => r.site.id === siteId) : undefined;
  if (state.status !== "loaded" || rec === undefined) {
    return (
      <>
        {back}
        <ForecastStatus
          state={pageStatus(state, siteId, recs)}
          retry={recs.retry}
          retryAt={recs.retryAt}
          autoRetry={recs.autoRetry}
          rateLimitReason={recs.rateLimitReason}
        />
      </>
    );
  }

  const { site, best } = rec;
  const distance = miles(rec.distanceM);
  const cautions = cautionLine(best?.window.cautions ?? []);
  const closedReason = site.status.state === "closed" ? site.status.reason : undefined;
  const launchKinds = launchKindsLabel(site);
  return (
    <>
      {back}
      <h1>{site.name}</h1>
      <p class="detail-head">
        <ResultBadge call={rec.call} conditions={best?.window.conditions} /> <span>{dayLabel(state.result.day, state.result.today)}</span>
      </p>
      {cautions !== undefined && <p class="row-caution">{cautions}</p>}
      <dl class="facts">
        {site.rating !== undefined && (
          <>
            <dt>Rating</dt>
            <dd>{site.rating}</dd>
          </>
        )}
        {launchKinds !== undefined && (
          <>
            <dt>Launch</dt>
            <dd>{launchKinds}</dd>
          </>
        )}
        <dt>Forecast model</dt>
        <dd>{FORECAST_MODELS[siteModel(rec, state.result.model)].label}</dd>
        {rec.driveTime !== undefined && (
          <>
            <dt>Drive time</dt>
            <dd>{driveLabel(rec.driveTime)}</dd>
          </>
        )}
        {distance !== undefined && (
          <>
            <dt>Distance (straight-line)</dt>
            <dd>{distance}</dd>
          </>
        )}
        {best !== undefined && (
          <>
            <dt>Best window</dt>
            <dd>
              <strong>{windowText(best.window, recs.timeZone)}</strong> at {best.launch.name},{" "}
              {confidenceLabel(best.window.confidence, best.model)}
            </dd>
          </>
        )}
        <dt>Source</dt>
        <dd>
          <a href={site.sourceURL} rel="noopener noreferrer">{sourceLabel(site.sourceURL)}</a>
        </dd>
      </dl>
      {closedReason !== undefined && <p class="banner">Closed: {closedReason}</p>}
      {closedReason === undefined && state.result.dayOver && (
        <p class="banner">Today's sunset has passed.</p>
      )}
      {closedReason === undefined &&
        !state.result.dayOver &&
        best === undefined &&
        rec.mainReason !== undefined && (
        <p class="banner">No flyable window: {rec.mainReason.text}</p>
      )}
      {showsBriefing(site, state.result.dayOver) && (
        <BriefingSection key={`${site.id} ${state.result.day.toString()}`} site={site} day={state.result.day} />
      )}
      {site.notes !== undefined && (
        <details class="notes">
          <summary>Site notes</summary>
          <p>{site.notes}</p>
        </details>
      )}
      {site.curationNotes !== undefined && (
        <details class="notes">
          <summary>Curation notes</summary>
          <p>{site.curationNotes}</p>
        </details>
      )}
      {site.soaring !== undefined && (
        <p class="notes">
          <strong>Soaring.</strong> {site.soaring.notes}
        </p>
      )}
      {site.xc !== undefined && (
        <p class="notes">
          <strong>XC.</strong> {site.xc.notes}
        </p>
      )}
      {rec.launches.map((evaluation) => (
        <LaunchSection
          key={evaluation.launch.id}
          site={site}
          evaluation={evaluation}
          chosen={state.result.model}
          deviceZone={recs.timeZone}
        />
      ))}
      {closedReason !== undefined && site.launches.length > 0 && (
        <section class="launch">
          <h3>Launches</h3>
          <ul>
            {site.launches.map((l) => (
              <li key={l.id}>
                {l.name}, {feet(l.elevationFt)}, ideal {idealLabel(l)}
              </li>
            ))}
          </ul>
          <p class="note">No forecast is fetched for closed sites.</p>
        </section>
      )}
    </>
  );
}
