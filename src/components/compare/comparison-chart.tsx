"use client";

import Link from "next/link";
import { useId, useMemo } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ComparisonTime,
  ComparisonValue,
  InspectionTime,
} from "@/components/compare/comparison-table";
import { IsolatedDot, timeTicks, valueAxis } from "@/components/history/history-chart";
import { RainfallTotalsPlot } from "@/components/history/rainfall-totals-plot";
import { RainfallBars } from "@/components/history/rainfall-history";
import { Time } from "@/components/latest-reading";
import {
  comparisonAxes,
  comparisonInspectionRows,
  type AlignedRow,
  type ComparisonSide,
  type ComparisonReading,
} from "@/lib/compare";
import { isRiverLevel, levelChangeUnit, levelTransform, type LevelView } from "@/lib/compare-level";
import { comparisonOffsetLabel, comparisonOffsetMs, shiftComparisonTime } from "@/lib/compare-time";
import { formatPeriod } from "@/lib/format";
import { RAINFALL_MODES, type RainfallMode } from "@/lib/history/rainfall-totals";
import {
  historyHref,
  periodRel,
  type ComparisonPeriod,
  type HistoryWindow,
} from "@/lib/history/range";
import { buildSeries } from "@/lib/history/series";
import { datumSummary, parameterLabel } from "@/lib/labels";
import { epochMs, tickKey } from "@/lib/rdp/contract";

const STYLES = [
  { color: "var(--color-accent)", dash: undefined, angle: 0 },
  { color: "var(--color-compare-secondary)", dash: "5 2", angle: 45 },
  { color: "var(--color-compare-tertiary)", dash: "2 3", angle: -45 },
  { color: "var(--color-compare-quaternary)", dash: "8 3 2 3", angle: 90 },
];
const axisNumber = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 });

export function ComparisonChart({
  sides,
  rows,
  readings,
  mode,
  levelView,
  offsets,
  window,
  period,
}: {
  sides: ComparisonSide[];
  rows: AlignedRow[];
  readings: readonly (readonly ComparisonReading[])[];
  mode: RainfallMode;
  levelView: LevelView;
  offsets: readonly number[];
  window: HistoryWindow;
  period: ComparisonPeriod;
}) {
  const patternId = useId();
  const data = useMemo(
    () => comparisonInspectionRows(rows, offsets, window),
    [rows, offsets, window],
  );
  const start = epochMs(window.from);
  const end = epochMs(window.to);
  const series = sides.flatMap(({ measurement, result }, index) => {
    if (result.status !== "ok") return [];
    const rainfall = "intervals" in result;
    const intervals = readings[index].filter((row) => "label" in row);
    const totals = readings[index].filter((row) => "expected" in row);
    const observations = "observations" in result ? result.observations : null;
    if (!readings[index].length) return [];
    const offset = offsets[index];
    const delta = comparisonOffsetMs(offset);
    const gaps = result.coverage.gaps.filter((gap) => gap.reason !== "unknown");
    const view = isRiverLevel(measurement) ? levelView : "absolute";
    const transform =
      observations && view !== "absolute" ? levelTransform(view, observations) : null;
    const plotReadings = !transform
      ? observations
      : transform.status === "ok"
        ? observations?.map(({ observedAt, value }) => ({
            observedAt,
            value: transform.value(value),
          }))
        : null;
    const line =
      plotReadings && buildSeries(plotReadings, measurement.expectedIntervalSeconds, gaps);
    const max = readings[index].reduce(
      (max, row) => Math.max(max, "totalMm" in row ? (row.totalMm ?? 0) : 0),
      0,
    );
    const name = `${measurement.name} ${parameterLabel(measurement.parameter).toLowerCase()}`;
    const label = offset === 0 ? name : `${name} (${comparisonOffsetLabel(offset)})`;
    const unit =
      "periodSeconds" in result
        ? mode === "native"
          ? `${measurement.unit} per ${formatPeriod(result.periodSeconds)}`
          : `${measurement.unit} · ${RAINFALL_MODES[mode]}`
        : measurement.unit;

    return [
      {
        index,
        measurement,
        offset,
        delta,
        gaps,
        rainfall,
        intervals,
        totals,
        line,
        label,
        unit,
        view,
        transform,
        ...STYLES[index],
        min: line?.min ?? 0,
        max: line?.max ?? max,
      },
    ];
  });
  const axes = comparisonAxes(series, (item) => item.measurement, levelView);
  const dual = axes.length === 2;
  const x = timeTicks(start, end);
  const axisSide = (axis: number) => (dual ? (axis === 0 ? "Left axis" : "Right axis") : "Y axis");
  const rainfallBars = mode === "native" || mode === "hourly" || mode === "daily";
  const firstRain = series.find((item) => item.rainfall);
  const legend = series.map((item) => {
    const axisId = axes.findIndex((group) => group.includes(item));
    const scale =
      item.view === "normalised"
        ? "Relative level (0–1, unitless)"
        : item.view === "baseline"
          ? `Change from start (${levelChangeUnit(item.unit)})`
          : [item.unit, datumSummary(item.measurement)].filter(Boolean).join(" · ");
    const axis = `${axisSide(axisId)} · ${scale}`;
    // Transparent hatching keeps overlapping interval bars at their actual bounds.
    const pattern =
      item.rainfall && item !== firstRain && rainfallBars
        ? `${patternId}-${item.index}`
        : undefined;
    return { ...item, axisId, axis, pattern };
  });

  return (
    <figure className="rounded-lg border border-line bg-surface px-2 py-3 sm:px-4">
      <svg aria-hidden="true" width="0" height="0" className="absolute">
        <defs>
          {legend.map(({ pattern, color, angle }) =>
            pattern ? (
              <pattern
                key={pattern}
                id={pattern}
                width="5"
                height="5"
                patternUnits="userSpaceOnUse"
                patternTransform={`rotate(${angle})`}
              >
                <path d="M 0 0 L 0 5" stroke={color} strokeWidth="2.5" />
              </pattern>
            ) : null,
          )}
        </defs>
      </svg>
      <figcaption>
        <ul
          aria-label="Chart legend"
          className="flex flex-wrap justify-between gap-x-5 gap-y-2 px-2 pb-2"
        >
          {legend.map(
            ({ measurement, color, dash, rainfall, label, axis, pattern, transform, offset }) => (
              <li key={measurement.measurementId} className="flex items-start gap-2 text-sm">
                <svg aria-hidden="true" className="mt-1 shrink-0" width="20" height="12">
                  {rainfall && rainfallBars ? (
                    <rect
                      x="4"
                      y="1"
                      width="12"
                      height="10"
                      fill={pattern ? `url(#${pattern})` : color}
                      stroke={color}
                    />
                  ) : (
                    <line
                      x1="0"
                      x2="20"
                      y1="6"
                      y2="6"
                      stroke={color}
                      strokeWidth="2"
                      strokeDasharray={dash}
                    />
                  )}
                </svg>
                <div>
                  <Link
                    href={historyHref(measurement.measurementId, period)}
                    rel={periodRel(period.window)}
                    className="link font-medium"
                  >
                    {label}
                  </Link>
                  <p className="text-xs text-ink-muted">{axis}</p>
                  {transform?.status === "ok" && transform.baseline ? (
                    <p className="text-xs text-ink-muted">
                      First reading <InspectionTime value={transform.baseline.observedAt} />
                      {offset !== 0 ? (
                        <>
                          {" "}
                          · Displayed{" "}
                          <InspectionTime
                            value={shiftComparisonTime(transform.baseline.observedAt, offset)}
                          />
                        </>
                      ) : null}
                    </p>
                  ) : transform?.status === "insufficient" ? (
                    <p className="text-xs text-ink-muted">Relative levels need two readings.</p>
                  ) : transform?.status === "constant" ? (
                    <p className="text-xs text-ink-muted">Constant level · no relative range</p>
                  ) : null}
                </div>
              </li>
            ),
          )}
        </ul>
      </figcaption>
      <p id={`${patternId}-instructions`} className="sr-only">
        Use the left and right arrow keys to inspect the timeline.
      </p>
      <div
        role="group"
        aria-label={`Shared timeline in UK time. ${legend.map(({ label, axis }) => `${label}, ${axis}`).join(". ")}. Readings are in the comparison table below.`}
        className="h-64 w-full touch-pan-y sm:h-80"
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={data}
            margin={{ top: 8, left: 4, right: 4, bottom: 0 }}
            accessibilityLayer
            aria-label="Inspect compared readings"
            aria-describedby={`${patternId}-instructions`}
          >
            <CartesianGrid yAxisId={0} vertical={false} stroke="var(--color-line)" />
            <XAxis
              dataKey="t"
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
            <XAxis
              xAxisId="readings"
              dataKey="t"
              type="number"
              scale="linear"
              domain={[start, end]}
              allowDataOverflow
              hide
            />
            {axes.map((items, axis) => {
              const min = Math.min(...items.map((item) => item.min));
              const max = Math.max(...items.map((item) => item.max));
              const rainfall = items[0].rainfall;
              const values =
                items[0].view === "normalised"
                  ? { domain: [0, 1], ticks: [0, 0.25, 0.5, 0.75, 1] }
                  : rainfall
                    ? { domain: [0, max || 1], ticks: undefined }
                    : valueAxis(min, max);

              return (
                <YAxis
                  key={axis}
                  yAxisId={axis}
                  orientation={axis === 0 ? "left" : "right"}
                  type="number"
                  domain={values.domain}
                  ticks={values.ticks}
                  allowDataOverflow
                  width="auto"
                  tickFormatter={(value: number) => axisNumber.format(value)}
                  tick={{
                    fill: dual && items.length === 1 ? items[0].color : "var(--color-ink-muted)",
                    fontSize: 12,
                  }}
                  tickLine={false}
                  axisLine={false}
                />
              );
            })}
            {series.flatMap(({ index, color, gaps, delta }) =>
              gaps.map((gap) => (
                <ReferenceArea
                  key={`${index}-${gap.from}`}
                  yAxisId={0}
                  x1={Math.max(start, epochMs(gap.from) + delta)}
                  x2={Math.min(end, epochMs(gap.to) + delta)}
                  fill={color}
                  fillOpacity={0.08}
                  stroke={color}
                  strokeOpacity={0.35}
                  strokeDasharray={index === 0 ? "3 3" : "1 3"}
                  ifOverflow="hidden"
                />
              )),
            )}
            {legend.map(({ index, color, dash, intervals, totals, axisId, pattern, offset }) =>
              intervals.length ? (
                <RainfallBars
                  key={index}
                  intervals={intervals}
                  yAxisId={axisId}
                  color={color}
                  fill={pattern ? `url(#${pattern})` : color}
                  dash={dash}
                  opacity={0.55}
                  offset={offset}
                  window={window}
                />
              ) : totals.length ? (
                <RainfallTotalsPlot
                  key={index}
                  totals={totals}
                  mode={mode}
                  yAxisId={axisId}
                  color={color}
                  dash={dash}
                  fill={pattern ? `url(#${pattern})` : color}
                  offset={offset}
                />
              ) : null,
            )}
            {legend.map(({ index, color, dash, line, axisId, delta }) =>
              line ? (
                <Line
                  key={index}
                  data={
                    delta === 0
                      ? line.points
                      : line.points.map((point) => ({ ...point, t: point.t + delta }))
                  }
                  dataKey="value"
                  yAxisId={axisId}
                  type="linear"
                  connectNulls={false}
                  stroke={color}
                  strokeWidth={2}
                  strokeDasharray={dash}
                  dot={IsolatedDot}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ) : null,
            )}
            <Line
              xAxisId="readings"
              dataKey={() => 0}
              stroke="none"
              dot={false}
              activeDot={false}
              isAnimationActive={false}
            />
            <Tooltip
              axisId="readings"
              isAnimationActive={false}
              cursor={{ stroke: "var(--color-line-strong)" }}
              content={({ active, activeIndex }) => {
                const row = active && activeIndex != null ? data[Number(activeIndex)] : undefined;
                if (!row) return null;
                return (
                  <div
                    role="status"
                    className="max-w-56 rounded border border-line bg-surface px-3 py-2 text-xs text-ink shadow-sm"
                  >
                    <p className="text-ink-muted">
                      {offsets.some((offset) => offset !== 0) ? "Displayed time " : ""}
                      <InspectionTime value={row.time} />
                    </p>
                    {legend.map(({ index, label, measurement, color, offset, view, transform }) => {
                      const reading = row.readings[index];
                      if (!reading) return null;
                      return (
                        <div key={index} className="mt-1">
                          <p className="font-semibold" style={{ color }}>
                            {label}
                          </p>
                          {transform ? <span>Observed value </span> : null}
                          <ComparisonValue reading={reading} unit={measurement.unit} />
                          {transform?.status === "ok" && "value" in reading ? (
                            <p>
                              {view === "baseline" ? "Change from start" : "Relative level"}{" "}
                              {axisNumber.format(transform.value(reading.value))}
                              {view === "baseline"
                                ? ` ${levelChangeUnit(measurement.unit)}`
                                : " (unitless)"}
                            </p>
                          ) : null}
                          {offset !== 0 ? (
                            <ComparisonTime reading={reading} offset={offset} />
                          ) : "label" in reading && tickKey(reading.label) !== tickKey(row.time) ? (
                            <p className="text-ink-muted">
                              Source label <Time value={reading.label} />
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                );
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
