import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconCheck } from "@tabler/icons-react";
import { showErrorToast } from "@/lib/notify";

// How long the check holds before the button returns to its label.
const TICK_MS = 2000;

// The success affordance for a button that stays on screen after its write
// lands: the action reports its own outcome (it owns its failure toasts),
// and a landed one swaps the button to a green check for a beat — the
// difference between "landed" and "nothing happened yet". A throw the
// action didn't catch surfaces as its toast and reads as failure.
// Surfaces that close on success (modals, the status row) don't tick —
// closing is their feedback.
export function useSuccessTick() {
  const [ticking, setTicking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // An unmounted button must not tick into a gone tree.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const run = useCallback(async (action: () => Promise<boolean>): Promise<void> => {
    let ok = false;
    try {
      ok = await action();
    } catch (err) {
      showErrorToast(err);
    }
    if (!ok) return;
    if (timer.current) clearTimeout(timer.current);
    setTicking(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setTicking(false);
    }, TICK_MS);
  }, []);

  // The check itself: the button renders it in place of its label while
  // ticking (the green rides the button's own color).
  const check: ReactNode = ticking ? <IconCheck size={14} data-testid="success-tick" /> : null;

  return { ticking, check, run };
}
