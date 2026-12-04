import { useId, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { paletteById } from "../theme/palettes";
import { SIZE_PX, TYPE_LABEL, useChartSettings, type ChartSettings, type ChartType } from "./chartSettings";
import { Card, Segmented, Popover, ErrorState, Skeleton, EmptyState, cx } from "./ui";
import { IconSliders } from "./icons";
import { PALETTES } from "../theme/palettes";

export interface SeriesDef { key: string; label: string; color?: string; dash?: boolean }
const AXIS = { stroke: "rgba(255,255,255,.45)", fontSize: 11.5 };

function Tip({ active, payload, label, fmt, series, labelFmt }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="tip">
      <div className="tip-title">{labelFmt ? labelFmt(label) : label}</div>
      {payload.filter((p: any) => p.value != null).map((p: any) => (
        <div className="tip-row" key={p.dataKey}>
          <span><i style={{ background: p.color || p.stroke || p.fill }} />{series.find((s: SeriesDef) => s.key === p.dataKey)?.label ?? p.name}</span>
          <b className="num">{fmt(p.value)}</b>
        </div>
      ))}
    </div>
  );
}

export function colorsFor(series: SeriesDef[], s: ChartSettings): Record<string, string> {
  const pal = paletteById(s.palette).colors;
  const out: Record<string, string> = {};
  series.forEach((d, i) => { out[d.key] = d.color && s.palette === "bloom" ? d.color : pal[i % pal.length]; });
  return out;
}

/** Time-series chart whose look (type, curve, grid, palette, visible series, height) is user-controlled via `settings`. */
/** A vertical line at one x value (for example the day something shipped). Markers whose x isn't on the chart are skipped. */
export interface Marker { x: string; label?: string; color?: string }

/**
 * `fitY` zooms a line or area chart to the range of its data instead of starting at zero. It is for running totals (subscribers,
 * a balance) where the change is small next to the total, so a zero-based axis would draw a flat line. Bars always start at zero.
 */
export function SeriesChart({ data, xKey, xFmt, tipFmt, series, fmt, settings, ariaLabel, markers, fitY, allTicks }: {
  data: Record<string, any>[]; xKey: string; xFmt: (v: any) => string; tipFmt?: (v: any) => string; series: SeriesDef[]; fmt: (v: number) => string; settings: ChartSettings; ariaLabel: string; markers?: Marker[]; fitY?: boolean;
  /** label every point on the x axis (for a handful of named categories such as weekdays) instead of skipping some */
  allTicks?: boolean;
}) {
  const gid = useId().replace(/:/g, "");
  const colors = colorsFor(series, settings);
  const visible = series.filter((s) => !settings.hidden.includes(s.key));
  const height = SIZE_PX[settings.size];
  const curve = settings.curve === "smooth" ? "monotone" : settings.curve === "step" ? "stepAfter" : "linear";
  const common = { data, margin: { top: (markers ?? []).some((m) => m.label) ? 22 : 8, right: 22, left: 4, bottom: 0 } }; // room above the plot for marker labels
  const axes = (
    <>
      {settings.grid && <CartesianGrid stroke="rgba(255,255,255,.08)" strokeDasharray="3 6" vertical={false} />}
      <XAxis dataKey={xKey} tickFormatter={xFmt} {...AXIS} tickLine={false} axisLine={{ stroke: "rgba(255,255,255,.1)" }} minTickGap={28} interval={allTicks ? 0 : "preserveEnd"} />
      <YAxis tickFormatter={(v) => fmt(v)} {...AXIS} tickLine={false} axisLine={false} width={64} domain={fitY && settings.type !== "bar" && settings.type !== "stacked" ? ["auto", "auto"] : undefined} />
      <Tooltip content={<Tip fmt={fmt} series={series} labelFmt={tipFmt ?? xFmt} />} cursor={{ stroke: "rgba(167,139,250,.5)", strokeDasharray: "4 5" }} />
      <ReferenceLine y={0} stroke="rgba(255,255,255,.18)" />
      {(markers ?? []).filter((m) => data.some((d) => d[xKey] === m.x)).map((m) => (
        <ReferenceLine key={m.x} x={m.x} stroke={m.color ?? "rgba(244,114,182,.75)"} strokeDasharray="2 4"
          label={markers!.length <= 40 && m.label ? { value: m.label, position: "top", fill: "rgba(255,255,255,.6)", fontSize: 10.5 } : undefined} />
      ))}
    </>
  );
  let chart: ReactNode;
  if (settings.type === "line") {
    chart = <LineChart {...common}>{axes}{visible.map((s) => <Line key={s.key} dataKey={s.key} type={curve} strokeDasharray={s.dash ? "6 5" : undefined} stroke={colors[s.key]} strokeWidth={2.2} dot={data.length <= 20 ? { r: 2.5, strokeWidth: 0, fill: colors[s.key] } : false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />)}</LineChart>;
  } else if (settings.type === "bar" || settings.type === "stacked") {
    const stacked = settings.type === "stacked";
    chart = <BarChart {...common} barCategoryGap="22%">{axes}{visible.map((s) => <Bar key={s.key} dataKey={s.key} stackId={stacked ? "a" : undefined} fill={colors[s.key]} radius={stacked ? 0 : [4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />)}</BarChart>;
  } else {
    chart = (
      <AreaChart {...common}>
        <defs>{visible.map((s) => (
          <linearGradient key={s.key} id={`${gid}-${s.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={colors[s.key]} stopOpacity={0.38} /><stop offset="100%" stopColor={colors[s.key]} stopOpacity={0} /></linearGradient>
        ))}</defs>
        {axes}
        {visible.map((s) => <Area key={s.key} dataKey={s.key} type={curve} strokeDasharray={s.dash ? "6 5" : undefined} stroke={colors[s.key]} strokeWidth={2.2} fill={`url(#${gid}-${s.key})`} connectNulls isAnimationActive={false} />)}
      </AreaChart>
    );
  }
  return <div className="chart" style={{ height }} role="img" aria-label={ariaLabel}><ResponsiveContainer width="100%" height="100%">{chart as any}</ResponsiveContainer></div>;
}

export interface Slice { label: string; value: number }
/** Part-to-whole chart that can be shown as a donut or as ranked bars. */
export function PartsChart({ rows, fmt, settings, centerLabel, ariaLabel }: { rows: Slice[]; fmt: (v: number) => string; settings: ChartSettings; centerLabel?: ReactNode; ariaLabel: string }) {
  const pal = paletteById(settings.palette).colors;
  const shown = rows.filter((r) => !settings.hidden.includes(r.label));
  const total = shown.reduce((a, r) => a + Math.max(0, r.value), 0);
  const height = SIZE_PX[settings.size];
  const color = (label: string) => pal[rows.findIndex((r) => r.label === label) % pal.length];
  if (settings.type === "hbar") {
    const max = Math.max(1, ...shown.map((r) => Math.max(0, r.value)));
    return (
      <div className="stack" style={{ gap: 12, minHeight: height }} role="img" aria-label={ariaLabel}>
        {shown.map((r) => (
          <div key={r.label}>
            <div className="row" style={{ marginBottom: 5 }}><span className="trunc grow" title={r.label}>{r.label}</span><b className="num">{fmt(r.value)}</b><span className="muted num" style={{ width: 46, textAlign: "right" }}>{total ? ((Math.max(0, r.value) / total) * 100).toFixed(0) : 0}%</span></div>
            <div className="bar-track"><div className="bar-fill" style={{ width: `${(Math.max(0, r.value) / max) * 100}%`, background: color(r.label) }} /></div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="chart" style={{ height, position: "relative" }} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={shown.map((r) => ({ ...r, value: Math.max(0, r.value) }))} dataKey="value" nameKey="label" innerRadius="62%" outerRadius="88%" paddingAngle={2} stroke="none" isAnimationActive={false}>
            {shown.map((r) => <Cell key={r.label} fill={color(r.label)} />)}
          </Pie>
          <Tooltip content={({ active, payload }: any) => active && payload?.length ? <div className="tip"><div className="tip-row"><span><i style={{ background: payload[0].payload && color(payload[0].payload.label) }} />{payload[0].payload.label}</span><b className="num">{fmt(payload[0].value)}</b></div></div> : null} />
        </PieChart>
      </ResponsiveContainer>
      {centerLabel && <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", textAlign: "center" }}>{centerLabel}</div>}
    </div>
  );
}

export interface CardStatus { loading?: boolean; error?: unknown; onRetry?: () => void; empty?: boolean; emptyTitle?: string; emptyText?: ReactNode; emptyAction?: ReactNode }

/** Card chrome + the customise panel. `children` receives the live settings. */
export function ChartCard({ ws, id, title, sub, types, defaults, series, parts, extra, status, square, children }: {
  square?: boolean; ws: string; id: string; title: string; sub?: ReactNode; types: ChartType[]; defaults?: Partial<ChartSettings>;
  series?: SeriesDef[]; parts?: string[]; extra?: ReactNode; status: CardStatus; children: (s: ChartSettings) => ReactNode;
}) {
  const { settings, update, reset, isCustom } = useChartSettings(ws, id, types, defaults);
  const toggles = series ? series.map((s) => ({ key: s.key, label: s.label })) : (parts ?? []).map((p) => ({ key: p, label: p }));
  const colors = series ? colorsFor(series, settings) : {};
  const isTime = types.some((t) => ["area", "line", "bar", "stacked"].includes(t));
  const showLegend = settings.legend && toggles.length > 1 && !status.loading && !status.error && !status.empty;
  const flip = (k: string) => update({ hidden: settings.hidden.includes(k) ? settings.hidden.filter((x) => x !== k) : [...settings.hidden, k] });

  const customise = (
    <Popover label={`Customise ${title}`} trigger={({ open, toggle }) => (
      <button className={cx("btn sm cust-btn", isCustom && "ghost")} onClick={toggle} aria-expanded={open} aria-label={`Customise ${title}`} style={isCustom ? { color: "var(--accent)" } : undefined}><IconSliders /> Customise</button>
    )}>
      <div><h4>Chart type</h4><Segmented<ChartType> label="Chart type" value={settings.type} onChange={(type) => update({ type })} options={types.map((t) => ({ id: t, label: TYPE_LABEL[t] }))} /></div>
      {isTime && (settings.type === "area" || settings.type === "line") && <div><h4>Line style</h4><Segmented label="Line style" value={settings.curve} onChange={(curve) => update({ curve })} options={[{ id: "smooth", label: "Smooth" }, { id: "linear", label: "Straight" }, { id: "step", label: "Step" }]} /></div>}
      {toggles.length > 1 && <div><h4>{series ? "Series" : "Items"}</h4>{toggles.map((t) => <label className="check" key={t.key}><input type="checkbox" checked={!settings.hidden.includes(t.key)} onChange={() => flip(t.key)} />{t.label}</label>)}</div>}
      <div><h4>Colours</h4><div className="swatches">{PALETTES.map((p) => <button key={p.id} className="swatch" aria-pressed={settings.palette === p.id} aria-label={`${p.label} palette`} title={p.label} onClick={() => update({ palette: p.id })}>{p.colors.slice(0, 4).map((c) => <i key={c} style={{ background: c }} />)}</button>)}</div></div>
      <div><h4>Height</h4><Segmented label="Height" value={settings.size} onChange={(size) => update({ size })} options={[{ id: "compact", label: "Compact" }, { id: "regular", label: "Regular" }, { id: "tall", label: "Tall" }]} /></div>
      <div>{isTime && <label className="check"><input type="checkbox" checked={settings.grid} onChange={(e) => update({ grid: e.target.checked })} />Grid lines</label>}<label className="check"><input type="checkbox" checked={settings.legend} onChange={(e) => update({ legend: e.target.checked })} />Legend</label></div>
      <button className="btn sm" onClick={reset} disabled={!isCustom}>Reset to default</button>
    </Popover>
  );

  let body: ReactNode;
  if (status.loading) body = <Skeleton h={SIZE_PX[settings.size]} />;
  else if (status.error) body = <ErrorState error={status.error} onRetry={status.onRetry} compact />;
  else if (status.empty) body = <EmptyState title={status.emptyTitle ?? "No data for this period"} action={status.emptyAction}>{status.emptyText}</EmptyState>;
  else body = children(settings);

  const pal = paletteById(settings.palette).colors;
  return (
    <Card title={title} sub={sub} className={square ? undefined : "chart-card"} actions={<>{extra}{customise}</>}>
      {body}
      {showLegend && (
        <div className="chart-legend" style={{ padding: "12px 0 0" }}>
          {toggles.map((t, i) => (
            <button key={t.key} className="legend-item" aria-pressed={!settings.hidden.includes(t.key)} onClick={() => flip(t.key)}>
              <i style={{ background: colors[t.key] ?? pal[i % pal.length] }} />{t.label}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}
