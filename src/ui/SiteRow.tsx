import type { SiteRecommendation } from "../core/recommendation/types";
import type { ModelName } from "../core/scoring/hourEvaluator";
import type { TimeZone } from "../core/time";
import { ResultBadge } from "./CallBadge";
import { siteHref } from "./route";
import { windowText } from "./timeZone";
import { cautionLine, confidenceLabel, distance as formatDistance, driveLabel, listLaunchKindsLabel, reasonText } from "./format";
import type { UnitSystem } from "./unitSettings";

/**
 * `day` is the route's day (undefined for the default) and `model` its model, so the detail link
 * keeps both. Distances and reasons are in `units`.
 */
export function SiteRow({
  rec,
  day,
  model,
  deviceZone,
  units,
}: {
  rec: SiteRecommendation;
  day: Temporal.PlainDate | undefined;
  model: ModelName;
  deviceZone: TimeZone;
  units: UnitSystem;
}) {
  const { site, best } = rec;
  const miLabel = formatDistance(rec.distanceM, units);
  const distance =
    rec.driveTime === undefined
      ? miLabel
      : miLabel === undefined
        ? driveLabel(rec.driveTime)
        : `${driveLabel(rec.driveTime)} · ${miLabel}`;
  const kinds = listLaunchKindsLabel(site);
  const status = site.status;
  const note =
    status.state === "closed"
      ? status.reason
      : best === undefined
        ? rec.mainReason && reasonText(rec.mainReason, units)
        : undefined;
  const cautions = cautionLine(best?.window.cautions ?? [], units);
  const highGusts = best?.window.warnings.some((r) => r.kind === "highGusts") ?? false;

  return (
    <li>
      <a class="row" href={siteHref(site.id, model, day)}>
        <div class="row-top">
          <span class="row-name">{site.name}</span>
          <ResultBadge call={rec.call} conditions={best?.window.conditions} />
        </div>
        <div class="row-meta">
          {site.rating !== undefined && <span>{site.rating}</span>}
          {kinds !== undefined && <span>{kinds}</span>}
          {distance !== undefined && <span>{distance}</span>}
          {best !== undefined && (
            <>
              <strong class="window">{windowText(best.window, deviceZone)}</strong>
              <span>{confidenceLabel(best.window.confidence, best.model)}</span>
              {site.launches.length > 1 && <span>{best.launch.name}</span>}
            </>
          )}
        </div>
        {note !== undefined && <div class="row-note">{note}</div>}
        {cautions !== undefined && <div class="row-note row-caution">{cautions}</div>}
        {highGusts && <div class="row-note row-warning">⚠ high gusts possible</div>}
      </a>
    </li>
  );
}
