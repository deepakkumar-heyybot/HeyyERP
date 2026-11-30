import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * List filters and paging kept in the address bar, so a filtered list survives refresh,
 * back/forward and can be shared as a link. Changing any filter returns to the first page.
 */
export function useListParams<F extends Record<string, string>>(defaults: F, pageSize = 50) {
  const [params, setParams] = useSearchParams();

  const filters = useMemo(() => {
    const out = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof F)[]) {
      const v = params.get(key as string);
      if (v !== null) out[key] = v as F[keyof F];
    }
    return out;
  }, [params, defaults]);

  const offset = parseOffset(params.get("offset"));

  const setFilter = useCallback((key: keyof F, value: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value === "" || value === defaults[key]) next.delete(key as string);
      else next.set(key as string, value);
      next.delete("offset");
      return next;
    }, { replace: true });
  }, [setParams, defaults]);

  const setOffset = useCallback((value: number) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value > 0) next.set("offset", String(value)); else next.delete("offset");
      return next;
    });
  }, [setParams]);

  const clearFilters = useCallback(() => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const key of Object.keys(defaults)) next.delete(key);
      next.delete("offset");
      return next;
    }, { replace: true });
  }, [setParams, defaults]);

  /** Filters with empty values removed, ready to pass as API query parameters. */
  const query = useMemo(() => {
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(filters)) if (v !== "") q[k] = v;
    return q;
  }, [filters]);

  return { filters, setFilter, clearFilters, offset, setOffset, limit: pageSize, query };
}

/** Largest offset accepted from an address bar; anything odd falls back to the first page (FE-P1-033). */
export const MAX_OFFSET = 1_000_000;
export function parseOffset(raw: string | null): number {
  if (!raw || !/^\d{1,7}$/.test(raw)) return 0;
  const n = Number(raw);
  return n <= MAX_OFFSET ? n : 0;
}
