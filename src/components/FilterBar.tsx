import { PRESETS, type Preset } from "../lib/dates";
import { dateLong } from "../lib/format";
import type { Compare, Filters } from "../lib/useFilters";
import type { CurrencyOut } from "../api/schema-aliases";

export function FilterBar({ filters, set, currencies, showCompare = true, children }: {
  filters: Filters; set: (p: Partial<Record<keyof Filters, string | undefined>>) => void; currencies?: CurrencyOut[]; showCompare?: boolean; children?: React.ReactNode;
}) {
  const custom = filters.range === "custom";
  return (
    <div className="filterbar" role="search" aria-label="Filters">
      <label className="sr-only" htmlFor="f-range">Date range</label>
      <select id="f-range" className="select" value={filters.range} onChange={(e) => {
        const r = e.target.value as Preset;
        r === "custom" ? set({ range: "custom", from: filters.from, to: filters.to }) : set({ range: r });
      }}>
        {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        <option value="custom">Custom range…</option>
      </select>
      {custom && (
        <>
          <input className="input" type="date" aria-label="From" value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ range: "custom", from: e.target.value, to: filters.to })} />
          <span className="muted">→</span>
          <input className="input" type="date" aria-label="To" value={filters.to} min={filters.from} onChange={(e) => e.target.value && set({ range: "custom", from: filters.from, to: e.target.value })} />
        </>
      )}
      {!custom && <span className="muted num" style={{ fontSize: 12.5 }}>{dateLong(filters.from)} – {dateLong(filters.to)}</span>}
      {showCompare && (
        <>
          <label className="sr-only" htmlFor="f-compare">Compare with</label>
          <select id="f-compare" className="select" value={filters.compare} onChange={(e) => set({ compare: e.target.value as Compare })}>
            <option value="previous_period">vs previous period</option>
            <option value="previous_year">vs same period last year</option>
            <option value="none">No comparison</option>
          </select>
        </>
      )}
      {currencies && currencies.length > 1 && (
        <>
          <label className="sr-only" htmlFor="f-cur">Currency</label>
          <select id="f-cur" className="select" value={filters.currency ?? ""} onChange={(e) => set({ currency: e.target.value || undefined })}>
            {!filters.currency && <option value="">Currency (auto)</option>}
            {currencies.map((c) => <option key={c.currency} value={c.currency}>{c.currency.toUpperCase()}</option>)}
          </select>
        </>
      )}
      {children}
    </div>
  );
}
