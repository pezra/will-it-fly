import { HeldButton, useSecondTick } from "./HeldButton";
import { retryNotice, waitingStatus } from "./format";
import type { RecommendationsState } from "./useRecommendations";

/**
 * The loading message, or the load failure with a Retry button (held after a rate limit). While a
 * rate limit's retry is scheduled (`autoRetry`), a rate-limited failure is a countdown to the
 * retry instead, with no button. `rateLimitReason` is Open-Meteo's, for a message that has none.
 */
export function ForecastStatus({
  state,
  retry,
  retryAt,
  autoRetry,
  rateLimitReason,
}: {
  state: Exclude<RecommendationsState, { status: "loaded" }>;
  retry: () => void;
  retryAt: number | undefined;
  autoRetry: boolean;
  rateLimitReason: string | undefined;
}) {
  const notice =
    state.status === "failed"
      ? retryNotice({ refreshing: false, autoRetry, kind: state.kind, reason: rateLimitReason, message: state.message })
      : ({ form: "loading" } as const);
  useSecondTick(notice.form === "waiting");
  if (notice.form === "loading") {
    return <p class="status" role="status">Loading forecast…</p>;
  }
  if (notice.form === "waiting") {
    return <p class="status" role="status">{waitingStatus(retryAt, performance.now())}</p>;
  }
  return (
    <div class="error" role="alert">
      <p><strong>Couldn't load the forecast.</strong></p>
      <p>{notice.message}</p>
      <HeldButton label="Retry" retryAt={retryAt} onClick={retry} />
    </div>
  );
}
