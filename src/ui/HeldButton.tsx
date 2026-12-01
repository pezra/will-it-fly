import { useEffect, useState } from "preact/hooks";
import { heldLabel, isHeld } from "./format";

/**
 * Re-renders the component every second while `active`, for a countdown in seconds: the hook's
 * minute tick is too slow.
 */
export function useSecondTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
}

/** A button that is disabled, with a countdown in its label, until `retryAt` (`performance.now()`). */
export function HeldButton({ label, retryAt, onClick, disabled }: {
  label: string;
  retryAt: number | undefined;
  onClick: () => void;
  disabled?: boolean;
}) {
  // Read once, so the disabled state and the label agree at the end of the hold.
  const at = performance.now();
  const held = isHeld(retryAt, at);
  useSecondTick(held);
  return <button type="button" onClick={onClick} disabled={disabled || held}>{heldLabel(label, retryAt, at)}</button>;
}
