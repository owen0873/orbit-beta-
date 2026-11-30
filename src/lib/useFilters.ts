import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { defaultInterval, isDay, resolveRange, type Preset, PRESETS } from "./dates";

export type Compare = "previous_period" | "previous_year" | "none";
export interface Filters {
  range: Preset;
  from: string;
  to: string;
  compare: Compare;
  currency: string | undefined;
  source: string | undefined;
  product: string | undefined;
}

const COMPARES: Compare[] = ["previous_period", "previous_year", "none"];

/** Filters live in the URL so a view can be bookmarked or shared. */
export function useFilters() {
  const [sp, setSp] = useSearchParams();
  const rangeParam = sp.get("range") as Preset | null;
  const range: Preset = rangeParam && (rangeParam === "custom" || PRESETS.some((p) => p.id === rangeParam)) ? rangeParam : "30d";

  const filters: Filters = useMemo(() => {
    let from: string, to: string;
    if (range === "custom" && isDay(sp.get("from")) && isDay(sp.get("to")) && sp.get("from")! <= sp.get("to")!) {
      from = sp.get("from")!; to = sp.get("to")!;
    } else {
      ({ from, to } = resolveRange(range === "custom" ? "30d" : range));
    }
    const c = sp.get("compare") as Compare | null;
    return {
      range, from, to,
      compare: c && COMPARES.includes(c) ? c : "previous_period",
      currency: sp.get("currency")?.toLowerCase() || undefined,
      source: sp.get("source") || undefined,
      product: sp.get("product") || undefined,
    };
  }, [sp, range]);

  const set = useCallback((patch: Partial<Record<keyof Filters, string | undefined>>) => {
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) (v == null || v === "" ? next.delete(k) : next.set(k, v));
      if (patch.range && patch.range !== "custom") { next.delete("from"); next.delete("to"); }
      return next;
    }, { replace: true });
  }, [setSp]);

  const interval = useMemo(() => defaultInterval(filters.from, filters.to), [filters.from, filters.to]);
  return { filters, set, interval };
}
