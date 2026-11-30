/**
 * Short-lived screen state that must never outlive the signed-in person (FE-P0-002).
 *
 * Previews (an issue's lot plan, a reconciliation) are kept in component state or in the
 * React Query cache, both of which are cleared on sign-out, on a 401 and on sign-in. Older
 * builds kept them in sessionStorage under fixed keys; those keys are removed here so data left
 * by a previous person in the same tab cannot be shown to the next one.
 */
const LEGACY_KEYS = ["gstr2b", "issue-plan"];
const PREFIX = "heyyerp.preview.";

type Clearer = () => void;
const clearers = new Set<Clearer>();

/** Register in-memory state to drop on every auth change. Returns an unregister function. */
export function onAuthChange(clear: Clearer): () => void {
  clearers.add(clear);
  return () => clearers.delete(clear);
}

export function clearTransientState(): void {
  try {
    for (const k of LEGACY_KEYS) window.sessionStorage.removeItem(k);
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k?.startsWith(PREFIX)) window.sessionStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable (private mode): nothing stored either */
  }
  clearers.forEach((c) => c());
}
