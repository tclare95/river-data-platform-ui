"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/button";
import { ComparisonTable } from "@/components/compare/comparison-table";
import { ComparisonChart } from "@/components/compare/comparison-chart";
import { Announce } from "@/components/history/announce";
import { RainfallModeControl, RainfallTotalsNote } from "@/components/history/rainfall-totals";
import { CoverageNote } from "@/components/history/history-controls";
import { Time } from "@/components/latest-reading";
import { EmptyState, ErrorState } from "@/components/states";
import {
  alignReadings,
  comparisonReadings,
  comparisonWindowResult,
  type ComparisonSide,
  type ComparisonPresentation,
} from "@/lib/compare";
import { isRiverLevel, LEVEL_VIEWS, type LevelView } from "@/lib/compare-level";
import { comparisonOffsetLabel, MAX_COMPARISON_OFFSET } from "@/lib/compare-time";
import {
  comparisonWindowLabel,
  HISTORY_RANGES,
  type ComparisonPeriod,
  type HistoryWindow,
} from "@/lib/history/range";
import { missingLabels, rainfallBounds, visibleRainfallIntervals } from "@/lib/history/rainfall";
import {
  hasRainfallReadings,
  rainfallTotals,
  type RainfallMode,
} from "@/lib/history/rainfall-totals";
import { parameterLabel } from "@/lib/labels";
import type { PublicMeasurement } from "@/lib/rdp/public";

function title(measurement: PublicMeasurement) {
  return `${measurement.name} ${parameterLabel(measurement.parameter).toLowerCase()}`;
}

function OffsetControl({
  label,
  offset,
  onChange,
}: {
  label: string;
  offset: number;
  onChange: (offset: number) => void;
}) {
  const [edit, setEdit] = useState({ offset, value: String(offset) });
  if (edit.offset !== offset) setEdit({ offset, value: String(offset) });
  const draft = edit.value;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const minutes = Number(draft);
        if (draft && Number.isInteger(minutes) && Math.abs(minutes) <= MAX_COMPARISON_OFFSET) {
          onChange(minutes);
        }
      }}
    >
      <fieldset className="flex flex-wrap items-end gap-2">
        <legend className="mb-1 text-sm font-medium">
          {label}
          {offset !== 0 ? ` (${comparisonOffsetLabel(offset)})` : ""}
        </legend>
        <label className="grid gap-1 text-sm">
          Offset (minutes)
          <input
            type="number"
            required
            min={-MAX_COMPARISON_OFFSET}
            max={MAX_COMPARISON_OFFSET}
            step={1}
            value={draft}
            onChange={(event) => setEdit({ offset, value: event.target.value })}
            className="min-h-10 w-28 rounded border border-line-strong bg-surface px-2"
          />
        </label>
        <Button type="submit">Apply</Button>
        <Button
          type="button"
          onClick={() => {
            setEdit({ offset: 0, value: "0" });
            onChange(0);
          }}
        >
          Reset
        </Button>
      </fieldset>
    </form>
  );
}

function SeriesStatus({
  side,
  span,
  mode,
  displayedWindow,
}: {
  side: ComparisonSide;
  span: string;
  mode: RainfallMode;
  displayedWindow: boolean;
}) {
  const { measurement, result } = side;
  const label = title(measurement);
  if (result.status === "unavailable") {
    return <ErrorState title={`${label}: history unavailable`} />;
  }
  if (result.status === "too_large") {
    return (
      <EmptyState title={`${label}: too many readings for ${span}`}>
        Choose a shorter range.
      </EmptyState>
    );
  }
  if (result.status === "deferred") {
    return <EmptyState title={`${label}: chart unavailable`} />;
  }
  const empty =
    "intervals" in result && mode !== "native"
      ? !hasRainfallReadings(result)
      : comparisonReadings(result).length === 0;
  if (empty) {
    return (
      <EmptyState
        title={`${label}: no readings ${displayedWindow ? "in the displayed window" : `in the last ${span}`}`}
      >
        <CoverageNote coverage={result.coverage} window={result} />
      </EmptyState>
    );
  }
  if (!("intervals" in result) || mode !== "native") return null;

  const missing = missingLabels(result).reduce((sum, gap) => sum + gap.count, 0);
  const intervals = visibleRainfallIntervals(result);
  const ineligible = intervals.filter((row) => !row.eligible).length;
  const unverified = intervals.filter((row) => row.eligible && !rainfallBounds(row)).length;
  const notes = [
    missing && `${missing.toLocaleString("en-GB")} missing`,
    ineligible && `${ineligible.toLocaleString("en-GB")} excluded (×)`,
    unverified && `${unverified.toLocaleString("en-GB")} with unverified timing`,
  ].filter(Boolean);
  return notes.length ? (
    <p className="text-sm text-ink-muted">
      {label} · {notes.join(" · ")}
    </p>
  ) : null;
}

export function ComparisonBody({
  sides: sourceSides,
  window,
  period,
  statusId,
  presentation,
  onPresentationChange,
}: {
  sides: ComparisonSide[];
  window: HistoryWindow;
  period: ComparisonPeriod;
  statusId: string;
  presentation: ComparisonPresentation;
  onPresentationChange: (presentation: ComparisonPresentation) => void;
}) {
  const span = period.window
    ? comparisonWindowLabel(period.window)
    : HISTORY_RANGES[period.range].label;
  const { mode, levelView, offsets: offsetById } = presentation;
  const offsets = useMemo(
    () =>
      sourceSides.map(({ measurement: { measurementId } }) =>
        Object.hasOwn(offsetById, measurementId) ? offsetById[measurementId] : 0,
      ),
    [sourceSides, offsetById],
  );
  const sides = useMemo(
    () =>
      sourceSides.map((side, index) => ({
        ...side,
        result: comparisonWindowResult(side.result, window, offsets[index]),
      })),
    [sourceSides, window, offsets],
  );
  const hasRainfall = sides.some(({ result }) => result.status === "ok" && "intervals" in result);
  const series = useMemo(
    () =>
      sides.map(({ result }) =>
        mode !== "native" && result.status === "ok" && "intervals" in result
          ? hasRainfallReadings(result)
            ? rainfallTotals(result, mode)
            : []
          : comparisonReadings(result),
      ),
    [sides, mode],
  );
  const rows = useMemo(() => alignReadings(series, offsets), [series, offsets]);
  const timelineKey = offsets.join(",");
  const totals = series.flatMap((readings) => readings.filter((reading) => "expected" in reading));
  const columns = sides.map(({ measurement }, index) => ({
    id: measurement.measurementId,
    label: title(measurement),
    unit: measurement.unit,
    rainfall: measurement.kind === "period_total",
    offset: offsets[index],
  }));

  return (
    <div className="space-y-4">
      <Announce targetId={statusId} text={`Showing ${span} for ${sides.length} measurements`} />
      {sides.some(({ measurement }) => isRiverLevel(measurement)) ? (
        <div>
          <label className="flex w-fit flex-wrap items-center gap-2 text-sm font-medium">
            River level view
            <select
              className="min-h-10 rounded border border-line-strong bg-surface px-2"
              value={levelView}
              onChange={(event) =>
                onPresentationChange({
                  ...presentation,
                  levelView: event.target.value as LevelView,
                })
              }
            >
              {Object.entries(LEVEL_VIEWS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {levelView === "normalised" ? (
            <p className="mt-1 text-sm text-ink-muted">
              0 = gauge minimum · 1 = gauge maximum for this period.{" "}
              <a href="/about#comparison" className="link">
                How it works
              </a>
            </p>
          ) : null}
        </div>
      ) : null}
      {hasRainfall ? (
        <RainfallModeControl
          mode={mode}
          onChange={(mode) => onPresentationChange({ ...presentation, mode })}
        />
      ) : null}
      {sides.some(({ result }) => result.status === "ok") ? (
        <details>
          <summary className="cursor-pointer py-2 text-sm font-medium text-accent">
            Time offsets
          </summary>
          <p className="mb-3 text-sm text-ink-muted">
            Positive offsets move readings later, negative earlier (±24 h).{" "}
            <a className="link" href="/about#offsets">
              How offsets work
            </a>
          </p>
          <div className="flex flex-wrap gap-4">
            {sides.map(({ measurement, result }, index) =>
              result.status === "ok" ? (
                <OffsetControl
                  key={measurement.measurementId}
                  label={title(measurement)}
                  offset={offsets[index]}
                  onChange={(offset) =>
                    onPresentationChange({
                      ...presentation,
                      offsets: { ...offsetById, [measurement.measurementId]: offset },
                    })
                  }
                />
              ) : null,
            )}
          </div>
        </details>
      ) : null}
      {rows.length > 0 ? (
        <ComparisonChart
          key={timelineKey}
          sides={sides}
          rows={rows}
          readings={series}
          mode={mode}
          levelView={levelView}
          offsets={offsets}
          window={window}
          period={period}
        />
      ) : null}
      <RainfallTotalsNote mode={mode} totals={totals} />
      {sides.map((side, index) => (
        <SeriesStatus
          key={side.measurement.measurementId}
          side={side}
          span={span}
          mode={mode}
          displayedWindow={Boolean(period.window) || offsets[index] !== 0}
        />
      ))}
      {rows.length > 0 ? (
        <>
          <details>
            <summary className="cursor-pointer py-2 font-medium text-accent">
              Compared readings table ({rows.length.toLocaleString("en-GB")} times)
            </summary>
            <div className="mt-3">
              <ComparisonTable key={`${mode}:${timelineKey}`} rows={rows} columns={columns} />
            </div>
          </details>
          <details>
            <summary className="cursor-pointer py-2 text-sm font-medium text-accent">
              Data coverage
            </summary>
            <div className="space-y-3">
              {sides.map(({ measurement, result }, index) =>
                result.status === "ok" && series[index].length > 0 ? (
                  <div key={measurement.measurementId}>
                    <p className="text-sm font-medium">{title(measurement)}</p>
                    {offsets[index] !== 0 ? (
                      <p className="text-sm text-ink-muted">Original times</p>
                    ) : null}
                    <CoverageNote coverage={result.coverage} window={result} />
                    <p className="text-sm text-ink-muted">
                      Retrieved <Time value={result.retrievedAt} />
                    </p>
                  </div>
                ) : null,
              )}
            </div>
          </details>
        </>
      ) : null}
    </div>
  );
}
