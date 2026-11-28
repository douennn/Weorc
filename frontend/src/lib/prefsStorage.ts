// Guarded localStorage access — browsers always have it; test environments
// and private-mode failures degrade to session-only state. One home so the
// try/catch semantics cannot drift between pref surfaces. Callers guard
// their own parse/quota paths around this.
export function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}
