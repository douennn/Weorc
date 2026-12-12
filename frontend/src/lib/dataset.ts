// The chrome layout's loader: its ONE job is awaiting the store's idempotent task-state
// bootstrap, then letting children render — task-state custody lives in the store (react-router has no documented way to imperatively replace loader data, so instant undo needs store ownership; routing/root boundary/HydrateFallback stay with the router); failure is not state (a refused bootstrap throws into the root error boundary — no loadError slice); re-runs no-op once bootstrapped.
import { useAppStore } from "@/lib/store";

export async function bootstrapLoader(): Promise<void> {
  await useAppStore.getState().ensureBootstrapped();
}
