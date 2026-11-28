// The chrome layout's loader: its ONE
// job is awaiting the store's idempotent task-state bootstrap, then letting
// children render. Task-state custody lives in the store (lib/store.ts) —
// react-router has no documented way to imperatively replace loader data,
// so instant undo requires store ownership. Routing, the root error
// boundary, and HydrateFallback stay with the router.
//
// Failure is not state: a refused bootstrap throws out of this loader into
// the root error boundary (no loadError slice). Re-runs
// no-op once bootstrapped — a write applies its MutationResponse to the
// store directly, so nothing here refetches after it.
import { useAppStore } from "@/lib/store";

export async function bootstrapLoader(): Promise<void> {
  await useAppStore.getState().ensureBootstrapped();
}
