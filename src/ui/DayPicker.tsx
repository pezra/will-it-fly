import { MAX_DAYS_AHEAD } from "../core/recommendation/recommendationService";
import type { ModelName } from "../core/forecast/forecastModels";
import type { SiteKind } from "../core/sites/site";
import { parseDate, sameDay } from "../core/time";
import { listHref } from "./route";

/**
 * Today and Tomorrow links, plus a date input for any day up to `MAX_DAYS_AHEAD` days out. `shown`
 * is the day on screen. The links keep `model` and `mode`.
 */
export function DayPicker({
  today,
  shown,
  model,
  mode,
}: {
  today: Temporal.PlainDate;
  shown: Temporal.PlainDate;
  model: ModelName;
  mode: SiteKind;
}) {
  const tomorrow = today.add({ days: 1 });
  const link = (day: Temporal.PlainDate, label: string) => (
    <a class="day-link" href={listHref(model, mode, day)} aria-current={sameDay(shown, day) ? "page" : undefined}>
      {label}
    </a>
  );
  return (
    <nav class="day-picker" aria-label="Day">
      {link(today, "Today")}
      {link(tomorrow, "Tomorrow")}
      <input
        type="date"
        aria-label="Pick a day"
        min={today.toString()}
        max={today.add({ days: MAX_DAYS_AHEAD }).toString()}
        value={shown.toString()}
        onChange={(event) => {
          const value = parseDate(event.currentTarget.value);
          if (value !== undefined) window.location.hash = listHref(model, mode, value);
        }}
      />
    </nav>
  );
}
