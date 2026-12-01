import { HeldButton, useSecondTick } from "./HeldButton";
import { waitingStatus } from "./format";
import type { RecommendationsState } from "./useRecommendations";

/**
 * The loading message, or the load failure with a Retry button (held after a rate limit). While
 * `autoRetry`, a failure is a countdown to the retry instead, with no button.
 */
export function ForecastStatus({
  state,
  retry,
  retryAt,
  autoRetry,
}: {
  state: Exclude<RecommendationsState, { status: "loaded" }>;
  retry: () => void;
  retryAt: number | undefined;
  autoRetry: boolean;
}) {
  const waiting = state.status === "failed" && autoRetry;
  useSecondTick(waiting);
  if (state.status === "loading") {
    return <p class="status" role="status">Loading forecast…</p>;
  }
  if (waiting) {
    return <p class="status" role="status">{waitingStatus(retryAt, performance.now())}</p>;
  }
  return (
    <div class="error" role="alert">
      <p><strong>Couldn't load the forecast.</strong></p>
      <p>{state.message}</p>
      <HeldButton label="Retry" retryAt={retryAt} onClick={retry} />
    </div>
  );
}
