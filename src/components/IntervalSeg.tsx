import { useState } from "react";
import { dateShort, monthLabel } from "../lib/format";
import { Segmented } from "./ui";

export type Interval = "day" | "week" | "month";
export const INTERVAL_LABEL: Record<Interval, string> = { day: "Daily", week: "Weekly", month: "Monthly" };
/** How a bucket's start date is written on a chart's axis. */
export const axisLabel = (interval: Interval) => (v: string) => (interval === "month" ? monthLabel(v) : dateShort(v));

/** The chart bucket: picked from the date range unless the person chose one. */
export function useInterval(auto: Interval) {
  const [chosen, setChosen] = useState<Interval | null>(null);
  return [chosen ?? auto, setChosen] as const;
}

export function IntervalSeg({ value, onChange }: { value: Interval; onChange: (i: Interval) => void }) {
  return <Segmented label="Interval" value={value} onChange={onChange} options={[{ id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }]} />;
}
