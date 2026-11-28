import { create } from "zustand";
import { listSizes } from "@/lib/api";
import { useAppStore } from "@/lib/store";

// The backend connection watch. Reads are pull-once — the bootstrap runs
// one time and navigation never re-fetches (lib/dataset) — so a page whose
// backend dies keeps rendering its last loaded slices as if nothing were
// wrong; only the next failed write would reveal it, and only to whoever
// writes. A cheap catalog ping on an interval is the detector.
//
// A REJECTED fetch is the one signal only a lost connection produces: an
// answered response means the backend is alive (its status does not matter
// here), and a refusal rides inside the result rather than as a rejection
// (lib/api), so a refused read never masquerades as an outage.
//
// While lost the banner (AppShell) states the condition; on the first
// successful ping the store resyncs BEFORE the banner clears, so a visible
// "connected" always means the data on screen includes everything that
// moved during the outage.

const PING_INTERVAL_MS = 10_000;

interface ConnectionState {
  /** True while the backend cannot be reached — the banner renders from it. */
  lost: boolean;
  setLost: (lost: boolean) => void;
}

export const useConnection = create<ConnectionState>()((set) => ({
  lost: false,
  setLost: (lost) => set({ lost }),
}));

/** Starts the ping loop; AppShell owns it as an effect and stops it on unmount. */
export function startConnectionWatch(): () => void {
  let inFlight = false;
  const ping = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await listSizes();
      if (useConnection.getState().lost) {
        await useAppStore.getState().resync();
        useConnection.getState().setLost(false);
      }
    } catch (err) {
      // TypeError is what fetch itself rejects with when the request never
      // reached a server — the transport failed. Anything else was answered
      // by a live backend and belongs to the read's own failure policy.
      if (err instanceof TypeError) useConnection.getState().setLost(true);
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => void ping(), PING_INTERVAL_MS);
  return () => clearInterval(timer);
}
