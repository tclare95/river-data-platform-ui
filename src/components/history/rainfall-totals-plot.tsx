"use client";

import { useXAxisScale, useYAxisScale } from "recharts";
import { utc } from "@/components/history/rainfall-totals";
import { comparisonOffsetMs } from "@/lib/compare-time";
import {
  rainfallDepth,
  rainfallTotalCoverage,
  type RainfallMode,
  type RainfallTotal,
} from "@/lib/history/rainfall-totals";
import { epochMs } from "@/lib/rdp/contract";

export function RainfallTotalsPlot({
  totals,
  mode,
  yAxisId,
  color = "var(--color-accent)",
  dash,
  fill = color,
  offset = 0,
}: {
  totals: readonly RainfallTotal[];
  mode: RainfallMode;
  yAxisId?: number;
  color?: string;
  dash?: string;
  fill?: string;
  offset?: number;
}) {
  const x = useXAxisScale();
  const y = useYAxisScale(yAxisId);
  const baseline = y?.(0);
  if (!x || !y || baseline === undefined) return null;

  const bars = mode === "daily" || mode === "hourly";
  const delta = comparisonOffsetMs(offset);
  const points = totals.map((total) => ({
    at: x(epochMs(total.to) + delta),
    left: bars ? x(epochMs(total.from) + delta) : undefined,
    top: total.totalMm === null ? undefined : y(total.totalMm),
    total,
  }));
  return points.map(({ at, left, top, total }, index) => {
    if (at === undefined || top === undefined) return null;

    const partial = total.status === "partial";
    const indicative = total.basis === "indicative";
    const strokeDasharray = indicative ? "2 2" : dash;
    const title = (
      <title>
        {offset !== 0 ? "Original " : ""}
        {utc(total.from)} to {utc(total.to)} UTC · {rainfallDepth(total.totalMm)} ·{" "}
        {rainfallTotalCoverage(total)}
      </title>
    );

    if (left !== undefined) {
      return (
        <rect
          key={total.to}
          x={left}
          y={Math.min(top, baseline - 2)}
          width={at - left}
          height={Math.max(2, baseline - top)}
          fill={partial ? "none" : fill}
          fillOpacity={indicative ? 0.35 : 0.55}
          stroke={color}
          strokeDasharray={strokeDasharray}
        >
          {title}
        </rect>
      );
    }

    const previous = points[index - 1];
    const join =
      !partial &&
      previous?.total.status === "complete" &&
      previous.total.basis === total.basis &&
      previous.at !== undefined &&
      previous.top !== undefined;
    return (
      <g key={total.to}>
        {join ? (
          <line
            x1={previous.at}
            x2={at}
            y1={previous.top}
            y2={top}
            stroke={color}
            strokeWidth={1.5}
            strokeDasharray={strokeDasharray}
          />
        ) : null}
        <circle
          cx={at}
          cy={top}
          r={partial ? 2.5 : 1.5}
          stroke={color}
          fill={partial ? "var(--color-surface)" : color}
        >
          {title}
        </circle>
      </g>
    );
  });
}
