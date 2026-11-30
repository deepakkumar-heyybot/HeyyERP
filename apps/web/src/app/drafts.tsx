import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useBlocker } from "react-router-dom";

type Draft = { element: HTMLElement; markClean: () => void };
const DraftContext = createContext<Map<HTMLElement, Draft> | null>(null);
const warning = "Discard your unsaved changes?";

export function DraftProvider({ children }: { children: ReactNode }) {
  const drafts = useRef(new Map<HTMLElement, Draft>()).current;
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    drafts.size > 0 && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  const prompted = useRef<() => void>(null);

  useEffect(() => {
    if (blocker.state !== "blocked") {
      prompted.current = null;
      return;
    }
    if (prompted.current === blocker.proceed) return;
    prompted.current = blocker.proceed;
    if (window.confirm(warning)) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  return <DraftContext.Provider value={drafts}>{children}</DraftContext.Provider>;
}

export function useDraft(ref: RefObject<HTMLElement | null>, dirty: boolean) {
  const drafts = useContext(DraftContext);
  const isDirty = useRef(dirty);
  const markClean = useCallback(() => {
    isDirty.current = false;
    if (ref.current) drafts?.delete(ref.current);
  }, [drafts, ref]);

  useLayoutEffect(() => {
    const element = ref.current;
    isDirty.current = dirty;
    if (!dirty || !element || !drafts) return;
    drafts.set(element, { element, markClean });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirty.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      drafts.delete(element);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [dirty, drafts, markClean, ref]);

  return {
    markClean,
    confirmDiscard: () => !drafts || !isDirty.current || window.confirm(warning),
  };
}

export function useDraftConfirmation() {
  const drafts = useContext(DraftContext);
  return (within?: HTMLElement | null) => {
    const dirty = drafts && [...drafts.values()].some((draft) => within ? within.contains(draft.element) : true);
    return !dirty || window.confirm(warning);
  };
}

/** Session expiry has already revoked access, so a draft cannot hold the old session open. */
export function useDiscardAllDrafts() {
  const drafts = useContext(DraftContext);
  return useCallback(() => {
    if (drafts) for (const draft of drafts.values()) draft.markClean();
  }, [drafts]);
}
