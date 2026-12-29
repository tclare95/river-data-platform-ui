"use client";

import {
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import { ChartFrame } from "@/components/history/chart-frame";
import { timeTicks } from "@/components/history/history-chart";
import { RainfallTotalsNote } from "@/components/history/rainfall-totals";
import { RainfallTotalsPlot } from "@/components/history/rainfall-totals-plot";
import { comparisonOffsetMs } from "@/lib/compare-time";
import { formatPeriod, formatTime } from "@/lib/format";
import {
  rainfallBounds,
  type RainfallInterval as Interval,
  type RainfallResult as History,
} from "@/lib/history/rainfall";
import {
  RAINFALL_MODES,
  type RainfallMode,
  type RainfallTotal,
} from "@/lib/history/rainfall-totals";
import type { HistoryWindow } from "@/lib/history/range";
import { epochMs } from "@/lib/rdp/contract";

// A categorical bar series would give every row a width, including rows with unverified timing.
export function RainfallBars({
  intervals,
  yAxisId,
  color = "var(--color-accent)",
  fill = color,
  dash,
  opacity = 1,
  offset = 0,
  window,
}: {
  intervals: History["intervals"];
  yAxisId?: number;
  color?: string;
  fill?: string;
  dash?: string;
  opacity?: number;
  offset?: number;
  window?: HistoryWindow;
}) {
  const x = useXAxisScale();
  const y = useYAxisScale(yAxisId);
  const baseline = y?.(0);
  if (!x || !y || baseline === undefined) return null;

  const delta = comparisonOffsetMs(offset);
  const start = window ? epochMs(window.from) : -Infinity;
  const end = window ? epochMs(window.to) : Infinity;
  return intervals.map((row) => {
    const period = rainfallBounds(row);
    const from = epochMs(period?.[0] ?? row.label) + delta;
    const to = epochMs(period?.[1] ?? row.label) + delta;
    if (period && (from >= end || to <= start)) return null;
    const left = x(Math.max(from, start));
    const right = x(Math.min(to, end));
    if (left === undefined || right === undefined) return null;
    const middle = (left + right) / 2;
    const sourceTiming = period
      ? `${formatTime(period[0])} to ${formatTime(period[1])}`
      : `${formatTime(row.label)} (source label, timing unverified)`;
    const timing = offset === 0 ? sourceTiming : `Original ${sourceTiming}`;
    if (row.totalMm === null) {
      return (
        <path
          key={row.label}
          d={`M ${middle - 1.5} ${baseline - 5} l 3 -3 m -3 0 l 3 3`}
          stroke="var(--color-danger)"
          fill="none"
        >
          <title>{timing} · Excluded</title>
        </path>
      );
    }
    const top = y(row.totalMm);
    if (top === undefined) return null;
    const title = (
      <title>
        {timing} · {String(row.totalMm)} mm
      </title>
    );
    if (period && row.totalMm > 0) {
      return (
        <rect
          key={row.label}
          x={left}
          y={top}
          width={right - left}
          height={baseline - top}
          fill={fill}
          fillOpacity={opacity}
          stroke={color}
          strokeWidth={0.5}
          strokeDasharray={dash}
        >
          {title}
        </rect>
      );
    }
    return (
      <line
        key={row.label}
        x1={period ? left : middle}
        x2={period ? right : middle}
        y1={row.totalMm === 0 && !period ? baseline - 2 : top}
        y2={baseline}
        stroke={period || yAxisId !== undefined ? color : "var(--color-ink-muted)"}
        strokeWidth={period ? 2 : 1.5}
        strokeDasharray={!period ? "2 2" : dash}
      >
        {title}
      </line>
    );
  });
}

export function RainfallChart({
  history,
  intervals,
  totals,
  mode,
  summary,
}: {
  history: History;
  intervals: History["intervals"];
  totals: RainfallTotal[];
  mode: RainfallMode;
  summary: string;
}) {
  const { from, to, periodSeconds } = history;
  const data: readonly (Interval | RainfallTotal)[] = mode === "native" ? intervals : totals;
  // A selected label can represent an interval that straddles the label window. Keep the full bar.
  let start = epochMs(from);
  let end = epochMs(to);
  let max = totals.reduce((max, point) => Math.max(max, point.totalMm ?? 0), 0);
  for (const row of intervals) {
    const period = rainfallBounds(row);
    if (period) {
      start = Math.min(start, epochMs(period[0]));
      end = Math.max(end, epochMs(period[1]));
    }
    max = Math.max(max, row.totalMm ?? 0);
  }
  const x = timeTicks(start, end);
  const unverified = intervals.some((row) => row.totalMm !== null && !rainfallBounds(row));
  const ineligible = intervals.some((row) => row.totalMm === null);

  return (
    <figure>
      <figcaption className="mb-2 text-xs text-ink-muted">
        {mode === "native" ? `Rainfall per ${formatPeriod(periodSeconds)}` : RAINFALL_MODES[mode]}{" "}
        (mm)
      </figcaption>
      <ChartFrame label={summary}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={data}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
            accessibilityLayer={false}
          >
            <CartesianGrid vertical={false} stroke="var(--color-line)" />
            <XAxis
              dataKey={(row: Interval | RainfallTotal) =>
                epochMs("label" in row ? row.label : row.to)
              }
              type="number"
              scale="linear"
              domain={[start, end]}
              allowDataOverflow
              ticks={x.ticks}
              tickFormatter={x.format}
              interval="preserveStartEnd"
              minTickGap={8}
              tick={{ fill: "var(--color-ink-muted)", fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: "var(--color-line-strong)" }}
            />
            <YAxis
              type="number"
              domain={[0, max || 1]}
              allowDataOverflow
              width="auto"
              tickFormatter={(value: number) => String(Number(value.toFixed(7)))}
              tick={{ fill: "var(--color-ink-muted)", fontSize: 12 }}
              tickLine={false}
              axisLine={false}
            />
            {mode === "native" ? (
              <RainfallBars intervals={intervals} />
            ) : (
              <RainfallTotalsPlot totals={totals} mode={mode} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
      {mode === "native" ? (
        <p className="text-sm text-ink-muted">
          Baseline · 0 mm. Gaps · missing readings.
          {ineligible ? " × · excluded readings." : ""}
          {unverified ? " Grey · timing unverified." : ""}
        </p>
      ) : (
        <RainfallTotalsNote mode={mode} totals={totals} />
      )}
    </figure>
  );
}
