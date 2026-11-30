import { useCallback, useEffect, useState } from "react";
import { PALETTES } from "../theme/palettes";

export type ChartType = "area" | "line" | "bar" | "stacked" | "donut" | "hbar";
export type Curve = "smooth" | "linear" | "step";
export type Size = "compact" | "regular" | "tall";
export interface ChartSettings { type: ChartType; curve: Curve; grid: boolean; legend: boolean; palette: string; hidden: string[]; size: Size }

export const BASE_SETTINGS: ChartSettings = { type: "area", curve: "smooth", grid: true, legend: true, palette: "orbit", hidden: [], size: "regular" };
export const SIZE_PX: Record<Size, number> = { compact: 200, regular: 280, tall: 380 };
export const TYPE_LABEL: Record<ChartType, string> = { area: "Area", line: "Line", bar: "Bars", stacked: "Stacked", donut: "Donut", hbar: "Ranked bars" };

const key = (ws: string, id: string) => `orbit:chart:${ws}:${id}`;

/** Accepts only known values, so stale or tampered localStorage can never break rendering. */
export function sanitize(raw: unknown, allowed: ChartType[], base: ChartSettings): ChartSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ChartSettings>;
  return {
    type: allowed.includes(r.type as ChartType) ? (r.type as ChartType) : base.type,
    curve: (["smooth", "linear", "step"] as const).includes(r.curve as Curve) ? (r.curve as Curve) : base.curve,
    grid: typeof r.grid === "boolean" ? r.grid : base.grid,
    legend: typeof r.legend === "boolean" ? r.legend : base.legend,
    palette: PALETTES.some((p) => p.id === r.palette) ? (r.palette as string) : base.palette,
    hidden: Array.isArray(r.hidden) ? r.hidden.filter((x): x is string => typeof x === "string").slice(0, 20) : base.hidden,
    size: (["compact", "regular", "tall"] as const).includes(r.size as Size) ? (r.size as Size) : base.size,
  };
}

/** Per-workspace, per-chart settings kept in the browser (a viewing preference, not business data). */
export function useChartSettings(ws: string, id: string, allowed: ChartType[], defaults: Partial<ChartSettings> = {}) {
  const base: ChartSettings = { ...BASE_SETTINGS, type: allowed[0], ...defaults };
  const load = useCallback((): ChartSettings => {
    try { const s = localStorage.getItem(key(ws, id)); return sanitize(s ? JSON.parse(s) : null, allowed, base); } catch { return base; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, id]);
  const [settings, setSettings] = useState<ChartSettings>(load);
  useEffect(() => setSettings(load()), [load]);

  const update = useCallback((patch: Partial<ChartSettings>) => {
    setSettings((prev) => {
      const next = sanitize({ ...prev, ...patch }, allowed, base);
      try { localStorage.setItem(key(ws, id), JSON.stringify(next)); } catch { /* storage unavailable: setting still applies this session */ }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, id]);
  const reset = useCallback(() => {
    try { localStorage.removeItem(key(ws, id)); } catch { /* ignore */ }
    setSettings(base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, id]);
  return { settings, update, reset, isCustom: JSON.stringify(settings) !== JSON.stringify(base) };
}
