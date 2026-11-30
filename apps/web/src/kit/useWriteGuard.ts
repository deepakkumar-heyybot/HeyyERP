import { useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import { useSession } from "../app/session";

/** A request can commit even if its response is lost. Keep this state across form unmounts. */
type WriteAttempt = "sending" | "verify";
const writeAttempts = new WeakMap<QueryClient, Map<string, WriteAttempt>>();
const writeAttemptListeners = new Set<() => void>();

function subscribeToWriteAttempt(change: () => void) {
  writeAttemptListeners.add(change);
  return () => { writeAttemptListeners.delete(change); };
}

export function useWriteGuard(target: string) {
  const client = useQueryClient();
  const { me } = useSession();
  const key = JSON.stringify([me.user_id, target]);
  const read = () => writeAttempts.get(client)?.get(key);
  const attempt = useSyncExternalStore(subscribeToWriteAttempt, read);
  const update = (next?: WriteAttempt) => {
    const attempts = writeAttempts.get(client) ?? new Map<string, WriteAttempt>();
    if (next) attempts.set(key, next);
    else attempts.delete(key);
    writeAttempts.set(client, attempts);
    for (const change of writeAttemptListeners) change();
  };
  return {
    attempt,
    acknowledge: () => update(),
    save: async <T,>(request: () => Promise<T>): Promise<T> => {
      if (read()) throw new Error("Check the previous request before sending another.");
      update("sending");
      try {
        const result = await request();
        update();
        return result;
      } catch (error) {
        const uncertain = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
        update(uncertain ? "verify" : undefined);
        throw error;
      }
    },
  };
}
